'use strict';
/* =========================================================================
   Netzwerk-Scanner – reine Auswerter (ohne Systemzugriff, gut testbar)
   - Mitschnitt (pcapng/pcap) lesen und Ethernet-Rahmen auswerten:
     LLDP / CDP (Switch, Port, VLAN), STP (Switch vorhanden), VLAN-Tags,
     ARP (wer ist im Netz, welches Subnetz), DHCP-Server, BACnet, Windows-Rechner
   - ARP-Tabelle, Ping-Ausgabe (deutsch/englisch), Netzbereiche
   - Deutung von Link/Geschwindigkeit/Duplex/Fehlerzählern fürs Kabel
   - Einschätzung „darf ich hier scannen?“
   ========================================================================= */

/* ---------- IPv4 ---------- */
const IPRE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const isIp = s => IPRE.test(String(s || '').trim());
const ipToInt = ip => String(ip).split('.').reduce((a, b) => (a * 256) + (+b), 0) >>> 0;
const intToIp = n => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
const maskOf = prefix => prefix <= 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
const maskText = prefix => intToIp(maskOf(prefix));
function prefixOfMask(mask) { let n = ipToInt(mask), p = 0; while (n & 0x80000000) { p++; n = (n << 1) >>> 0; } return p; }
const netOf = (ip, prefix) => intToIp((ipToInt(ip) & maskOf(prefix)) >>> 0);
const sameNet = (a, b, prefix) => ((ipToInt(a) ^ ipToInt(b)) & maskOf(prefix)) === 0;
const isApipa = ip => /^169\.254\./.test(ip || '');
const isPrivate = ip => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip || '');

/* Hostadressen eines Netzes (ohne Netz- und Broadcastadresse); größer als /22 → nur das /24 um die eigene IP */
function hostsOf(ip, prefix, max) {
  max = max || 1024;
  let p = prefix;
  if (p < 32 - Math.log2(max)) p = 24;
  const base = ipToInt(ip) & maskOf(p), size = 2 ** (32 - p);
  const out = [];
  for (let i = 1; i < size - 1; i++) out.push(intToIp((base + i) >>> 0));
  return { prefix: p, verkleinert: p !== prefix, hosts: out };
}
/* Bereich „192.168.24.1-254“, „192.168.24.0/24“ oder einzelne IP → Liste */
function parseRange(text, max) {
  max = max || 1024;
  const t = String(text || '').trim();
  let m;
  if ((m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(t)) && isIp(m[1])) {
    const p = +m[2]; if (p < 32 - Math.log2(max) || p > 32) return null;
    if (p >= 31) return [m[1]];
    return hostsOf(m[1], p, max).hosts;
  }
  if ((m = /^(\d+\.\d+\.\d+\.)(\d+)\s*-\s*(\d+)$/.exec(t)) && isIp(m[1] + m[2]) && +m[3] <= 255 && +m[3] >= +m[2]) {
    const out = []; for (let i = +m[2]; i <= +m[3]; i++) out.push(m[1] + i); return out;
  }
  if ((m = /^(\d+\.\d+\.\d+\.\d+)\s*-\s*(\d+\.\d+\.\d+\.\d+)$/.exec(t)) && isIp(m[1]) && isIp(m[2])) {
    const a = ipToInt(m[1]), b = ipToInt(m[2]); if (b < a || b - a >= max) return null;
    const out = []; for (let i = a; i <= b; i++) out.push(intToIp(i)); return out;
  }
  return isIp(t) ? [t] : null;
}

/* ---------- MAC ---------- */
const normMac = m => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '').replace(/(..)(?!$)/g, '$1:');
const macOf = (b, o) => Array.from(b.subarray(o, o + 6), x => x.toString(16).padStart(2, '0')).join(':');
const isMulticastMac = mac => (parseInt(mac.slice(0, 2), 16) & 1) === 1;

/* Hersteller (IEEE-OUI) – die gebaute Kurztabelle oui-kurz.json, sonst eine kleine eingebaute */
const OUI_KLEIN = { '000b64': 'Kieback & Peter', '0030de': 'WAGO', '000105': 'Beckhoff', '7c160d': 'Saia-Burgess', '00a045': 'Phoenix Contact',
  '000ef0': 'Siemens', '001b1b': 'Siemens', '00e0de': 'Datakey', '0040ae': 'Delta Controls', '0050db': 'Contemporary Controls' };
