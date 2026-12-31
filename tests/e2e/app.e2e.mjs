// Browser tests for the interface (js/app.js and the js/ui-*.js panels), in Demo mode.
// Needs Playwright with Chromium: npm install --no-save playwright && npx playwright install chromium
import test, { after, before, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_RADAR_REF } from "../../js/adsb.js";
import { lookAt, toSatrec } from "../../js/satellites.js";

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
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: "block", locale: "pt-BR" });
  // Only the map tiles come from outside: keep the tests independent of them.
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

test("The street map opens with the bundled Leaflet and goes back to the radar", async () => {
  const outside = [];
  page.on("request", (r) => /^https?:\/\/(?!127\.0\.0\.1)/.test(r.url()) && outside.push(r.url()));
  await page.click('.view-btn[data-view-mode="map"]');
  await page.click("#btnRadarEngine");
  await page.waitForSelector("#leafletMap .leaflet-control-zoom");
  assert.ok(outside.length > 0);
  for (const url of outside) assert.match(url, /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
  assert.match(await page.locator("#leafletMap .leaflet-control-attribution").textContent(), /© OpenStreetMap contributors/);
  // leaflet.css is applied
  assert.equal(await page.locator("#leafletMap .leaflet-tile-pane").evaluate((el) => getComputedStyle(el).position), "absolute");
  await page.click("#btnRadarEngine");
  assert.equal(await page.locator("#leafletMap").isVisible(), false);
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
  await waitText("errorText", /Demo, com sinais simulados/);
  await waitText("scanHitsCount", /[1-9]/).catch(() => {});
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(99_500_000));
  await waitText("scanStatusBadge", /PARADO/);
});

async function startSweep(from, to) {
  await openTab("scanner");
  await page.click("#btnScanModeSweep");
  await page.fill("#sweepStartMhz", from);
  await page.fill("#sweepEndMhz", to);
  await page.click("#btnSweepToggle");
}
const radioNow = () =>
  page.evaluate(() => {
    const { state, spectrumView, sweep } = window.__sdrApp;
    const { sampleRate, frequency } = state.device;
    return { sampleRate, frequency, shownHz: spectrumView.centerFreqHz, shownRate: spectrumView.sampleRate, active: sweep.active };
  });

test("The sweep lists the Demo signals, gives the radio back and tunes what is clicked", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  const before = await radioNow();
  await startSweep("144", "147");
  await waitText("scanTopState", /\d%/);
  await waitText("sweepStatus", /Varredura concluída: 144\.0 a 147\.0 MHz/);
  assert.deepEqual(await radioNow(), before);
  assert.equal(await page.locator("#scanTopBadge").isVisible(), false);
  const list = page.locator("#sweepList .hit-item");
  const found = await list.evaluateAll((rows) => rows.map((r) => Number(r.dataset.freqHz)));
  for (const hz of [144_100_000, 145_800_000]) assert.ok(found.some((f) => Math.abs(f - hz) < 3_000), `${hz}: ${found}`);
  assert.deepEqual(found, [...found].sort((a, b) => a - b));
  await page.check("#sweepChannels");
  assert.equal(await list.filter({ hasText: "Beacon CW Demo" }).count(), 0);
  assert.ok((await list.count()) > 0);
  assert.equal(await text("sweepCount"), `${await list.count()} de ${found.length}`);
  await page.uncheck("#sweepChannels");
  const row = list.filter({ hasText: "Beacon CW Demo" });
  await row.click();
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz === 144_100_000 && window.__sdrApp.state.mode === "CW");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#btnSweepCsv")]);
  assert.equal(download.suggestedFilename(), "sdr-web-varredura.csv");
  await openTab("log");
  await page.waitForFunction(() => /Varredura de 144\.0 a 147\.0 MHz/.test(document.getElementById("eventList").textContent));
});

test("Tuning by hand or changing the rate ends the sweep with the radio where the user asked", async () => {
  await page.click("#btnDemo");
  await startSweep("30", "300");
  await page.waitForFunction(() => window.__sdrApp.sweep.results.length > 0);
  await page.click("#btnRecordTop");
  await waitText("errorText", /Pare a varredura/);
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(146_520_000));
  assert.deepEqual(await radioNow(), { sampleRate: 1_024_000, frequency: 146_520_000, shownHz: 146_520_000, shownRate: 1_024_000, active: false });
  await waitText("sweepStatus", /Varredura interrompida/);
  await page.click("#btnSweepToggle");
  await page.waitForFunction(() => window.__sdrApp.sweep.results.length > 0);
  await openTab("radio");
  await page.selectOption("#sampleRateSelect", "2048000");
  await page.waitForFunction(() => !window.__sdrApp.sweep.active && window.__sdrApp.state.device.sampleRate === 2_048_000);
  assert.equal((await radioNow()).frequency, 146_520_000);
  // The scanner takes over, and disconnecting leaves nothing running
  await openTab("scanner");
  await page.click("#btnSweepToggle");
  await page.waitForFunction(() => window.__sdrApp.sweep.results.length > 0);
  await page.click("#btnScanModeMem");
  await page.click("#btnScanToggle");
  await page.waitForFunction(() => window.__sdrApp.scanner.running && !window.__sdrApp.sweep.active);
  await page.click("#btnScanModeSweep");
  await page.click("#btnSweepToggle");
  await page.waitForFunction(() => window.__sdrApp.sweep.results.length > 0 && !window.__sdrApp.scanner.running);
  await page.click("#btnDisconnect");
  await waitText("statusText", /Desconectado/);
  await page.waitForFunction(() => !window.__sdrApp.sweep.active);
});

test("The hunt explains what it finds in the Demo and gives the radio back", async () => {
  await page.click("#btnQuickHunt");
  await waitText("errorText", /a caça está no Demo/);
  const card = (kind) => page.locator(`.hunt-card[data-kind="${kind}"][data-certainty="confirmed"]`);
  await card("fm").filter({ hasText: "SDR WEB" }).waitFor({ timeout: 40_000 });
  await page.click("#btnRecordTop");
  await waitText("errorText", /Pare a caça/);
  await card("aircraft").filter({ hasText: "TAM3510" }).waitFor({ timeout: 40_000 });
  await page.click("#btnHuntToggle");
  await page.waitForFunction(() => !window.__sdrApp.hunter.active);
  const { state } = await page.evaluate(() => ({ state: { ...window.__sdrApp.state, device: null } }));
  assert.deepEqual([state.centerFreqHz, state.mode, state.sampleRate], [99_500_000, "WFM", 1_024_000]);
  assert.deepEqual(await radioNow(), { sampleRate: 1_024_000, frequency: 99_500_000, shownHz: 99_500_000, shownRate: 1_024_000, active: false });
  await waitText("huntStatus", /Caça parada\. As descobertas/);
  // Tuning by hand while it sweeps, and disconnecting
  await page.click("#btnHuntToggle");
  await page.waitForFunction(() => window.__sdrApp.hunter.sweep.results.length > 1);
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(146_520_000));
  assert.deepEqual(await radioNow(), { sampleRate: 1_024_000, frequency: 146_520_000, shownHz: 146_520_000, shownRate: 1_024_000, active: false });
  await card("fm").locator("button.hit-item").click();
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz === 99_500_000 && window.__sdrApp.state.mode === "WFM");
  await page.click("#btnHuntToggle");
  await page.waitForFunction(() => window.__sdrApp.hunter.sweep.results.length > 1);
  await page.click("#btnDisconnect");
  await waitText("statusText", /Desconectado/);
  await page.waitForFunction(() => !window.__sdrApp.hunter.active && window.__sdrApp.state.centerFreqHz === 99_500_000);
});

