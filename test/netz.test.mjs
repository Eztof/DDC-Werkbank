/* Netzwerk: Auswerter (ARP, Ping, Windows-Adapter, 802.1X), Deutung,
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
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = path.join(ROOT, "DDC-Werkbank", "ui", "DDC-Werkbank.html");
const freePort = () => new Promise(res => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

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
    await page.waitForSelector(".nwk-ergebnis .nw-check");
    const e = await page.textContent(".nwk-ergebnis");
    assert.match(e, /Link da/); assert.match(e, /100 Mbit\/s vollduplex \(Karte kann 1 Gbit\/s\)/);
    assert.match(e, /192\.168\.24\.199\/24 per DHCP/); assert.match(e, /192\.168\.24\.1 antwortet/); assert.match(e, /Anlagennetz/);
    assert.equal(await page.$("select.in.sm"), null, "nur eine LAN-Karte → keine Auswahl");
    assert.equal(await page.$("text=Feste IP"), null, "keine Adminfunktionen");

    await page.click(".nwk-geraete button:has-text('Geräte suchen')");
    await page.waitForSelector(".nwk-geraete table");
    assert.equal(await page.locator(".nwk-geraete tbody tr").count(), 6);
    await page.click(".nwk-geraete tr:has(td:text-is('192.168.24.10')) button:has-text('prüfen')");
    await page.waitForSelector(".nwk-geraete .nw-port");
    assert.match(await page.textContent(".nwk-geraete tr:has(td:text-is('192.168.24.10'))"), /18090 K&P Service-Tool.*DDC4000 – DDC4000 Heizung/);

    await page.fill(".nwk-werkzeuge input[placeholder='IP oder Name']", "192.168.24.10");
    await page.click(".nwk-werkzeuge button:has-text('Ping')");
    await page.waitForFunction(() => /10 von 10 Antworten/.test(document.querySelector(".nwk-werkzeuge").textContent));
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    svc.kill();
  }
});