let OUI = null;
function oui() {
  if (OUI) return OUI;
  try { OUI = require('./oui-kurz.json'); } catch (e) { OUI = OUI_KLEIN; }
  return OUI;
}
function vendorOf(mac) {
  const h = normMac(mac).replace(/:/g, ''), k = h.slice(0, 6);
  if (k.length < 6) return '';
  if (parseInt(k.slice(0, 2), 16) & 2) return '(zufällige/lokale MAC)';
  const t = oui();
  return t[h.slice(0, 9)] || t[h.slice(0, 7)] || t[k] || OUI_KLEIN[k] || '';
}
/* Hersteller aus der Gebäudeautomation hervorheben */
const GA_RE = /kieback|wago|beckhoff|saia|siemens|honeywell|johnson controls|sauter|distech|loytec|phoenix contact|schneider|trend control|priva|regin|delta controls|tridium|belimo|danfoss|kamstrup|landis|elesta|mbs|weidm|abb|carel|viessmann|buderus|bosch|vaillant|wolf gmbh|grundfos|wilo|lingg|gira|jung|theben|hager|mdt/i;
const isGaVendor = v => GA_RE.test(v || '');

/* ---------- Mitschnitt: pcapng und pcap ---------- */
function parseCapture(buf) {
  if (!buf || buf.length < 24) return [];
  const m = buf.readUInt32LE(0);
  if (m === 0x0A0D0D0A) return parsePcapng(buf);
  if (m === 0xA1B2C3D4 || m === 0xD4C3B2A1 || m === 0xA1B23C4D || m === 0x4D3CB2A1) return parsePcap(buf);
  return [];
}
function parsePcap(buf) {
  const le = buf.readUInt32LE(0) === 0xA1B2C3D4 || buf.readUInt32LE(0) === 0xA1B23C4D;
  const u32 = o => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
  const link = u32(20), out = [];
  if (link !== 1) return out;
  let o = 24;
  while (o + 16 <= buf.length) {
    const ts = u32(o), incl = u32(o + 8);
    if (o + 16 + incl > buf.length) break;
    out.push({ ifId: 0, ts: ts * 1000, data: buf.subarray(o + 16, o + 16 + incl) });
    o += 16 + incl;
  }
  return out;
}
function parsePcapng(buf) {
  const out = [];
  let o = 0, le = true;
  let ifs = [];   // je Abschnitt: Linktyp, Zeitauflösung
  const u32 = p => le ? buf.readUInt32LE(p) : buf.readUInt32BE(p);
  const u16 = p => le ? buf.readUInt16LE(p) : buf.readUInt16BE(p);
  while (o + 12 <= buf.length) {
    let type = buf.readUInt32LE(o);
    if (type === 0x0A0D0D0A) {
      const bom = buf.readUInt32LE(o + 8);
      le = bom === 0x1A2B3C4D;
      ifs = [];
    }
    type = u32(o);
    const len = u32(o + 4);
    if (len < 12 || o + len > buf.length) break;
    if (type === 1) {
      const lt = u16(o + 8);
      let res = 1e6;   // Standard: Mikrosekunden
      let name = '';
      let p = o + 16;
      while (p + 4 <= o + len - 4) {
        const code = u16(p), l = u16(p + 2);
        if (code === 0) break;
        if (code === 9 && l >= 1) { const v = buf[p + 4]; res = (v & 0x80) ? 2 ** (v & 0x7f) : 10 ** v; }
        if (code === 2) name = buf.toString('utf8', p + 4, p + 4 + l);
        p += 4 + ((l + 3) & ~3);
      }
      ifs.push({ link: lt, res, name });
    } else if (type === 6) {
      const ifId = u32(o + 8), hi = u32(o + 12), lo = u32(o + 16), cap = u32(o + 20);
      const itf = ifs[ifId] || { link: 1, res: 1e6 };
      if (itf.link === 1 && o + 28 + cap <= o + len) out.push({ ifId, ts: (hi * 4294967296 + lo) / itf.res * 1000, data: buf.subarray(o + 28, o + 28 + cap), ifName: itf.name });
    } else if (type === 3) {
      const orig = u32(o + 8), cap = Math.min(orig, len - 16);
      const itf = ifs[0] || { link: 1 };
      if (itf.link === 1) out.push({ ifId: 0, ts: 0, data: buf.subarray(o + 12, o + 12 + cap) });
    }
    o += len;
  }
  return out;
}

