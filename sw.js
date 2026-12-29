// Service Worker for SDR Web PWA — network-first with cache fallback
const CACHE_NAME = "sdr-web-v20";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./icons/icon.svg",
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
  "./js/decoders.js",
  "./js/adsb.js",
  "./js/acars.js",
  "./js/map.js",
  "./js/ism433.js",
  "./js/ctcss.js",
  "./js/sstv.js",
  "./js/noaa.js",
  "./js/aprs-position.js",
  "./js/dom.js",
  "./js/radar-ref.js",
  "./js/recordings.js",
  "./js/recording-store.js",
  "./js/settings.js",
  "./js/state.js",
  "./js/tuning.js",
  "./js/ui-decoders.js",
  "./js/ui-images.js",
  "./js/ui-memories.js",
  "./js/ui-radar.js",
  "./js/ui-recordings.js",
  "./js/ui-scanner.js",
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

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