test("A satellite takes the radio from the hunt, which goes on after the pass", async () => {
  await page.click("#btnDemo");
  await page.click("#btnQuickHunt");
  await page.waitForFunction(() => window.__sdrApp.hunter.sweep.results.length > 1);
  const during = await page.evaluate(async () => {
    const { satellites, state, hunter } = window.__sdrApp;
    const now = Date.now();
    const channel = { id: "x", label: "x", freqHz: 437_550_000, mode: "NFM", bandwidthHz: 16_000 };
    await satellites.follower.start({ sat: { id: "x", name: "X" }, channel, pass: { start: now - 1, end: now + 60_000, peak: now, maxElevation: 40 }, freqAt: () => channel.freqHz }, now);
    return [state.centerFreqHz, state.sampleRate, hunter.active];
  });
  assert.deepEqual(during, [437_550_000, 1_024_000, false]);
  const after = await page.evaluate(async () => {
    const { satellites, hunter } = window.__sdrApp;
    await satellites.follower.stop();
    const { freqHz, mode, sampleRate } = hunter.saved;
    return [hunter.running, freqHz, mode, sampleRate];
  });
  assert.deepEqual(after, [true, 99_500_000, "WFM", 1_024_000]);
});

test("One-click ADS-B shows the Demo aircraft on the radar", async () => {
  await page.click("#btnDemo");
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.sampleRate), 2_000_000);
  assert.equal(await page.locator("#radarAcTableBody tr").count(), 3);
  await page.click("#btnRadarClearTrails");
});

/** Sends ADS-B positions through the same path as decoded frames: one aircraft every 40 degrees. */
const feedAircraft = (frames) =>
  page.evaluate(async (count) => {
    const { destination } = await import("./js/coverage.js");
    const { encodeAdsbDf17, parseAdsbFrame } = await import("./js/adsb.js");
    const { radar } = window.__sdrApp;
    const ref = radar.getReference();
    const out = [];
    for (let i = 0; i < 9; i++) {
      const { lat, lon } = destination(ref.lat, ref.lon, i * 40 + 5, 100 + i * 10);
      for (let k = 0; k < count + i; k++) {
        const bytes = encodeAdsbDf17({ kind: "position", icao: `E4000${i}`, altitudeFt: 30_000, lat, lon, isOdd: k % 2 === 1 });
        out.push(parseAdsbFrame(bytes, Date.now()));
      }
    }
    radar.handleAdsbFrames(out);
  }, frames);

test("The range chart shows each direction, warns before exporting and draws on both maps", async () => {
  await page.click("#btnDemo");
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  await feedAircraft(4);
  await waitText("coverageBadge", /^180 km$/);
  assert.equal(await page.locator("#coverageDefaultRef").isVisible(), true);
  assert.equal(await page.locator("#btnCoverageCsv").isVisible(), false);
  await page.click("#btnCoverageExport");
  assert.match(await text("coverageExportBox"), /revelar onde você mora/);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#btnCoverageCsv")]);
  const csv = await readFile(await download.path(), "utf8");
  assert.match(csv, /^320,330,180,30000$/m);
  const [image] = await Promise.all([page.waitForEvent("download"), page.click("#btnCoveragePng")]);
  assert.equal(image.suggestedFilename(), "sdr-web-alcance.png");
  await page.locator('#coverageChart [data-sector="32"]').hover();
  await waitText("coverageText", /320° – 330° \(noroeste\): 180 km/);
  // The Demo is not kept
  assert.equal(await page.evaluate(() => localStorage.getItem("sdr-web-coverage-v1")), null);
  await page.click("#btnRadarEngine");
  assert.ok(await page.evaluate(() => window.__sdrApp.radarMap._leafletCoverage.getLatLngs()[0].length > 30));
  await page.click("#btnRadarRange");
  assert.equal(await page.evaluate(() => window.__sdrApp.radarMap._leafletCoverage.getLatLngs()[0].length), 0);
  // Another place starts another chart
  await page.click("#btnCoverageRef");
  await page.fill("#radarRefLat", "10");
  await page.click('#radarRefForm button[type="submit"]');
  await page.waitForFunction(() => document.getElementById("coverageDefaultRef").classList.contains("hidden"));
});

test("The range received with a radio survives a reload", async () => {
  await page.click("#btnDemo");
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  await page.evaluate(() => {
    const { state } = window.__sdrApp;
    state.deviceType = "hackrf"; // same samples, as if they came from a radio
    state.device = Object.create(state.device);
  });
  await feedAircraft(4);
  await waitText("coverageBadge", /^180 km$/);
  assert.equal(await page.locator("#coverageSimulated").isVisible(), false);
  await page.reload();
  await openTab("decoders");
  assert.equal(await text("coverageBadge"), "180 km");
  page.once("dialog", (d) => d.accept());
  await page.click("#btnCoverageClear");
  assert.equal(await text("coverageBadge"), "—");
  await page.reload();
  assert.equal(await text("coverageBadge"), "—");
});

test("Comparing antennas alternates them, stops when the gain changes and gives a verdict", async () => {
  await openTab("decoders");
  await page.click("#btnMeasureA");
  await waitText("antennaStatus", /conecte o rádio antes/);
  await page.click("#btnDemo");
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  await page.fill("#antennaNameB", "Antena 6");
  await page.evaluate(() => (document.querySelector("#antennaDuration option").value = "2"));
  await page.selectOption("#antennaDuration", "2");
  const measure = async (letter, frames) => {
    await page.click(`#btnMeasure${letter}`);
    await feedAircraft(frames);
    await page.waitForFunction(() => !document.getElementById("btnMeasureA").disabled);
  };
  await measure("A", 40);
  await waitText("antennaStatus", /troque para Antena 6/);
  await measure("B", 200);
  await waitText("antennaVerdict", /^Indício: Antena 6 recebeu/);
  await measure("A", 40);
  await waitText("antennaVerdict", /^Resultado confiável: Antena 6 recebeu/);
  await page.click("#btnMeasureB");
  await page.evaluate(() => (window.__sdrApp.state.lnaGain = 8));
  await waitText("antennaStatus", /o ganho mudou/);
  assert.match(await text("antennaTable"), /2 \(\d s\)1 \(\d s\)/);
  await page.click("#btnAntennaRestart");
  assert.equal(await page.locator("#antennaTable").isVisible(), false);
  await openTab("log");
  await waitText("eventList", /Comparação de antenas/);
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

test("Demo Meteor-M images are assembled, colored and kept", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.click("#btnQuickLrpt");
  await waitText("lrptBadge", /RECEBENDO/);
  await waitText("lrptInfo", /^(4[89]|[5-9]\d) linhas · canais 1, 2, 4 · \d+ quadros, 0 perdidos/);
  const colors = () =>
    page.evaluate(() => {
      const { data } = document.getElementById("lrptCanvas").getContext("2d").getImageData(0, 8, 1568, 8);
      let gray = 0;
      let lit = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] + data[i + 1] + data[i + 2] > 60) lit++;
        if (data[i] === data[i + 2]) gray++;
      }
      return { gray: gray / (data.length / 4), lit: lit / (data.length / 4) };
    });
  const auto = await colors();
  assert.ok(auto.lit > 0.5 && auto.gray < 0.5, JSON.stringify(auto));
  await page.selectOption("#lrptView", "67");
  assert.equal((await colors()).gray, 1);
  await page.click("#btnLrptClear");
  await page.waitForSelector("#lrptGallery .sstv-kept img");
});

test("Demo ships reach the map, and pager messages their panel", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.click("#btnQuickAis");
  await waitText("aisCountBadge", /^3 navios/);
  await waitText("aisList", /SDRWEB CARGA/);
  await page.click("#btnOpenMapFromAis");
  await waitText("radarCountBadge", /3 navios/);
  await waitText("radarInfo", /MMSI 71000000\d/);
  assert.equal(await page.locator("#radarAcTableBody tr").count(), 3);
  await page.evaluate(() => window.__sdrApp.tuneToMemory(window.__sdrApp.memoryStore.getById("mem-pocsag-dapnet")));
  await waitText("pocsagFeed", /mensagem simulada de pager/);
  await page.click("#btnDecClear");
  assert.match(await text("aisCountBadge"), /^0 navios/);
  assert.match(await text("pocsagCountBadge"), /^0 msg/);
});

test("Demo VDL2 messages reach their panel, with the channel they came from", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.click("#btnQuickVdl2");
  await waitText("vdl2Feed", /PR-GXA · GL1420[\s\S]*SDR WEB DEMO POS FL145/);
  await waitText("vdl2Feed", /solo 2A0001[\s\S]*Estação de solo que atende SBRP, SBSR/);
  await waitText("vdl2Channels", /136\.975: [1-9]/);
  assert.doesNotMatch(await text("vdl2Channels"), /sem leitura/);
  await page.click("#btnDecClear");
  assert.match(await text("vdl2CountBadge"), /^0 msg/);
  assert.match(await text("vdl2Channels"), /^Nenhuma transmissão/);
});