/* ---------- LLDP ---------- */
const LLDP_CAPS = ['Other', 'Repeater', 'Bridge/Switch', 'WLAN-AP', 'Router', 'Telefon', 'DOCSIS', 'Station', 'C-VLAN', 'S-VLAN', 'TPMR'];
function capsText(bits) { const out = []; LLDP_CAPS.forEach((n, i) => { if (bits & (1 << i)) out.push(n); }); return out.join(', '); }
function idText(sub, v) {
  if ((sub === 4 && v.length === 6) || (sub === 3 && v.length === 6)) return macOf(v, 0);
  if (sub === 5 && v.length >= 5 && v[0] === 1) return Array.from(v.subarray(1, 5)).join('.');
  return printable(v);
}
const printable = v => Buffer.from(v).toString('utf8').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
function parseLldp(p) {
  const r = { art: 'LLDP' };
  let o = 0;
  while (o + 2 <= p.length) {
    const t = p[o] >> 1, l = ((p[o] & 1) << 8) | p[o + 1];
    const v = p.subarray(o + 2, o + 2 + l);
    if (t === 0) break;
    if (t === 1) r.chassis = idText(v[0], v.subarray(1));
    else if (t === 2) r.port = idText(v[0], v.subarray(1));
    else if (t === 3 && l >= 2) r.ttl = v.readUInt16BE(0);
    else if (t === 4) r.portBeschreibung = printable(v);
    else if (t === 5) r.name = printable(v);
    else if (t === 6) r.beschreibung = printable(v);
    else if (t === 7 && l >= 4) r.faehigkeiten = capsText(v.readUInt16BE(2));
    else if (t === 8 && l >= 6 && v[1] === 1 && v[0] >= 5) r.verwaltung = Array.from(v.subarray(2, 6)).join('.');
    else if (t === 127 && l >= 4) {
      const org = v.toString('hex', 0, 3), sub = v[3];
      if (org === '0080c2' && sub === 1 && l >= 6) r.vlan = v.readUInt16BE(4);
      else if (org === '0080c2' && sub === 3 && l >= 7) { (r.vlans = r.vlans || []).push({ id: v.readUInt16BE(4), name: printable(v.subarray(7, 7 + v[6])) }); }
      else if (org === '00120f' && sub === 1 && l >= 9) { r.autoneg = (v[4] & 2) ? 'aktiv' : 'aus'; r.mau = v.readUInt16BE(7); r.phy = MAU[r.mau] || ''; }
      else if (org === '00120f' && sub === 2 && l >= 7) r.poe = (v[4] & 2) ? 'PoE-Quelle' : 'PoE';
      else if (org === '0012bb' && sub === 2 && l >= 7) { r.vlanVoice = v.readUInt16BE(5) >> 1 & 0xfff; }
    }
    o += 2 + l;
  }
  return r;
}
const MAU = { 10: '10BASE-T halb', 11: '10BASE-T voll', 15: '100BASE-TX halb', 16: '100BASE-TX voll', 29: '1000BASE-T halb', 30: '1000BASE-T voll', 54: '10GBASE-T', 0: '' };

/* ---------- CDP (Cisco) ---------- */
function parseCdp(p) {
  const r = { art: 'CDP' };
  let o = 4;
  while (o + 4 <= p.length) {
    const t = p.readUInt16BE(o), l = p.readUInt16BE(o + 2);
    if (l < 4 || o + l > p.length) break;
    const v = p.subarray(o + 4, o + l);
    if (t === 1) r.name = printable(v);
    else if (t === 3) r.port = printable(v);
    else if (t === 5) r.beschreibung = printable(v).slice(0, 200);
    else if (t === 6) r.plattform = printable(v);
    else if (t === 10 && v.length >= 2) r.vlan = v.readUInt16BE(0);
    else if (t === 11 && v.length >= 1) r.duplex = v[0] ? 'voll' : 'halb';
    else if (t === 14 && v.length >= 3) r.vlanVoice = v.readUInt16BE(v.length - 2);
    else if ((t === 2 || t === 22) && v.length >= 13 && v[4] === 1 && v[5] === 1 && v[6] === 0xcc && v.readUInt16BE(7) === 4) { r.verwaltung = r.verwaltung || Array.from(v.subarray(9, 13)).join('.'); }
    o += l;
  }
  return r;
}

