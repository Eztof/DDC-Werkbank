import { VIEWS } from "../core/ext.js";
import { SERVICE_BASE } from "../core/service.js";
import { h, store } from "../core/util.js";
import { btn, chk, emptyState, icon, pageHead, selectEl, toast } from "../shell/shell.js";
import DEUTUNG from "../../service/netz-deutung.js";

/* =========================================================================
   Ansicht: Netzwerk – Laptop an eine LAN-Dose stecken, „Dose prüfen“.
   Alles über den lokalen Dienst (DDC-Werkbank.exe), ohne Adminrechte und
   ohne am Laptop etwas zu verändern:
   1. Ergebnis: Link, Geschwindigkeit, Fehler, Adresse/DHCP, Gateway, Internet,
      802.1X, Firmennetz oder Anlagennetz – je Zeile Ampel + kurzer Satz
   2. Geräte im Netz: Ping + ARP + BACnet-Rundruf (auch ohne passende IP)
   3. Werkzeuge: Ping/Traceroute, Link beobachten (Wackelkontakt)
   ========================================================================= */
const { fmtSpeed, einschaetzung } = DEUTUNG;

const S = {
  health: "unknown", demo: store.get("netzDemo", false), lokal: location.protocol !== "file:",
  liste: null, sel: store.get("netzAdapter", ""), busy: {}, err: "",
  gw: null, internet: null, geprueft: "",
  scan: null, ports: {}, ping: null, trace: null,
  beob: false, verlauf: [], wechsel: 0, last: null, timer: null,
  form: { bereich: "", ziel: "", anzahl: "10" },
  _root: null, el: {}
};