test("The Demo DMR repeater shows its network and who is on the air, without the voice", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.evaluate(() => window.__sdrApp.tuneToMemory({ id: "x", name: "DMR", freqHz: 438_500_000, mode: "NFM", bandwidthHz: 12_500 }));
  await waitText("dmrBadge", /RECEBENDO/);
  await waitText("dmrNetwork", /Rede 42, local 3 · Tier III/);
  assert.equal(await text("dmrColor"), "5");
  await waitText("dmrSlots", /Canal 1: controle da rede\s*Canal 2: alguém falando \(em grupo\)/);
  await waitText("dmrCalls", /fala de \d,\d s/);
  await waitText("dmrCalls", /individual, cifrada, ARC4/);
  await waitText("dmrData", /Pacotes de dados em 438\.5000 MHz: avisos curtos: \d+/);
  await page.click("#btnDecClear");
  assert.equal(await page.isVisible("#dmrCalls"), false);
  assert.equal(await page.isVisible("#dmrData"), false);

  await waitText("dmrTotals", /Falas em 438\.5000 MHz: Canal 2: \d+ \(\d+ (s|min \d+ s)\)/);
  await openTab("radio");
  await page.click("#btnWatchAdd");
  await waitText("watchList", /recebendo · \d+ dB · DMR/);
  await page.waitForTimeout(1000);
  await page.click("#btnDisconnect");
  await waitText("dmrBadge", /SEM SINAL/);
  assert.equal(await text("recCount"), "0");
  // What the Demo showed goes away when another source comes in
  assert.equal(await text("dmrColor"), "5");
  await page.setInputFiles("#iqFileInput", new URL("../captures/adsb-weak.sigmf", import.meta.url).pathname);
  await waitText("dmrColor", /^—$/);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.dmrCalls.length + window.__sdrApp.state.dmrTotals.size + window.__sdrApp.state.dmrData.size), 0);
});

test("The Demo P25 and NXDN networks show who is on the air, without the voice", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  const tune = (name, freqHz) => page.evaluate((m) => window.__sdrApp.tuneToMemory({ id: "x", mode: "NFM", bandwidthHz: 12_500, ...m }), { name, freqHz });
  await tune("P25", 438_200_000);
  await waitText("p25Badge", /RECEBENDO/);
  await waitText("p25Network", /^ABCDE\.123$/);
  assert.equal(await text("p25Code"), "5A1");
  await waitText("p25Site", /^1-4$/);
  await waitText("p25Now", /Agora: alguém falando \(em grupo\)/);
  await waitText("p25Calls", /individual, cifrada, AES-256/);
  await waitText("p25Data", /Pacotes de dados em 438\.2000 MHz: localização \(GPS\): \d+/);
  await tune("NXDN", 438_300_000);
  await waitText("p25Badge", /SEM SINAL/);
  await waitText("nxdnBadge", /RECEBENDO/);
  await waitText("nxdnNetwork", /^42$/);
  assert.equal(await text("nxdnCode"), "7");
  assert.equal(await text("nxdnSite"), "3");
  await waitText("nxdnNow", /Repetidora · 6,25 kHz/);
  await waitText("nxdnCalls", /fala de \d,\d s/);
  await waitText("nxdnTotals", /Falas em 438\.3000 MHz: \d+ \(\d+ s\)/);
  await page.click("#btnDecClear");
  assert.equal(await page.isVisible("#nxdnCalls"), false);
  await page.click("#btnDisconnect");
  await waitText("nxdnBadge", /SEM SINAL/);
});

test("The Demo radiosonde reaches its panel and the map", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.click("#btnQuickSonde");
  await waitText("sondeCountBadge", /^1 sonda/);
  await waitText("sondeList", /X0000001[\s\S]*403\.000 MHz · subindo/);
  await page.click("#btnOpenMapFromSonde");
  await waitText("radarInfo", /X0000001 \(RS41\)/);
  await waitText("radarCountBadge", /1 sonda/);
  assert.equal(await page.locator("#radarAcTableBody tr").count(), 1);
  await page.click("#btnDecClear");
  assert.match(await text("sondeCountBadge"), /^0 sondas/);
});

test("The Demo FT8 stations reach their list and the map", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  await page.selectOption("#ft8DialSelect", "7074000");
  await page.evaluate(() => (window.__sdrApp.setMode("USB"), window.__sdrApp.tuneToFrequency(14_074_000)));
  await waitText("ft8Status", /^Ouvindo/);
  assert.equal(await page.inputValue("#ft8DialSelect"), "14074000"); // follows the radio
  await page.selectOption("#ft8DialSelect", "7074000");
  await page.waitForTimeout(300);
  assert.equal(await page.inputValue("#ft8DialSelect"), "7074000"); // the user's choice stays
  await page.selectOption("#ft8DialSelect", "14074000");
  await page.click("#btnQuickFt8");
  await page.waitForFunction(() => /Q[1-7][A-Z]+/.test(document.getElementById("ft8List").textContent), null, { timeout: 45_000 });
  await waitText("ft8Status", /[1-9]\d* mensagens/);
  assert.match(await text("ft8List"), /[A-R]{2}\d\d · [\d.]+ km · 14\.074 MHz/);
  await page.click("#btnOpenMapFromFt8");
  await waitText("radarCountBadge", /[1-9]\d* FT8/);
  await page.click("#radarAcTableBody tr");
  await waitText("radarInfo", /Q[1-7][A-Z]+ \(FT8\)/);
  await page.click("#btnDecClear");
  assert.match(await text("ft8CountBadge"), /^0 estações/);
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

test("The event log lists, filters, tunes and exports what was decoded", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("log");
  await page.locator("#eventList .hit-item", { hasText: "SDR WEB" }).waitFor();
  await page.click("#btnQuickAdsb");
  await openTab("log");
  await page.selectOption("#eventType", "aircraft");
  await page.locator("#eventList .hit-item", { hasText: /Voo \w+/ }).first().waitFor();
  assert.equal(await page.locator("#eventList .hit-item", { hasText: "Emissora FM" }).count(), 0);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#btnEventExport")]);
  const csv = await readFile(await download.path(), "utf8");
  assert.match(csv, /^\uFEFFdata_utc,tipo/);
  assert.match(csv, /"Avião","1090\.000000"/);

  await page.selectOption("#eventType", "");
  await page.fill("#eventSearch", "emissora 99,5");
  await waitText("eventSummary", /^1 de /);
  await page.click("#eventList .hit-item");
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz + window.__sdrApp.state.offsetHz === 99_500_000);

  // Demo events are not part of the station's log
  await page.reload();
  await openTab("log");
  await waitText("eventSummary", /^0 evento/);
});

test("A watched channel is recorded and logged while another one is tuned", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await page.evaluate(() => {
    window.__sdrApp.memoryStore.add({ name: "VHF", freqHz: 146_520_000, mode: "NFM", bandwidthHz: 12_500, group: "Teste" });
    [...document.querySelectorAll(".mem-item")].find((el) => el.textContent.includes("146.520")).querySelector(".mem-main").click();
  });
  await page.waitForFunction(() => window.__sdrApp.state.mode === "NFM");
  await openTab("radio");
  await page.click("#btnWatchAdd");
  await waitText("watchCount", /^1\/4$/);
  await page.click("#btnWatchAdd"); // the same one again
  await waitText("errorText", /já está sendo vigiado/);

  await page.click("#btnDirectFreq");
  await page.fill("#freqInput", "146.8");
  await page.press("#freqInput", "Enter");
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz + window.__sdrApp.state.offsetHz === 146_800_000);
  await waitText("watchList", /recebendo/);
  await page.waitForTimeout(1500);
  await page.click("#watchList .mem-scan-btn");
  assert.equal(await page.locator("#watchList .mem-scan-btn").getAttribute("aria-pressed"), "true");
  await page.click("#btnDisconnect");
  await waitText("watchList", /sem recepção/);
  await waitText("recCount", /^1$/);
  await openTab("recordings");
  assert.match(await page.locator("#recordingsList").textContent(), /146\.520/);
  await openTab("log");
  await page.selectOption("#eventType", "channel");
  await waitText("eventSummary", /^1 de /);

  await page.reload();
  await waitText("watchCount", /^1\/4$/);
  await openTab("radio");
  await page.click('#watchList button[title="Deixar de vigiar"]');
  await waitText("watchCount", /^0\/4$/);
});

