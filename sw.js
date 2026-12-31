// Service Worker for SDR Web PWA — network-first with cache fallback
const CACHE_NAME = "sdr-web-v58";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./vendor/leaflet/leaflet.css",
  "./vendor/leaflet/leaflet.js",
  "./js/app.js",
  "./js/dsp.js",
  "./js/dsp-worker.js",
  "./js/spectrum.js",
  "./js/hackrf.js",
  "./js/rtlsdr.js",
  "./js/usb-stream.js",
  "./js/demo.js",
  "./js/audio.js",
  "./js/wav.js",
  "./js/memories.js",
  "./js/scanner.js",
  "./js/sweep.js",
  "./js/hunter.js",
  "./js/decoders.js",
  "./js/adsb.js",
  "./js/acars.js",
  "./js/ais.js",
  "./js/pocsag.js",
  "./js/dmr.js",
  "./js/dmr-names.js",
  "./js/digital-names.js",
  "./js/four-level.js",
  "./js/p25.js",
  "./js/nxdn.js",
  "./js/ui-digital.js",
  "./js/rs41.js",
  "./js/ft8.js",
  "./js/ft8-message.js",
  "./js/reed-solomon.js",
  "./js/vdl2.js",
  "./js/fsk.js",
  "./js/map.js",
  "./js/ism433.js",
  "./js/ctcss.js",
  "./js/sstv.js",
  "./js/lrpt.js",
  "./js/noaa.js",
  "./js/satellites.js",
  "./js/ui-satellites.js",
  "./vendor/satellite.js/satellite.js",
  "./js/aprs-position.js",
  "./js/dom.js",
  "./js/i18n.js",
  "./js/i18n-dom.js",
  "./js/lang/en.js",
  "./js/lang/es.js",
  "./js/radar-ref.js",
  "./js/coverage.js",
  "./js/antenna-compare.js",
  "./js/ui-coverage.js",
  "./js/ui-antennas.js",
  "./js/reconnect.js",
  "./js/wake-lock.js",
  "./js/recordings.js",
  "./js/recording-store.js",
  "./js/event-log.js",
  "./js/channels.js",
  "./js/ui-channels.js",
  "./js/ui-events.js",
  "./js/settings.js",
  "./js/state.js",
  "./js/version.js",
  "./js/tuning.js",
  "./js/ui-decoders.js",
  "./js/ui-gallery.js",
  "./js/ui-images.js",
  "./js/ui-lrpt.js",
  "./js/ui-memories.js",
  "./js/ui-radar.js",
  "./js/ui-recordings.js",
  "./js/ui-scanner.js",
  "./js/ui-sweep.js",
  "./js/ui-hunter.js",
  "./js/ui-signals.js",
  "./js/diagnostics.js",
  "./js/iq-recorder.js",
  "./js/ppm.js",
  "./js/replay.js",
  "./js/sigmf.js",
  "./js/ui-diagnostics.js",
  "./js/ui-iq.js",
  "./js/ui-ppm.js",
  "./js/noise.js",
  "./js/stereo.js",
  "./js/ui-noise.js",
  "./js/remote-protocol.js",
  "./js/remote-link.js",
  "./js/ui-remote.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

// GitHub Pages lets the browser reuse a file for 10 minutes, which would keep the old
// version, or mix modules of two versions, after an update. So the app's own files are
// always revalidated, and marked so that the page does not reuse them from memory either.
async function fetchFresh(request) {
  const own = new URL(request.url).origin === self.location.origin;
  const res = await fetch(request, own ? { cache: "no-cache" } : undefined);
  if (!res.ok) return res;
  const clone = res.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
  if (!own) return res;
  const headers = new Headers(res.headers);
  headers.set("cache-control", "no-cache");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(fetchFresh(event.request).catch(() => caches.match(event.request)));
});
