import { FORMATS, VIEWS } from "../core/ext.js";
import { h } from "../core/util.js";
import SRC from "./trendviewer.html";

/* =========================================================================
   Trendviewer – Trenddateien (.xml mit Wurzel <TREND>) als Kurven anzeigen,
   zoomen, als PNG (mit Legende) oder CSV speichern.
   Der Viewer (trendviewer.html) läuft unverändert in einem eingebetteten
   Rahmen. Der Rahmen bleibt beim Wechsel der Ansicht bestehen (über dem
   Inhaltsbereich eingeblendet), damit geladene Dateien, Zoom und Farben
   erhalten bleiben. Trenddateien, die auf die Werkbank gezogen oder über
   „Öffnen“ geladen werden, landen ebenfalls hier.
   ========================================================================= */
let host = null, frame = null, slot = null, ready = false;
const queue = [];

function ensure() {
  if (host) return;
  frame = h("iframe", { class: "trend-frame", title: "Trendviewer" });
  frame.srcdoc = SRC;
  host = h("div", { class: "trend-host", style: { display: "none" } }, frame);
  document.body.appendChild(host);
  window.addEventListener("message", e => {
    if (e.source !== frame.contentWindow || !e.data || e.data.type !== "trend-ready") return;
    ready = true;
    for (const m of queue.splice(0)) send(m);
  });
  window.addEventListener("resize", place);
  new ResizeObserver(place).observe(document.body);
  /* Andere Ansicht aufgebaut → Platzhalter weg → Rahmen ausblenden */
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
}
function send(m) { if (ready) frame.contentWindow.postMessage(m, "*"); else queue.push(m); }
function place() {
  if (!host) return;
  if (!slot || !slot.isConnected) { if (host.style.display !== "none") host.style.display = "none"; return; }
  const r = slot.getBoundingClientRect();
  const st = { display: "", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" };
  for (const k in st) if (host.style[k] !== st[k]) host.style[k] = st[k];
}

/* Für Tests/Erweiterungen: Trenddatei in den Viewer geben */
export function trendLoad(text, name) { ensure(); send({ type: "trend-load", text, name }); }

VIEWS.add({
  id: "trend", label: "Trendviewer", icon: "trend", group: 4, order: 410,
  render(root) {
    ensure();
    slot = h("div", { class: "page-body flush trend-slot" });
    root.appendChild(slot);
    requestAnimationFrame(place);
    place();
  }
});

FORMATS.add({
  id: "trend", label: "Trenddatei", icon: "trend", exts: ["xml"], order: 5,
  desc: "*.xml mit <TREND> – Trendaufzeichnung einer Zentrale, öffnet sich im Trendviewer.",
  sniff: (name, head) => /<TREND[\s>]/.test(head),
  open(text, f) { trendLoad(text, f.name); return { view: "trend", msg: "„" + f.name + "“ im Trendviewer geöffnet." }; }
});