test("Recordings and I/Q captures survive a reload until they are deleted", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("recordings");
  await page.click("#btnRecordIq");
  await page.click("#btnRecordTop");
  await waitText("iqStatus", /Gravando: [1-9]/);
  await page.click("#btnRecordTop");
  await page.click("#btnRecordIq");
  await waitText("iqStatus", /Captura guardada/);
  await waitText("recSummary", /guardados neste navegador/);

  await page.reload();
  await waitText("recCount", /^1$/);
  await openTab("recordings");
  await page.locator("#iqList .rec-item").waitFor();
  const riff = await page.evaluate(async () => (await fetch(document.querySelector("#recordingsList a").href)).text());
  assert.match(riff, /^RIFF/);
  await page.click("#iqList button >> text=Reproduzir");
  await waitText("statusText", /Captura I\/Q/);

  await page.click('#iqList button[title="Excluir captura"]');
  page.once("dialog", (d) => d.accept());
  await page.click("#btnClearRecordings");
  await waitText("recCount", /^0$/);
  // The list empties at once; the disk follows a moment later
  await page.evaluate(async () => {
    const { RecordingStore, RECORDING_KINDS } = await import("./js/recording-store.js");
    const left = async () => (await Promise.all(RECORDING_KINDS.map((k) => new RecordingStore(k).all()))).flat().length;
    while (await left()) await new Promise((r) => setTimeout(r, 50));
  });
  await page.reload();
  await page.waitForTimeout(300);
  assert.equal(await page.locator(".rec-item").count(), 0);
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

test("An unplugged radio is waited for and reconnected with the same settings", async () => {
  // Minimal HackRF stand-in: reads stay pending until the cable is "pulled"
  await page.evaluate(() => {
    const ok = (len = 1) => ({ status: "ok", data: new DataView(new ArrayBuffer(len)) });
    const plugged = [];
    const makeRadio = (serialNumber) => ({
      vendorId: 0x1d50,
      productId: 0x6089,
      serialNumber,
      pending: [],
      requests: [],
      opened: false,
      configuration: { interfaces: [{ claimed: false }] },
      async open() { this.opened = true; },
      async claimInterface() { this.configuration.interfaces[0].claimed = true; },
      async controlTransferOut(setup) {
        if (!this.opened) throw new Error("gone");
        this.requests.push([setup.request, setup.value]);
        return ok();
      },
      async controlTransferIn() { return ok(); },
      transferIn() { return new Promise((_, reject) => this.pending.push(reject)); },
      async clearHalt() {},
      async releaseInterface() { this.configuration.interfaces[0].claimed = false; },
      async close() { this.opened = false; },
    });
    window.__plug = (serial) => plugged.push((window.__radio = makeRadio(serial)));
    window.__unplug = () => plugged.splice(0).forEach((d) => {
      d.pending.forEach((r) => r(new Error("The device was disconnected.")));
    });
    navigator.usb.requestDevice = async () => plugged[0];
    navigator.usb.getDevices = async () => [...plugged];
    window.__plug("A");
  });
  const device = () => page.evaluate(() => window.__sdrApp.state.device?.device === window.__radio);
  await page.click("#btnHackrf");
  await waitText("statusText", /HackRF One/);
  await page.selectOption("#sampleRateSelect", "4000000");
  await waitText("statusText", /4 MSPS/);
  await openTab("scanner");
  await page.click("#btnScanToggle");
  await waitText("btnScanToggle", /Parar Scanner/);

  await page.evaluate(() => window.__unplug());
  await waitText("statusText", /Aguardando o rádio voltar/);
  await waitText("errorText", /HackRF One desconectado às/);
  await waitText("btnScanToggle", /Iniciar Scanner/);
  assert.equal(await page.locator("#btnDisconnect").isVisible(), true);

  await page.evaluate(() => window.__plug("B")); // another radio is not the lost one
  await page.waitForTimeout(2500);
  assert.match(await text("statusText"), /Aguardando/);
  await page.evaluate(() => window.__plug("A"));
  await waitText("statusText", /HackRF One · 4 MSPS/);
  await waitText("btnScanToggle", /Parar Scanner/);
  assert.equal(await device(), true);
  assert.equal(await page.locator("#errorBanner").isVisible(), false);
  // 23 is the antenna power request: it must never come back on by itself
  assert.equal(await page.evaluate(() => window.__radio.requests.some(([r, v]) => r === 23 && v === 1)), false);

  // "Parar" gives up waiting, and another receiver can be used
  await page.evaluate(() => window.__unplug());
  await waitText("statusText", /Aguardando/);
  await page.click("#btnDisconnect");
  await waitText("statusText", /Desconectado/);
  await openTab("log");
  await page.fill("#eventSearch", "radio reconectado hackrf");
  await waitText("eventSummary", /^1 de /);
  await waitText("eventList", /s sem sinal, o rádio não saiu do USB/);
  await page.fill("#eventSearch", "radio desconectado recepcao");
  await waitText("eventList", /\d+ s de recepção.*The device was disconnected/);
  await page.evaluate(() => window.__plug("A"));
  await page.waitForTimeout(2500);
  assert.equal(await text("statusText"), "Desconectado");
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
});

// Dispatch a key with modifiers in the page: the browser's own shortcut must stay free.
const pressSynthetic = (init) =>
  page.evaluate((o) => {
    const e = new KeyboardEvent("keydown", { ...o, bubbles: true, cancelable: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  }, init);

const canvasMatchesBox = (id) =>
  page.waitForFunction((i) => {
    const c = document.getElementById(i);
    const r = c.getBoundingClientRect();
    return r.height > 40 && Math.abs(c.height - r.height) <= 1 && Math.abs(c.width - r.width) <= 1;
  }, id);

test("Browser shortcuts are not captured", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  for (const init of [
    { key: "r", ctrlKey: true },
    { key: "r", metaKey: true },
    { key: "2", ctrlKey: true },
    { key: "-", ctrlKey: true },
    { key: "ArrowLeft", altKey: true },
  ]) {
    assert.equal(await pressSynthetic(init), false, JSON.stringify(init));
  }
  assert.equal(await page.getAttribute("#btnRecordTop", "aria-pressed"), "false");
  assert.equal(await page.evaluate(() => window.__sdrApp.state.mode), "WFM");
});

test("Space presses a button reached with Tab, otherwise pauses the audio visibly", async () => {
  await page.click('.tab-btn[data-tab="memories"]');
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#tab-scanner").isVisible(), true);
  assert.equal(await page.locator("#pausedBanner").isVisible(), false);
  // Clicked with the mouse: the shortcut wins and the button is not pressed again
  await page.click("#btnZoomIn");
  const zoom = await text("zoomLabel");
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#pausedBanner").isVisible(), true);
  assert.equal(await text("zoomLabel"), zoom);
  await page.click("#btnResumeAudio");
  assert.equal(await page.locator("#pausedBanner").isVisible(), false);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.audioPaused), false);
});

test("Changing the mode keeps the decoder and scanner selection highlighted", async () => {
  await page.click('.mode-btn[data-mode="NFM"]');
  assert.deepEqual(
    await page.locator(".mode-btn.active").evaluateAll((els) => els.map((e) => e.textContent)),
    ["NFM", "Memórias", "Auto"]
  );
});

