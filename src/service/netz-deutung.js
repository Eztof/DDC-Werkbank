'use strict';
/* =========================================================================
   Netzwerk-Scanner – Deutung für Menschen (ohne Abhängigkeiten, wird auch in
   die Oberfläche eingebaut): was Link/Geschwindigkeit/Duplex/Fehlerzähler
   über Dose und Kabel sagen, und ob man hier gefahrlos scannen kann.
   ========================================================================= */

/* ---------- Kabel-/Link-Deutung ---------- */
const fmtSpeed = bps => !bps ? '—' : bps >= 1e9 ? (bps / 1e9).toLocaleString('de-DE') + ' Gbit/s' : Math.round(bps / 1e6) + ' Mbit/s';
function linkDeutung(a, verlauf) {
  const out = [];
  const add = (sev, titel, text) => out.push({ sev, titel, text });
  if (!a) return out;
  if (a.deaktiviert) { add('err', 'Netzwerkkarte deaktiviert', 'Der Adapter ist in Windows abgeschaltet. Erst aktivieren (Systemsteuerung → Netzwerkverbindungen).'); return out; }
  if (!a.link) {
    add('err', 'Kein Link – die Dose ist „blind“',
      'Die Karte sieht keine Gegenstelle. Mögliche Ursachen: Dose nicht auf einen Switch gepatcht, Switch/Port aus, Kabel ab oder Adern 1/2 bzw. 3/6 (Paare orange und grün) unterbrochen oder vertauscht. ' +
      'Gegenprobe: Patchkabel direkt an einen bekannten Switch-Port – kommt dann Link, liegt es an Dose/Verkabelung.');
    return out;
  }
  const s = a.speed || 0, max = a.maxSpeed || 0;
  if (s && s < 1e9 && max >= 1e9 && !a.speedFest) {
    add('warn', 'Nur ' + fmtSpeed(s) + ' statt ' + fmtSpeed(max),
      s <= 1e7 ? 'Nur 10 Mbit/s: sehr altes Gerät gegenüber oder stark gestörte Leitung (Adern, Stecker, Länge).'
        : 'Die Karte kann ' + fmtSpeed(max) + ', ausgehandelt wurden ' + fmtSpeed(s) + '. Entweder kann die Gegenstelle nicht mehr (viele DDC-Zentralen und Kleinswitches haben nur 100 Mbit/s – dann ist alles in Ordnung) ' +
          'oder die Paare 4/5 und 7/8 (blau, braun) sind unterbrochen, vertauscht oder nicht aufgelegt. Hängt hier ein Gigabit-Switch, deutet das auf einen Fehler in Dose/Kabel hin.');
  } else if (s >= 1e9) add('ok', 'Link mit ' + fmtSpeed(s), 'Alle vier Adernpaare arbeiten (Gigabit braucht alle 8 Adern). Grobe Verdrahtungsfehler sind damit unwahrscheinlich.');
  else if (s) add('ok', 'Link mit ' + fmtSpeed(s), '');
  if (a.speedFest) add('info', 'Geschwindigkeit fest eingestellt', 'An der Karte ist „' + a.speedFest + '“ fest eingestellt, nicht automatisch. Für die Prüfung besser auf automatische Aushandlung stellen.');
  if (a.duplex === 'halb') add('warn', 'Halbduplex', 'Die Verbindung läuft nur halbduplex. Typisch für einen alten Hub, eine fest eingestellte Gegenstelle (Duplex-Fehlanpassung) oder eine gestörte Leitung. Führt zu Kollisionen und langsamer, stockender Verbindung.');
  const f = a.fehler || {};
  if ((f.rx || 0) + (f.tx || 0) > 0) add('warn', 'Fehlerhafte Pakete: ' + ((f.rx || 0) + (f.tx || 0)),
    'Die Karte hat beschädigte Pakete gezählt (Prüfsummenfehler). Häufigste Ursachen: aufgesplittete Adernpaare (Adern zwar „durchgängig“, aber falsch gepaart), schlechte Crimpung/Auflegung, Knick, zu lang, Störquelle (Frequenzumrichter, Motorleitung parallel).');
  if (verlauf && verlauf.wechsel >= 2) add('err', 'Link instabil: ' + verlauf.wechsel + ' Wechsel', 'Der Link geht während der Beobachtung weg und wieder an oder wechselt die Geschwindigkeit. Typisch für Wackelkontakt, schlecht aufgelegte Ader oder beschädigtes Kabel. Am Patchkabel/Stecker wackeln und zusehen.');
  add('info', 'Was die Karte nicht sehen kann', 'Welche Ader genau vertauscht oder unterbrochen ist, misst nur ein Kabeltester mit Gegenstück (Wiremap) oder ein Switch mit TDR-Kabeltest. Die Netzwerkkarte gleicht gekreuzte Paare selbst aus (Auto-MDI-X). ' +
    'Sie zeigt nur indirekt: kein Link, weniger Geschwindigkeit, Halbduplex, Fehlerzähler, Link-Wechsel.');
  return out;
}

