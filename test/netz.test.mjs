/* Netzwerk-Scanner: Auswerter (Mitschnitt, ARP, Ping, Windows-Adapter, 802.1X), Deutung, IP-Befehle,
   Dienst-Routen (nur eigene Seite) und die Ansicht „Netzwerk“ im Vorführmodus */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const L = require("../src/service/netz-lesen.js");
const N = require("../src/service/netz.js");
const M = require("../src/service/netz-demo.js");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = path.join(ROOT, "DDC-Werkbank", "ui", "DDC-Werkbank.html");
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

test("Mitschnitt: pcapng → LLDP, CDP, STP, DHCP, VLAN-Tag, ARP-Nachbarn, Netz-Vorschlag", () => {
  const sw = "00:1e:bd:12:34:56", ich = M.LAN_MAC;
  const tagged = (() => { const f = M.arp("00:0b:64:00:00:77", "10.1.5.7", "10.1.5.1"); return Buffer.concat([f.subarray(0, 12), Buffer.from([0x81, 0x00, 0x00, 0x14]), f.subarray(12)]); })();
  const frames = [
    M.lldp({ mac: sw, chassis: sw, port: "Gi1/0/7", portBeschreibung: "Dose 4.07", name: "SW-UG", beschreibung: "Testswitch", verwaltung: "10.0.0.2", vlan: 30 }),
    M.cdp({ mac: sw, name: "SW-UG.firma", port: "GigabitEthernet1/0/7", plattform: "cisco WS-C2960", vlan: 30 }),
    M.stp(sw),
    M.dhcpOffer("00:50:56:00:00:01", "192.168.50.1", "192.168.50.123", ich),
    M.arp("00:0b:64:00:00:10", "192.168.24.10", "192.168.24.1"),
    M.arp("00:30:de:00:00:01", "192.168.24.1", "192.168.24.10"),
    M.arp(ich, "169.254.3.4", "169.254.3.4"),
    tagged
  ].map((data, i) => ({ data, ifId: 0, ts: i * 1000 }));
  frames.push({ data: frames[4].data, ifId: 0, ts: 4000.5 });   // doppelt aufgezeichnet
  frames.push({ data: M.arp(M.WLAN_MAC, "10.20.30.44", "10.20.30.1"), ifId: 1, ts: 100 });   // WLAN-Karte
  const buf = M.pcapng(frames, [{}, {}]);
  const back = L.parseCapture(buf);
  assert.equal(back.length, frames.length);
  assert.ok(back[0].data.equals(frames[0].data));

  const adapter = [{ name: "Ethernet", mac: ich }, { name: "WLAN", mac: M.WLAN_MAC }];
  const R = N.auswerten(back, adapter[0], adapter);
  assert.equal(R.pakete, 8, "Doppelter Rahmen nur einmal, WLAN-Karte nicht mitgezählt");
  assert.equal(R.eigeneGesendet, 1);
  assert.equal(R.lldp.length, 1);
  assert.equal(R.lldp[0].name, "SW-UG"); assert.equal(R.lldp[0].port, "Gi1/0/7"); assert.equal(R.lldp[0].portBeschreibung, "Dose 4.07");
  assert.equal(R.lldp[0].vlan, 30); assert.equal(R.lldp[0].verwaltung, "10.0.0.2"); assert.equal(R.lldp[0].phy, "100BASE-TX voll");
  assert.equal(R.cdp[0].port, "GigabitEthernet1/0/7"); assert.equal(R.cdp[0].vlan, 30); assert.equal(R.cdp[0].duplex, "voll");
  assert.equal(R.stp.version, "RSTP");
  assert.deepEqual(R.dhcp.map(d => [d.server, d.angebot, d.maske]), [["192.168.50.1", "192.168.50.123", "255.255.255.0"]]);
  assert.deepEqual(R.vlans, [{ id: 20, pakete: 1 }]);
  assert.equal(R.netze[0].netz, "192.168.24.0/24"); assert.equal(R.netze[0].geraete, 2);
  assert.equal(R.vorschlag.ip, "192.168.24.250");
  const kup = R.geraete.find(g => g.mac === "00:0b:64:00:00:10");
  assert.match(kup.hersteller, /Kieback/); assert.equal(kup.ga, true);
  assert.equal(R.zuordnungUnsicher, false);
  assert.equal(L.freieIp("192.168.24.0/24", ["192.168.24.250", "192.168.24.249"]), "192.168.24.248");
});