test("Stopping clears the meters and recording needs a radio", async () => {
  await page.click("#btnDemo");
  await waitText("rdsTopPs", /SDR WEB/);
  await page.click("#btnDisconnect");
  await page.waitForTimeout(300); // blocks still in the worker must not bring the values back
  assert.equal(await text("metricSquelch"), "FECHADO");
  assert.equal(await text("smeterLabel"), "S1");
  assert.equal(await page.locator("#rdsTopBadge").isVisible(), false);
  assert.equal(await page.evaluate(() => window.__sdrApp.spectrumView._binsDb), null);
  await page.click("#btnRecordTop");
  await waitText("errorText", /Nada para gravar/);
  assert.equal(await page.getAttribute("#btnRecordTop", "aria-pressed"), "false");
});

test("An invalid frequency is explained and Escape closes the field", async () => {
  for (const value of ["abc", "0.5", "7000", "99.5.1"]) {
    await page.click("#btnDirectFreq");
    await page.fill("#freqInput", value);
    await page.press("#freqInput", "Enter");
    await waitText("errorText", /Frequência inválida/);
    assert.equal(await page.locator("#freqInput").isVisible(), true);
    await page.press("#freqInput", "Escape");
    assert.equal(await page.locator("#freqInput").isVisible(), false);
    assert.equal(await page.locator("#errorBanner").isVisible(), false);
  }
  await page.click("#btnDirectFreq");
  await page.fill("#freqInput", "146,520");
  await page.press("#freqInput", "Enter");
  assert.equal(await page.evaluate(() => window.__sdrApp.state.centerFreqHz), 146_520_000);
});

test("A deleted memory can be restored to its place", async () => {
  await openTab("memories");
  const names = () => page.locator("#memList .mem-name").allTextContents();
  const original = await names();
  await page.locator('#memList [data-act="del"]').nth(2).click();
  assert.equal((await names()).length, original.length - 1);
  await page.click('#memFeedback button:has-text("Desfazer")');
  assert.deepEqual(await names(), original);
});

test("The subtone history keeps each tone on its own channel while scanning", async () => {
  await openTab("scanner");
  await page.selectOption("#scanGroupSelect", "ALL");
  await page.locator("#scanMaxHoldSlider").fill("5");
  await page.click("#btnScanToggle");
  await page.waitForFunction(
    () => {
      const { state, scanner } = window.__sdrApp;
      return scanner.hits.some((h) => h.freqHz === 438_950_000) && state.subtoneHistory.length > 0;
    },
    null,
    { timeout: 60_000 }
  );
  const history = await page.evaluate(() => window.__sdrApp.state.subtoneHistory.map((h) => `${h.freqHz} ${h.label}`));
  const expected = ["146520000 CTCSS 88.5 Hz", "438950000 CTCSS 123.0 Hz"];
  assert.deepEqual([...new Set(history)].filter((h) => !expected.includes(h)), []);
  assert.ok(history.length > 0);
});

test("The scanner options survive a reload", async () => {
  await openTab("scanner");
  await page.check("#scanAutoRecToggle");
  await page.locator("#scanSnrSlider").fill("18");
  await page.locator("#scanSnrSlider").dispatchEvent("change");
  await page.click("#btnScanModeRange");
  await page.fill("#scanStartMhz", "118");
  await page.press("#scanStartMhz", "Tab");
  await page.reload();
  await openTab("scanner");
  assert.equal(await page.locator("#scanAutoRecToggle").isChecked(), true);
  assert.equal(await page.textContent("#scanSnrValue"), "18 dB");
  assert.equal(await page.inputValue("#scanStartMhz"), "118");
  assert.equal(await page.locator("#scanRangeOpts").isVisible(), true);
  const config = await page.evaluate(() => window.__sdrApp.scanner.config);
  assert.deepEqual([config.mode, config.minSnrDb, config.autoRecord], ["range", 18, true]);
});

test("The squelch is automatic until a threshold is chosen", async () => {
  assert.equal(await page.locator("#squelchAutoToggle").isChecked(), true);
  await page.locator("#squelchSlider").fill("-40");
  assert.equal(await page.locator("#squelchAutoToggle").isChecked(), false);
  assert.equal(await page.textContent("#squelchValue"), "-40 dB");
  await page.reload();
  assert.equal(await page.locator("#squelchAutoToggle").isChecked(), false);
  await page.check("#squelchAutoToggle");
  assert.equal(await page.textContent("#squelchValue"), "Automático");
});

test("Closing the page while receiving leaves a summary in the log", async () => {
  await page.evaluate(() => {
    const ok = () => ({ status: "ok", data: new DataView(new ArrayBuffer(1)) });
    const usb = {
      opened: false, configuration: { interfaces: [{ claimed: true }] }, open: async () => (usb.opened = true),
      controlTransferOut: async () => ok(), controlTransferIn: async () => ok(), transferIn: () => new Promise(() => {}),
      claimInterface: async () => {}, releaseInterface: async () => {}, clearHalt: async () => {}, close: async () => {},
    };
    navigator.usb.requestDevice = async () => usb;
  });
  await page.click("#btnHackrf");
  await waitText("statusText", /HackRF One/);
  await page.reload();
  await openTab("log");
  await waitText("eventList", /Página fechada durante a recepção/);
  await waitText("eventList", /s de recepção/);
});

test("Settings and the last channel survive a reload", async () => {
  await page.locator("#volumeSlider").fill("30");
  await page.locator("#squelchSlider").fill("-50");
  await openTab("visual");
  await page.selectOption("#paletteSelect", "magma");
  await openTab("radio");
  await page.click('.preset-btn[data-freq="146520000"]');
  await page.reload();
  const read = () =>
    page.evaluate(() => {
      const { state } = window.__sdrApp;
      const v = (id) => document.getElementById(id).value;
      return [state.centerFreqHz, state.mode, v("volumeSlider"), state.squelchDb, v("squelchSlider"), v("paletteSelect")];
    });
  assert.deepEqual(await read(), [146_520_000, "NFM", "30", -50, "-50", "magma"]);
});

test("Stereo FM is played, recorded in two channels and can be turned off", async () => {
  await page.click("#btnDemo");
  await waitText("stereoStatus", /Estéreo/);
  await page.click("#btnRecordTop");
  await page.waitForTimeout(800);
  await page.click("#btnRecordTop");
  const channels = await page.evaluate(async () => {
    const link = document.querySelector('a[href^="blob:"]');
    return new DataView(await (await fetch(link.href)).arrayBuffer()).getUint16(22, true);
  });
  assert.equal(channels, 2);
  await page.locator("#stereoToggle").uncheck();
  await waitText("stereoStatus", /Mono/);
  await page.click('.mode-btn[data-mode="AM"]');
  assert.equal(await page.locator("#stereoGroup").isVisible(), false);
});

test("Listening filters are applied, shown and remembered", async () => {
  await page.click("#btnDemo");
  await page.selectOption("#nrSelect", "medium");
  await page.selectOption("#blankerSelect", "high");
  assert.equal(await page.locator("#notchSlider").isVisible(), false);
  await page.selectOption("#notchSelect", "manual");
  await page.locator("#notchSlider").fill("2500");
  assert.equal(await page.textContent("#notchValue"), "2500 Hz");
  await page.waitForFunction(() => window.__sdrApp.state.lastMetrics?.notchesHz?.[0] === 2500);
  await waitText("rdsTopPs", /SDR WEB/); // the decoder keeps working
  await page.waitForTimeout(400); // settings are saved with a small delay
  await page.reload();
  const values = await page.evaluate(() => ["nrSelect", "notchSelect", "notchSlider", "blankerSelect"].map((id) => document.getElementById(id).value));
  assert.deepEqual(values, ["medium", "manual", "2500", "high"]);
  assert.equal(await page.locator("#notchSlider").isVisible(), true);
});

test("Keyboard: the digits tune, and the toggles tell their state", async () => {
  const tuned = () => page.evaluate(() => window.__sdrApp.state.centerFreqHz + window.__sdrApp.state.offsetHz);
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(100_000_000));
  const stop = page.locator('#vfoDigits [tabindex="0"]');
  assert.equal(await stop.count(), 1);
  await stop.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await tuned(), 100_001_000);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowDown");
  assert.equal(await tuned(), 99_991_000);
  assert.match(await stop.getAttribute("aria-valuetext"), /99,991 MHz/);
  assert.equal(await stop.count(), 1);

  await page.click('.mode-btn[data-mode="AM"]');
  assert.equal(await page.locator('.mode-btn[data-mode][aria-pressed="true"]').getAttribute("data-mode"), "AM");
  await openTab("memories");
  await page.locator("#memList .mem-main").first().focus();
  await page.keyboard.press("Enter");
  assert.notEqual(await tuned(), 99_991_000);
});