/* ---------- DHCP-Optionen ---------- */
function dhcpInfo(p) {
  if (p.length < 240 || p.readUInt32BE(236) !== 0x63825363) return null;
  const r = { yiaddr: Array.from(p.subarray(16, 20)).join('.'), chaddr: macOf(p, 28) };
  let o = 240;
  while (o < p.length) {
    const c = p[o]; if (c === 255) break; if (c === 0) { o++; continue; }
    const l = p[o + 1], v = p.subarray(o + 2, o + 2 + l);
    if (c === 53) r.typ = v[0];
    else if (c === 54 && l === 4) r.server = Array.from(v).join('.');
    else if (c === 1 && l === 4) r.maske = Array.from(v).join('.');
    else if (c === 3 && l >= 4) r.gateway = Array.from(v.subarray(0, 4)).join('.');
    else if (c === 6 && l >= 4) { r.dns = []; for (let i = 0; i + 4 <= l; i += 4) r.dns.push(Array.from(v.subarray(i, i + 4)).join('.')); }
    else if (c === 15) r.domain = printable(v);
    else if (c === 12) r.hostname = printable(v);
    o += 2 + l;
  }
  return r;
}

/* ---------- Rahmen auswerten ---------- */
const PORT_HINT = { 137: 'NetBIOS', 138: 'NetBIOS', 5353: 'mDNS', 5355: 'LLMNR', 1900: 'SSDP', 3702: 'WS-Discovery', 47808: 'BACnet', 67: 'DHCP', 68: 'DHCP', 161: 'SNMP', 123: 'NTP', 514: 'Syslog', 6454: 'Art-Net', 3671: 'KNX/IP' };