test("ARP-Tabelle, Ping-Ausgabe (deutsch/englisch/Linux), Bereiche", () => {
  const de = `
Schnittstelle: 192.168.24.199 --- 0x5
  Internetadresse       Physische Adresse     Typ
  192.168.24.1          00-30-de-11-22-01     dynamisch
  192.168.24.10         00-0b-64-00-10-10     dynamisch
  192.168.24.255        ff-ff-ff-ff-ff-ff     statisch
  224.0.0.22            01-00-5e-00-00-16     statisch`;
  assert.deepEqual(L.parseArp(de), [{ ip: "192.168.24.1", mac: "00:30:de:11:22:01", typ: "dynamisch" }, { ip: "192.168.24.10", mac: "00:0b:64:00:10:10", typ: "dynamisch" }]);
  assert.equal(L.parseArp("  10.0.0.1   aa-bb-cc-00-11-22     dynamic").length, 1);
  assert.deepEqual(L.parseArp("10.0.0.5 dev eth0 lladdr 00:0b:64:aa:bb:cc REACHABLE\n10.0.0.6 dev eth0  FAILED").map(x => x.ip), ["10.0.0.5"]);

  assert.deepEqual(L.parsePing("Antwort von 192.168.24.10: Bytes=32 Zeit<1ms TTL=64"), { ok: true, ms: 0.5, ttl: 64 });
  assert.deepEqual(L.parsePing("Reply from 10.0.0.1: bytes=32 time=3ms TTL=128"), { ok: true, ms: 3, ttl: 128 });
  assert.deepEqual(L.parsePing("64 bytes from 10.0.0.1: icmp_seq=1 ttl=255 time=0.412 ms"), { ok: true, ms: 0.412, ttl: 255 });
  assert.equal(L.parsePing("Antwort von 192.168.24.199: Zielhost nicht erreichbar.").ok, false);
  assert.equal(L.parsePing("Zeitüberschreitung der Anforderung.").ok, false);
  assert.equal(L.ttlArt(128), "Windows (TTL 128)");

  assert.equal(L.parseRange("192.168.24.0/24").length, 254);
  assert.deepEqual(L.parseRange("10.0.0.5-7"), ["10.0.0.5", "10.0.0.6", "10.0.0.7"]);
  assert.equal(L.parseRange("10.0.0.0/8"), null, "zu groß");
  assert.equal(L.parseRange("quatsch"), null);
  const h = L.hostsOf("10.1.2.3", 16);
  assert.equal(h.verkleinert, true); assert.equal(h.hosts.length, 254); assert.equal(h.hosts[0], "10.1.2.1");
});