test("The header stays in one line while receiving, down to a small window", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /ms DSP/);
  for (const width of [1366, 1201, 1200, 1059, 961]) {
    await page.setViewportSize({ width, height: 800 });
    const height = await page.locator(".topbar").evaluate((el) => el.offsetHeight);
    assert.ok(height < 60, `${height}px at ${width}px`);
  }
});

test("Phone: the closed panel is out of reach, and Escape or its button closes it", async () => {
  const phone = await browser.newPage({ viewport: { width: 360, height: 640 }, hasTouch: true, isMobile: true, locale: "pt-BR" });
  try {
    await phone.goto(page.url());
    const inert = () => phone.evaluate(() => document.getElementById("sidebar").inert);
    assert.equal(await inert(), true);
    for (const close of [() => phone.keyboard.press("Escape"), () => phone.click("#btnCloseSidebar")]) {
      await phone.click("#btnToggleSidebar");
      assert.equal(await inert(), false);
      await phone.click('.tab-btn[data-tab="help"]');
      await close();
      assert.equal(await inert(), true);
      assert.equal(await phone.evaluate(() => document.activeElement.id), "btnToggleSidebar");
    }
  } finally {
    await phone.close();
  }
});

test("Phone: canvases follow their panels, and everything fits in both orientations", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click("#btnDemo");
  await waitText("rdsTopPs", /SDR WEB/);
  await canvasMatchesBox("spectrumCanvas");
  await canvasMatchesBox("waterfallCanvas");
  assert.equal(await page.locator("#btnHackrf").isVisible(), false);
  await page.click("#btnQuickAdsb");
  await waitText("adsbTopCount", /3/);
  await canvasMatchesBox("radarCanvas");
  for (const [width, height] of [[844, 390], [667, 375], [390, 844], [360, 640]]) {
    await page.setViewportSize({ width, height });
    await page.click('[data-view-mode="split"]');
    await canvasMatchesBox("radarCanvas");
    const bottom = await page.locator(".radar-table-wrap").evaluate((el) => el.getBoundingClientRect().bottom);
    assert.ok(bottom <= height + 1, `${width}x${height}: table ends at ${bottom}`);
  }
});

test("Touch: a pinch zooms without retuning and a tap still tunes", async () => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  const touch = (type, points) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const read = () => page.evaluate(() => [window.__sdrApp.state.offsetHz, window.__sdrApp.spectrumView.zoom]);

  await touch("touchStart", [[500, 600]]);
  await touch("touchMove", [[515, 600]]); // the first finger slips before the second lands
  await touch("touchStart", [[515, 600], [615, 600]]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [[515 - i * 10, 600], [615 + i * 10, 600]]);
  await touch("touchEnd", [[465, 600]]);
  await touch("touchMove", [[300, 600]]); // the finger left behind must not tune
  await touch("touchEnd", []);
  const [offset, zoom] = await read();
  assert.equal(offset, 0);
  assert.ok(Math.abs(zoom - 2) < 0.1, `zoom ${zoom}`);

  await touch("touchStart", [[300, 600]]);
  await touch("touchEnd", []);
  assert.notEqual((await read())[0], 0);
});

test("A raw I/Q capture can be recorded, saved and played back to the decoders", async () => {
  await openTab("recordings");
  await page.click("#btnRecordIq");
  await waitText("errorText", /Nada para gravar/);
  await page.click("#btnDemo");
  await waitText("statusText", /Demo · 1\.02 MSPS/);
  await page.click("#btnRecordIq");
  await waitText("iqStatus", /Gravando: [4-9] s/);
  await page.click("#btnRecordIq");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#iqList a"),
  ]);
  assert.match(download.suggestedFilename(), /^iq_99\.500MHz_\d{8}_\d{6}\.sigmf$/);
  const file = { name: download.suggestedFilename(), mimeType: "", buffer: await readFile(await download.path()) };
  await page.click("#btnDisconnect");
  await waitText("statusText", /Desconectado/);

  await page.evaluate(() => window.__sdrApp.tuneToFrequency(145_000_000));
  await page.setInputFiles("#iqFileInput", file);
  await waitText("statusText", /Captura I\/Q/);
  await waitText("rdsPsValue", /SDR WEB/);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.centerFreqHz), 99_500_000);
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(145_000_000));
  await waitText("errorText", /Esta captura só cobre de 98\.988 a 100\.012 MHz/);
  assert.equal(await page.evaluate(() => window.__sdrApp.state.centerFreqHz), 99_500_000);
  await waitText("iqStatus", /Reprodução concluída/);
  await page.waitForTimeout(1200); // the message stays after the next refresh of the panel
  assert.match(await text("iqStatus"), /Reprodução concluída/);
  await waitText("statusText", /Desconectado/);

  await page.setInputFiles("#iqFileInput", { name: "x.sigmf", mimeType: "", buffer: Buffer.alloc(2048, 7) });
  await waitText("errorText", /não é um SigMF válido/);
});

test("Retuning ends the I/Q recording and keeps what was captured", async () => {
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("recordings");
  await page.click("#btnRecordIq");
  await waitText("iqStatus", /Gravando: [1-9]/);
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(145_800_000));
  await waitText("iqStatus", /a sintonia mudou/);
  assert.equal(await page.locator("#iqList .rec-item").count(), 1);
});

test("HackRF: losses are counted, and the ppm correction is applied and remembered", async () => {
  await page.evaluate(() => {
    window.__freqs = [];
    window.__overruns = 0;
    let slow = 0;
    const usb = {
      opened: false,
      deviceVersionMajor: 1,
      deviceVersionMinor: 0,
      deviceVersionSubminor: 7,
      configuration: { interfaces: [{ claimed: false }] },
      async open() { this.opened = true; },
      async claimInterface() { this.configuration.interfaces[0].claimed = true; },
      async controlTransferOut(setup, data) {
        if (setup.request === 23) (window.__antenna ||= []).push(setup.value);
        if (setup.request === 16) {
          const v = new DataView(data.buffer);
          window.__freqs.push(v.getUint32(0, true) * 1e6 + v.getUint32(4, true));
        }
        return { status: "ok" };
      },
      async controlTransferIn(setup, len) {
        const view = new DataView(new ArrayBuffer(len));
        if (setup.request === 41) view.setUint32(16, window.__overruns, true);
        return { status: "ok", data: view };
      },
      transferIn: (_ep, len) =>
        new Promise((r) => setTimeout(() => r({ status: "ok", data: new DataView(new ArrayBuffer(len)) }), 16 * (1 + (slow++ % 16)))),
      async clearHalt() {},
      async releaseInterface() { this.configuration.interfaces[0].claimed = false; },
      async close() { this.opened = false; },
    };
    navigator.usb.requestDevice = async () => usb;
  });
  assert.equal(await page.locator("#ppmGroup").isVisible(), false);
  await page.evaluate(() => {
    window.__awake = 0;
    navigator.wakeLock.request = async () => {
      window.__awake++;
      return Object.assign(new EventTarget(), { release: async () => window.__awake-- });
    };
  });
  await page.click("#btnHackrf");
  await waitText("statusText", /HackRF One/);
  await waitText("metricLoss", /^0$/);
  assert.equal(await page.evaluate(() => window.__awake), 1);
  await page.click("#keepAwakeToggle");
  await page.waitForFunction(() => window.__awake === 0);
  await page.click("#rxDiagnostics summary");
  await waitText("rxDiagTable", /Estouros no HackRFnenhum/);
  await page.evaluate(() => (window.__overruns = 2));
  await waitText("metricLoss", /falhas?/);
  await waitText("rxDiagTable", /Estouros no HackRF2/);

  await page.fill("#ppmInput", "10");
  await page.press("#ppmInput", "Tab");
  await page.waitForFunction(() => window.__freqs.at(-1) === 99_699_003); // the LO is 200 kHz above
  const tuning = await page.evaluate(() => [window.__sdrApp.state.centerFreqHz, window.__sdrApp.state.offsetHz]);
  assert.deepEqual(tuning, [99_700_000, -200_000]);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("sdr-web-settings-v1") || "{}").ppmHackrf === 10);

  // Antenna power: only after confirming, and off again with the radio
  const antenna = () => page.evaluate(() => [window.__antenna?.at(-1) ?? null, document.getElementById("antennaPowerToggle").checked]);
  assert.deepEqual(await antenna(), [null, false]);
  page.once("dialog", (d) => d.dismiss());
  await page.click("#antennaPowerToggle");
  await waitText("antennaPowerValue", /OFF/);
  assert.deepEqual(await antenna(), [0, false]);
  page.once("dialog", (d) => d.accept());
  await page.click("#antennaPowerToggle");
  await waitText("antennaPowerValue", /ON/);
  assert.deepEqual(await antenna(), [1, true]);
  await page.click("#btnDisconnect");
  await waitText("antennaPowerValue", /OFF/);
  assert.deepEqual(await antenna(), [0, false]);
  await waitText("metricLoss", /falhas?/); // the last report stays available
  await page.reload();
  assert.equal(await page.locator("#metricLoss").textContent(), "—");
});

