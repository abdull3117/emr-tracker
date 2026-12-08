// EMR Tracker service worker: only here so the tracker can be installed as an app.
// It caches NOTHING and does not handle any requests, so the app always loads
// the live page and live data straight from the network, exactly like the browser.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
