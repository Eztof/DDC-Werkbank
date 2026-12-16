'use strict';
/* =========================================================================
   Netzwerk-Scanner – Systemzugriff (Windows über PowerShell/ping/arp,
   Linux für Entwicklung und Tests über /sys und ip).

   Alles ohne Adminrechte (der Benutzer hat keine): Adapter, Link,
   Geschwindigkeit, Duplex, Fehlerzähler, DHCP, DNS, Profil, 802.1X, Ping,
   ARP, Portprüfung, BACnet Who-Is. Es wird nichts am Laptop verändert.
   ========================================================================= */
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const net = require('net');
const dns = require('dns');
const http = require('http');
const L = require('./netz-lesen.js');
const B = require('./bacnet.js');

const WIN = process.platform === 'win32';
const within = (ms, p, dflt) => Promise.race([p, new Promise(res => setTimeout(() => res(dflt), ms))]);

/* ---------- Prozesse ---------- */
function run(cmd, args, opts) {
  opts = opts || {};
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: opts.ms || 15000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env: Object.assign({}, process.env, opts.env || {}), encoding: 'buffer' },
      (err, out, errOut) => resolve({ code: err ? (err.code || 1) : 0, out: dec(out), err: dec(errOut), fehlt: err && err.code === 'ENOENT' }));
  });
}
/* Windows-Konsolen geben je nach Einstellung UTF-8 oder OEM (CP850) aus */
function dec(b) {
  if (!b || !b.length) return '';
  const s = Buffer.from(b).toString('utf8');
  if (!s.includes('�')) return s;
  const map = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ';
  return Array.from(b, c => c < 128 ? String.fromCharCode(c) : map[c - 128]).join('');
}
function ps(script, env, ms) {
  const enc = Buffer.from('$ProgressPreference="SilentlyContinue";[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script, 'utf16le').toString('base64');
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { env, ms: ms || 30000 });
}
function jsonAus(text) {
  const i = text.search(/[[{]/); if (i < 0) return null;
  try { return JSON.parse(text.slice(i)); } catch (e) { return null; }
}

/* ---------- Adapter lesen ---------- */
const PS_ADAPTER = `
$ErrorActionPreference='SilentlyContinue'
$r=@()
foreach($a in @(Get-NetAdapter -Physical)){
 $i=$a.ifIndex
 $ipif=Get-NetIPInterface -InterfaceIndex $i -AddressFamily IPv4
 $cfg=Get-CimInstance Win32_NetworkAdapterConfiguration -Filter "InterfaceIndex=$i"
 $p=Get-NetConnectionProfile -InterfaceIndex $i
 $s=Get-NetAdapterStatistics -Name $a.Name
 $sd=Get-NetAdapterAdvancedProperty -Name $a.Name -RegistryKeyword '*SpeedDuplex'
 $r+=[pscustomobject]@{
  name=$a.Name; desc=$a.InterfaceDescription; mac=$a.MacAddress; ifIndex=$i
  status="$($a.Status)"; mediaState="$($a.MediaConnectionState)"; admin="$($a.AdminStatus)"; media="$($a.PhysicalMediaType)"
  speed=[double]$a.ReceiveLinkSpeed; fullDuplex=$a.FullDuplex; dhcp="$($ipif.Dhcp)"
  ips=@(Get-NetIPAddress -InterfaceIndex $i -AddressFamily IPv4 | ForEach-Object { [pscustomobject]@{ip=$_.IPAddress;prefix=$_.PrefixLength;origin="$($_.PrefixOrigin)";state="$($_.AddressState)"} })
  gw=@(Get-NetRoute -InterfaceIndex $i -DestinationPrefix '0.0.0.0/0' | ForEach-Object { $_.NextHop })
  dns=@((Get-DnsClientServerAddress -InterfaceIndex $i -AddressFamily IPv4).ServerAddresses)
  dhcpServer=$cfg.DHCPServer; leaseEnd="$($cfg.DHCPLeaseExpires)"; domain=$cfg.DNSDomain
  profil=$(if($p){[pscustomobject]@{name=$p.Name;kategorie="$($p.NetworkCategory)"}}else{$null})
  stats=[pscustomobject]@{rxErr=$s.ReceivedPacketErrors;txErr=$s.OutboundPacketErrors;rxDisc=$s.ReceivedDiscardedPackets;rxBytes=$s.ReceivedBytes;txBytes=$s.SentBytes;rxPkts=$s.ReceivedUnicastPackets}
  speedDuplex=$(if($sd){[pscustomobject]@{reg="$($sd.RegistryValue)";text=$sd.DisplayValue;werte=@($sd.ValidDisplayValues)}}else{$null})
 }
}
$dx=(netsh lan show interfaces 2>&1 | Out-String)
$svc=Get-Service dot3svc
[pscustomobject]@{adapter=@($r);dot1x=$dx;dot3svc="$($svc.Status)"} | ConvertTo-Json -Depth 6 -Compress
`;

async function adapterWin() {
  const r = await ps(PS_ADAPTER, null, 40000);
  const j = jsonAus(r.out);
  if (!j) return { ok: false, err: 'Windows hat die Netzwerkkarten nicht geliefert. ' + (r.fehlt ? 'PowerShell fehlt.' : (r.err || r.out).slice(0, 300)) };
  const dx = /running/i.test(j.dot3svc || '') ? L.parseDot1x(j.dot1x) : { dienst: false };
  const adapter = (Array.isArray(j.adapter) ? j.adapter : [j.adapter]).filter(Boolean).map(x => {
    const a = L.normWinAdapter(x);
    const d = dx.adapter && dx.adapter[a.name];
    a.dot1x = d ? Object.assign({ dienst: true }, d) : { dienst: !!dx.dienst, aktiv: false, text: dx.dienst ? '' : 'Dienst „Automatische Konfiguration (verkabelt)“ läuft nicht – der Laptop macht kein 802.1X.' };
    return a;
  });
  return { ok: true, system: 'windows', adapter };
}

/* Linux (Entwicklung/Tests): /sys/class/net, ip route */
async function adapterLinux() {
  const ifs = os.networkInterfaces();
  let names = [];
  try { names = fs.readdirSync('/sys/class/net').filter(n => n !== 'lo'); } catch (e) { names = Object.keys(ifs).filter(n => n !== 'lo'); }
  const rd = (n, f) => { try { return fs.readFileSync('/sys/class/net/' + n + '/' + f, 'utf8').trim(); } catch (e) { return ''; } };
  let routes = '';
  try { routes = fs.readFileSync('/proc/net/route', 'utf8'); } catch (e) {}
  const gwOf = n => { for (const l of routes.split('\n')) { const c = l.trim().split(/\s+/); if (c[0] === n && c[1] === '00000000') { const h = c[2]; return [3, 2, 1, 0].map(i => parseInt(h.substr(i * 2, 2), 16)).join('.'); } } return ''; };
  const adapter = names.map(n => {
    const carrier = rd(n, 'carrier') === '1', sp = parseInt(rd(n, 'speed'), 10);
    const ipv4 = (ifs[n] || []).filter(x => x.family === 'IPv4' || x.family === 4).map(x => ({ ip: x.address, prefix: L.prefixOfMask(x.netmask), herkunft: L.isApipa(x.address) ? 'apipa' : 'manuell', doppelt: false }));
    const drv = /DRIVER=(\S+)/.exec(rd(n, 'device/uevent'));
    return {
      id: n, name: n, beschreibung: drv ? drv[1] : n, mac: L.normMac(rd(n, 'address')), ifIndex: +rd(n, 'ifindex') || 0,
      typ: fs.existsSync('/sys/class/net/' + n + '/wireless') ? 'wlan' : 'ethernet', link: carrier, deaktiviert: false,
      status: rd(n, 'operstate'), speed: sp > 0 ? sp * 1e6 : 0, maxSpeed: sp > 0 ? sp * 1e6 : 0, speedFest: '', duplex: rd(n, 'duplex') === 'full' ? 'voll' : rd(n, 'duplex') === 'half' ? 'halb' : null,
      dhcp: false, ipv4, gateway: gwOf(n), dns: [], dhcpServer: '', leaseBis: '', domain: '', profil: null,
      fehler: { rx: +rd(n, 'statistics/rx_errors') || 0, tx: +rd(n, 'statistics/tx_errors') || 0, rxDrop: +rd(n, 'statistics/rx_dropped') || 0 },
      zaehler: { rxBytes: +rd(n, 'statistics/rx_bytes') || 0, txBytes: +rd(n, 'statistics/tx_bytes') || 0, rxPakete: +rd(n, 'statistics/rx_packets') || 0 },
      dot1x: { dienst: false, aktiv: false, text: '' }
    };
  });
  return { ok: true, system: 'linux', adapter };
}

/* Schneller Link-Zustand eines Adapters (für „Beobachten“) */
const PS_LINK = `
$ErrorActionPreference='SilentlyContinue'
$a=Get-NetAdapter -Name $env:WB_NAME; $s=Get-NetAdapterStatistics -Name $env:WB_NAME
[pscustomobject]@{status="$($a.Status)";mediaState="$($a.MediaConnectionState)";speed=[double]$a.ReceiveLinkSpeed;fullDuplex=$a.FullDuplex;
 stats=[pscustomobject]@{rxErr=$s.ReceivedPacketErrors;txErr=$s.OutboundPacketErrors;rxDisc=$s.ReceivedDiscardedPackets;rxBytes=$s.ReceivedBytes;txBytes=$s.SentBytes;rxPkts=$s.ReceivedUnicastPackets}} | ConvertTo-Json -Compress
`;
async function linkZustand(name) {
  if (!WIN) {
    const all = await adapterLinux(); const a = all.adapter.find(x => x.name === name);
    return a ? { ok: true, link: a.link, speed: a.speed, duplex: a.duplex, fehler: a.fehler, zaehler: a.zaehler } : { ok: false, err: 'Adapter nicht gefunden' };
  }
  const r = await ps(PS_LINK, { WB_NAME: name }, 15000);
  const j = jsonAus(r.out); if (!j || !j.status) return { ok: false, err: 'Adapter nicht gefunden' };
  const a = L.normWinAdapter(Object.assign({ name }, j));
  return { ok: true, link: a.link, speed: a.speed, duplex: a.duplex, fehler: a.fehler, zaehler: a.zaehler };
}

/* ---------- Ping, ARP ---------- */
const HOSTRE = /^[a-z0-9]([a-z0-9.-]{0,250})$/i;
function pingEins(ip, quelle, wartenMs) {
  const w = wartenMs || 600;
  const args = WIN ? ['-n', '1', '-w', String(w)].concat(quelle ? ['-S', quelle] : []).concat([ip])
    : ['-c', '1', '-W', String(Math.max(1, Math.ceil(w / 1000)))].concat(quelle ? ['-I', quelle] : []).concat([ip]);
  return run('ping', args, { ms: w + 4000 }).then(r => Object.assign({ ip }, L.parsePing(r.out), r.fehlt ? { fehlt: true } : {}));
}
async function pingSerie(ziel, anzahl, quelle) {
  const n = Math.min(Math.max(parseInt(anzahl, 10) || 4, 1), 50);
  const args = WIN ? ['-n', String(n), '-w', '1000'].concat(quelle ? ['-S', quelle] : []).concat([ziel])
    : ['-c', String(n), '-W', '1', '-i', '0.5'].concat(quelle ? ['-I', quelle] : []).concat([ziel]);
  const r = await run('ping', args, { ms: n * 1500 + 5000 });
  if (r.fehlt) return { ok: false, err: 'ping ist auf diesem Rechner nicht verfügbar.' };
  const zeilen = r.out.split(/\r?\n/).filter(l => l.trim());
  const antworten = zeilen.map(l => L.parsePing(l)).filter(p => p.ok);
  const ms = antworten.map(p => p.ms).filter(x => x != null);
  const ttl = antworten.length ? antworten[0].ttl : null;
  return {
    ok: true, ziel, gesendet: n, empfangen: antworten.length, verlust: Math.round((1 - antworten.length / n) * 100),
    min: ms.length ? Math.min(...ms) : null, max: ms.length ? Math.max(...ms) : null, mittel: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length * 10) / 10 : null,
    ttl, art: L.ttlArt(ttl), text: zeilen.slice(0, 80).join('\n')
  };
}
async function traceroute(ziel) {
  const r = WIN ? await run('tracert', ['-d', '-h', '15', '-w', '700', ziel], { ms: 90000 })
    : await run('traceroute', ['-n', '-m', '15', '-w', '1', ziel], { ms: 90000 });
  if (r.fehlt) return { ok: false, err: 'traceroute/tracert ist nicht verfügbar.' };
  return { ok: true, text: (r.out || r.err).trim() };
}
async function arpTabelle(quelle) {
  const r = WIN ? await run('arp', ['-a'].concat(quelle ? ['-N', quelle] : []), { ms: 10000 }) : await run('ip', ['neigh', 'show'], { ms: 10000 });
  return L.parseArp(r.out);
}

/* ---------- Ports, HTTP-Titel, Namen ---------- */
const PORTS = [
  [80, 'HTTP (Weboberfläche)'], [443, 'HTTPS'], [8080, 'HTTP alternativ'], [22, 'SSH'], [23, 'Telnet'], [21, 'FTP'],
  [18090, 'K&P Service-Tool (CTOS)'], [502, 'Modbus TCP'], [102, 'Siemens S7'], [4911, 'Niagara Fox (TLS)'], [1911, 'Niagara Fox'],
  [3671, 'KNX/IP (TCP)'], [445, 'Windows-Freigabe (SMB)'], [3389, 'Remotedesktop'], [5900, 'VNC'], [1883, 'MQTT'], [161, 'SNMP (nur TCP-Versuch)']
];
function tcpOffen(ip, port, quelle, ms) {
  return new Promise(resolve => {
    const s = net.connect({ host: ip, port, localAddress: quelle || undefined });
    const done = v => { s.destroy(); resolve(v); };
    s.setTimeout(ms || 900, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
function httpTitel(ip, port, quelle) {
  return new Promise(resolve => {
    const req = http.get({ host: ip, port: port || 80, path: '/', timeout: 2000, localAddress: quelle || undefined, headers: { 'User-Agent': 'DDC-Werkbank' } }, res => {
      let b = ''; res.setEncoding('latin1');
      res.on('data', c => { if (b.length < 20000) b += c; });
      res.on('end', () => { const m = /<title[^>]*>([^<]{1,120})/i.exec(b); resolve({ status: res.statusCode, server: String(res.headers.server || ''), titel: m ? m[1].trim() : '' }); });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}
async function portsPruefen(ip, quelle) {
  if (!L.isIp(ip)) return { ok: false, err: 'Ungültige IP' };
  const offen = [];
  for (let i = 0; i < PORTS.length; i += 6) {
    const teil = PORTS.slice(i, i + 6);
    const r = await Promise.all(teil.map(([p]) => tcpOffen(ip, p, quelle, 900)));
    teil.forEach(([p, n], k) => { if (r[k]) offen.push({ port: p, name: n }); });
  }
  let web = null;
  if (offen.some(o => o.port === 80)) web = await httpTitel(ip, 80, quelle);
  else if (offen.some(o => o.port === 8080)) web = await httpTitel(ip, 8080, quelle);
  return { ok: true, ip, offen, web };
}
const nameVon = ip => within(1200, dns.promises.reverse(ip).then(n => n[0] || '', () => ''), '');

/* ---------- Suchlauf im Netz ---------- */
async function scan(body, demo) {
  const quelle = L.isIp(body.quelle) && !L.isApipa(body.quelle) ? body.quelle : '';
  let ziele = body.bereich ? L.parseRange(body.bereich, 1024) : null;
  if (!ziele && quelle && body.prefix) ziele = L.hostsOf(quelle, +body.prefix, 1024).hosts;
  if (body.nurBacnet) ziele = [];
  else if (!ziele || !ziele.length) return { ok: false, err: 'Bereich nicht verstanden. Beispiele: 192.168.24.0/24 oder 192.168.24.1-254' };
  if (demo) return demo.scan(ziele, quelle);
  const t0 = Date.now();
  const treffer = new Map();
  let i = 0, fehlt = false;
  const PAR = 24;
  await Promise.all(Array.from({ length: PAR }, async () => {
    while (i < ziele.length) {
      const ip = ziele[i++];
      if (ip === quelle) continue;
      const p = await pingEins(ip, quelle, 500);
      if (p.fehlt) fehlt = true;
      if (p.ok) treffer.set(ip, { ip, ping: true, ms: p.ms, ttl: p.ttl });
    }
  }));
  if (fehlt) return { ok: false, err: 'ping ist auf diesem Rechner nicht verfügbar.' };
  /* ARP: auch Geräte, die Ping blockieren, stehen danach in der Tabelle */
  const inZiel = new Set(ziele);
  for (const a of await arpTabelle(quelle)) {
    if (!inZiel.has(a.ip)) continue;
    const t = treffer.get(a.ip) || { ip: a.ip, ping: false };
    t.mac = a.mac; treffer.set(a.ip, t);
  }
  /* BACnet: Who-Is an die Broadcastadresse des eigenen Netzes und an alle (255.255.255.255) –
     so melden sich Zentralen auch, wenn der Laptop (noch) keine passende IP hat */
  let bacnet = [];
  if (body.bacnet !== false) {
    const ziel = ['255.255.255.255'];
    if (quelle) { const pre = +body.prefix || 24; ziel.unshift(L.intToIp((L.ipToInt(quelle) | (~(pre <= 0 ? 0 : (0xFFFFFFFF << (32 - pre))) >>> 0)) >>> 0)); }
    try { const d = await B.discover(ziel, 3000); bacnet = d.geraete || []; } catch (e) { bacnet = []; }
    for (const g of bacnet) { const t = treffer.get(g.ip) || { ip: g.ip, ping: false }; t.bacnet = { inst: g.inst, name: g.name, model: g.model, vendor: g.vendor }; treffer.set(g.ip, t); }
  }
  const liste = [...treffer.values()].sort((a, b) => L.ipToInt(a.ip) - L.ipToInt(b.ip));
  await Promise.all(liste.map(async t => {
    t.hersteller = t.mac ? L.vendorOf(t.mac) : ''; t.ga = L.isGaVendor(t.hersteller) || !!t.bacnet;
    t.art = L.ttlArt(t.ttl); t.name = await nameVon(t.ip);
  }));
  return { ok: true, ziele: ziele.length, dauer: Math.round((Date.now() - t0) / 100) / 10, geraete: liste, netze: L.netzeAus(liste.map(g => g.ip)) };
}

/* ---------- Internet / Erreichbarkeit ---------- */
async function internet() {
  const d = await within(2500, dns.promises.lookup('www.msftconnecttest.com').then(x => x.address, () => ''), '');
  const t = d ? await tcpOffen(d, 80, '', 2500) : false;
  return { ok: true, dns: !!d, internet: t };
}

module.exports = {
  WIN, adapter: () => WIN ? adapterWin() : adapterLinux(), linkZustand, pingSerie, pingEins, traceroute, arpTabelle, portsPruefen, scan, internet, PORTS
};
