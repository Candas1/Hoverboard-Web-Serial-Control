// Minimal service worker: browsers need one to install the page as an app.
// It caches nothing, every request goes to the network as without it.
self.addEventListener('fetch', function(event) {
  event.respondWith(fetch(event.request));
});
