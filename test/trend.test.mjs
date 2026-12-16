/* Trendviewer: Ansicht öffnet den eingebetteten Viewer, eine Trenddatei
   (auf die Werkbank geladen) landet dort, PNG-Export enthält die Legende,
   Zustand bleibt beim Wechsel der Ansicht erhalten. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HTML = path.join(ROOT, "DDC-Werkbank", "ui", "DDC-Werkbank.html");
const TREND = path.join(ROOT, "test", "fixtures", "beispiel-trend.xml");

test("Trendviewer: laden, PNG mit Legende, Zustand bleibt", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("file://" + HTML);
    await page.click(".nav-item:has-text('Trendviewer')");
    const fr = page.frameLocator("iframe.trend-frame");
    await fr.locator("text=Keine Datei geladen.").waitFor();
    /* Trenddatei über die Werkbank öffnen → Ansicht Trendviewer, Kanäle da */
    await page.click(".nav-item:has-text('Start')");
    await page.setInputFiles("#fileIn", TREND);
    await fr.locator(".ch-item:has-text('Vorlauftemperatur')").waitFor({ timeout: 10000 });
    assert.equal(await page.isVisible("iframe.trend-frame"), true);
    assert.equal(await fr.locator(".ch-item").count(), 3);
    /* dritten Kanal einschalten */
    await fr.locator(".ch-item:has-text('Pumpe') input[type=checkbox]").check();
    /* PNG: höher als das Diagramm (Legende unten) */
    const [dl] = await Promise.all([page.waitForEvent("download"), fr.locator("#btn-export-png").click()]);
    assert.match(dl.suggestedFilename(), /^trend_.*\.png$/);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "trend-")), dl.suggestedFilename());
    await dl.saveAs(file);
    const png = fs.readFileSync(file);
    const pw = png.readUInt32BE(16), ph = png.readUInt32BE(20);
    const cv = await fr.locator("#chart").evaluate(c => [c.width, c.height]);
    assert.equal(pw, cv[0]);
    assert.ok(ph > cv[1] + 40, "Legende fehlt im PNG (" + ph + " vs " + cv[1] + ")");
    if (process.env.TREND_PNG) fs.copyFileSync(file, process.env.TREND_PNG);
    /* Ansicht wechseln und zurück: Rahmen aus- und wieder eingeblendet, Dateien noch da */
    await page.click(".nav-item:has-text('Start')");
    assert.equal(await page.isVisible("iframe.trend-frame"), false);
    await page.click(".nav-item:has-text('Trendviewer')");
    assert.equal(await page.isVisible("iframe.trend-frame"), true);
    assert.equal(await fr.locator(".ch-item").count(), 3);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
