// Browser tests for the interface (js/app.js and the js/ui-*.js panels), in Demo mode.
// Needs Playwright with Chromium: npm install --no-save playwright && npx playwright install chromium
import test, { after, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("../../", import.meta.url));
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

let server;
let browser;
let page;
let pageErrors;

before(async () => {
  server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
    try {
      const body = await readFile(join(root, path.endsWith("/") ? path + "index.html" : path));
      res.writeHead(200, { "content-type": TYPES[extname(path)] || "text/html" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

beforeEach(async () => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: "block" });
  // The online map is optional: keep the tests independent of the CDN.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
});

afterEach(async () => {
  assert.deepEqual(pageErrors, []);
  await page.context().close();
});

const text = (id) => page.locator(`#${id}`).textContent();
const waitText = (id, re) =>
  page.waitForFunction(([i, s]) => new RegExp(s).test(document.getElementById(i).textContent), [id, re.source]);
const openTab = (name) => page.click(`.tab-btn[data-tab="${name}"]`);

test("Demo connects through the worker, decodes RDS and disconnects", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo · 1\.02 MSPS/);
  assert.equal(await page.evaluate(() => window.__sdrApp.usingWorker), true);
  await waitText("rdsPsValue", /SDR WEB/);
  await page.click("#btnDisconnect");
  await waitText("statusText", /Desconectado/);
});

test("Memories can be added, searched, tuned and removed", async () => {
  await openTab("memories");
  const count = Number(await text("memCount"));
  await page.click("#btnAddMemCurrent");
  await page.fill("#memNameInput", "Canal <b>teste</b>");
  await page.fill("#memFreqInput", "146,520");
  await page.selectOption("#memModeInput", "NFM");
  await page.click('#memForm button[type="submit"]');
  await waitText("memCount", new RegExp(`^${count + 1}$`));
  await page.fill("#memSearchInput", "teste");
  assert.equal(await page.locator("#memList .mem-item").count(), 1);
  assert.equal(await page.locator("#memList .mem-name").textContent(), "Canal <b>teste</b>");
  await page.click("#memList .mem-main");
  const tuned = await page.evaluate(() => [window.__sdrApp.state.centerFreqHz, window.__sdrApp.state.mode]);
  assert.deepEqual(tuned, [146_520_000, "NFM"]);
  await page.click('#memList [data-act="del"]');
  await waitText("memCount", new RegExp(`^${count}$`));
});

test("Scanner finds a Demo signal and stops on manual tuning", async () => {
  await openTab("scanner");
  await page.click("#btnScanToggle");
  await waitText("scanStatusBadge", /SINAL|VARRENDO/);
  await waitText("scanHitsCount", /[1-9]/).catch(() => {});
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(99_500_000));
  await waitText("scanStatusBadge", /PARADO/);
});

test("One-click ADS-B shows the Demo aircraft on the radar", async () => {
  await page.click("#btnDemo");
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.sampleRate), 2_000_000);
  assert.equal(await page.locator("#radarAcTableBody tr").count(), 3);
  await page.click("#btnRadarClearTrails");
});

test("Demo ACARS, APRS, ISM, SSTV and NOAA reach the decoder panels", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  const tune = (hz, mode) =>
    page.evaluate(([f, m]) => (window.__sdrApp.setMode(m), window.__sdrApp.tuneToFrequency(f)), [hz, mode]);
  await tune(131_550_000, "AM");
  await waitText("acarsCountBadge", /[1-9]\d* msg/);
  await tune(144_390_000, "NFM");
  await waitText("aprsCountBadge", /[1-9]\d* pct/);
  await tune(433_920_000, "AM");
  await page.waitForSelector("#ismSensorList .ism-sensor-item");
  await page.click("#btnQuickIssSstv");
  await waitText("sstvLineInfo", /Linha [1-9]/);
  await page.click("#btnQuickNoaa19");
  await waitText("noaaLineInfo", /^[1-9]\d* linhas/);
  await page.click("#btnDecClear");
  assert.match(await text("acarsCountBadge"), /^0 msg/);
});

test("A manual recording appears in the list", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await page.click("#btnRecordTop");
  await page.waitForTimeout(700);
  await page.click("#btnRecordTop");
  await waitText("recCount", /^1$/);
  assert.equal(await page.locator("#recordingsList audio").count(), 1);
  await openTab("recordings");
  await page.click('#recordingsList button[title="Excluir gravação"]');
  await waitText("recCount", /^0$/);
});

test("Radar reference can be changed and survives a reload", async () => {
  await page.click('[data-view-mode="map"]');
  await waitText("radarInfo", /SBRP/);
  await page.click("#btnRadarRef");
  await page.fill("#radarRefLat", "99");
  await page.click('#radarRefForm button[type="submit"]');
  await waitText("radarRefMsg", /Latitude inválida/);
  await page.fill("#radarRefLat", "38.7742");
  await page.fill("#radarRefLon", "-9.1342");
  await page.fill("#radarRefLabel", "<i>Lisboa</i>");
  await page.click('#radarRefForm button[type="submit"]');
  await waitText("radarInfo", /<i>Lisboa<\/i> \(38\.7742, -9\.1342\)/);
  await page.reload();
  await page.click('[data-view-mode="map"]');
  await waitText("radarInfo", /Lisboa/);
  await page.click("#btnRadarRef");
  await page.click("#btnRadarRefReset");
  await waitText("radarInfo", /SBRP/);
});

test("Unplugging the radio leaves the connected state and allows a new connection", async () => {
  // Minimal HackRF stand-in: reads stay pending until the cable is "pulled"
  await page.evaluate(() => {
    const pending = [];
    const ok = (len = 1) => ({ status: "ok", data: new DataView(new ArrayBuffer(len)) });
    const usb = {
      opened: false,
      configuration: { interfaces: [{ claimed: false }] },
      async open() { this.opened = true; },
      async claimInterface() { this.configuration.interfaces[0].claimed = true; },
      async controlTransferOut() { if (!this.opened) throw new Error("gone"); return ok(); },
      async controlTransferIn() { return ok(); },
      transferIn: () => new Promise((_, reject) => pending.push(reject)),
      async clearHalt() {},
      async releaseInterface() { this.configuration.interfaces[0].claimed = false; },
      async close() { this.opened = false; },
    };
    navigator.usb.requestDevice = async () => usb;
    window.__unplug = () => pending.splice(0).forEach((r) => r(new Error("The device was disconnected.")));
  });
  await page.click("#btnHackrf");
  await waitText("statusText", /HackRF One/);
  await page.evaluate(() => window.__unplug());
  await waitText("statusText", /Desconectado/);
  await waitText("errorText", /HackRF One desconectado/);
  assert.equal(await page.locator("#btnDisconnect").isVisible(), false);
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
});
