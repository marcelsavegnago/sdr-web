import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { APP_VERSION } from "../js/version.js";

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");

test("The app, the offline cache and the release notes agree on the version", async () => {
  assert.equal(Number((await read("sw.js")).match(/CACHE_NAME = "sdr-web-v(\d+)"/)[1]), APP_VERSION);
  assert.equal(Number((await read("CHANGELOG.md")).match(/^## Versão (\d+)/m)[1]), APP_VERSION);
});

test("Links inside the manual point to existing sections and files", async () => {
  const manual = await read("MANUAL.md");
  // Same anchors as GitHub: lower case, no punctuation, hyphens for spaces
  const anchors = new Set(
    [...manual.matchAll(/^#+ (.+)$/gm)].map((m) => m[1].toLowerCase().replace(/[^\p{L}\p{N} -]/gu, "").replace(/ /g, "-"))
  );
  for (const [, target] of manual.matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
    if (target.startsWith("#")) assert.ok(anchors.has(target.slice(1)), target);
    else await read(target);
  }
});

test("The page loads no code from other sites, and Leaflet is the published 1.9.4", async () => {
  const html = await read("index.html");
  for (const [tag] of html.matchAll(/<(?:script|link)\b[^>]*>/g)) assert.doesNotMatch(tag, /(?:src|href)="(?:https?:)?\/\//);
  const sw = await read("sw.js");
  // SHA-256 of the files in the npm package leaflet@1.9.4
  const files = {
    "leaflet.js": "20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=",
    "leaflet.css": "p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=",
  };
  for (const [file, hash] of Object.entries(files)) {
    const bytes = await readFile(new URL(`../vendor/leaflet/${file}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("base64"), hash, file);
    assert.ok(html.includes(`"./vendor/leaflet/${file}"`), `${file} missing from index.html`);
    assert.ok(sw.includes(`"./vendor/leaflet/${file}"`), `${file} missing from sw.js`);
  }
});

test("No two elements of the page share an id", async () => {
  const ids = [...(await read("index.html")).matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

test("satellite.js comes with its license and works without internet", async () => {
  assert.match(await read("vendor/satellite.js/LICENSE.md"), /MIT License/);
  assert.ok((await read("sw.js")).includes('"./vendor/satellite.js/satellite.js"'));
  assert.doesNotMatch(await read("vendor/satellite.js/satellite.js"), /\bimport\b[^\n]*from|\bfetch\(/);
});