test("In a short window, the map buttons stay reachable in split view and the header keeps its height", async () => {
  await page.setViewportSize({ width: 1060, height: 658 });
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  const headerHeight = () => page.evaluate(() => document.querySelector(".topbar").offsetHeight);
  const before = await headerHeight();
  await page.click("#btnDirectFreq");
  assert.equal(await headerHeight(), before);
  await page.click("#btnCancelFreq");
  await page.click("#btnQuickAdsb");
  await page.click("#btnRadarRef", { timeout: 3000 }); // fails if something covers it
  assert.equal(await page.locator("#radarRefForm").isVisible(), true);
});

test("After an update, the service worker delivers the new version at once, and the app still opens offline", async () => {
  let version = 1;
  const site = createServer(async (req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    try {
      let body = await readFile(join(root, path.endsWith("/") ? path + "index.html" : path));
      if (path === "/js/tuning.js") body = `${body}\nglobalThis.__version = ${version};`;
      // Same caching as GitHub Pages
      res.writeHead(200, { "content-type": TYPES[extname(path)] || "text/html", "cache-control": "max-age=600" });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((r) => site.listen(0, "127.0.0.1", r));
  const context = await browser.newContext({ locale: "pt-BR" });
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    const tab = await context.newPage();
    const url = `http://127.0.0.1:${site.address().port}/`;
    const open = async () => {
      await tab.goto(url);
      await tab.waitForFunction(() => window.__sdrApp && navigator.serviceWorker.controller);
      return tab.evaluate(() => globalThis.__version);
    };
    assert.equal(await open(), 1);
    await open(); // now every file goes through the worker
    version = 2;
    assert.equal(await open(), 2);
    site.closeAllConnections();
    await new Promise((r) => site.close(r));
    assert.equal(await open(), 2);
    assert.equal(await tab.evaluate(() => window.L?.version), "1.9.4"); // Leaflet works offline too
  } finally {
    await context.close();
    site.close();
  }
});

test("The page follows the browser's language, and changes at once without stopping the reception", async () => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: "block", locale: "fr-FR" });
  try {
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    const other = await context.newPage();
    other.on("pageerror", (err) => pageErrors.push(err.message));
    await other.goto(page.url());
    const content = (id) => other.locator(`#${id}`).textContent();
    // No French: English
    assert.equal(await other.evaluate(() => document.documentElement.lang), "en");
    assert.equal(await content("statusText"), "Disconnected");
    await other.click("#btnDemo");
    await other.click("#btnQuickAdsb");
    await other.waitForFunction(() => document.getElementById("adsbCountBadge").textContent === "3 aircraft");
    await other.click('.tab-btn[data-tab="visual"]');
    await other.selectOption("#languageSelect", "es");
    assert.equal(await content("btnDisconnect"), "Detener");
    assert.equal(await content("adsbCountBadge"), "3 aviones");
    assert.match(await content("radarInfo"), /Radio: \d+ km/);
    assert.match(await content("statusText"), /Demo · 2 MSPS/);
    assert.equal(await other.evaluate(() => window.__sdrApp.state.demoDevicesCreated), 1);
    await other.selectOption("#languageSelect", "pt-BR");
    assert.equal(await content("adsbCountBadge"), "3 aviões");
    assert.equal(await other.getAttribute("#btnMute", "title"), "Mudo (M)");
    await other.selectOption("#languageSelect", "es");
    // The choice is remembered; Automatic goes back to the browser's
    await other.reload();
    await other.waitForFunction(() => document.getElementById("appVersion").textContent.startsWith("Versión"));
    assert.equal(await other.inputValue("#languageSelect"), "es");
    await other.click('.tab-btn[data-tab="memories"]');
    assert.match(await content("memList"), /Aviación/);
    await other.click('.tab-btn[data-tab="visual"]');
    await other.selectOption("#languageSelect", "auto");
    assert.match(await content("memList"), /SBRP Tower/);
  } finally {
    await context.close();
  }
});

/** Made-up elements that put a satellite high over the default position at this moment. */
function overheadCsv(id) {
  const fields = {
    OBJECT_NAME: "TEST", EPOCH: new Date().toISOString().slice(0, -1), MEAN_MOTION: 15.49, ECCENTRICITY: 0.0007, INCLINATION: 51.63,
    RA_OF_ASC_NODE: 0, ARG_OF_PERICENTER: 0, MEAN_ANOMALY: 0, NORAD_CAT_ID: id, BSTAR: 0.0001, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0,
  };
  let best = -90;
  let found;
  for (let node = 0; node < 360; node += 4) {
    for (let anomaly = 0; anomaly < 360; anomaly += 4) {
      const omm = { ...fields, RA_OF_ASC_NODE: node, MEAN_ANOMALY: anomaly };
      const { elevation } = lookAt(toSatrec(omm), DEFAULT_RADAR_REF, Date.now());
      if (elevation > best) [best, found] = [elevation, omm];
    }
  }
  assert.ok(best > 50, String(best));
  return `${Object.keys(found)}\r\n${Object.values(found)}\r\n`;
}

test("Satellites: nothing is asked before it is wanted; a pass is followed alone, keeps its image and gives the radio back", async () => {
  const asked = [];
  await page.context().route(/celestrak\.org/, (route) => {
    const url = new URL(route.request().url());
    asked.push(url.search);
    const id = Number(url.searchParams.get("CATNR"));
    return id === 25544 ? route.fulfill({ body: overheadCsv(id), headers: { "access-control-allow-origin": "*" } }) : route.fulfill({ status: 404 });
  });
  await page.click("#btnDemo");
  await waitText("statusText", /Demo/);
  await openTab("decoders");
  assert.equal(asked.length, 0);
  await page.click("#btnSatLoad");
  await waitText("satBadge", /ISS agora/);
  await waitText("satStatus", /órbita de Meteor-M N2-4, UmKA-1/);
  assert.deepEqual(asked, ["?CATNR=25544&FORMAT=csv", "?CATNR=59051&FORMAT=csv"]);
  const tuned = () => page.evaluate(() => (({ centerFreqHz, offsetHz, mode }) => [centerFreqHz + offsetHz, mode])(window.__sdrApp.state));
  await page.evaluate(() => window.__sdrApp.tuneToFrequency(99_500_000));
  await page.check("#satAutoToggle");
  await waitText("satLiveText", /^ISS: \d+° de altura/);
  assert.deepEqual(await tuned(), [437_550_000, "NFM"]);
  await page.waitForFunction(() => window.__sdrApp.state.sstvLinesDrawn > 60, null, { timeout: 60_000 });
  // The user's own channel is what stays saved
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("sdr-web-settings-v1")).freqHz), 99_500_000);
  await page.click("#btnSatStop");
  await page.waitForFunction(() => window.__sdrApp.state.mode === "WFM");
  assert.deepEqual(await tuned(), [99_500_000, "WFM"]);
  await page.waitForSelector("#sstvGallery img");
  await openTab("log");
  await waitText("eventList", /ISS/);
  assert.match(await text("eventList"), /1 imagem/);
  // Given up by the user: it is not taken again by itself
  await page.waitForTimeout(1500);
  assert.deepEqual(await tuned(), [99_500_000, "WFM"]);
});