/* ---------- Einschätzung: darf/sollte ich hier scannen? ---------- */
function einschaetzung(a, extra) {
  extra = extra || {};
  const gruende = [];
  let stufe = 0;   // 0 grün · 1 gelb · 2 rot
  const up = (n, t) => { stufe = Math.max(stufe, n); gruende.push({ sev: ['ok', 'warn', 'err'][n], text: t }); };
  if (!a || !a.link) return { stufe: 'grau', gruende: [{ sev: 'info', text: 'Kein Link – noch nichts zu beurteilen.' }] };
  const p = a.profil || {};
  if (/domain/i.test(p.kategorie || '')) up(2, 'Windows hat sich hier an der Firmendomäne angemeldet („' + (p.name || 'Domäne') + '“). Das ist ein Firmen-/Kundennetz: nur mit Freigabe der IT scannen.');
  if (a.dot1x && a.dot1x.aktiv) up(2, 'An diesem Port läuft 802.1X (Netzwerk-Anmeldung). Das ist ein verwaltetes Netz mit Überwachung.');
  if (a.dhcp && a.dhcpServer && a.domain) up(1, 'DHCP mit DNS-Domäne „' + a.domain + '“ – sieht nach Büro-/Firmennetz aus.');
  else if (a.dhcp && a.dhcpServer) up(1, 'Es gibt einen DHCP-Server (' + a.dhcpServer + '). Kann ein reines GA-Netz sein, aber auch ein Büronetz.');
  if (extra.internet) up(1, 'Von hier aus ist das Internet erreichbar – das Netz ist an eine größere Infrastruktur angebunden.');
  const lau = extra.lauschen;
  if (lau) {
    if (lau.windows >= 3) up(1, lau.windows + ' Windows-Rechner melden sich im Netz (NetBIOS/LLMNR) – eher Büronetz.');
    if (lau.quellen >= 40) up(1, lau.quellen + ' verschiedene Geräte gehört – großes Netz.');
    if ((lau.cdp && lau.cdp.length) || (lau.lldp && lau.lldp.length)) gruende.push({ sev: 'info', text: 'Verwalteter Switch (LLDP/CDP) – die IT sieht, welches Gerät an diesem Port hängt.' });
    if (lau.vlans && lau.vlans.length) up(1, 'Getaggte VLANs am Port (' + lau.vlans.map(v => v.id).join(', ') + ') – das ist eher ein Uplink/Trunk als eine Endgerätedose.');
    const ga = (lau.geraete || []).filter(g => g.ga).length;
    if (ga) gruende.push({ sev: 'ok', text: ga + ' Gerät(e) von GA-Herstellern gehört (z. B. ' + [...new Set(lau.geraete.filter(g => g.ga).map(g => g.hersteller))].slice(0, 3).join(', ') + ').' });
    if (lau.bacnet && lau.bacnet.length) gruende.push({ sev: 'ok', text: 'BACnet-Verkehr von ' + lau.bacnet.length + ' Gerät(en) – GA-Netz.' });
  }
  if (!a.dhcp && !a.gateway && stufe === 0) gruende.push({ sev: 'ok', text: 'Feste IP ohne Gateway – sieht nach abgeschlossenem Anlagennetz aus.' });
  if (stufe === 0 && !gruende.length) gruende.push({ sev: 'ok', text: 'Keine Hinweise auf ein Firmennetz gefunden.' });
  gruende.push({ sev: 'info', text: 'Der Suchlauf der Werkbank ist schonend (Ping und ARP, wenige gleichzeitig; Ports nur auf Knopfdruck). Trotzdem gilt: in fremden Netzen vorher fragen.' });
  return { stufe: ['gruen', 'gelb', 'rot'][stufe], gruende };
}

module.exports = { fmtSpeed, linkDeutung, einschaetzung };
