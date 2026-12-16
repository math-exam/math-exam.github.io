var CACHE_NAME = 'mathpath-__BUILD_ID__';
var ASSETS = [
  './',
  './index.html',
  './admin.html',
  './session.html',
  './privacy.html',
  './terms.html',
  './manifest.json',
  './index.js',
  './admin.js',
  './session.js',
  './styles.css',
  './bank.json',
  './papers.json'
];

function log(t) {
  try {
    console.log('[sw]', t);
  } catch (t) {}
}

self.addEventListener('install', function (evt) {
  log('install: starting, CACHE_NAME=' + CACHE_NAME);
  evt.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(function (cache) {
        log('caching ' + ASSETS.length + ' assets');
        return Promise.all(
          ASSETS.map(function (url) {
            return cache
              .add(url)
              .then(function () {
                log('cached: ' + url);
              })
              .catch(function (err) {
                log('cache FAILED: ' + url + ' - ' + err);
              });
          })
        );
      })
      .then(function () {
        log('install: complete');
      })
  );
});

self.addEventListener('activate', function (evt) {
  log('activate: starting');
  evt.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys.map(function (key) {
            if (key !== CACHE_NAME) {
              log('deleting old cache: ' + key);
              return caches.delete(key);
            }
          })
        );
      })
      .then(function () {
        log('activate: clients.claim()');
        return self.clients.claim();
      })
  );
});

self.addEventListener('fetch', function (evt) {
  evt.respondWith(
    caches
      .open(CACHE_NAME)
      .then(function (cache) {
        return cache.match(evt.request).then(function (cached) {
          if (cached) return cached;
          return fetch(evt.request).then(function (res) {
            if (!res || res.status !== 200 || res.type !== 'basic') return res;
            cache.put(evt.request, res.clone());
            return res;
          });
        });
      })
      .catch(function () {
        return new Response('Offline', { status: 503 });
      })
  );
});

self.addEventListener('message', function (evt) {
  var data = evt.data;
  if (data && data.type === 'SKIP_WAITING') {
    log('SKIP_WAITING received');
    self.skipWaiting();
  }
});
