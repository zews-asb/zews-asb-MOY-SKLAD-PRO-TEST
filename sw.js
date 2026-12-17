// The build replaces these literals with the cache revision and asset list.
const prefix = 'sklad:' + self.registration.scope + ':'
const cacheName = prefix + '4dfaeb0cfad8527c'
const appVersion = '0.7.0-alpha.3'
const assets = ["app.js","catalog-view.js","catalog.js","cloud.js","icon192.png","icon512.png","index.html","inventory-product.js","inventory.js","launch.js","manifest.webmanifest","offline-ready.js","places-view.js","places.js","start.js","stock-custody.js","stock-explorer.js","stock-format.js","stock-home.js","stock-journal.js","stock-operations.js","stock-replica.js","stock-view.js","stock.js","store.js","style.css","sync-center.js","version.js","zxing-browser.js"].map(path => new URL(path, self.registration.scope).href)
const entry = new URL('index.html', self.registration.scope).href
const start = new URL('./', self.registration.scope)
const entryPath = new URL(entry).pathname
const appBundles = assets.filter(url => new URL(url).pathname.startsWith(start.pathname + 'assets/')
  && url.endsWith('.js'))

async function saveAssets(cache, urls) {
  for (const url of urls) {
    // Request the actual launch URL. Static hosts may redirect /index.html.
    const target = new URL(url === entry ? start.href : url)
    if (url === entry) target.searchParams.set('__sklad_revision', cacheName.slice(prefix.length))
    const response = await fetch(target.href, {cache:'no-store',credentials:'same-origin'})
    if (!response.ok || response.type === 'opaque') throw Error('Не удалось загрузить ' + url)
    const html = response.headers.get('Content-Type')?.includes('text/html')
    if (url === entry) {
      const markup = await response.clone().text()
      if (!markup.includes('id="offline-status"') ||
          !markup.includes('<meta name="app-version" content="'+appVersion+'">') ||
          !markup.includes('<meta name="app-revision" content="'+cacheName.slice(prefix.length)+'">') ||
          (appBundles.length && !appBundles.some(bundle => markup.includes(new URL(bundle).pathname.split('/').pop())))) {
        throw Error('Получена стартовая страница другой версии')
      }
    }
    if (url !== entry && html) throw Error('Вместо файла приложения получена страница входа')
    // A redirected response cannot always be replayed for a navigation.
    await cache.put(url, response.redirected ? new Response(response.body, {headers:response.headers,status:response.status}) : response)
  }
}

self.addEventListener('install', event => event.waitUntil((async () => {
  await saveAssets(await caches.open(cacheName), assets)
  await self.skipWaiting()
})()))

self.addEventListener('activate', event => event.waitUntil((async () => {
  await self.clients.claim()
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
  }
})()))

self.addEventListener('fetch', event => {
  const req = event.request
  const url = new URL(req.url)
  if (req.method !== 'GET' || url.origin !== start.origin) return
  const launch = req.mode === 'navigate' && [start.pathname,entryPath].includes(url.pathname)
  if (!launch && !assets.includes(url.href)) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    return await cache.match(launch ? entry : req) || fetch(req)
  })())
})

self.addEventListener('message', event => {
  if (event.data !== 'verify-offline' || !event.ports[0]) return
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    const keys = new Set((await cache.keys()).map(request => request.url))
    try {
      await saveAssets(cache, assets.filter(url => !keys.has(url)))
      event.ports[0].postMessage({ready:true,version:appVersion,revision:cacheName.slice(prefix.length)})
    } catch {
      event.ports[0].postMessage({ready:false})
    }
  })())
})
