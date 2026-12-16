'use strict';
/* =========================================================================
   Netzwerk-Scanner – Vorführmodus (künstliches GA-Netz) und Bausteine für
   künstliche Ethernet-Rahmen / pcapng-Dateien (auch für die Tests).
   Nichts davon berührt das echte Netz.
   ========================================================================= */
const L = require('./netz-lesen.js');

const mac = s => Buffer.from(s.replace(/:/g, ''), 'hex');
const ip4 = s => Buffer.from(s.split('.').map(Number));
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const eth = (dst, src, type, payload) => Buffer.concat([mac(dst), mac(src), u16(type), payload]);

function lldp(o) {
  const tlv = (t, v) => Buffer.concat([u16((t << 9) | v.length), v]);
  const parts = [
    tlv(1, Buffer.concat([Buffer.from([4]), mac(o.chassis)])),
    tlv(2, Buffer.concat([Buffer.from([5]), Buffer.from(o.port)])),
    tlv(3, u16(120)),
    tlv(4, Buffer.from(o.portBeschreibung || '')),
    tlv(5, Buffer.from(o.name)),
    tlv(6, Buffer.from(o.beschreibung || '')),
    tlv(7, Buffer.from([0, 0x14, 0, 0x04])),
    tlv(8, Buffer.concat([Buffer.from([5, 1]), ip4(o.verwaltung), Buffer.from([2, 0, 0, 0, 1, 0])])),
    tlv(127, Buffer.concat([Buffer.from([0x00, 0x80, 0xc2, 1]), u16(o.vlan)])),
    tlv(127, Buffer.concat([Buffer.from([0x00, 0x12, 0x0f, 1, 3]), u16(0x6c00), u16(16)])),
    tlv(0, Buffer.alloc(0))
  ];
  return eth('01:80:c2:00:00:0e', o.mac, 0x88cc, Buffer.concat(parts));
}
function cdp(o) {
  const tlv = (t, v) => Buffer.concat([u16(t), u16(v.length + 4), v]);
  const body = Buffer.concat([Buffer.from([2, 180, 0, 0]), tlv(1, Buffer.from(o.name)), tlv(3, Buffer.from(o.port)), tlv(6, Buffer.from(o.plattform)), tlv(10, u16(o.vlan)), tlv(11, Buffer.from([1]))]);
  const llc = Buffer.concat([Buffer.from([0xaa, 0xaa, 0x03, 0x00, 0x00, 0x0c]), u16(0x2000), body]);
  return Buffer.concat([mac('01:00:0c:cc:cc:cc'), mac(o.mac), u16(llc.length), llc]);
}
function arp(srcMac, srcIp, dstIp) {
  return eth('ff:ff:ff:ff:ff:ff', srcMac, 0x0806, Buffer.concat([u16(1), u16(0x0800), Buffer.from([6, 4]), u16(1), mac(srcMac), ip4(srcIp), Buffer.alloc(6), ip4(dstIp)]));
}
function udp(srcMac, dstMac, sip, dip, sp, dp, payload) {
  const ul = Buffer.concat([u16(sp), u16(dp), u16(8 + payload.length), u16(0), payload]);
  const iph = Buffer.concat([Buffer.from([0x45, 0]), u16(20 + ul.length), Buffer.from([0, 0, 0, 0, 64, 17, 0, 0]), ip4(sip), ip4(dip)]);
  return eth(dstMac, srcMac, 0x0800, Buffer.concat([iph, ul]));
}
function dhcpOffer(srvMac, srvIp, angebot, client) {
  const p = Buffer.alloc(240);
  p[0] = 2; p[1] = 1; p[2] = 6; ip4(angebot).copy(p, 16); mac(client).copy(p, 28); p.writeUInt32BE(0x63825363, 236);
  const opt = Buffer.concat([Buffer.from([53, 1, 2, 54, 4]), ip4(srvIp), Buffer.from([1, 4]), ip4('255.255.255.0'), Buffer.from([3, 4]), ip4(srvIp), Buffer.from([255])]);
  return udp(srvMac, 'ff:ff:ff:ff:ff:ff', srvIp, '255.255.255.255', 67, 68, Buffer.concat([p, opt]));
}
function stp(bridgeMac) {
  const bpdu = Buffer.concat([Buffer.from([0x42, 0x42, 0x03, 0, 0, 2, 2, 0x3c, 0x80, 0]), mac(bridgeMac), Buffer.alloc(4), Buffer.from([0x80, 0]), mac(bridgeMac), Buffer.from([0x80, 0x0c, 0, 0, 0x14, 0, 2, 0, 0x0f, 0, 0])]);
  return Buffer.concat([mac('01:80:c2:00:00:00'), mac(bridgeMac), u16(bpdu.length), bpdu]);
}