function analyseFrames(frames, eigeneMacs) {
  const own = new Set((eigeneMacs || []).map(normMac));
  const R = {
    pakete: 0, fremd: 0, dauer: 0, quellen: 0, lldp: [], cdp: [], stp: null, vlans: [], geraete: [], dhcp: [], bacnet: [],
    netze: [], dienste: {}, ipv6: 0, eigeneGesendet: 0
  };
  const devs = new Map();     // mac → { mac, ips:Set, pakete, hinweise:Set }
  const vlans = new Map();
  const seenNb = new Map();
  const dhcpSrv = new Map();
  const bac = new Map();
  let t0 = Infinity, t1 = 0;
  const recent = [];
  const dev = mac => { let d = devs.get(mac); if (!d) devs.set(mac, d = { mac, ips: new Set(), pakete: 0, hinweise: new Set() }); return d; };
  for (const f of frames) {
    const b = f.data; if (!b || b.length < 14) continue;
    /* Doppelt aufgezeichnete Rahmen (mehrere Stellen im Treiberstapel) nur einmal zählen */
    if (recent.some(r => r.data.length === b.length && Math.abs((f.ts || 0) - (r.ts || 0)) < 5 && r.data.equals(b))) continue;
    recent.push(f); if (recent.length > 8) recent.shift();
    R.pakete++;
    if (f.ts) { t0 = Math.min(t0, f.ts); t1 = Math.max(t1, f.ts); }
    const dst = macOf(b, 0), src = macOf(b, 6);
    const mine = own.has(src);
    if (mine) { R.eigeneGesendet++; } else { R.fremd++; }
    let et = b.readUInt16BE(12), o = 14;
    while ((et === 0x8100 || et === 0x88a8) && o + 4 <= b.length) { const vid = b.readUInt16BE(o) & 0xfff; vlans.set(vid, (vlans.get(vid) || 0) + 1); et = b.readUInt16BE(o + 2); o += 4; }
    const d = mine ? null : dev(src);
    if (d) d.pakete++;
    if (dst === '01:80:c2:00:00:0e' && et === 0x88cc) { const l = parseLldp(b.subarray(o)); l.mac = src; R.lldp.push(l); if (d) d.hinweise.add('LLDP'); continue; }
    if (et <= 1500) {
      /* 802.3 mit LLC: STP (42 42 03) oder CDP (SNAP 00:00:0c, 0x2000) */
      if (dst === '01:80:c2:00:00:00' && b[o] === 0x42 && b[o + 1] === 0x42) {
        const p = b.subarray(o + 3);
        if (p.length >= 35 && !R.stp) R.stp = { root: p.readUInt16BE(5).toString() + '/' + macOf(p, 7), bridge: p.readUInt16BE(17).toString() + '/' + macOf(p, 19), portId: p.readUInt16BE(25).toString(16), version: p[2] === 2 ? 'RSTP' : p[2] === 3 ? 'MSTP' : 'STP' };
        if (d) d.hinweise.add('STP');
        continue;
      }
      if (dst === '01:00:0c:cc:cc:cc' && b[o] === 0xaa && b.readUInt16BE(o + 6) === 0x2000) { const c = parseCdp(b.subarray(o + 8)); c.mac = src; R.cdp.push(c); if (d) d.hinweise.add('CDP'); continue; }
      continue;
    }
    if (et === 0x86dd) { R.ipv6++; continue; }
    if (et === 0x0806 && o + 28 <= b.length) {
      const sha = macOf(b, o + 8), spa = Array.from(b.subarray(o + 14, o + 18)).join('.');
      if (!own.has(sha) && spa !== '0.0.0.0') { dev(sha).ips.add(spa); }
      continue;
    }
    if (et === 0x0800 && o + 20 <= b.length) {
      const ihl = (b[o] & 15) * 4, proto = b[o + 9];
      const sip = Array.from(b.subarray(o + 12, o + 16)).join('.');
      if (d && sip !== '0.0.0.0') d.ips.add(sip);
      if (proto === 17 && o + ihl + 8 <= b.length) {
        const u = o + ihl, sp = b.readUInt16BE(u), dp = b.readUInt16BE(u + 2);
        const p = b.subarray(u + 8);
        for (const port of [sp, dp]) if (PORT_HINT[port] && !mine) { R.dienste[PORT_HINT[port]] = (R.dienste[PORT_HINT[port]] || 0) + 1; if (d) d.hinweise.add(PORT_HINT[port]); }
        if (sp === 67 && dp === 68) {
          const di = dhcpInfo(p);
          if (di && (di.typ === 2 || di.typ === 5)) {
            const k = di.server || sip;
            if (!dhcpSrv.has(k)) dhcpSrv.set(k, { server: k, mac: src, angebot: di.yiaddr, maske: di.maske || '', gateway: di.gateway || '', dns: di.dns || [], domain: di.domain || '' });
          }
        }
        if (sp === 47808 && !mine) bac.set(sip, (bac.get(sip) || 0) + 1);
        if ((dp === 137 || dp === 138 || dp === 5355) && !mine) seenNb.set(src, 1);
      }
    }
  }
  R.dauer = isFinite(t0) && t1 > t0 ? Math.round((t1 - t0) / 1000) : 0;
  R.vlans = [...vlans].map(([id, n]) => ({ id, pakete: n })).sort((a, b) => a.id - b.id);
  R.dhcp = [...dhcpSrv.values()];
  R.bacnet = [...bac].map(([ip, n]) => ({ ip, pakete: n }));
  R.windows = seenNb.size;
  R.geraete = [...devs.values()].filter(x => !isMulticastMac(x.mac)).map(x => {
    const v = vendorOf(x.mac);
    return { mac: x.mac, ips: [...x.ips].filter(ip => !/^(0\.|255\.|22[4-9]\.|23\d\.)/.test(ip)), pakete: x.pakete, hinweise: [...x.hinweise], hersteller: v, ga: isGaVendor(v) };
  }).sort((a, b) => b.pakete - a.pakete);
  R.quellen = R.geraete.length;
  R.netze = netzeAus(R.geraete.flatMap(g => g.ips));
  R.lldp = dedupe(R.lldp, x => x.chassis + '|' + x.port);
  R.cdp = dedupe(R.cdp, x => x.name + '|' + x.port);
  return R;
}
const dedupe = (arr, key) => { const m = new Map(); for (const x of arr) m.set(key(x), x); return [...m.values()]; };