test("Windows-Adapter vereinheitlichen, 802.1X lesen, Kabel-Deutung, Einschätzung", () => {
  const a = L.normWinAdapter({
    name: "Ethernet 2", desc: "Realtek USB GbE", mac: "8C-16-45-AA-BB-01", status: "Up", speed: 100000000, fullDuplex: true, dhcp: "Enabled",
    ips: { ip: "169.254.10.20", prefix: 16, origin: "WellKnown", state: "Preferred" }, gw: null, dns: [], dhcpServer: "255.255.255.255",
    profil: { name: "Netzwerk", kategorie: 2 }, stats: { rxErr: 4, txErr: 0 }, speedDuplex: { reg: "0", text: "Automatische Aushandlung", werte: ["Automatische Aushandlung", "10 Mbit/s Halbduplex", "100 Mbit/s Vollduplex", "1.0 Gbit/s Vollduplex"] }
  });
  assert.equal(a.link, true); assert.equal(a.dhcp, true); assert.equal(a.mac, "8c:16:45:aa:bb:01");
  assert.deepEqual(a.ipv4, [{ ip: "169.254.10.20", prefix: 16, herkunft: "apipa", doppelt: false }]);
  assert.equal(a.maxSpeed, 1e9); assert.equal(a.speedFest, ""); assert.equal(a.dhcpServer, "");
  assert.equal(a.profil.kategorie, "DomainAuthenticated");
  const d = L.linkDeutung(a);
  assert.ok(d.some(x => x.sev === "warn" && /100 Mbit\/s statt 1 Gbit\/s/.test(x.titel)));
  assert.ok(d.some(x => /Fehlerhafte Pakete: 4/.test(x.titel)));
  assert.equal(L.linkDeutung(Object.assign({}, a, { link: false }))[0].titel, "Kein Link – die Dose ist „blind“");
  assert.ok(L.linkDeutung(a, { wechsel: 3 }).some(x => x.sev === "err" && /instabil/.test(x.titel)));
  assert.ok(L.linkDeutung(Object.assign({}, a, { duplex: "halb" })).some(x => x.titel === "Halbduplex"));
  const fest = L.normWinAdapter({ name: "x", status: "Up", speed: 1e8, speedDuplex: { reg: "4", text: "100 Mbit/s Vollduplex", werte: [] } });
  assert.equal(fest.speedFest, "100 Mbit/s Vollduplex");

  assert.equal(L.einschaetzung(a).stufe, "rot", "Firmendomäne → rot");
  const ga = Object.assign({}, a, { profil: { name: "x", kategorie: "Public" }, dhcp: false, gateway: "" });
  assert.equal(L.einschaetzung(ga).stufe, "gruen");
  assert.equal(L.einschaetzung(ga, { internet: true }).stufe, "gelb");
  assert.equal(L.einschaetzung(Object.assign({}, ga, { link: false })).stufe, "grau");

  const dx = L.parseDot1x("Es gibt 1 Schnittstelle im System:\n\n    Name             : Ethernet 2\n    Beschreibung     : Realtek\n    Status           : Authentifiziert\n    Authentifizierungsstatus : Fehlgeschlagen\n");
  assert.equal(dx.adapter["Ethernet 2"].fehlgeschlagen, true);
  assert.equal(L.parseDot1x("Der Dienst \"Automatische Konfiguration (verkabelt)\" (dot3svc) wird nicht ausgeführt.").dienst, false);
});

test("IP ändern: netsh-Befehle, Prüfungen, Zustand vorher merken und zurück", async () => {
  const a = { name: "Ethernet 2" };
  const z = N.ipBefehle({ modus: "fest", ip: "192.168.24.250", prefix: 24, gateway: "192.168.24.1", dns: "192.168.24.1" }, a).join("\n");
  assert.match(z, /netsh interface ipv4 set address name="Ethernet 2" static 192\.168\.24\.250 255\.255\.255\.0 192\.168\.24\.1 >> "%D%out\.txt" 2>&1/);
  assert.match(z, /set dnsservers name="Ethernet 2" static 192\.168\.24\.1 primary validate=no/);
  assert.match(N.ipBefehle({ modus: "dhcp" }, a).join("\n"), /set address name="Ethernet 2" source=dhcp/);
  assert.match(N.ipBefehle({ modus: "zusatz", ip: "10.0.0.9", prefix: 16 }, a).join("\n"), /add address name="Ethernet 2" 10\.0\.0\.9 255\.255\.0\.0/);

  const demo = M.demo(), file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wb-netz-")), "netz-vorher.json");
  assert.match((await N.ipSetzen({ name: "Ethernet", modus: "fest", ip: "192.168.24.250", prefix: 24, gateway: "10.0.0.1" }, file, demo)).err, /Gateway/);
  assert.match((await N.ipSetzen({ name: "Ethernet", modus: "fest", ip: "1.2.3", prefix: 24 }, file, demo)).err, /IP-Adresse/);
  assert.match((await N.ipSetzen({ name: "Ethernet", modus: "fest", ip: "1.2.3.4", prefix: 4 }, file, demo)).err, /Subnetzmaske/);
  assert.match((await N.ipSetzen({ name: 'Eth"ernet', modus: "dhcp" }, file, demo)).err, /Adaptername/);
  assert.match((await N.ipSetzen({ name: "Gibtsnicht", modus: "dhcp" }, file, demo)).err, /nicht gefunden/);
  assert.equal(fs.existsSync(file), false, "bei Fehlern nichts gemerkt");
  assert.equal((await N.ipSetzen({ name: "Ethernet", modus: "dhcp" }, file, demo)).ok, true);
  const v = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(v.Ethernet.ipv4.map(x => x.ip), ["192.168.24.199"], "Zustand vor der ersten Änderung");
  assert.match((await N.ipSetzen({ name: "Ethernet", modus: "zusatz", ip: "10.0.0.9", prefix: 24 }, file, demo)).err, /nur, wenn die Karte eine feste IP/);
  assert.equal((await N.ipSetzen({ name: "Ethernet", modus: "fest", ip: "10.0.0.9", prefix: 24 }, file, demo)).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).Ethernet.ipv4.map(x => x.ip), ["192.168.24.199"], "bleibt beim ersten Stand");
  assert.equal((await N.ipSetzen({ name: "Ethernet", modus: "zurueck" }, file, demo)).ok, true);
  assert.deepEqual(demo.adapter().adapter[0].ipv4.map(x => x.ip), ["192.168.24.199"]);
});

