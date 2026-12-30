import test from "node:test";
import assert from "node:assert/strict";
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
