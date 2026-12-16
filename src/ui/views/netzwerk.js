import { VIEWS } from "../core/ext.js";
import { SERVICE_BASE } from "../core/service.js";
import { h, store } from "../core/util.js";
import { btn, chk, emptyState, icon, pageHead, selectEl, toast } from "../shell/shell.js";
import DEUTUNG from "../../service/netz-deutung.js";

/* =========================================================================
   Ansicht: Netzwerk – Laptop an eine LAN-Dose stecken und sehen, was dort los ist.
   Alles über den lokalen Dienst (DDC-Werkbank.exe):
   - Dose/Kabel: Link, Geschwindigkeit, Duplex, Fehlerzähler, Link-Wechsel beobachten
   - Adresse: DHCP ja/nein, IP, Gateway, DNS, 802.1X; DHCP/feste/zusätzliche IP setzen (UAC)
   - Einschätzung: Firmennetz oder Anlagennetz – darf ich hier scannen?
   - Lauschen (UAC, pktmon): Switch und Port (LLDP/CDP), VLAN, DHCP-Server, wer spricht in welchem Netz
   - Suchlauf: Ping + ARP + BACnet Who-Is, Dienste (Ports) je Gerät
   - Ping-Serie, Traceroute
   ========================================================================= */
const { fmtSpeed, linkDeutung, einschaetzung } = DEUTUNG;