/* Welche Netze sprechen hier? (IPs nach /24 gruppiert, ohne APIPA) */
function netzeAus(ips) {
  const m = new Map();
  for (const ip of new Set(ips)) {
    if (!isIp(ip) || isApipa(ip)) continue;
    const n = netOf(ip, 24) + '/24';
    if (!m.has(n)) m.set(n, []); m.get(n).push(ip);
  }
  return [...m].map(([netz, ips]) => ({ netz, geraete: ips.length, ips: ips.sort((a, b) => ipToInt(a) - ipToInt(b)) })).sort((a, b) => b.geraete - a.geraete);
}

/* Freie Adresse vorschlagen: von oben (.250 abwärts) die erste, die nicht belegt ist */
function freieIp(netz, belegt) {
  const used = new Set(belegt || []);
  const base = netz.replace(/\/\d+$/, '').split('.').slice(0, 3).join('.');
  for (const last of [250, 249, 248, 247, 246, 245, 240, 230, 220, 200]) { const ip = base + '.' + last; if (!used.has(ip)) return ip; }
  for (let i = 253; i > 1; i--) { const ip = base + '.' + i; if (!used.has(ip)) return ip; }
  return '';
}

/* ---------- ARP-Tabelle (Windows „arp -a“ deutsch/englisch, Linux „ip neigh“) ---------- */
function parseArp(text) {
  const out = [], seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    let m = /^\s*(\d+\.\d+\.\d+\.\d+)\s+((?:[0-9a-f]{2}[-:]){5}[0-9a-f]{2})\s+(\S+)/i.exec(line);
    let ip, mac, typ;
    if (m) { ip = m[1]; mac = normMac(m[2]); typ = /^(dynami|dynamic)/i.test(m[3]) ? 'dynamisch' : 'statisch'; }
    else if ((m = /^(\d+\.\d+\.\d+\.\d+)\s+dev\s+\S+\s+lladdr\s+((?:[0-9a-f]{2}:){5}[0-9a-f]{2})\s*(\S*)/i.exec(line))) {
      ip = m[1]; mac = normMac(m[2]); typ = /FAILED|INCOMPLETE/.test(m[3]) ? '' : 'dynamisch';
      if (!typ) continue;
    } else continue;
    if (mac === 'ff:ff:ff:ff:ff:ff' || isMulticastMac(mac) || mac === '00:00:00:00:00:00' || seen.has(ip)) continue;
    seen.add(ip); out.push({ ip, mac, typ });
  }
  return out;
}

/* ---------- Ping-Ausgabe (Windows deutsch/englisch, Linux) ---------- */
function parsePing(text) {
  const t = String(text || '');
  const ok = /TTL=|ttl=/.test(t);
  let ms = null, m;
  if ((m = /(?:Zeit|time|temps|tempo)\s*([=<])\s*(\d+(?:[.,]\d+)?)\s*ms/i.exec(t))) ms = m[1] === '<' ? 0.5 : parseFloat(m[2].replace(',', '.'));
  const ttl = (m = /ttl=(\d+)/i.exec(t)) ? +m[1] : null;
  return { ok, ms: ok ? ms : null, ttl };
}
/* TTL → grob, was antwortet (Startwert 64 Linux/Geräte, 128 Windows, 255 Netzwerktechnik) */
function ttlArt(ttl) {
  if (ttl == null) return '';
  if (ttl > 128) return 'Netzwerkgerät/Embedded (TTL 255)';
  if (ttl > 64) return 'Windows (TTL 128)';
  return 'Linux/Embedded (TTL 64)';
}

const { fmtSpeed, linkDeutung, einschaetzung } = require('./netz-deutung.js');

