'use strict';
/* =========================================================================
   Netzwerk-Scanner – reine Auswerter (ohne Systemzugriff, gut testbar)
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
  normMac, vendorOf, isGaVendor, netzeAus,
  parseArp, parsePing, ttlArt, fmtSpeed, linkDeutung, einschaetzung, normWinAdapter, parseDot1x, maxSpeedAus
};
