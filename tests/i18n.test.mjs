import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { NAV_STATUS, shipTypeName } from "../js/ais.js";
import { EVENT_TYPES } from "../js/event-log.js";
import {
  LANGUAGES, SOURCE_LANGUAGE, detectLanguage, formatNumber, loadLanguageChoice, saveLanguageChoice, setLanguage, t,
} from "../js/i18n.js";
import { SATELLITES } from "../js/satellites.js";
import { DEFAULT_MEMORIES, memoryText, storedMemoryText } from "../js/memories.js";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
const translated = Object.entries(LANGUAGES).filter(([lang]) => lang !== SOURCE_LANGUAGE);

// Names, units and abbreviations that stay the same in every language
const SAME = new RegExp(
  "^([\\d.,\\s\\-+×·—–/():%&=±→●×−🔊＋]|SDR Web|RX-ONLY|HackRF|One|RTL-SDR|R820T|Demo|MHz|kHz|Hz|GHz|dBFS|dB|ms|MSPS|REC|SNR|SQ|CLIP|RDS|ADS-B|SCAN|" +
    "S\\d|WFM|NFM|AM|USB|LSB|CW|Worker|Volume|Squelch|LNA|VGA|OFF|Off|ON|Auto|AUTO|APRS|HAM|VHF|UHF|SSB|Simplex|JSON|CSV|ACARS|AIS|POCSAG|SSTV|NOAA|ISS|FM|" +
    "SBRP|DF17|MSK|baud|msg|PI|PS|WPM|AFSK|AX\\.25|CTCSS|DCS|Martin|Scottie|Robot|PD120|VIS|M1|M2|S1|S2|Classic|Viridis|Turbo|Magma|Visual|Manual|I/Q|SigMF|WinUSB|Linux:|Windows:|" +
    "Android:|Space|M|R|Slant|PNG|Morse|km|SYNC|Language|\\.txt|\\.json|▶|s|Alt|Zoom|↓|←|→|☰|Beacon|raw|via)*$",
  "u"
);

const decode = (s) => s.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"');

async function pageTexts() {
  const html = (await read("index.html")).replace(/<!--[^]*?-->/g, "").replace(/<script[^]*?<\/script>/g, "");
  const out = html.split(/<[^>]+>/);
  for (const [, name, value] of html.matchAll(/\s(title|aria-label|placeholder|href)="([^"]*)"/g)) {
    if (name !== "href" || value.endsWith("/MANUAL.md") || value.endsWith("/CHANGELOG.md")) out.push(value);
  }
  return out.map((s) => decode(s.trim())).filter((s) => !SAME.test(s));
}

async function codeTexts() {
  const files = (await readdir(new URL("../js/", import.meta.url))).filter((f) => f.endsWith(".js"));
  const out = [];
  for (const file of files) {
    if (file === "i18n.js") continue;
    for (const [, literal] of (await read(`js/${file}`)).matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*")/g)) out.push(JSON.parse(literal));
  }
  // Texts kept in lists, translated where they are shown
  out.push(...Object.values(EVENT_TYPES), ...NAV_STATUS, ...Array.from({ length: 100 }, (_, i) => shipTypeName(i)));
  out.push("Geral", "Faixa", ...DEFAULT_MEMORIES.flatMap((m) => [m.name, m.group]));
  out.push(...SATELLITES.flatMap((s) => s.channels.map((c) => c.label)));
  return out.filter((s) => s && !SAME.test(s));
}

const placeholders = (s) => (s.match(/\{\w+\}/g) || []).sort();

for (const [lang, { dictionary }] of translated) {
  test(`Every text of the interface is translated: ${lang}`, async () => {
    const used = new Set([...(await pageTexts()), ...(await codeTexts())]);
    assert.ok(used.size > 300, `only ${used.size} texts found`);
    assert.deepEqual([...used].filter((s) => !Object.hasOwn(dictionary, s)), [], "missing");
    assert.deepEqual(Object.keys(dictionary).filter((s) => !used.has(s)), [], "no longer used");
    for (const [source, text] of Object.entries(dictionary)) {
      assert.ok(text.trim(), source);
      assert.deepEqual(placeholders(text), placeholders(source), source);
    }
  });
}

test("The language follows the browser, with English for the ones we do not have", () => {
  assert.equal(detectLanguage(["pt-PT", "en"]), "pt-BR");
  assert.equal(detectLanguage(["es-419"]), "es");
  assert.equal(detectLanguage(["fr-FR", "es-ES", "en"]), "es");
  assert.equal(detectLanguage(["ja"]), "en");
  assert.equal(detectLanguage([]), "en");
});

test("A language chosen by hand is remembered, and Automatic forgets it", () => {
  const map = new Map();
  const storage = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
  assert.equal(loadLanguageChoice(storage), "auto");
  saveLanguageChoice(storage, "es");
  assert.equal(loadLanguageChoice(storage), "es");
  saveLanguageChoice(storage, "auto");
  assert.equal(map.size, 0);
  assert.equal(loadLanguageChoice({ getItem: () => "xx" }), "auto");
  assert.equal(loadLanguageChoice(null), "auto");
});

test("Texts, numbers and built-in channels change with the language; what the user typed does not", (ctx) => {
  ctx.after(() => setLanguage(SOURCE_LANGUAGE));
  assert.equal(t("Sintonizar {mhz} MHz", { mhz: "99.500" }), "Sintonizar 99.500 MHz");
  setLanguage("en", ["en-GB"]);
  assert.equal(t("Sintonizar {mhz} MHz", { mhz: "99.500" }), "Tune to 99.500 MHz");
  assert.equal(formatNumber(1234.5, 1, 1), "1,234.5");
  assert.equal(memoryText("Aviação"), "Aviation");
  assert.equal(storedMemoryText("Aviation"), "Aviação");
  assert.equal(memoryText("Torre de São Paulo"), "Torre de São Paulo");
  assert.equal(storedMemoryText("Torre de São Paulo"), "Torre de São Paulo");
});
