// La app guardada en el teléfono (docs/16, Fase 1): abre al instante y, sin internet, deja leer lo
// que ya está guardado. Lo de la app (este mismo sitio) se sirve de la caché; lo de fuera (la
// memoria en Supabase, el puente, Canvas) va siempre a la red.
//
// Cada publicación sella aquí su versión y la lista de sus archivos (movil/publicar.sh). Una versión
// nueva se baja entera, de la red, antes de usarse; si algo falla, sigue la anterior completa y se
// reintenta al abrir. Se estrena al cambiar de pantalla (plataforma.js le avisa), nunca a mitad de
// una: así no se mezcla código viejo con nuevo (lo que generó el W06 Devotional roto el 28-11) ni se
// pierde lo que se está escribiendo.

const VERSION = '6ab41cb';
const CACHE = 'byu-app-' + VERSION;
const BASE = new URL('./', self.location).href;
// Todas las pantallas y su código (sin pdf.js, que se guarda al usarse).
const PRECARGA = ["index.html", "manifest.webmanifest", "movil/arranque-claro.png", "movil/arranque-oscuro.png", "movil/icono-180.png", "movil/icono-512.png", "movil/plataforma.js", "src/core/adjuntos.js", "src/core/anuncio.js", "src/core/avance.js", "src/core/backup.js", "src/core/canvas-api.js", "src/core/canvas-write.js", "src/core/canvas.js", "src/core/carga.js", "src/core/cloud-memory.js", "src/core/conexion.js", "src/core/crawl.js", "src/core/cues.js", "src/core/cursos.js", "src/core/docx.js", "src/core/errores.js", "src/core/historial.js", "src/core/hls.js", "src/core/html-to-md.js", "src/core/juego.js", "src/core/library.js", "src/core/limpieza.js", "src/core/materiales.js", "src/core/mathtext.js", "src/core/messaging.js", "src/core/modelos.js", "src/core/mp4.js", "src/core/orden.js", "src/core/pdf.js", "src/core/preparar.js", "src/core/prompts.js", "src/core/quizcheck.js", "src/core/rubrica.js", "src/core/settings.js", "src/core/sitios.js", "src/core/storage.js", "src/core/titulos.js", "src/core/traduccion.js", "src/core/wav.js", "src/core/xlsx.js", "src/core/xlsxplantilla.js", "src/extract/announcement.js", "src/extract/archivo.js", "src/extract/campos.js", "src/extract/encargo.js", "src/extract/entrega.js", "src/extract/gathering.js", "src/extract/grading.js", "src/extract/juego.js", "src/extract/lector.js", "src/extract/materials.js", "src/extract/message.js", "src/extract/pasos.js", "src/extract/quiz.js", "src/extract/reading.js", "src/extract/responder.js", "src/extract/shared.js", "src/extract/task.js", "src/extract/translate.js", "src/extract/view.css", "src/extract/view.html", "src/extract/view.js", "src/library/library.css", "src/library/library.html", "src/library/library.js", "src/options/options.css", "src/options/options.html", "src/options/options.js", "src/panel/panel.css", "src/panel/panel.html", "src/panel/panel.js", "src/providers/ai-cloud.js", "src/providers/ai-local.js", "src/providers/detector-local.js", "src/providers/errors.js", "src/providers/index.js", "src/providers/transcribe.js", "src/providers/translator-local.js", "src/ui/icons.js", "src/ui/tokens.css"].map((p) => BASE + p);

// Sin red y sin la pantalla guardada (no debería pasar: todo se guarda al instalar).
const SIN_RED = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sin conexión</title>
<body style="font:17px -apple-system,sans-serif;padding:max(48px,env(safe-area-inset-top)) 24px;color:#1d1d1f">
<p>Sin conexión, y esta pantalla aún no está guardada en el teléfono.</p>
<p><a href="${BASE}src/panel/panel.html">Volver a Tareas</a></p></body>`;

self.addEventListener('install', (e) => {
  // De la red, no de la caché del navegador: GitHub Pages deja guardar cada archivo diez minutos, y
  // una versión nueva podía quedarse con un archivo de la anterior hasta la siguiente publicación.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECARGA.map((u) => new Request(u, { cache: 'reload' })))));
});

// plataforma.js avisa al cambiar de pantalla: entonces se estrena la versión que espera.
self.addEventListener('message', (e) => { if (e.data === 'estrenar') self.skipWaiting(); });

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
  // La raíz (donde arranca la app de la pantalla de inicio) es index.html.
  const clave = u.pathname.endsWith('/') ? u.origin + u.pathname + 'index.html' : u.pathname.endsWith('.html') ? u.origin + u.pathname : req;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(clave);
    if (hit) return hit;
    try {
      const r = await fetch(req);
      if (r.ok && r.type === 'basic' && !r.redirected) c.put(clave, r.clone()).catch(() => {});
      return r;
    } catch {
      // Una pantalla sin red: un aviso con la vuelta a Tareas (antes se servía index.html en su
      // lugar y, desde otra carpeta, redirigía a una ruta inexistente una y otra vez).
      if (req.mode === 'navigate') return new Response(SIN_RED, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      return new Response('', { status: 503 });
    }
  })());
});