test("Ansicht Netzwerk (Vorführung) über den Dienst; Routen nur für die eigene Seite", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "wb-netz-"));
  fs.mkdirSync(path.join(base, "ui")); fs.copyFileSync(HTML, path.join(base, "ui", "DDC-Werkbank.html"));
  const port = await freePort();
  const svc = spawn(process.execPath, [path.join(ROOT, "src", "service", "server.js")], { env: { ...process.env, WERKBANK_PORT: String(port), WERKBANK_DIR: base }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((res, rej) => { svc.stdout.on("data", d => { if (/Oberfläche/.test(String(d))) res(); }); svc.on("exit", c => rej(new Error("Dienst beendet: " + c))); setTimeout(() => rej(new Error("Dienst startet nicht")), 10000); });
  let browser = null;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("dialog", d => d.accept());
    await page.goto("http://localhost:" + port + "/");
    assert.equal(await page.evaluate(() => fetch("/api/netz/adapter?demo=1").then(r => r.status)), 403, "ohne eigenen Kopf");
    await page.evaluate(() => localStorage.setItem("ddcwb.netzDemo", "true"));
    await page.reload();
    await page.click(".nav-item[data-view='netzwerk']");
    await page.waitForSelector(".nwk-link .nw-big");
    assert.match(await page.textContent(".nwk-link"), /Link 100 Mbit\/s/);
    assert.match(await page.textContent(".nwk-link"), /Nur 100 Mbit\/s statt 1 Gbit\/s/);
    assert.match(await page.textContent(".nwk-ampel"), /Anlagennetz/);

    await page.click(".nwk-lauschen button:has-text('Lauschen')");
    await page.waitForSelector(".nwk-lauschen h4");
    const l = await page.textContent(".nwk-lauschen");
    assert.match(l, /SW-GA-UG-01/); assert.match(l, /Gi1\/0\/12 – GA-Raum 0\.12 Dose 4/); assert.match(l, /VLAN \(untagged\)24/);
    assert.match(l, /192\.168\.24\.0\/24/); assert.match(l, /Kieback/);

    await page.click(".nwk-scan button:has-text('Suchlauf starten')");
    await page.waitForSelector(".nwk-scan table");
    assert.equal(await page.locator(".nwk-scan tbody tr").count(), 6);
    await page.click(".nwk-scan tr:has(td:text-is('192.168.24.10')) button:has-text('Dienste')");
    await page.waitForSelector(".nwk-scan .nw-port");
    assert.match(await page.textContent(".nwk-scan tr:has(td:text-is('192.168.24.10'))"), /18090.*DDC4000 – DDC4000 Heizung/);

    await page.fill(".nwk-ip input[placeholder^='z. B. 192']", "192.168.24.250");
    await page.click(".nwk-ip button:has-text('Zusätzliche IP')");
    await page.waitForFunction(() => /192\.168\.24\.250\/24/.test(document.querySelector(".nwk-ip").textContent));
    assert.ok(await page.$(".nwk-ip button:has-text('Zurück auf vorher')"));

    await page.fill(".nwk-ping input[placeholder='IP oder Name']", "192.168.24.10");
    await page.click(".nwk-ping button:has-text('Ping')");
    await page.waitForFunction(() => /10 von 10 Antworten/.test(document.querySelector(".nwk-ping").textContent));
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    svc.kill();
  }
});
