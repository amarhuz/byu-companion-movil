// La app guardada en el teléfono (docs/16, Fase 1): abre al instante y, sin internet, deja leer lo
// que ya está guardado. Lo de la app (este mismo sitio) se sirve de la caché y, si falta, de la
// red (y se guarda); lo de fuera (la memoria en Supabase, el puente, Canvas) va siempre a la red.
//
// Cada publicación sella aquí su versión (movil/publicar.sh): al cambiar, el teléfono instala la
// nueva, borra la caché vieja y la siguiente pantalla ya va con el código nuevo. Así no se queda
// código viejo mezclado con el nuevo (lo que generó el W06 Devotional roto el 28-11).

const VERSION = '__VERSION__';
const CACHE = 'byu-app-' + VERSION;
const BASE = new URL('./', self.location).href;
// Lo mínimo para abrir sin red; lo demás se guarda al usarse.
const PRECARGA = ['index.html', 'manifest.webmanifest', 'movil/plataforma.js', 'src/ui/tokens.css', 'src/panel/panel.html', 'src/panel/panel.css', 'src/panel/panel.js'].map((p) => BASE + p);

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECARGA)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('byu-app-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== self.location.origin || !u.href.startsWith(BASE)) return;
  // Una pantalla es la misma con cualquier ?id=: se guarda una vez, sin la parte de después del "?".
  const clave = /\.html$|\/$/.test(u.pathname) ? u.origin + u.pathname : req;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(clave);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r.ok && r.type === 'basic') c.put(clave, r.clone()).catch(() => {});
      return r;
    } catch {
      return (await c.match(BASE + 'index.html')) || new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
  })());
});