/* ---------- Dienst ---------- */
async function nf(pfad, body, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms || 20000);
  const url = SERVICE_BASE + "/api/netz/" + pfad + (S.demo ? (pfad.includes("?") ? "&" : "?") + "demo=1" : "");
  try {
    const opts = { signal: ctl.signal, headers: { "X-Werkbank": "1" } };
    if (body !== undefined) Object.assign(opts, { method: "POST", headers: { "X-Werkbank": "1", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const r = await fetch(url, opts);
    const j = await r.json();
    S.health = "up";
    return j;
  } catch (e) {
    if (e && e.name === "AbortError") return { ok: false, err: "Keine Antwort vom Dienst (Zeitüberschreitung)." };
    S.health = "down";
    return { ok: false, err: "Der Dienst antwortet nicht." };
  } finally { clearTimeout(t); }
}
const lanKarten = () => (S.liste ? S.liste.adapter.filter(a => a.typ === "ethernet") : []);
const cur = () => lanKarten().find(a => a.name === S.sel) || null;
const echteIp = a => (a && a.ipv4.find(x => x.herkunft !== "apipa")) || null;
async function busy(key, fn) {
  if (S.busy[key]) return;
  S.busy[key] = true; paintAll();
  try { await fn(); } finally { S.busy[key] = false; paintAll(); }
}
const netzVon = (ip, prefix) => { const p = Math.max(prefix || 24, 22); const n = ip.split(".").map(Number); const v = ((n[0] << 24) >>> 0) + (n[1] << 16) + (n[2] << 8) + n[3]; const m = (0xFFFFFFFF << (32 - p)) >>> 0; const b = (v & m) >>> 0; return [b >>> 24, (b >>> 16) & 255, (b >>> 8) & 255, b & 255].join(".") + "/" + p; };

async function laden() {
  const r = await nf("adapter", undefined, 60000);
  if (!r.ok) {
    S.err = r.err === "unbekannte Route"
      ? "Die laufende DDC-Werkbank.exe ist noch die alte Version (ohne Netzwerk-Teil). Bitte das Konsolenfenster der .exe schließen, die neue DDC-Werkbank.exe aus der ZIP (Version 0.11 oder neuer) in den Werkbank-Ordner kopieren und starten."
      : r.err || "Netzwerkkarten nicht lesbar.";
    S.liste = null; return;
  }
  S.err = ""; S.liste = r;
  const lan = lanKarten().sort((a, b) => (b.link ? 1 : 0) - (a.link ? 1 : 0));
  if (!cur()) S.sel = (lan[0] || {}).name || "";
  const ip = echteIp(cur());
  S.form.bereich = ip ? netzVon(ip.ip, ip.prefix) : "";
}

/* „Dose prüfen“: Karte neu lesen, Gateway pingen, Internet prüfen */
async function pruefen() {
  await busy("pruefen", async () => {
    S.gw = null; S.internet = null; S.scan = null; S.ports = {};
    await laden();
    const a = cur();
    if (a && a.link) {
      const ip = echteIp(a);
      const [gw, inet] = await Promise.all([
        ip && a.gateway ? nf("ping", { ziel: a.gateway, anzahl: 3, quelle: ip.ip }, 30000) : null,
        ip ? nf("internet", undefined, 15000) : { ok: true, internet: false, dns: false }
      ]);
      S.gw = gw; S.internet = inet;
    }
    S.geprueft = new Date().toLocaleTimeString("de-DE", { hour12: false });
    layout();
  });
}

async function suchen() {
  const ip = echteIp(cur());
  const nurBacnet = !ip;
  const bereich = S.form.bereich.trim();
  if (!nurBacnet && !bereich) { toast("Bitte einen Bereich eingeben, z. B. 192.168.24.0/24.", "warn"); return; }
  await busy("scan", async () => {
    S.scan = { laeuft: true, nurBacnet }; S.ports = {}; paint("geraete");
    S.scan = Object.assign(await nf("scan", { bereich, quelle: ip ? ip.ip : "", prefix: ip ? ip.prefix : 24, nurBacnet }, 300000), { nurBacnet });
    paint("ergebnis");
  });
}
async function portsVon(ipx) {
  const ip = echteIp(cur());
  S.ports[ipx] = { laeuft: true }; paint("geraete");
  S.ports[ipx] = await nf("ports", { ip: ipx, quelle: ip ? ip.ip : "" }, 60000);
  paint("geraete");
}
async function pingen(trace) {
  const ziel = S.form.ziel.trim(); if (!ziel) { toast("Bitte Ziel (IP oder Name) eingeben.", "warn"); return; }
  const ip = echteIp(cur());
  await busy(trace ? "trace" : "ping", async () => {
    if (trace) S.trace = await nf("trace", { ziel }, 120000);
    else S.ping = await nf("ping", { ziel, anzahl: S.form.anzahl, quelle: ip ? ip.ip : "" }, 90000);
  });
}

/* Link beobachten: alle 3 s Zustand holen, Wechsel mitschreiben */
function beobachten(an) {
  S.beob = an; clearTimeout(S.timer);
  if (an) { S.verlauf = []; S.wechsel = 0; S.last = null; tick(); }
  paint("werkzeuge");
}
async function tick() {
  if (!S.beob || !document.body.contains(S._root)) { S.beob = false; return; }
  const a = cur(); if (!a) return;
  const r = await nf("link?name=" + encodeURIComponent(a.name), undefined, 15000);
  if (r.ok) {
    const key = r.link ? "Link " + fmtSpeed(r.speed) + (r.duplex ? " " + r.duplex + "duplex" : "") : "kein Link";
    const fe = (r.fehler.rx || 0) + (r.fehler.tx || 0);
    const t = new Date().toLocaleTimeString("de-DE", { hour12: false });
    if (S.last && S.last.key !== key) { S.wechsel++; S.verlauf.unshift({ t, text: S.last.key + " → " + key, cls: "warn" }); }
    if (S.last && fe > S.last.fe) S.verlauf.unshift({ t, text: "+" + (fe - S.last.fe) + " fehlerhafte Pakete", cls: "warn" });
    if (!S.last) S.verlauf.unshift({ t, text: "Start: " + key });
    S.verlauf = S.verlauf.slice(0, 60);
    S.last = { key, fe };
  }
  paint("werkzeuge");
  if (S.beob) S.timer = setTimeout(tick, 3000);
}

/* ---------- Ergebnis: eine Zeile je Prüfpunkt ---------- */
function ergebnisZeilen(a) {
  const Z = [];
  const z = (sev, label, wert, text) => Z.push({ sev, label, wert, text });
  if (!a.link) {
    z("err", "Kabel / Link", "Kein Link – die Dose ist „blind“",
      "Keine Gegenstelle. Dose nicht auf einen Switch gepatcht, Switch/Port aus, Kabel ab oder Adern 1/2 bzw. 3/6 (orange, grün) unterbrochen/vertauscht. Gegenprobe: Kabel direkt an einen bekannten Switch-Port.");
    return Z;
  }
  z("ok", "Kabel / Link", "Link da", "");
  const s = a.speed || 0, max = a.maxSpeed || 0;
  const sp = (s ? fmtSpeed(s) : "?") + (a.duplex ? " " + a.duplex + "duplex" : "");
  if (a.duplex === "halb") z("warn", "Geschwindigkeit", sp, "Halbduplex: alter Hub, fest eingestellte Gegenstelle oder gestörte Leitung.");
  else if (s && s < 1e9 && max >= 1e9 && !a.speedFest)
    z("warn", "Geschwindigkeit", sp + " (Karte kann " + fmtSpeed(max) + ")",
      s <= 1e7 ? "Sehr langsam: altes Gerät gegenüber oder stark gestörte Leitung."
        : "Entweder kann die Gegenstelle nur 100 Mbit/s (viele Zentralen und Kleinswitches – dann ok), oder die Paare 4/5 und 7/8 (blau, braun) sind unterbrochen. An einem Gigabit-Switch deutet das auf einen Kabelfehler.");
  else z("ok", "Geschwindigkeit", sp, s >= 1e9 ? "Alle 8 Adern arbeiten." : a.speedFest ? "An der Karte fest eingestellt: " + a.speedFest : "");
  const fe = (a.fehler.rx || 0) + (a.fehler.tx || 0);
  if (fe) z("warn", "Fehlerhafte Pakete", String(fe), "Beschädigte Pakete: aufgesplittete Adernpaare, schlechte Auflegung, Knick, Störquelle (z. B. FU-Leitung daneben).");

  const ip = echteIp(a), apipa = a.ipv4.find(x => x.herkunft === "apipa"), doppelt = a.ipv4.find(x => x.doppelt);
  if (doppelt) z("err", "Adresse", doppelt.ip + " doppelt im Netz", "Windows meldet einen IP-Konflikt.");
  else if (ip) z("ok", "Adresse", ip.ip + "/" + ip.prefix + (ip.herkunft === "dhcp" ? " per DHCP" : " (fest)"), a.dhcp && a.dhcpServer ? "Vom DHCP-Server " + a.dhcpServer + (a.domain ? ", Domäne „" + a.domain + "“" : "") : "");
  else if (apipa && a.dhcp) z("warn", "Adresse", "Kein DHCP – nur Notadresse " + apipa.ip,
    "Hier verteilt niemand Adressen: typisch für Anlagennetze mit festen IPs – oder der Port ist gesperrt (802.1X, falsches VLAN). „BACnet-Zentralen suchen“ findet Zentralen trotzdem.");
  else z("warn", "Adresse", "keine IPv4-Adresse", "");

  if (ip) {
    if (!a.gateway) z("info", "Gateway", "keins", "Abgeschlossenes Netz ohne Router.");
    else if (S.gw && S.gw.ok && S.gw.empfangen) z(S.gw.verlust ? "warn" : "ok", "Gateway", a.gateway + " antwortet" + (S.gw.mittel != null ? " (" + String(S.gw.mittel).replace(".", ",") + " ms)" : ""), S.gw.verlust ? S.gw.verlust + " % Verlust" : "");
    else if (S.gw) z("warn", "Gateway", a.gateway + " antwortet nicht", "Kann am Router liegen (Ping gesperrt) – oder der Port lässt nichts durch.");
    if (S.internet) z("info", "Internet", S.internet.internet ? "erreichbar" : S.internet.dns ? "Namen ja, Internet nein" : "nicht erreichbar", "");
  }
  if (a.dot1x && a.dot1x.aktiv) z(a.dot1x.fehlgeschlagen ? "err" : "info", "Netzwerk-Anmeldung", "802.1X " + (a.dot1x.text || "aktiv"), a.dot1x.fehlgeschlagen ? "Anmeldung fehlgeschlagen – Port bleibt gesperrt." : "");

  const e = einschaetzung(a, { internet: S.internet && S.internet.internet, geraete: S.scan && S.scan.ok ? S.scan.geraete : null });
  const T = { gruen: ["ok", "Anlagennetz – Suche unbedenklich"], gelb: ["warn", "Könnte Büro-/Firmennetz sein – vorsichtig"], rot: ["err", "Firmen-/Kundennetz – nur mit Freigabe der IT suchen"] }[e.stufe];
  if (T) {
    const warum = e.gruende.filter(g => g.sev === "warn" || g.sev === "err").map(g => g.text);
    z(T[0], "Darf ich suchen?", T[1], warum.join(" ") || (e.gruende.find(g => g.sev === "ok") || {}).text || "");
  }
  return Z;
}

/* ---------- Bausteine ---------- */
const spin = () => h("span", { class: "spin" });
const SEVI = { ok: "check", warn: "alert", err: "error", info: "info" };
function inp(key, ph, w, onEnter) {
  return h("input", { class: "in", style: { width: w || "150px" }, placeholder: ph, value: S.form[key], oninput: e => { S.form[key] = e.target.value; }, onkeydown: e => { if (e.key === "Enter" && onEnter) onEnter(); } });
}
const zeile = (sev, label, wert, text) => h("div", { class: "nw-check " + sev },
  h("span", { class: "nw-ic" }, icon(SEVI[sev])), h("span", { class: "nw-lab" }, label),
  h("span", { class: "nw-val" }, wert, text ? h("span", { class: "nw-txt" }, text) : null));

const RENDER = {
  ergebnis(body) {
    const a = cur(); if (!a) return;
    const box = h("div", { class: "nw-checks" });
    for (const z of ergebnisZeilen(a)) box.appendChild(zeile(z.sev, z.label, z.wert, z.text));
    body.appendChild(box);
  },

  geraete(body) {
    const a = cur(); if (!a) return;
    const ip = echteIp(a);
    if (!a.link) { body.appendChild(h("div", { class: "muted small" }, "Ohne Link gibt es nichts zu suchen.")); return; }
    body.appendChild(ip
      ? h("div", { class: "row" },
        h("span", { class: "muted" }, "Bereich"), inp("bereich", "z. B. 192.168.24.0/24", "190px", suchen),
        btn(S.busy.scan ? "Suche …" : "Geräte suchen", "search", suchen, S.busy.scan ? "" : "accent"),
        h("span", { class: "muted small" }, "Ping, ARP und BACnet-Rundruf, etwa 15 s."))
      : h("div", { class: "row" },
        btn(S.busy.scan ? "Suche …" : "BACnet-Zentralen suchen", "search", suchen, S.busy.scan ? "" : "accent"),
        h("span", { class: "muted small" }, "Der Laptop hat keine Adresse in einem Netz. Ein BACnet-Rundruf an alle findet Zentralen trotzdem und zeigt, welches Netz hier läuft.")));
    const R = S.scan; if (!R) return;
    if (R.laeuft) { body.appendChild(h("div", { class: "row", style: { marginTop: "10px" } }, spin(), "Suche läuft …")); return; }
    if (!R.ok) { body.appendChild(h("div", { class: "infobar err", style: { marginTop: "10px" } }, icon("error"), h("div", null, R.err))); return; }
    const eigen = ip ? ip.ip.split(".").slice(0, 3).join(".") : "";
    const fremd = (R.netze || []).filter(n => n.netz.split(".").slice(0, 3).join(".") !== eigen);
    body.appendChild(h("div", { class: "small", style: { margin: "10px 0 6px" } },
      h("b", null, R.geraete.length + " Gerät(e) gefunden"), R.ziele ? h("span", { class: "muted" }, " · " + R.ziele + " Adressen in " + String(R.dauer).replace(".", ",") + " s") : null));
    if (fremd.length) body.appendChild(zeile("info", "Netz hier", fremd.map(n => n.netz).join(", "), ip ? "Diese Geräte liegen nicht im Netz des Laptops." : "In diesem Netz arbeiten die Zentralen an dieser Dose."));
    if (!R.geraete.length) { body.appendChild(emptyState("search", "Nichts gefunden", R.nurBacnet ? "Keine BACnet-Zentrale hat auf den Rundruf geantwortet." : "Im Bereich antwortet kein Gerät.")); return; }
    const rows = R.geraete.map(g => {
      const P = S.ports[g.ip];
      const name = [g.name, g.bacnet && g.bacnet.name].filter(Boolean).join(" · ");
      return h("tr", null,
        h("td", { class: "mono" }, g.ip),
        h("td", null, name || h("span", { class: "muted" }, "—"), g.bacnet ? h("div", { class: "small muted" }, "BACnet " + g.bacnet.inst + (g.bacnet.model ? " · " + g.bacnet.model : "")) : null),
        h("td", null, g.hersteller || h("span", { class: "muted" }, "—"), g.ga ? h("span", { class: "badge nw-ga" }, "GA") : null, g.mac ? h("div", { class: "small muted mono" }, g.mac) : null),
        h("td", { class: "num" }, g.ping ? (g.ms != null ? String(g.ms).replace(".", ",") + " ms" : "ja") : h("span", { class: "muted", title: "Antwortet nicht auf Ping, ist aber da (ARP/BACnet)" }, "–")),
        h("td", null, P ? (P.laeuft ? spin() : P.ok ? (P.offen.length ? P.offen.map(o => h("span", { class: "badge soft nw-port", title: o.name }, String(o.port) + " " + o.name.replace(/ \(.*\)$/, ""))) : h("span", { class: "muted small" }, "keine")) : h("span", { class: "small" }, P.err))
          : (ip ? btn("prüfen", "search", () => portsVon(g.ip), "sm", "Übliche Ports prüfen (Web, K&P 18090, Modbus, SSH …)") : null),
          P && P.web ? h("div", { class: "small" }, h("a", { href: "http://" + g.ip + "/", target: "_blank", rel: "noopener" }, P.web.titel || "Weboberfläche öffnen")) : null));
    });
    body.appendChild(h("div", { class: "grid-wrap nw-tab" }, h("table", { class: "grid" },
      h("thead", null, h("tr", null, ["IP", "Name", "Hersteller", "Ping", "Dienste"].map(t => h("th", null, t)))),
      h("tbody", null, rows))));
  },

  werkzeuge(body) {
    body.appendChild(h("div", { class: "row" },
      inp("ziel", "IP oder Name", "170px", () => pingen(false)),
      inp("anzahl", "10", "50px"), h("span", { class: "muted" }, "mal"),
      btn(S.busy.ping ? "Pinge …" : "Ping", "swap", () => pingen(false)),
      btn(S.busy.trace ? "Verfolge …" : "Traceroute", "flow", () => pingen(true))));
    const P = S.ping;
    if (P && !P.ok) body.appendChild(h("div", { class: "infobar err", style: { marginTop: "8px" } }, icon("error"), h("div", null, P.err)));
    if (P && P.ok) {
      const sev = P.empfangen === 0 ? "err" : P.verlust > 0 ? "warn" : "ok";
      body.appendChild(h("div", { style: { marginTop: "8px" } }, zeile(sev, P.ziel,
        P.empfangen + " von " + P.gesendet + " Antworten" + (P.verlust ? " (" + P.verlust + " % Verlust)" : "") + (P.mittel != null ? " · Ø " + String(P.mittel).replace(".", ",") + " ms" : ""),
        P.art ? "Antwortet wie: " + P.art : P.empfangen ? "" : "Keine Antwort: Gerät aus, anderes Netz oder Ping gesperrt.")));
    }
    if (S.trace) body.appendChild(S.trace.ok ? h("pre", { class: "nw-pre" }, S.trace.text) : h("div", { class: "infobar err", style: { marginTop: "8px" } }, icon("error"), h("div", null, S.trace.err)));
    body.appendChild(h("div", { class: "row", style: { marginTop: "14px" } },
      chk("Link beobachten – dabei am Stecker/Kabel wackeln", S.beob, v => beobachten(v)),
      S.beob ? h("span", { class: "muted small" }, S.wechsel ? S.wechsel + " Wechsel – Wackelkontakt!" : "bisher stabil") : null));
    if (S.verlauf.length) body.appendChild(h("div", { class: "nw-log" }, S.verlauf.map(l => h("div", { class: l.cls || "" }, h("span", { class: "muted" }, l.t + " "), l.text))));
    body.appendChild(h("div", { class: "muted small", style: { marginTop: "12px" } },
      "Welche Ader genau vertauscht oder gebrochen ist, misst nur ein Kabeltester mit Gegenstück. Die Netzwerkkarte zeigt Fehler nur indirekt: kein Link, weniger Geschwindigkeit, Halbduplex, Fehlerzähler, Link-Wechsel."));
  }
};

const KARTEN = [["ergebnis", "Ergebnis", "check"], ["geraete", "Geräte im Netz", "search"], ["werkzeuge", "Ping & Kabel beobachten", "swap"]];
function paint(key) {
  const el = S.el[key]; if (!el || !document.body.contains(el)) return;
  const body = el.querySelector(".nw-body"); body.innerHTML = "";
  try { RENDER[key](body); } catch (e) { console.error(e); body.appendChild(h("div", { class: "infobar err" }, icon("error"), h("div", null, String(e.message || e)))); }
}
function paintAll() {
  for (const [k] of KARTEN) paint(k);
  const b = S._root && S._root.querySelector(".nw-pruef"); if (b) b.replaceWith(pruefKnopf());
}
const pruefKnopf = () => { const b = btn(S.busy.pruefen ? "Prüfe …" : "Dose prüfen", "lan", pruefen, "accent"); b.classList.add("nw-pruef"); return b; };

function layout() {
  const root = S._root; if (!root || !document.body.contains(root)) return;
  root.innerHTML = ""; S.el = {};
  if (!S.lokal && !S.demo) {
    root.appendChild(h("div", { class: "infobar warn" }, icon("alert"), h("div", null,
      h("b", null, "Nur über die .exe. "), "Bitte ", h("code", null, "DDC-Werkbank.exe"), " starten – sie öffnet die Werkbank unter ", h("code", null, "http://localhost:47902"), ".",
      h("div", { class: "row", style: { marginTop: "10px" } }, btn("Vorführung ansehen", "eye", () => { S.demo = true; store.set("netzDemo", true); start(); })))));
    return;
  }
  if (S.health === "down") {
    root.appendChild(h("div", { class: "infobar warn" }, icon("alert"), h("div", null, h("b", null, "Der Hintergrunddienst läuft nicht. "), "Bitte ", h("code", null, "DDC-Werkbank.exe"), " starten.",
      h("div", { class: "row", style: { marginTop: "10px" } }, btn("Erneut prüfen", "clock", start, "accent")))));
    return;
  }
  if (!S.liste) {
    root.appendChild(h("div", { class: "card" }, S.err ? h("div", { class: "infobar err" }, icon("error"), h("div", null, S.err, h("div", { style: { marginTop: "8px" } }, btn("Erneut", "clock", start)))) : h("div", { class: "row" }, spin(), "Prüfe die Dose …")));
    return;
  }
  const lan = lanKarten(), a = cur();
  root.appendChild(h("div", { class: "card nw-kopf" }, h("div", { class: "row" },
    pruefKnopf(),
    lan.length > 1 ? selectEl(lan.map(x => [x.name, x.name + (x.link ? "" : " (kein Link)")]), S.sel, v => { S.sel = v; store.set("netzAdapter", v); beobachten(false); pruefen(); }, "sm") : null,
    a ? h("span", { class: "muted small" }, a.beschreibung) : null,
    S.geprueft ? h("span", { class: "muted small" }, "· geprüft " + S.geprueft) : null,
    h("span", { class: "grow" }),
    chk("Vorführung", S.demo, v => { S.demo = v; store.set("netzDemo", v); S.scan = null; S.ports = {}; S.ping = null; S.trace = null; start(); }))));
  if (S.demo) root.appendChild(h("div", { class: "infobar inf", style: { marginBottom: "12px" } }, icon("info"), h("div", null, "Vorführung mit einem erfundenen GA-Netz – nichts davon ist echt.")));
  if (!a) { root.appendChild(h("div", { class: "card" }, emptyState("lan", "Keine LAN-Karte gefunden", "Windows meldet keine Ethernet-Netzwerkkarte."))); return; }
  for (const [k, t, i] of KARTEN) {
    const c = h("div", { class: "card nw-card nwk-" + k }, h("h3", null, icon(i), t), h("div", { class: "nw-body" }));
    S.el[k] = c; root.appendChild(c);
  }
  paintAll();
}

async function start() {
  S.liste = null; S.err = ""; S.health = "unknown"; S.geprueft = ""; layout();
  if (!S.lokal && !S.demo) return;
  await pruefen();
  layout();
}

VIEWS.add({
  id: "netzwerk", label: "Netzwerk", icon: "lan", group: 3, order: 330,
  render(root) {
    root.appendChild(pageHead("Netzwerk", "Laptop an die LAN-Dose stecken und „Dose prüfen“. Ändert nichts am Laptop, braucht keine Adminrechte."));
    const body = h("div", { class: "page-body" });
    root.appendChild(body);
    S._root = body;
    if (S.liste) layout(); else start();
  }
});