/* pcapng aus Rahmen bauen (Little Endian): [{ data, ifId, ts }] und Schnittstellen [{ name }] */
function pcapng(frames, ifs) {
  const blk = (type, body) => { const pad = (4 - (body.length % 4)) % 4; const len = 12 + body.length + pad; const b = Buffer.alloc(len); b.writeUInt32LE(type, 0); b.writeUInt32LE(len, 4); body.copy(b, 8); b.writeUInt32LE(len, len - 4); return b; };
  const shb = Buffer.alloc(16); shb.writeUInt32LE(0x1A2B3C4D, 0); shb.writeUInt16LE(1, 4); shb.writeInt32LE(-1, 8); shb.writeInt32LE(-1, 12);
  const out = [blk(0x0A0D0D0A, shb)];
  for (const i of ifs || [{}]) { const b = Buffer.alloc(8); b.writeUInt16LE(1, 0); b.writeUInt32LE(65535, 4); out.push(blk(1, b)); }
  for (const f of frames) {
    const h = Buffer.alloc(20); const ts = BigInt(Math.round((f.ts || 0) * 1000));
    h.writeUInt32LE(f.ifId || 0, 0); h.writeUInt32LE(Number(ts >> 32n), 4); h.writeUInt32LE(Number(ts & 0xffffffffn), 8);
    h.writeUInt32LE(f.data.length, 12); h.writeUInt32LE(f.data.length, 16);
    out.push(blk(6, Buffer.concat([h, f.data])));
  }
  return Buffer.concat(out);
}

/* ---------- Vorführnetz ---------- */
const LAN_MAC = '8c:16:45:aa:bb:01', WLAN_MAC = '8c:16:45:aa:bb:02';
const NETZ = [
  { ip: '192.168.24.1', mac: '00:30:de:11:22:01', ttl: 64, name: '' },
  { ip: '192.168.24.10', mac: '00:0b:64:00:10:10', ttl: 64, name: 'ddc4000-hzg', bacnet: { inst: 2410, name: 'DDC4000 Heizung', model: 'DDC4200' }, ports: [80, 443, 18090] },
  { ip: '192.168.24.11', mac: '00:0b:64:00:10:11', ttl: 64, name: '', bacnet: { inst: 2411, name: 'DDC4000 RLT 1', model: 'DDC4200' }, ports: [80, 18090] },
  { ip: '192.168.24.20', mac: '00:01:05:aa:00:20', ttl: 64, name: '', ports: [80, 502] },
  { ip: '192.168.24.50', mac: '3c:52:82:10:20:50', ttl: 128, name: 'gltpc', ports: [3389, 445] },
  { ip: '192.168.24.60', mac: '00:0b:64:00:10:60', ttl: null, name: '', ping: false }
];