// ---- Remote access: two pages, the owner's and the visitor's ----

async function openVisitor() {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, serviceWorkers: "block", locale: "pt-BR" });
  const visitor = await context.newPage();
  visitor.setDefaultTimeout(15_000);
  visitor.on("pageerror", (err) => pageErrors.push(err.message));
  await visitor.addInitScript(() => {
    const Native = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Native {
      constructor(...args) {
        super(...args);
        window.__pc = this;
        window.__ice = args[0].iceServers;
      }
      createDataChannel(label, options) {
        const channel = super.createDataChannel(label, options);
        if (label === "control") window.__control = channel;
        return channel;
      }
    };
  });
  return visitor;
}

const filled = (p, id) => p.waitForFunction((i) => document.getElementById(i).value, id).then(() => p.inputValue(`#${id}`));
const waitOn = (p, id, re) =>
  p.waitForFunction(([i, s]) => new RegExp(s).test(document.getElementById(i).textContent), [id, re.source]);

async function connectRemote(visitor, { control, wan = false }) {
  await page.click("#btnDemo");
  await page.click("#btnRemoteShare");
  if (control) await page.check("#remoteControlToggle");
  if (wan) await page.check("#remoteWanToggle");
  await page.click("#btnRemoteInvite");
  await visitor.goto(await filled(page, "remoteInvite"));
  assert.equal(await visitor.locator("#remoteAnswerWrap").isVisible(), false);
  await visitor.waitForFunction((w) => document.getElementById("remoteWanNote").classList.contains("hidden") !== w, wan);
  await visitor.click("#btnRemoteJoin");
  await page.fill("#remoteAnswerIn", "not an answer");
  await page.click("#btnRemoteAccept");
  await waitText("remoteStatus", /não é a resposta/);
  await page.fill("#remoteAnswerIn", await filled(visitor, "remoteAnswer"));
  await page.click("#btnRemoteAccept");
  await waitOn(visitor, "statusText", /Remoto · Demo/);
}

test("Remote access: the visitor hears and controls the radio, never the antenna power", async () => {
  const visitor = await openVisitor();
  await connectRemote(visitor, { control: true });
  assert.equal(await page.locator("#remoteBanner").isVisible(), true);
  assert.equal(new URL(visitor.url()).hash, "");
  await waitOn(visitor, "rdsTopPs", /SDR WEB/);
  await waitOn(visitor, "stereoStatus", /Estéreo/);
  // Sound arrives, also with the owner's own speakers paused
  await page.click("#btnZoomIn");
  await page.keyboard.press("Space");
  const energy = () =>
    visitor.evaluate(async () => [...(await window.__pc.getStats()).values()].find((s) => s.type === "inbound-rtp").totalAudioEnergy);
  const before = await energy();
  await visitor.waitForFunction(
    async (e) => [...(await window.__pc.getStats()).values()].find((s) => s.type === "inbound-rtp").totalAudioEnergy > e + 0.001,
    before
  );
  for (const id of ["ampToggle", "antennaPowerToggle", "btnRecordTop", "btnQuickAdsb"]) {
    assert.equal(await visitor.locator(`#${id}`).isVisible(), false, id);
  }

  await visitor.click('.mode-btn[data-mode="AM"]');
  await visitor.evaluate(() => window.__sdrApp.tuneToFrequency(119_750_000));
  await page.waitForFunction(() => {
    const s = window.__sdrApp.state;
    return s.mode === "AM" && s.centerFreqHz + s.offsetHz === 119_750_000;
  });
  await visitor.waitForFunction(() => window.__sdrApp.state.centerFreqHz === 119_750_000);
  // Quick steps are not lost while the answers travel
  await visitor.evaluate(async () => {
    const { state, tuneToFrequency } = window.__sdrApp;
    for (let i = 0; i < 10; i++) await tuneToFrequency(state.centerFreqHz + state.offsetHz + 1_000);
  });
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz + window.__sdrApp.state.offsetHz === 119_760_000);

  await page.click("#btnRemoteBannerStop");
  await waitOn(visitor, "statusText", /Desconectado/);
  assert.match(await visitor.textContent("#errorText"), /terminou/);
  // The visitor's own settings come back
  assert.deepEqual(await visitor.evaluate(() => [window.__sdrApp.state.mode, window.__sdrApp.state.centerFreqHz]), ["WFM", 99_500_000]);
  assert.equal(await page.locator("#remoteBanner").isVisible(), false);
  assert.equal(await page.isChecked("#remoteControlToggle"), false);
  await visitor.context().close();
});

test("Remote access: listen only, until the owner allows more", async () => {
  const visitor = await openVisitor();
  await connectRemote(visitor, { control: false });
  await waitOn(visitor, "statusText", /só ouvir/);
  assert.deepEqual(await visitor.evaluate(() => window.__ice), []); // no outside service unless asked
  await visitor.click('.mode-btn[data-mode="AM"]');
  await waitOn(visitor, "errorText", /só permitiu ouvir/);
  assert.equal(await visitor.evaluate(() => window.__sdrApp.state.mode), "WFM");
  assert.equal(await page.evaluate(() => window.__sdrApp.state.mode), "WFM");
  await page.click("#btnRemoteShare");
  await page.check("#remoteControlToggle");
  await visitor.waitForFunction(() => !/só ouvir/.test(document.getElementById("statusText").textContent));
  assert.equal(await visitor.locator("#errorBanner").isVisible(), false);
  await visitor.click('.mode-btn[data-mode="AM"]');
  await page.waitForFunction(() => window.__sdrApp.state.mode === "AM");
  // The visitor leaves
  await visitor.click("#btnDisconnect");
  await waitText("remoteState", /Desligado/);
  await visitor.context().close();
});

test("Remote access: hostile messages change nothing, and an answer is good for one invitation", async () => {
  const visitor = await openVisitor();
  await connectRemote(visitor, { control: true });
  const oldAnswer = await visitor.inputValue("#remoteAnswer");
  const before = await page.evaluate(() => JSON.stringify([document.title, window.__sdrApp.state.mode, window.__sdrApp.state.sampleRate]));
  await visitor.evaluate(() => {
    const send = (m) => window.__control.send(typeof m === "string" ? m : JSON.stringify(m));
    send("{");
    send("x".repeat(100_000));
    send({ type: "set", seq: 1, set: { mode: "<img src=x onerror=alert(1)>", freqHz: "1e8", lnaGain: 999, sampleRate: 8e6, __proto__: { amp: true } } });
    send({ type: "set", seq: 2, set: { amp: true, antennaPower: true, antennaPowerToggle: true, ampToggle: true } });
    window.__control.send(new Uint8Array(1000));
    for (let i = 3; i < 500; i++) send({ type: "set", seq: i, set: { freqHz: 100_000_000 + i * 1_000 } });
  });
  await page.waitForFunction(() => window.__sdrApp.state.centerFreqHz + window.__sdrApp.state.offsetHz === 100_499_000);
  assert.equal(await page.evaluate(() => JSON.stringify([document.title, window.__sdrApp.state.mode, window.__sdrApp.state.sampleRate])), before);
  assert.deepEqual(await page.evaluate(() => ["ampToggle", "antennaPowerToggle"].map((id) => document.getElementById(id).checked)), [false, false]);
  await page.click("#btnRemoteBannerStop");
  await page.click("#btnRemoteShare");
  await page.click("#btnRemoteInvite");
  await filled(page, "remoteInvite");
  await page.fill("#remoteAnswerIn", oldAnswer);
  await page.click("#btnRemoteAccept");
  await waitText("remoteStatus", /não é a resposta/);
  await visitor.context().close();
});

test("Remote access: sharing outside the network asks the address server, and says so to the visitor", async () => {
  const visitor = await openVisitor();
  await connectRemote(visitor, { control: false, wan: true });
  assert.deepEqual(await visitor.evaluate(() => window.__ice), [{ urls: "stun:stun.cloudflare.com:3478" }]);
  await visitor.context().close();
});