/* ---------- Windows-Adapter (PowerShell-JSON) vereinheitlichen ---------- */
const arr = v => v == null ? [] : Array.isArray(v) ? v : [v];
function maxSpeedAus(werte) {
  let best = 0;
  for (const w of arr(werte)) {
    const m = /(\d+(?:[.,]\d+)?)\s*([GM])\s*(?:bps|bit|b\b|Bit)/i.exec(String(w));
    if (m) best = Math.max(best, parseFloat(m[1].replace(',', '.')) * (m[2].toUpperCase() === 'G' ? 1e9 : 1e6));
  }
  return best;
}
function normWinAdapter(x) {
  /* Aufzählungen kommen als Name ("Dhcp") oder – je nach PowerShell – als Zahl */
  const ipv4 = arr(x.ips).filter(i => i && isIp(i.ip)).map(i => {
    const o = String(i.origin || '');
    return { ip: i.ip, prefix: +i.prefix || 0, herkunft: /dhcp|^3$/i.test(o) ? 'dhcp' : /wellknown|random|^4$/i.test(o) || isApipa(i.ip) ? 'apipa' : 'manuell', doppelt: /duplicate|^2$/i.test(String(i.state || '')) };
  });
  const status = String(x.status || '');
  const sd = x.speedDuplex || {};
  const fest = sd.reg != null && String(sd.reg) !== '0' && !/auto/i.test(sd.text || '') ? String(sd.text || sd.reg) : '';
  const wlan = /802\.11|wireless|wi-?fi|wlan/i.test((x.media || '') + ' ' + (x.desc || ''));
  return {
    id: String(x.name), name: String(x.name), beschreibung: String(x.desc || ''), mac: normMac(x.mac), ifIndex: x.ifIndex,
    typ: wlan ? 'wlan' : /bluetooth/i.test(x.desc || '') ? 'bluetooth' : 'ethernet',
    link: /^up$/i.test(status) || /^(connected|1)$/i.test(String(x.mediaState || '')),
    deaktiviert: /disabled/i.test(status) || /down/i.test(String(x.admin || '')) && !/^up$/i.test(status),
    status, speed: +x.speed || 0, maxSpeed: Math.max(maxSpeedAus(sd.werte), +x.speed || 0), speedFest: fest,
    duplex: x.fullDuplex === true ? 'voll' : x.fullDuplex === false && /^up$/i.test(status) ? 'halb' : null,
    dhcp: /^(enabled|1)$/i.test(String(x.dhcp || '')) || x.dhcp === true, ipv4,
    gateway: arr(x.gw).filter(isIp)[0] || '', dns: arr(x.dns).filter(isIp),
    dhcpServer: isIp(x.dhcpServer) && x.dhcpServer !== '255.255.255.255' ? x.dhcpServer : '', leaseBis: x.leaseEnd || '', domain: String(x.domain || ''),
    profil: x.profil ? { name: String(x.profil.name || ''), kategorie: ({ 0: 'Public', 1: 'Private', 2: 'DomainAuthenticated' })[x.profil.kategorie] || String(x.profil.kategorie || '') } : null,
    fehler: { rx: +((x.stats || {}).rxErr) || 0, tx: +((x.stats || {}).txErr) || 0, rxDrop: +((x.stats || {}).rxDisc) || 0 },
    zaehler: { rxBytes: +((x.stats || {}).rxBytes) || 0, txBytes: +((x.stats || {}).txBytes) || 0, rxPakete: +((x.stats || {}).rxPkts) || 0 },
    dot1x: null
  };
}

/* netsh lan show interfaces → 802.1X-Zustand je Adapter (Text ist sprachabhängig, daher vorsichtig) */
function parseDot1x(text) {
  const t = String(text || '');
  if (!t.trim()) return { dienst: false };
  if (/dot3svc/i.test(t) && /(nicht|not)\s+(gestartet|ausgeführt|running|started)/i.test(t)) return { dienst: false };
  const out = { dienst: true, adapter: {} };
  for (const block of t.split(/\r?\n\s*\r?\n/)) {
    const name = /^\s*(?:Name)\s*:\s*(.+)$/im.exec(block); if (!name) continue;
    const z = /^\s*(?:Status|State|Zustand)\s*:\s*(.+)$/im.exec(block);
    const auth = /^\s*(?:Authentifizierungsstatus|Authentication state|Authentifizierungszustand)\s*:\s*(.+)$/im.exec(block);
    const s = (auth ? auth[1] : z ? z[1] : '').trim();
    out.adapter[name[1].trim()] = { text: s, aktiv: !!auth && !/(deaktiviert|disabled|nicht aktiviert)/i.test(auth[1]), fehlgeschlagen: /(fehl|fail)/i.test(s) };
  }
  return out;
}

module.exports = {
  isIp, ipToInt, intToIp, maskText, prefixOfMask, netOf, sameNet, isApipa, isPrivate, hostsOf, parseRange,
  normMac, vendorOf, isGaVendor, parseCapture, parsePcapng, parseLldp, parseCdp, dhcpInfo, analyseFrames, netzeAus, freieIp,
  parseArp, parsePing, ttlArt, fmtSpeed, linkDeutung, einschaetzung, normWinAdapter, parseDot1x, maxSpeedAus
};