function demo() {
  const ip = { aktuell: [{ ip: '192.168.24.199', prefix: 24, herkunft: 'manuell', doppelt: false }], dhcp: false, gateway: '' };
  const adapter = () => ({ ok: true, system: 'demo', adapter: [
    { id: 'Ethernet', name: 'Ethernet', beschreibung: 'Intel(R) Ethernet Connection I219-LM (Vorführung)', mac: LAN_MAC, typ: 'ethernet', link: true, deaktiviert: false, status: 'Up',
      speed: 1e8, maxSpeed: 1e9, speedFest: '', duplex: 'voll', dhcp: ip.dhcp, ipv4: ip.aktuell, gateway: ip.gateway, dns: [], dhcpServer: '', leaseBis: '', domain: '',
      profil: { name: 'Nicht identifiziertes Netzwerk', kategorie: 'Public' }, fehler: { rx: 0, tx: 0, rxDrop: 0 }, zaehler: { rxBytes: 1234567, txBytes: 76543, rxPakete: 4567 },
      dot1x: { dienst: false, aktiv: false, text: 'Dienst läuft nicht' } },
    { id: 'WLAN', name: 'WLAN', beschreibung: 'Intel(R) Wi-Fi 6 AX201 (Vorführung)', mac: WLAN_MAC, typ: 'wlan', link: true, deaktiviert: false, status: 'Up',
      speed: 2.4e8, maxSpeed: 2.4e8, speedFest: '', duplex: null, dhcp: true, ipv4: [{ ip: '10.20.30.44', prefix: 24, herkunft: 'dhcp' }], gateway: '10.20.30.1', dns: ['10.20.30.1'], dhcpServer: '10.20.30.1', leaseBis: '', domain: 'firma.local',
      profil: { name: 'firma.local', kategorie: 'DomainAuthenticated' }, fehler: { rx: 0, tx: 0, rxDrop: 0 }, zaehler: {}, dot1x: { dienst: false, aktiv: false } }
  ] });
  let linkN = 0;
  return {
    adapter,
    link() { linkN++; return { ok: true, link: true, speed: linkN % 7 === 3 ? 1e7 : 1e8, duplex: 'voll', fehler: { rx: linkN > 4 ? 3 : 0, tx: 0, rxDrop: 0 }, zaehler: {} }; },
    scan(ziele) {
      const set = new Set(ziele);
      const geraete = NETZ.filter(g => set.has(g.ip)).map(g => {
        const her = L.vendorOf(g.mac);
        return { ip: g.ip, ping: g.ping !== false, ms: g.ping === false ? null : 1, ttl: g.ttl, mac: g.mac, hersteller: her, ga: L.isGaVendor(her) || !!g.bacnet, art: L.ttlArt(g.ttl), name: g.name, bacnet: g.bacnet ? Object.assign({ vendor: 147 }, g.bacnet) : undefined };
      });
      return { ok: true, ziele: ziele.length, dauer: 1.2, geraete };
    },
    ports(ipx) {
      const g = NETZ.find(x => x.ip === ipx);
      const { PORTS } = require('./netz.js');
      const offen = (g && g.ports || []).map(p => ({ port: p, name: (PORTS.find(x => x[0] === p) || [p, ''])[1] }));
      return { ok: true, ip: ipx, offen, web: offen.some(o => o.port === 80) ? { status: 200, server: 'GoAhead-Webs', titel: g.bacnet ? 'DDC4000 – ' + g.bacnet.name : 'Web' } : null };
    },
    ping(ziel, n) {
      const g = NETZ.find(x => x.ip === ziel || x.name === ziel);
      const ok = g && g.ping !== false;
      n = Math.min(Math.max(parseInt(n, 10) || 4, 1), 50);
      return { ok: true, ziel, gesendet: n, empfangen: ok ? n : 0, verlust: ok ? 0 : 100, min: ok ? 0.5 : null, max: ok ? 2 : null, mittel: ok ? 1 : null, ttl: ok ? g.ttl : null, art: ok ? L.ttlArt(g.ttl) : '', text: ok ? 'Antwort von ' + g.ip + ': Bytes=32 Zeit<1ms TTL=' + g.ttl : 'Zeitüberschreitung der Anforderung.' };
    },
    ipSetzen(b) {
      if (b.modus === 'dhcp') { ip.dhcp = true; ip.aktuell = [{ ip: '169.254.12.34', prefix: 16, herkunft: 'apipa' }]; ip.gateway = ''; }
      else if (b.modus === 'fest') { ip.dhcp = false; ip.aktuell = [{ ip: b.ip, prefix: b.prefix, herkunft: 'manuell' }]; ip.gateway = b.gateway || ''; }
      else if (b.modus === 'zusatz') ip.aktuell = ip.aktuell.concat([{ ip: b.ip, prefix: b.prefix, herkunft: 'manuell' }]);
      else if (b.modus === 'zusatz-weg') ip.aktuell = ip.aktuell.filter(x => x.ip !== b.ip);
      return { ok: true, text: 'Ok. (Vorführung – nichts geändert)' };
    },
    mitschnitt() {
      const sw = '00:1e:bd:12:34:56', t = i => 1000 + i * 1500;
      const fr = [
        lldp({ mac: sw, chassis: sw, port: 'Gi1/0/12', portBeschreibung: 'GA-Raum 0.12 Dose 4', name: 'SW-GA-UG-01', beschreibung: 'Cisco IOS Software, C2960X', verwaltung: '192.168.24.2', vlan: 24 }),
        cdp({ mac: sw, name: 'SW-GA-UG-01.firma.local', port: 'GigabitEthernet1/0/12', plattform: 'cisco WS-C2960X-24PS-L', vlan: 24 }),
        stp(sw)
      ];
      for (const g of NETZ) fr.push(arp(g.mac, g.ip, '192.168.24.1'));
      fr.push(udp('00:0b:64:00:10:10', 'ff:ff:ff:ff:ff:ff', '192.168.24.10', '192.168.24.255', 47808, 47808, Buffer.from([0x81, 0x0b, 0, 12, 1, 0, 0x10, 0, 0xc4, 2, 0, 9, 0x6a])));
      fr.push(arp(LAN_MAC, '192.168.24.199', '192.168.24.1'));
      const frames = fr.map((d, i) => ({ data: d, ifId: 0, ts: t(i) }));
      frames.push({ data: arp(WLAN_MAC, '10.20.30.44', '10.20.30.1'), ifId: 1, ts: 2000 });
      return frames;
    }
  };
}

module.exports = { demo, lldp, cdp, arp, udp, dhcpOffer, stp, pcapng, LAN_MAC, WLAN_MAC };