const S = {
  health: "unknown", demo: store.get("netzDemo", false), lokal: location.protocol !== "file:",
  liste: null, vorher: [], sel: store.get("netzAdapter", ""), busy: {}, err: "",
  beob: false, verlauf: [], wechsel: 0, last: null, timer: null,
  internet: null, lauschen: null, scan: null, ports: {}, ping: null, trace: null,
  form: { ip: "", maske: "24", gateway: "", dns: "", bereich: "", ziel: "", anzahl: "10", sek: "65" },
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
const cur = () => S.liste && S.liste.adapter.find(a => a.name === S.sel) || null;
const eigeneIp = a => (a && a.ipv4.find(x => x.herkunft !== "apipa")) || (a && a.ipv4[0]) || null;
async function busy(key, fn) {
  if (S.busy[key]) return;
  S.busy[key] = true; paintAll();
  try { await fn(); } finally { S.busy[key] = false; paintAll(); }
}

async function laden() {
  const r = await nf("adapter", undefined, 60000);
  if (!r.ok) {
    S.err = r.err === "unbekannte Route"
      ? "Die laufende DDC-Werkbank.exe ist noch die alte Version (ohne Netzwerk-Scanner). Bitte das Konsolenfenster der .exe schließen, die neue DDC-Werkbank.exe aus der ZIP (Version 0.11 oder neuer) in den Werkbank-Ordner kopieren und starten."
      : r.err || "Netzwerkkarten nicht lesbar.";
    S.liste = null; return;
  }
  S.err = ""; S.liste = r; S.vorher = r.vorher || [];
  r.adapter.sort((a, b) => (a.typ === "ethernet" ? 0 : 1) - (b.typ === "ethernet" ? 0 : 1) || (b.link ? 1 : 0) - (a.link ? 1 : 0));
  if (!cur()) S.sel = (r.adapter.find(a => a.typ === "ethernet") || r.adapter[0] || {}).name || "";
  const a = cur(), ip = eigeneIp(a);
  if (ip && !S.form.bereich) S.form.bereich = netzVon(ip.ip, ip.prefix);
}
const netzVon = (ip, prefix) => { const p = Math.max(prefix || 24, 22); const n = ip.split(".").map(Number); const v = ((n[0] << 24) >>> 0) + (n[1] << 16) + (n[2] << 8) + n[3]; const m = p === 0 ? 0 : (0xFFFFFFFF << (32 - p)) >>> 0; const b = (v & m) >>> 0; return [b >>> 24, (b >>> 16) & 255, (b >>> 8) & 255, b & 255].join(".") + "/" + p; };
function maskeZuPrefix(t) {
  t = String(t || "").trim().replace(/^\//, "");
  if (/^\d{1,2}$/.test(t)) return +t;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(t); if (!m) return NaN;
  let v = ((+m[1] << 24) >>> 0) + (+m[2] << 16) + (+m[3] << 8) + +m[4], p = 0;
  while (v & 0x80000000) { p++; v = (v << 1) >>> 0; }
  return p;
}

/* ---------- Beobachten: Link alle 3 s ---------- */
function beobachten(an) {
  S.beob = an; clearTimeout(S.timer);
  if (an) { S.verlauf = []; S.wechsel = 0; S.last = null; tick(); }
  paint("link");
}
async function tick() {
  if (!S.beob || !document.body.contains(S._root)) { S.beob = false; return; }
  const a = cur(); if (!a) return;
  const r = await nf("link?name=" + encodeURIComponent(a.name), undefined, 15000);
  if (r.ok) {
    const key = (r.link ? "Link " + fmtSpeed(r.speed) + (r.duplex ? " " + r.duplex + "duplex" : "") : "kein Link");
    const fe = (r.fehler.rx || 0) + (r.fehler.tx || 0);
    const t = new Date().toLocaleTimeString("de-DE", { hour12: false });
    if (S.last && S.last.key !== key) { S.wechsel++; S.verlauf.unshift({ t, text: S.last.key + " → " + key, cls: "warn" }); }
    if (S.last && fe > S.last.fe) S.verlauf.unshift({ t, text: "+" + (fe - S.last.fe) + " fehlerhafte Pakete", cls: "warn" });
    if (!S.last) S.verlauf.unshift({ t, text: "Start: " + key });
    S.verlauf = S.verlauf.slice(0, 60);
    S.last = { key, fe };
    Object.assign(a, { link: r.link, speed: r.speed, duplex: r.duplex, fehler: r.fehler });
  }
  paint("link");
  if (S.beob) S.timer = setTimeout(tick, 3000);
}

/* ---------- Aktionen ---------- */
async function ipAktion(modus) {
  const a = cur(); if (!a) return;
  const f = S.form, body = { name: a.name, modus };
  let frage = "";
  if (modus === "dhcp") frage = "Netzwerkkarte „" + a.name + "“ auf DHCP (automatisch) umstellen?";
  else if (modus === "zurueck") frage = "Netzwerkkarte „" + a.name + "“ auf den Zustand vor der ersten Änderung zurückstellen?";
  else if (modus === "zusatz-weg") { body.ip = f._weg; frage = "Zusätzliche IP " + f._weg + " entfernen?"; }
  else {
    body.ip = f.ip.trim(); body.prefix = maskeZuPrefix(f.maske); body.gateway = f.gateway.trim(); body.dns = f.dns.trim();
    if (!body.ip) { toast("Bitte eine IP-Adresse eingeben.", "warn"); return; }
    if (!(body.prefix >= 8 && body.prefix <= 30)) { toast("Subnetzmaske nicht verstanden (z. B. 24 oder 255.255.255.0).", "warn"); return; }
    frage = modus === "fest"
      ? "Feste IP " + body.ip + "/" + body.prefix + (body.gateway ? ", Gateway " + body.gateway : "") + " an „" + a.name + "“ setzen?\nDie bisherigen Adressen dieser Karte werden ersetzt."
      : "Zusätzliche IP " + body.ip + "/" + body.prefix + " an „" + a.name + "“ hinzufügen? Die bisherige bleibt.";
  }
  if (!S.demo) frage += "\n\nWindows fragt gleich nach Adminrechten. Der Zustand vor der ersten Änderung wird gemerkt („Zurück auf vorher“).";
  if (!confirm(frage)) return;
  await busy("ip", async () => {
    const r = await nf("ip", body, 120000);
    if (!r.ok) { toast(r.err || "Fehlgeschlagen.", "err", 9000); return; }
    toast(modus === "dhcp" ? "Auf DHCP umgestellt. Windows braucht ein paar Sekunden für die Adresse." : "Gespeichert.", "ok");
    await new Promise(res => setTimeout(res, S.demo ? 0 : 2500));
    await laden();
  });
}
async function internetPruefen() { await busy("internet", async () => { S.internet = await nf("internet", undefined, 15000); }); }
async function lauschen() {
  const a = cur(); if (!a) return;
  const sek = Math.min(Math.max(parseInt(S.form.sek, 10) || 65, 10), 180);
  if (!S.demo && !confirm("Jetzt " + sek + " Sekunden an „" + a.name + "“ mithören?\n\nDafür startet Windows den eingebauten Mitschnitt (pktmon) – das braucht Adminrechte (Abfrage kommt gleich). Es wird nur zugehört, nichts gesendet.")) return;
  await busy("lauschen", async () => {
    S.lauschen = { laeuft: true, start: Date.now(), sek };
    paint("lauschen");
    const r = await nf("lauschen", { name: a.name, sekunden: sek }, (sek + 150) * 1000);
    S.lauschen = r;
  });
}
async function suchen() {
  const a = cur(), ip = eigeneIp(a);
  const bereich = S.form.bereich.trim();
  if (!bereich) { toast("Bitte einen Bereich eingeben, z. B. 192.168.24.0/24.", "warn"); return; }
  await busy("scan", async () => {
    S.scan = { laeuft: true }; S.ports = {}; paint("scan");
    S.scan = await nf("scan", { bereich, quelle: ip ? ip.ip : "", prefix: ip ? ip.prefix : 24 }, 300000);
  });
}
async function portsVon(ipx) {
  const a = cur(), ip = eigeneIp(a);
  S.ports[ipx] = { laeuft: true }; paint("scan");
  S.ports[ipx] = await nf("ports", { ip: ipx, quelle: ip ? ip.ip : "" }, 60000);
  paint("scan");
}
async function pingen(trace) {
  const ziel = S.form.ziel.trim(); if (!ziel) { toast("Bitte Ziel (IP oder Name) eingeben.", "warn"); return; }
  const a = cur(), ip = eigeneIp(a);
  await busy(trace ? "trace" : "ping", async () => {
    if (trace) S.trace = await nf("trace", { ziel }, 120000);
    else S.ping = await nf("ping", { ziel, anzahl: S.form.anzahl, quelle: ip && ip.herkunft !== "apipa" ? ip.ip : "" }, 90000);
  });
}

/* ---------- Bausteine ---------- */
const spin = () => h("span", { class: "spin" });
const kv = pairs => h("dl", { class: "kv" }, pairs.filter(Boolean).flatMap(([k, v, cls]) => [h("dt", null, k), h("dd", { class: cls || "" }, v == null || v === "" ? "—" : v)]));
const SEVI = { ok: "check", warn: "alert", err: "error", info: "info" };
const hinweis = x => h("div", { class: "nw-hint " + x.sev }, icon(SEVI[x.sev] || "info"), h("div", null, x.titel ? h("b", null, x.titel) : null, x.titel && x.text ? " – " : null, x.text || ""));
function inp(key, ph, w, onEnter) {
  return h("input", { class: "in", style: { width: w || "150px" }, placeholder: ph, value: S.form[key], oninput: e => { S.form[key] = e.target.value; }, onkeydown: e => { if (e.key === "Enter" && onEnter) onEnter(); } });
}
const card = (key, titel, ico, extra) => h("div", { class: "card nw-card", "data-k": key }, h("h3", null, icon(ico), titel, h("span", { class: "grow" }), extra || null), h("div", { class: "nw-body" }));

/* ---------- Karten ---------- */
const RENDER = {
  link(body) {
    const a = cur(); if (!a) return;
    const st = !a.link ? ["err", a.deaktiviert ? "Karte deaktiviert" : "Kein Link"] : ["ok", a.speed ? "Link " + fmtSpeed(a.speed) : "Link"];
    body.appendChild(h("div", { class: "nw-big " + st[0] }, h("span", { class: "nw-dot" }), st[1], a.link && a.duplex ? h("span", { class: "muted" }, " · " + a.duplex + "duplex") : null));
    body.appendChild(kv([
      ["Karte", a.beschreibung], ["MAC", a.mac], ["Kann maximal", a.maxSpeed ? fmtSpeed(a.maxSpeed) : "unbekannt"],
      ["Fehlerhafte Pakete", String((a.fehler.rx || 0) + (a.fehler.tx || 0)) + (a.fehler.rxDrop ? "  (" + a.fehler.rxDrop + " verworfen)" : ""), (a.fehler.rx || 0) + (a.fehler.tx || 0) ? "warn" : ""]
    ]));
    const box = h("div", { class: "nw-hints" });
    for (const x of linkDeutung(a, { wechsel: S.wechsel })) box.appendChild(hinweis(x));
    body.appendChild(box);
    body.appendChild(h("div", { class: "row", style: { marginTop: "10px" } },
      chk("Link beobachten (alle 3 s) – dabei am Kabel/Stecker wackeln", S.beob, v => beobachten(v)),
      S.beob ? h("span", { class: "muted small" }, S.wechsel + " Wechsel") : null));
    if (S.verlauf.length) body.appendChild(h("div", { class: "nw-log" }, S.verlauf.map(l => h("div", { class: l.cls || "" }, h("span", { class: "muted" }, l.t + " "), l.text))));
  },

  ip(body) {
    const a = cur(); if (!a) return;
    const apipa = a.ipv4.some(x => x.herkunft === "apipa");
    const doppelt = a.ipv4.filter(x => x.doppelt);
    const ips = a.ipv4.length ? a.ipv4.map(x => h("div", null, h("b", { class: "mono" }, x.ip + "/" + x.prefix), " ", h("span", { class: "badge soft" }, { dhcp: "per DHCP", manuell: "fest", apipa: "Notadresse (APIPA)" }[x.herkunft] || x.herkunft), x.doppelt ? h("span", { class: "badge err" }, "doppelt im Netz!") : null,
      x.herkunft === "manuell" && a.ipv4.filter(y => y.herkunft === "manuell").length > 1 ? h("a", { class: "klink small", style: { marginLeft: "6px" }, onclick: () => { S.form._weg = x.ip; ipAktion("zusatz-weg"); } }, " entfernen") : null)) : "keine";
    body.appendChild(kv([
      ["DHCP", a.dhcp ? "an (automatisch)" : "aus (feste IP)"],
      ["IP-Adresse", ips],
      ["Gateway", a.gateway], ["DNS", a.dns.join(", ")],
      a.dhcp ? ["DHCP-Server", a.dhcpServer] : null,
      a.dhcp && a.leaseBis ? ["Gültig bis", a.leaseBis] : null,
      a.domain ? ["DNS-Domäne", a.domain] : null,
      a.profil ? ["Windows-Netzwerk", a.profil.name + " (" + ({ DomainAuthenticated: "Firmendomäne", Private: "privat", Public: "öffentlich" }[a.profil.kategorie] || a.profil.kategorie) + ")"] : null,
      ["802.1X", a.dot1x ? (a.dot1x.aktiv ? "aktiv: " + a.dot1x.text : a.dot1x.text || "nicht aktiv") : "—"]
    ]));
    const box = h("div", { class: "nw-hints" });
    if (a.link && a.dhcp && apipa) box.appendChild(hinweis({ sev: "warn", titel: "Kein DHCP-Server antwortet", text: "Windows hat sich eine Notadresse (169.254.x.x) gegeben. Hier gibt es entweder keinen DHCP-Server (typisch für Anlagennetze mit festen IPs), oder der Port ist gesperrt (802.1X, falsches VLAN, Port-Security). Tipp: „Lauschen“ zeigt, welche Netze hier sprechen." }));
    if (a.link && a.dhcp && !apipa && a.dhcpServer) box.appendChild(hinweis({ sev: "ok", titel: "DHCP funktioniert", text: "Adresse vom DHCP-Server " + a.dhcpServer + " erhalten." }));
    if (doppelt.length) box.appendChild(hinweis({ sev: "err", titel: "IP-Konflikt", text: "Windows meldet " + doppelt.map(x => x.ip).join(", ") + " als bereits im Netz vorhanden. Andere Adresse wählen!" }));
    if (a.dot1x && a.dot1x.fehlgeschlagen) box.appendChild(hinweis({ sev: "err", titel: "802.1X-Anmeldung fehlgeschlagen", text: "Der Switch verlangt eine Netzwerk-Anmeldung, die nicht geklappt hat – der Port bleibt gesperrt." }));
    if (box.childNodes.length) body.appendChild(box);

    /* Ändern */
    const f = h("div", { class: "nw-form" },
      h("div", { class: "row" }, h("span", { class: "muted nw-lbl" }, "IP"), inp("ip", "z. B. 192.168.24.250", "150px"),
        h("span", { class: "muted" }, "Maske"), inp("maske", "24 / 255.255.255.0", "120px"),
        h("span", { class: "muted" }, "Gateway"), inp("gateway", "optional", "130px"),
        h("span", { class: "muted" }, "DNS"), inp("dns", "optional", "110px")),
      h("div", { class: "row" },
        btn("Feste IP setzen", "pin", () => ipAktion("fest"), "accent"),
        btn("Zusätzliche IP", "plus", () => ipAktion("zusatz"), "", "Zweite Adresse dazu – die bisherige bleibt (geht nur bei fester IP)"),
        btn("DHCP an", "swap", () => ipAktion("dhcp")),
        S.vorher.includes(a.name) ? btn("Zurück auf vorher", "left", () => ipAktion("zurueck"), "", "Zustand vor der ersten Änderung durch die Werkbank") : null,
        S.busy.ip ? spin() : null,
        h("span", { class: "muted small" }, S.demo ? "Vorführung: es wird nichts geändert." : "Ändern braucht Adminrechte (Windows fragt).")));
    body.appendChild(f);
  },

  ampel(body) {
    const a = cur(); if (!a) return;
    const e = einschaetzung(a, { internet: S.internet && S.internet.internet, lauschen: S.lauschen && S.lauschen.ok ? S.lauschen : null });
    const txt = { gruen: "Sieht nach Anlagennetz aus – Suchlauf unbedenklich", gelb: "Vorsicht – könnte ein Büro-/Firmennetz sein", rot: "Firmen-/Kundennetz – nur mit Freigabe der IT scannen", grau: "Noch keine Aussage" }[e.stufe];
    body.appendChild(h("div", { class: "nw-ampel " + e.stufe }, h("span", { class: "nw-dot" }), txt));
    const box = h("div", { class: "nw-hints" });
    for (const g of e.gruende) box.appendChild(hinweis(g));
    body.appendChild(box);
    body.appendChild(h("div", { class: "row", style: { marginTop: "8px" } },
      btn(S.busy.internet ? "Prüfe …" : "Internet erreichbar?", "search", internetPruefen),
      S.internet ? h("span", { class: "small " + (S.internet.internet ? "" : "muted") }, S.internet.internet ? "Ja – Internet erreichbar." : S.internet.dns ? "Namen auflösbar, aber kein Internet." : "Nein – kein Internet.") : null,
      h("span", { class: "muted small" }, "Genauer wird es nach „Lauschen“.")));
  },

  lauschen(body) {
    const a = cur(); if (!a) return;
    const L = S.lauschen;
    body.appendChild(h("div", { class: "row" },
      btn(S.busy.lauschen ? "Lausche …" : "Lauschen", "eye", lauschen, S.busy.lauschen ? "" : "accent"),
      h("span", { class: "muted" }, "Dauer"), inp("sek", "65", "60px"), h("span", { class: "muted" }, "s"),
      h("span", { class: "muted small grow" }, "Nur zuhören, nichts senden: Switch und Port (LLDP/CDP), VLAN, DHCP-Server, wer in welchem Netz spricht. Switches senden LLDP alle 30 s, CDP alle 60 s – daher gut 1 Minute. Braucht Adminrechte.")));
    if (!L) return;
    if (L.laeuft) {
      const rest = Math.max(0, L.sek - Math.round((Date.now() - L.start) / 1000));
      body.appendChild(h("div", { class: "row", style: { marginTop: "10px" } }, spin(), rest > 0 ? "Höre mit … noch etwa " + rest + " s" : "Werte aus …"));
      setTimeout(() => { if (S.lauschen && S.lauschen.laeuft) paint("lauschen"); }, 1000);
      return;
    }
    if (!L.ok) { body.appendChild(h("div", { class: "infobar err", style: { marginTop: "10px" } }, icon("error"), h("div", null, L.err))); return; }
    const box = h("div", { class: "nw-hints", style: { marginTop: "10px" } });
    if (!L.fremd) box.appendChild(hinweis({ sev: "err", titel: "Nichts gehört", text: "In " + L.sekunden + " s kam kein einziges Paket von einem anderen Gerät. Der Port ist tot oder gesperrt (abgeschaltet, kein VLAN, 802.1X, Port-Security) – oder die Dose ist nur ein Ende ohne Gegenstelle." }));
    else box.appendChild(hinweis({ sev: "ok", titel: L.fremd + " Pakete von " + L.quellen + " Gerät(en) gehört", text: "Am Port ist Leben." }));
    if (L.zuordnungUnsicher) box.appendChild(hinweis({ sev: "info", titel: "Hinweis", text: "Der Mitschnitt ließ sich nicht sicher dieser Karte zuordnen – evtl. ist WLAN mit drin. Für ein klares Bild WLAN kurz ausschalten." }));
    body.appendChild(box);
    const sw = [].concat(L.lldp || [], L.cdp || []);
    if (sw.length) {
      body.appendChild(h("h4", null, "Switch an dieser Dose"));
      for (const s of sw) body.appendChild(kv([
        ["Gerät", (s.name || s.chassis || "?") + "  (" + s.art + ")"], s.port ? ["Port", s.port + (s.portBeschreibung ? " – " + s.portBeschreibung : "")] : null,
        s.vlan != null ? ["VLAN (untagged)", String(s.vlan)] : null, s.vlanVoice ? ["Voice-VLAN", String(s.vlanVoice)] : null,
        s.phy ? ["Switch-Port", s.phy + (s.autoneg ? ", Autoneg " + s.autoneg : "")] : null, s.duplex ? ["Duplex (Switch)", s.duplex] : null,
        s.verwaltung ? ["Verwaltungs-IP", s.verwaltung] : null, s.plattform || s.beschreibung ? ["Modell/Software", s.plattform || s.beschreibung] : null,
        s.faehigkeiten ? ["Kann", s.faehigkeiten] : null
      ]));
    } else if (L.stp) body.appendChild(h("div", { class: "small", style: { margin: "8px 0" } }, "Ein Switch mit Spanning-Tree (" + L.stp.version + ") ist da, sendet aber kein LLDP/CDP. Root-Bridge " + L.stp.root + "."));
    else if (L.fremd) body.appendChild(h("div", { class: "small muted", style: { margin: "8px 0" } }, "Kein LLDP/CDP/STP gehört – vermutlich ein einfacher (nicht verwalteter) Switch oder direkt ein Gerät."));
    if (L.vlans && L.vlans.length) body.appendChild(hinweis({ sev: "warn", titel: "Getaggte VLANs am Port", text: L.vlans.map(v => "VLAN " + v.id + " (" + v.pakete + ")").join(", ") + " – das ist eher ein Trunk/Uplink." }));
    if (L.dhcp && L.dhcp.length) for (const d of L.dhcp) body.appendChild(hinweis({ sev: "info", titel: "DHCP-Server " + d.server, text: "bot " + d.angebot + (d.maske ? " / " + d.maske : "") + (d.gateway ? ", Gateway " + d.gateway : "") + (d.domain ? ", Domäne " + d.domain : "") }));
    if (L.netze && L.netze.length) {
      body.appendChild(h("h4", null, "Netze, die hier sprechen"));
      body.appendChild(h("div", { class: "nw-netze" }, L.netze.slice(0, 6).map(n => h("div", null, h("b", { class: "mono" }, n.netz), " – " + n.geraete + " Gerät(e): ", h("span", { class: "mono small muted" }, n.ips.slice(0, 12).join(", ") + (n.ips.length > 12 ? " …" : ""))))));
      if (L.vorschlag && L.vorschlag.ip) {
        const meins = a.ipv4.some(x => x.herkunft !== "apipa" && x.ip.split(".").slice(0, 3).join(".") === L.vorschlag.ip.split(".").slice(0, 3).join("."));
        if (!meins) body.appendChild(h("div", { class: "row", style: { marginTop: "6px" } },
          h("span", null, "Der Laptop ist nicht in diesem Netz. Vorschlag: ", h("b", { class: "mono" }, L.vorschlag.ip + "/24")),
          btn("Ins Formular übernehmen", "jump", () => { S.form.ip = L.vorschlag.ip; S.form.maske = "24"; S.form.bereich = L.vorschlag.netz; paint("ip"); paint("scan"); toast("Eingetragen – oben unter „Adresse“ als feste oder zusätzliche IP setzen.", "ok"); })));
      }
    }
    if (L.geraete && L.geraete.length) {
      body.appendChild(h("h4", null, "Gehörte Geräte"));
      body.appendChild(h("div", { class: "grid-wrap nw-tab" }, h("table", { class: "grid" },
        h("thead", null, h("tr", null, h("th", null, "MAC"), h("th", null, "Hersteller"), h("th", null, "IP"), h("th", { class: "num" }, "Pakete"), h("th", null, "Hinweise"))),
        h("tbody", null, L.geraete.slice(0, 200).map(g => h("tr", null, h("td", { class: "mono" }, g.mac), h("td", null, g.hersteller || "—", g.ga ? h("span", { class: "badge nw-ga" }, "GA") : null), h("td", { class: "mono" }, g.ips.join(", ")), h("td", { class: "num" }, String(g.pakete)), h("td", { class: "small" }, g.hinweise.join(", "))))))));
    }
  },

  scan(body) {
    const a = cur(); if (!a) return;
    const ip = eigeneIp(a);
    body.appendChild(h("div", { class: "row" },
      h("span", { class: "muted" }, "Bereich"), inp("bereich", "z. B. 192.168.24.0/24", "200px", suchen),
      btn(S.busy.scan ? "Suche …" : "Suchlauf starten", "search", suchen, S.busy.scan ? "" : "accent"),
      h("span", { class: "muted small grow" }, "Schonend: Ping, ARP-Tabelle und BACnet Who-Is" + (ip ? " von " + ip.ip : "") + ". Geräte, die Ping blockieren, erscheinen über ARP trotzdem (nur im eigenen Netz).")));
    const R = S.scan; if (!R) return;
    if (R.laeuft) { body.appendChild(h("div", { class: "row", style: { marginTop: "10px" } }, spin(), "Suche läuft … (ein /24-Netz dauert etwa 10–20 s)")); return; }
    if (!R.ok) { body.appendChild(h("div", { class: "infobar err", style: { marginTop: "10px" } }, icon("error"), h("div", null, R.err))); return; }
    body.appendChild(h("div", { class: "muted small", style: { margin: "8px 0" } }, R.geraete.length + " Gerät(e) gefunden in " + R.ziele + " Adressen (" + String(R.dauer).replace(".", ",") + " s)."));
    if (!R.geraete.length) { body.appendChild(emptyState("search", "Nichts gefunden", "Liegt der Laptop im richtigen Netz? Erst „Lauschen“, dann passende IP setzen.")); return; }
    const rows = [];
    for (const g of R.geraete) {
      const P = S.ports[g.ip];
      rows.push(h("tr", null,
        h("td", { class: "mono" }, g.ip), h("td", null, g.name || (g.bacnet && g.bacnet.name) || ""),
        h("td", { class: "mono small" }, g.mac || "—"), h("td", null, g.hersteller || "—", g.ga ? h("span", { class: "badge nw-ga" }, "GA") : null),
        h("td", { class: "num" }, g.ping ? (g.ms != null ? String(g.ms).replace(".", ",") + " ms" : "ja") : h("span", { class: "muted", title: "Antwortet nicht auf Ping, ist aber über ARP sichtbar" }, "blockt")),
        h("td", { class: "small" }, g.art || ""),
        h("td", { class: "small" }, g.bacnet ? "Gerät " + g.bacnet.inst + (g.bacnet.model ? " · " + g.bacnet.model : "") : ""),
        h("td", null, P ? (P.laeuft ? spin() : P.ok ? (P.offen.length ? P.offen.map(o => h("span", { class: "badge soft nw-port", title: o.name }, String(o.port))) : h("span", { class: "muted small" }, "keine")) : h("span", { class: "small err" }, P.err))
          : btn("Dienste", "search", () => portsVon(g.ip), "sm", "Übliche Ports prüfen (Web, K&P, Modbus, SSH …)"),
          P && P.web ? h("div", { class: "small" }, h("a", { href: "http://" + g.ip + "/", target: "_blank", rel: "noopener" }, P.web.titel || "Weboberfläche"), P.web.server ? h("span", { class: "muted" }, " · " + P.web.server) : null) : null)));
    }
    body.appendChild(h("div", { class: "grid-wrap nw-tab" }, h("table", { class: "grid" },
      h("thead", null, h("tr", null, ["IP", "Name", "MAC", "Hersteller", "Ping", "System (TTL)", "BACnet", "Dienste"].map(t => h("th", null, t)))),
      h("tbody", null, rows))));
  },

  ping(body) {
    body.appendChild(h("div", { class: "row" },
      h("span", { class: "muted" }, "Ziel"), inp("ziel", "IP oder Name", "180px", () => pingen(false)),
      h("span", { class: "muted" }, "Anzahl"), inp("anzahl", "10", "60px"),
      btn(S.busy.ping ? "Pinge …" : "Ping", "swap", () => pingen(false), S.busy.ping ? "" : "accent"),
      btn(S.busy.trace ? "Verfolge …" : "Traceroute", "flow", () => pingen(true))));
    const P = S.ping;
    if (P && !P.ok) body.appendChild(h("div", { class: "infobar err", style: { marginTop: "10px" } }, icon("error"), h("div", null, P.err)));
    if (P && P.ok) {
      const sev = P.empfangen === 0 ? "err" : P.verlust > 0 ? "warn" : "ok";
      body.appendChild(h("div", { class: "nw-big " + sev, style: { marginTop: "10px" } }, h("span", { class: "nw-dot" }),
        P.empfangen + " von " + P.gesendet + " Antworten" + (P.verlust ? " (" + P.verlust + " % Verlust)" : ""),
        P.mittel != null ? h("span", { class: "muted" }, " · " + String(P.min).replace(".", ",") + " / " + String(P.mittel).replace(".", ",") + " / " + String(P.max).replace(".", ",") + " ms") : null));
      if (P.art) body.appendChild(h("div", { class: "small muted" }, "Antwortet wie: " + P.art));
      if (P.verlust > 0 && P.empfangen > 0) body.appendChild(hinweis({ sev: "warn", titel: "Paketverlust", text: "Einzelne Antworten fehlen: gestörte Leitung, überlasteter Port, WLAN-Strecke dazwischen oder das Gerät ist ausgelastet." }));
      body.appendChild(h("pre", { class: "nw-pre" }, P.text));
    }
    const T = S.trace;
    if (T) body.appendChild(T.ok ? h("pre", { class: "nw-pre" }, T.text) : h("div", { class: "infobar err", style: { marginTop: "10px" } }, icon("error"), h("div", null, T.err)));
  }
};

const KARTEN = [
  ["link", "Dose & Kabel", "lan"], ["ampel", "Darf ich hier scannen?", "alert"], ["ip", "Adresse & DHCP", "cpu"],
  ["lauschen", "Lauschen: Switch, VLAN, Nachbarn", "eye"], ["scan", "Suchlauf im Netz", "search"], ["ping", "Ping & Traceroute", "swap"]
];
function paint(key) {
  const el = S.el[key]; if (!el || !document.body.contains(el)) return;
  const body = el.querySelector(".nw-body"); body.innerHTML = "";
  try { RENDER[key](body); } catch (e) { console.error(e); body.appendChild(h("div", { class: "infobar err" }, icon("error"), h("div", null, String(e.message || e)))); }
}
function paintAll() { for (const [k] of KARTEN) paint(k); }

function layout() {
  const root = S._root; if (!root || !document.body.contains(root)) return;
  root.innerHTML = ""; S.el = {};
  if (!S.lokal && !S.demo) {
    root.appendChild(h("div", { class: "infobar warn" }, icon("alert"), h("div", null,
      h("b", null, "Nur über die .exe. "), "Der Netzwerk-Scanner arbeitet über den Hintergrunddienst. Bitte ", h("code", null, "DDC-Werkbank.exe"),
      " starten – sie öffnet die Werkbank unter ", h("code", null, "http://localhost:47902"), ". Als Datei geöffnet darf die Seite den Dienst hierfür nicht nutzen.",
      h("div", { class: "row", style: { marginTop: "10px" } }, btn("Vorführung ansehen", "eye", () => { S.demo = true; store.set("netzDemo", true); start(); })))));
    return;
  }
  if (S.health === "down") {
    root.appendChild(h("div", { class: "infobar warn" }, icon("alert"), h("div", null, h("b", null, "Der Hintergrunddienst läuft nicht. "), "Bitte ", h("code", null, "DDC-Werkbank.exe"), " (Version mit Netzwerk-Scanner) starten.",
      h("div", { class: "row", style: { marginTop: "10px" } }, btn("Erneut prüfen", "clock", start, "accent")))));
    return;
  }
  if (!S.liste) {
    root.appendChild(h("div", { class: "card" }, S.err ? h("div", { class: "infobar err" }, icon("error"), h("div", null, S.err, h("div", { style: { marginTop: "8px" } }, btn("Erneut", "clock", start)))) : h("div", { class: "row" }, spin(), "Lese Netzwerkkarten …")));
    return;
  }
  const opts = S.liste.adapter.map(a => [a.name, a.name + " – " + (a.link ? "Link" : "kein Link") + " · " + ({ ethernet: "LAN", wlan: "WLAN", bluetooth: "Bluetooth" }[a.typ] || a.typ)]);
  root.appendChild(h("div", { class: "card", style: { marginBottom: "12px" } }, h("div", { class: "row" },
    h("span", { class: "muted" }, "Netzwerkkarte:"),
    opts.length ? selectEl(opts, S.sel, v => { S.sel = v; store.set("netzAdapter", v); beobachten(false); S.lauschen = null; S.scan = null; S.ports = {}; S.form.bereich = ""; const ip = eigeneIp(cur()); if (ip) S.form.bereich = netzVon(ip.ip, ip.prefix); layout(); }) : h("b", null, "keine gefunden"),
    btn("Neu einlesen", "clock", () => busy("laden", async () => { await laden(); layout(); })), S.busy.laden ? spin() : null,
    h("span", { class: "grow" }),
    chk("Vorführung", S.demo, v => { S.demo = v; store.set("netzDemo", v); S.lauschen = null; S.scan = null; S.ports = {}; S.ping = null; S.trace = null; S.form.bereich = ""; start(); }))));
  if (S.demo) root.appendChild(h("div", { class: "infobar inf", style: { marginBottom: "12px" } }, icon("info"), h("div", null, "Vorführung mit einem erfundenen GA-Netz – nichts davon ist echt, am Laptop wird nichts geändert.")));
  if (!cur()) { root.appendChild(h("div", { class: "card" }, emptyState("lan", "Keine Netzwerkkarte", "Windows meldet keine physische Netzwerkkarte."))); return; }
  const grid = h("div", { class: "nw-grid" });
  for (const [k, t, i] of KARTEN) { const c = card(k, t, i); c.classList.add("nwk-" + k); S.el[k] = c; grid.appendChild(c); }
  root.appendChild(grid);
  paintAll();
}

async function start() {
  S.liste = null; S.err = ""; S.health = "unknown"; layout();
  if (!S.lokal && !S.demo) return;
  await laden();
  layout();
}

VIEWS.add({
  id: "netzwerk", label: "Netzwerk", icon: "lan", group: 3, order: 330,
  render(root) {
    root.appendChild(pageHead("Netzwerk", "Laptop an die LAN-Dose: Link und Kabel, DHCP, feste IP, Switch/VLAN, wer ist im Netz, Ping. Über den lokalen Dienst."));
    const body = h("div", { class: "page-body" });
    root.appendChild(body);
    S._root = body;
    if (S.liste) layout(); else start();
  }
});
