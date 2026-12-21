/* The imported file is generated only from the local production build.
   This worker never opens a database, follows a sign-in, or caches an API reply. */
importScripts('/shell-release.js')
const { version, build, routes, assets, bytes, frames } = self.shellRelease
const PREFIX = 'northstar27-shell-'
const RELEASE = PREFIX + version
const origin = self.location.origin
const listed = path => Object.hasOwn(assets, path)
const paths = Object.keys(assets)
const framePaths = [...Object.values(routes), '/offline.html']
const CSP = "default-src 'self'; connect-src 'self' blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
const types = {
  html: ['text/html'],
  js: ['text/javascript', 'application/javascript'],
  mjs: ['text/javascript', 'application/javascript'],
  css: ['text/css'],
  webmanifest: ['application/manifest+json', 'application/json'],
  png: ['image/png'],
  ico: ['image/x-icon', 'image/vnd.microsoft.icon'],
  svg: ['image/svg+xml'],
  woff2: ['font/woff2', 'application/font-woff2'],
  wasm: ['application/wasm'],
  gz: ['application/gzip', 'application/x-gzip'],
  ttf: ['font/ttf', 'application/x-font-ttf', 'application/octet-stream'],
  pfb: ['application/x-font-type1', 'application/octet-stream'],
  bcmap: ['application/octet-stream'],
}
const formats = path => types[path.slice(path.lastIndexOf('.') + 1)]
function allowed(path) {
  const url = new URL(path, origin)
  if (url.origin !== origin || url.pathname !== path || /%(?:2f|5c|2e)/i.test(path)) return false
  return /^\/_next\/static\/[\w./%-]+\.(?:js|css|woff2)$/.test(path) ||
    /^\/reader\/(?:standard_fonts\/)?[\w.-]+\.(?:m?js|wasm|gz|ttf|pfb|bcmap)$/.test(path) ||
    /^\/icons\/[\w-]+\.(?:svg|png|ico)$/.test(path) ||
    /^\/offline(?:-(?:index|plan|plan-month|plan-year|goal|budget|board)-[a-f0-9]{20})?\.html$/.test(path) ||
    path === '/split-vane.svg' || path === '/manifest.webmanifest'
}
const check = valid => { if (!valid) throw Error('Unverified shell resource') }
check(/^[a-f0-9]{20}$/.test(version) && build && paths.length && paths.every(allowed))
check(Object.keys(routes).length === 7 && ['/', '/goal', '/plan', '/plan/month', '/plan/year', '/budget', '/board']
  .every(route => listed(routes[route]) && routes[route].endsWith('.html')))
check(framePaths.length === Object.keys(frames).length &&
  framePaths.every(path => listed(path) && Object.hasOwn(frames, path)))

async function verified(path, source) {
  const mime = formats(path)
  check(source && !source.redirected && source.status === 200 &&
    mime.includes((source.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase()))
  const body = await source.arrayBuffer()
  check(body.byteLength === bytes[path])
  const hash = await crypto.subtle.digest('SHA-256', body)
  check('sha256-' + btoa(String.fromCharCode(...new Uint8Array(hash))) === assets[path])
  // Rebuild a minimal response. Neither private-gate headers nor a redirected
  // URL, cookies, Vary, authentication state or cache metadata are retained.
  const headers = {
    'Content-Type': mime[0] + (mime[0].startsWith('text/') ? '; charset=utf-8' : ''),
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  }
  return new Response(body, { headers })
}

async function obtain(path) {
  if (Object.hasOwn(frames, path)) {
    const bytes = Uint8Array.from(atob(frames[path]), c => c.charCodeAt(0))
    return verified(path, new Response(bytes, { headers: { 'Content-Type': 'text/html' } }))
  }
  const target = new URL(path, origin)
  const response = await fetch(target, {
    cache: 'no-store', mode: 'same-origin', redirect: 'error',
    credentials: 'same-origin', referrerPolicy: 'no-referrer',
  })
  check(response.url === target.href)
  return verified(path, response)
}
async function fromCache(cache, path) {
  try {
    return await verified(path, await cache.match(path))
  } catch {
    return null
  }
}

// Keep memory bounded for OCR and wait for every pending put before cleanup.
async function batch(work) {
  const queue = [...paths]
  const results = await Promise.allSettled(Array.from({length: 5}, async () => {
    while (queue.length) await work(queue.pop())
  }))
  check(results.every(result => result.status === 'fulfilled'))
}
async function complete(repair = false) {
  const cache = await caches.open(RELEASE)
  await batch(async path => {
    if (await fromCache(cache, path)) return
    check(repair)
    await cache.put(path, await obtain(path))
  })
  const keys = await cache.keys()
  check(keys.length === paths.length && keys.every(req => {
    const url = new URL(req.url)
    return url.origin === origin && !url.search && listed(url.pathname)
  }))
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // A new release has its own namespace. Failed replacements cannot delete
    // an active cache, including on a retry with identical release bytes.
    const existed = await caches.has(RELEASE)
    try {
      await complete(true)
    } catch (error) {
      if (!existed) await caches.delete(RELEASE)
      throw error
    }
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    await complete()
    const names = await caches.keys()
    await Promise.all(names.filter(name => name.startsWith(PREFIX) && name !== RELEASE)
      .map(name => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', event => {
  if (event.data === 'ACTIVATE_ON_REQUEST') {
    event.waitUntil(complete().then(() => self.skipWaiting()))
    return
  }
  const action = event.data
  const port = event.ports[0]
  if (!port || !['CHECK_RELEASE', 'REPAIR_RELEASE'].includes(action)) return
  event.waitUntil((async () => {
    try {
      await complete(action === 'REPAIR_RELEASE')
      port.postMessage({ ready: true, build, version })
    } catch {
      port.postMessage({ ready: false, build, version })
    }
  })())
})

// A wake-up is only a hint. An open, unlocked client checks its own account,
// lease and queue, just as it does on foreground and reconnect.
self.addEventListener('sync', event => {
  if (event.tag !== 'northstar-sync') return
  event.waitUntil(self.clients.matchAll({ type: 'window' }).then(clients => {
    for (const client of clients) client.postMessage('northstar-sync')
  }))
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== origin ||
      ['authorization', 'rsc', 'next-router-state-tree', 'range', 'next-action']
        .some(header => request.headers.has(header))) return
  if (request.mode === 'navigate') {
    const route = url.pathname.replace(/\/$/, '') || '/'
    if (!Object.hasOwn(routes, route)) return
    if (url.search && !(url.pathname === '/' && ['?launch=mrr', '?launch=capture', '?launch=expense'].includes(url.search))) return
    event.respondWith((async () => {
      // Respect the site's online gate. Pass through login/denial/redirect
      // responses verbatim and never save one, including HTTP 200 login pages.
      if (self.navigator.onLine !== false) {
        try { return await fetch(request) } catch { /* A transport failure may use the generic frame. */ }
      }
      const cache = await caches.open(RELEASE)
      return await fromCache(cache, routes[route]) || await fromCache(cache, '/offline.html') || Response.error()
    })())
    return
  }
  if (url.search || !listed(url.pathname)) return
  event.respondWith((async () => {
    const cache = await caches.open(RELEASE)
    return await fromCache(cache, url.pathname) || await obtain(url.pathname)
  })().catch(() => Response.error()))
})
