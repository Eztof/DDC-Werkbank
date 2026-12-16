'use strict';
/* =========================================================================
   Netzwerk-Scanner – Vorführmodus (erfundenes GA-Netz, auch für die Tests).
   Nichts davon berührt das echte Netz.
   ========================================================================= */
const L = require('./netz-lesen.js');

/* ---------- Vorführnetz ---------- */
const LAN_MAC = '8c:16:45:aa:bb:01';
const NETZ = [
  { ip: '192.168.24.1', mac: '00:30:de:11:22:01', ttl: 64, name: '' },
  { ip: '192.168.24.10', mac: '00:0b:64:00:10:10', ttl: 64, name: 'ddc4000-hzg', bacnet: { inst: 2410, name: 'DDC4000 Heizung', model: 'DDC4200' }, ports: [80, 443, 18090] },
  { ip: '192.168.24.11', mac: '00:0b:64:00:10:11', ttl: 64, name: '', bacnet: { inst: 2411, name: 'DDC4000 RLT 1', model: 'DDC4200' }, ports: [80, 18090] },
  { ip: '192.168.24.20', mac: '00:01:05:aa:00:20', ttl: 64, name: '', ports: [80, 502] },
  { ip: '192.168.24.50', mac: '3c:52:82:10:20:50', ttl: 128, name: 'gltpc', ports: [3389, 445] },
  { ip: '192.168.24.60', mac: '00:0b:64:00:10:60', ttl: null, name: '', ping: false }
];

function demo() {
  const ip = { aktuell: [{ ip: '192.168.24.199', prefix: 24, herkunft: 'dhcp', doppelt: false }], dhcp: true, gateway: '192.168.24.1' };
  const adapter = () => ({ ok: true, system: 'demo', adapter: [
    { id: 'Ethernet', name: 'Ethernet', beschreibung: 'Intel(R) Ethernet Connection I219-LM (Vorführung)', mac: LAN_MAC, typ: 'ethernet', link: true, deaktiviert: false, status: 'Up',
      speed: 1e8, maxSpeed: 1e9, speedFest: '', duplex: 'voll', dhcp: ip.dhcp, ipv4: ip.aktuell, gateway: ip.gateway, dns: ['192.168.24.1'], dhcpServer: '192.168.24.1', leaseBis: '17.12.2026 10:00:00', domain: '',
      profil: { name: 'Nicht identifiziertes Netzwerk', kategorie: 'Public' }, fehler: { rx: 0, tx: 0, rxDrop: 0 }, zaehler: { rxBytes: 1234567, txBytes: 76543, rxPakete: 4567 },
      dot1x: { dienst: false, aktiv: false, text: 'Dienst läuft nicht' } }
  ] });
  let linkN = 0;
  return {
    adapter,
    link() { linkN++; return { ok: true, link: true, speed: linkN % 7 === 3 ? 1e7 : 1e8, duplex: 'voll', fehler: { rx: linkN > 4 ? 3 : 0, tx: 0, rxDrop: 0 }, zaehler: {} }; },
    scan(ziele) {
      const set = new Set(ziele);
      const geraete = NETZ.filter(g => set.has(g.ip) || (!ziele.length && g.bacnet)).map(g => {
        const her = L.vendorOf(g.mac);
        return { ip: g.ip, ping: g.ping !== false, ms: g.ping === false ? null : 1, ttl: g.ttl, mac: g.mac, hersteller: her, ga: L.isGaVendor(her) || !!g.bacnet, art: L.ttlArt(g.ttl), name: g.name, bacnet: g.bacnet ? Object.assign({ vendor: 147 }, g.bacnet) : undefined };
      });
      return { ok: true, ziele: ziele.length, dauer: 1.2, geraete, netze: L.netzeAus(geraete.map(g => g.ip)) };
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
    }
  };
}

module.exports = { demo, LAN_MAC };
