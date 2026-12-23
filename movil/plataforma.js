// La plataforma del teléfono (docs/14-movil.md). Se carga antes que nada en cada página de la
// app y pone un `chrome` de imitación para que las mismas pantallas de la extensión (Qué toca,
// la vista de la tarea, Guardado) funcionen en Safari del iPhone:
//   - chrome.storage.local: IndexedDB del teléfono, sincronizado con la memoria en la nube
//     (el mismo código que usa la extensión: core/cloud-memory.js).
//   - chrome.runtime.sendMessage / connect: lo que en la extensión resuelven el worker y el
//     documento offscreen (IA, traducir, la nube) se resuelve aquí.
//   - fetch a sitios de fuera (Canvas, páginas de BYU, la IA): por el puente byu-puente.
// Script clásico (no módulo): tiene que estar listo antes de que carguen los módulos.
(() => {
  if (globalThis.chrome?.runtime?.id) return; // dentro de la extensión de verdad: nada que hacer

  const RAIZ = new URL('..', document.currentScript.src).href; // la raíz de la app publicada
  const CONEXION = 'byu-conexion'; // { url, key, token }: lo único guardado fuera de IndexedDB
  const DIR = 'byu-dir'; // sessionStorage: 'atras' si la pantalla que llega es una vuelta (Fase 3)

  const conexion = () => { try { return JSON.parse(localStorage.getItem(CONEXION) || 'null'); } catch { return null; } };

  // Para el diseño: html.movil (en el teléfono) y html.app (abierta desde el icono de inicio).
  document.documentElement.classList.add('movil');
  if (navigator.standalone || matchMedia('(display-mode: standalone)').matches) document.documentElement.classList.add('app');

  // ---------- Almacén: IndexedDB clave → valor ----------
  let dbp = null;
  const db = () => (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('byu-companion', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => {
    const d = await db();
    return new Promise((res, rej) => {
      const t = d.transaction('kv', mode);
      const out = fn(t.objectStore('kv'));
      t.oncomplete = () => res(out?.result ?? out);
      t.onerror = () => rej(t.error);
    });
  };
  async function getAll() {
    const d = await db();
    return new Promise((res, rej) => {
      const out = {};
      const req = d.transaction('kv').objectStore('kv').openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return res(out); out[c.key] = c.value; c.continue(); };
      req.onerror = () => rej(req.error);
    });
  }
  async function getKeys(keys) {
    const d = await db();
    const st = d.transaction('kv').objectStore('kv');
    const vals = await Promise.all(keys.map((k) => new Promise((res) => { const r = st.get(k); r.onsuccess = () => res(r.result); r.onerror = () => res(undefined); })));
    const out = {};
    keys.forEach((k, i) => { if (vals[i] !== undefined) out[k] = vals[i]; });
    return out;
  }

  const oyentes = new Set();
  const avisar = (changes) => { for (const f of oyentes) { try { f(changes, 'local'); } catch (err) { console.error(err); } } };

  // En el teléfono la IA siempre va a la nube por el puente, que pone la clave real. Las pantallas
  // deciden "nube o local" por si hay clave (heavyProvider): sin esta marca creían estar con la IA
  // local y le pedían a la nube respuestas recortadas, y la memoria subía sin vectores.
  const conPuente = (out) => {
    const todo = out.__todo;
    delete out.__todo;
    if (!conexion() || !('settings' in out || todo)) return out;
    const s = out.settings || {};
    if (!s.cloud?.apiKey) out.settings = { ...s, cloud: { ...(s.cloud || {}), apiKey: 'puente' } };
    return out;
  };
  const local = {
    async get(q) {
      if (q == null) return conPuente({ ...(await getAll()), __todo: true });
      if (typeof q === 'string') return conPuente(await getKeys([q]).then((o) => (q === 'settings' && !o.settings ? { settings: {} } : o)));
      if (Array.isArray(q)) return conPuente(await getKeys(q).then((o) => (q.includes('settings') && !o.settings ? { ...o, settings: {} } : o)));
      const got = await getKeys(Object.keys(q));
      return conPuente({ ...q, ...got });
    },
    // Como Chrome: solo se avisa de lo que de verdad cambió (guardar lo mismo no es un cambio).
    // Si no, un oyente que vuelve a guardar al enterarse entra en bucle y la lista se redibuja de más.
    async set(items) {
      const antes = await getKeys(Object.keys(items));
      await tx('readwrite', (st) => { for (const [k, v] of Object.entries(items)) st.put(structuredClone(v), k); });
      const changes = {};
      for (const [k, v] of Object.entries(items)) if (JSON.stringify(antes[k]) !== JSON.stringify(v)) changes[k] = { oldValue: antes[k], newValue: v };
      if (!Object.keys(changes).length) return;
      avisar(changes);
      if (Object.keys(changes).some(k => /^(extract:|captions:|library$|readMarks$)/.test(k))) await alCambiar(Object.keys(changes));
    },
    async remove(keys) {
      const ks = Array.isArray(keys) ? keys : [keys];
      const antes = await getKeys(ks);
      await tx('readwrite', (st) => { for (const k of ks) st.delete(k); });
      const changes = {};
      for (const k of ks) if (antes[k] !== undefined) changes[k] = { oldValue: antes[k] };
      if (!Object.keys(changes).length) return;
      avisar(changes);
      if (Object.keys(changes).some(k => /^(extract:|captions:|library$|readMarks$)/.test(k))) await alCambiar(Object.keys(changes));
    },
    async getBytesInUse() { return new Blob([JSON.stringify(await getAll())]).size; }
  };
  const sesion = new Map();
  const session = {
    async get(q) { const ks = q == null ? [...sesion.keys()] : typeof q === 'string' ? [q] : Array.isArray(q) ? q : Object.keys(q); const o = {}; for (const k of ks) if (sesion.has(k)) o[k] = sesion.get(k); return q && typeof q === 'object' && !Array.isArray(q) ? { ...q, ...o } : o; },
    async set(items) { for (const [k, v] of Object.entries(items)) sesion.set(k, v); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) sesion.delete(k); }
  };

  // ---------- Sincronización con la memoria en la nube (core/cloud-memory.js) ----------
  let memoria = null;
  const memoriaP = () => (memoria ||= import(RAIZ + 'src/core/cloud-memory.js'));
  let bajando = false;
  const duranteBajada = new Set();
  let subirTimer = null;
  async function alCambiar(keys) {
    // Lo que baja de la nube no vuelve a subir. Pero la pantalla también guarda mientras baja
    // (abrir una tarea, marcar leída): esas claves se apartan y, al terminar, se suben las que
    // no son lo que trajo la nube. Antes se perdían sin subir.
    if (bajando) { for (const k of keys) duranteBajada.add(k); return; }
    const m = await memoriaP();
    // Solo lo que es memoria. Sin este filtro, apuntar "pendiente" (que también se guarda)
    // contaba como otro cambio y volvía a empezar sin fin: el 27-11 colgaba el iPhone
    // (10.000 escrituras en 3 s tras guardar una sola cosa) y nada se subía solo.
    const mem = keys.filter(m.isMemoryKey);
    if (!mem.length) return;
    await m.markDirty(mem);
    clearTimeout(subirTimer);
    subirTimer = setTimeout(() => m.push().catch((err) => console.warn('[BYU Companion] subir:', err?.message)), 2500);
  }
  let ultimaSync = 0;
  // Una sola sincronización a la vez: si dos se pisaran, la que termina antes apagaría "bajando"
  // y lo que trae la otra se tomaría por cambios propios (se volvería a subir, con sus vectores).
  let enCurso = null;
  const sincronizar = (reintentar = false) => (enCurso ||= sincronizarYa(reintentar).finally(() => { enCurso = null; }));
  async function sincronizarYa(reintentar) {
    ultimaSync = Date.now();
    const m = await memoriaP();
    let down = 0;
    const abierta = paginaAbierta();
    const antes = abierta ? JSON.stringify((await getKeys([abierta]))[abierta] ?? null) : '';
    bajando = true;
    let error;
    try { down = await m.pull(); } catch (err) { error = err; } finally { bajando = false; }
    if (duranteBajada.size) {
      const ks = [...duranteBajada].filter(m.isMemoryKey);
      duranteBajada.clear();
      const { cloudSync: st } = await getKeys(['cloudSync']);
      const vals = await getKeys(ks);
      const propias = ks.filter((k) => !m.fromPull(st, k, vals[k]));
      if (propias.length) await m.markDirty(propias);
    }
    if (error) throw error;
    if (abierta && !document.activeElement?.matches('input, textarea, [contenteditable]')) await alDia(m, abierta, antes);
    const up = await m.push({ reintentar });
    m.indexar().catch(() => {});
    return { configured: true, down, up, ...(await m.status()) };
  }

  // La página abierta al día: si la nube trajo una versión nueva de esta misma página (la hizo
  // la computadora), se vuelve a pintar; si otra la reemplazó (misma dirección, otro id: la
  // copia rota del W06 Devotional, 28-11), se abre la buena. Solo cuenta lo que trajo la nube,
  // no lo que la propia pantalla guardó mientras tanto (si no, se recargaría sin fin).
  const paginaAbierta = () => (/\/extract\/view\.html$/.test(location.pathname) && new URLSearchParams(location.search).get('id') ? 'extract:' + new URLSearchParams(location.search).get('id') : '');
  const misma = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.host.replace(/^www\./, '') === y.host.replace(/^www\./, '') && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, ''); } catch { return false; } };
  async function alDia(m, k, antes) {
    const { [k]: ahora, library = [], cloudSync: st } = await getKeys([k, 'library', 'cloudSync']);
    const id = k.slice('extract:'.length);
    const otra = ahora?.url && !library.some((e) => e.id === id) && library.find((e) => misma(e.url, ahora.url));
    if (otra) { location.replace(location.pathname + '?id=' + encodeURIComponent(otra.id)); return; }
    if (JSON.stringify(ahora ?? null) !== antes && m.fromPull(st, k, ahora)) location.reload();
  }

  // ---------- fetch: lo de fuera, por el puente ----------
  const fetchReal = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), location.href);
    const c = conexion();
    // Lo propio va directo: la app, la memoria (la dirección de la conexión) y los blob/data.
    const nube = (() => { try { return new URL(c?.url || '').origin; } catch { return ''; } })();
    const propio = url.origin === location.origin || url.origin === nube || /\.supabase\.co$/.test(url.hostname) || url.protocol === 'blob:' || url.protocol === 'data:';
    if (propio || !c) return fetchReal(input, init);
    const method = (init.method || req?.method || 'GET').toUpperCase();
    // Al puente solo van las cabeceras que usa (tipo y formato) y el código. Cualquier otra (la
    // X-CSRF-Token de "Mark done") hacía que Safari rechazara la petición antes de enviarla: el
    // puente no la tiene permitida y la app vive en otro dominio (github.io).
    const pedidas = new Headers(init.headers || req?.headers || {});
    const headers = new Headers({ 'x-memoria-token': c.token });
    for (const k of ['content-type', 'accept']) { const v = pedidas.get(k); if (v) headers.set(k, v); }
    const r = await fetchReal(`${c.url}/functions/v1/byu-puente?u=${encodeURIComponent(url.href)}`, {
      method, headers, body: init.body ?? (req && method !== 'GET' ? await req.arrayBuffer() : undefined), signal: init.signal || req?.signal
    });
    // La llave: el puente dice 503 si falta; Canvas, 401 "Invalid access token" si caducó. Otro 401
    // de Canvas (algo que un alumno no puede ver) no es la llave: antes sacaba un aviso falso.
    if (/instructure\.com$/.test(url.hostname) && (r.status === 401 || r.status === 503)) {
      r.clone().text().then((t) => { if (r.status === 503 ? /llave/i.test(t) : /access token/i.test(t)) avisoLlave(r.status === 503 ? 'falta' : 'caducada'); }).catch(() => {});
    }
    // El código mira a veces la dirección final (tras redirecciones): la del sitio, no la del puente.
    const final = r.headers.get('x-puente-url') || url.href;
    try { Object.defineProperty(r, 'url', { value: final }); } catch { /* sin url: no importa */ }
    return r;
  };

  // ---------- Ajustes: los del teléfono ----------
  // La IA va por el puente: la clave la pone él. La conexión (código) vive aquí.
  async function ajustes() {
    const { settings = {} } = await local.get('settings');
    const c = conexion();
    const cloud = { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', ...(settings.cloud || {}), apiKey: 'puente' };
    return { ...settings, cloud, supabase: c ? { url: c.url, key: c.key, token: c.token } : settings.supabase };
  }

  // ---------- Traducir con la nube (Safari no trae traductor local) ----------
  async function traducirMuchos(texts, from = 'en', target = 'es') {
    if (!texts.length) return [];
    const { complete } = await import(RAIZ + 'src/providers/ai-cloud.js');
    const s = await ajustes();
    const lengua = target === 'es' ? 'Spanish' : 'English';
    const partes = [];
    for (let i = 0; i < texts.length; i += 40) partes.push(texts.slice(i, i + 40));
    // Sin razonar (02-12: sin decirlo, el modelo "pensaba" cada trozo y una página corta se quedaba en
    // "Traduciendo…" minutos) y con un límite por trozo: si no llega (iOS cortó la conexión), ese
    // trozo queda en inglés en vez de esperar para siempre.
    const una = async (parte) => {
      const user = `Translate each string of this JSON array into ${lengua}. Keep Markdown, links and line breaks exactly; translate nothing that is code or a name. Respond with ONLY a JSON object: {"t": [the translations, same order, same length]}.\n${JSON.stringify(parte)}`;
      const ctrl = new AbortController();
      const limite = setTimeout(() => ctrl.abort(), 60000);
      let t = [];
      try {
        const r = await complete({ system: 'You are a precise translator for a university student.', user, config: { ...s.cloud, reasoningEffort: 'none' }, json: true, signal: ctrl.signal });
        const raw = String(r.text || ''); t = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).t || [];
      } catch { t = []; } finally { clearTimeout(limite); }
      return parte.map((x, k) => (typeof t[k] === 'string' ? t[k] : x));
    };
    // Tres trozos a la vez: una lección larga se traducía de uno en uno (y se esperaba la suma).
    const hechos = new Array(partes.length);
    let sig = 0;
    await Promise.all(Array.from({ length: Math.min(3, partes.length) }, async () => { while (sig < partes.length) { const i = sig++; hechos[i] = await una(partes[i]); } }));
    return hechos.flat();
  }

  // ---------- Mensajes: lo que en la extensión contestan el worker y el offscreen ----------
  async function responder(msg) {
    switch (msg.type) {
      case 'translate': return { text: (await traducirMuchos([msg.text], msg.from, msg.target))[0], provider: 'cloud' };
      case 'translate-many': return traducirMuchos(msg.texts || [], msg.from, msg.target);
      case 'detect': return { language: /[ñáéíóú¿¡]/i.test(msg.text || '') ? 'es' : 'en', confidence: 0.6 };
      case 'cloud-sync': return sincronizar(!!msg.reintentar);
      case 'cloud-status': return (await memoriaP()).status();
      case 'cloud-search': return (await memoriaP()).search(msg.query, msg);
      case 'get-captions': { const k = 'captions:' + msg.key; return (await local.get(k))[k] || null; }
      case 'save-captions': await local.set({ ['captions:' + msg.key]: { ...msg.data, savedAt: Date.now() } }); return true;
      case 'model-check': case 'model-dismiss': case 'background-check': case 'warm': case 'host-granted': return null;
      default: throw new Error(`En el teléfono no existe "${msg.type}".`);
    }
  }

  // La IA en flujo (el puerto 'byu-stream' de la extensión): providers/index.js, siempre a la nube.
  // iOS corta la conexión si la app pasa a segundo plano o se bloquea la pantalla a mitad de una
  // respuesta (30-11: "Rehacer la versión corta" de W06 se quedó en "Resumiendo la lección…" para
  // siempre: la nube anotó "connection closed before message completed" y aquí nadie se enteró).
  // Ahora: si estuvo oculta mientras esperaba, al volver se pide otra vez sola (una vez, sin repetir
  // el texto ya llegado: solo cuenta el final); y si la IA no da señales en casi tres minutos (la
  // nube corta a los 150 s), se dice en vez de esperar sin fin.
  const SIN_SENALES = 170 * 1000;
  function puerto() {
    const msgL = new Set(), discL = new Set();
    let ctrl = null;
    let motivo = '';         // por qué se cortó a propósito: 'usuario', 'volver' (reintentar) o 'mudo'
    let enCurso = false;
    let ocultaDesde = 0;     // si la app se fue a segundo plano con la respuesta en camino
    const emit = (m) => { for (const f of msgL) f(m); };
    const alVolver = () => {
      if (document.visibilityState === 'hidden') { if (enCurso && !ocultaDesde) ocultaDesde = Date.now(); return; }
      if (enCurso && ocultaDesde && Date.now() - ocultaDesde > 3000) { motivo = 'volver'; ctrl?.abort(); }
      ocultaDesde = 0;
    };
    document.addEventListener('visibilitychange', alVolver);
    return {
      onMessage: { addListener: (f) => msgL.add(f), removeListener: (f) => msgL.delete(f) },
      onDisconnect: { addListener: (f) => discL.add(f), removeListener: (f) => discL.delete(f) },
      disconnect() { motivo = 'usuario'; ctrl?.abort(); document.removeEventListener('visibilitychange', alVolver); },
      async postMessage(req) {
        ctrl = new AbortController();
        // Transcribir el video de un anuncio baja el video entero: eso lo hace la computadora. El
        // mensaje lleva "no puede bajar" para que cuente como reintentable (anuncio.js: retry) y no
        // quede marcado como fallo para siempre, también en la computadora (se sincroniza).
        if (req.type === 'transcribe') {
          setTimeout(() => emit({ type: 'error', error: { code: 'movil-video', message: 'El teléfono no puede bajar el video: se transcribe al abrir el anuncio en la computadora.' } }), 0);
          return;
        }
        const [{ ai }, { reasoningFor }] = await Promise.all([import(RAIZ + 'src/providers/index.js'), import(RAIZ + 'src/core/prompts.js')]);
        const s = await ajustes();
        const cloud = { ...s.cloud, ...(req.model ? { model: req.model } : {}), reasoningEffort: reasoningFor(req.kind) };
        const intentar = async (otraVez) => {
          ctrl = new AbortController();
          motivo = '';
          enCurso = true;
          ocultaDesde = document.visibilityState === 'hidden' ? Date.now() : 0;
          let ultima = Date.now();
          const vigia = setInterval(() => { if (Date.now() - ultima > SIN_SENALES && document.visibilityState === 'visible') { motivo = 'mudo'; ctrl.abort(); } }, 5000);
          try {
            // Al reintentar no se repite lo ya mostrado: se espera la respuesta entera.
            const r = await ai(req.kind, req.input, { provider: 'cloud', config: { cloud }, signal: ctrl.signal, onChunk: (text) => { ultima = Date.now(); if (!otraVez) emit({ type: 'chunk', text }); } });
            enCurso = false;
            emit({ type: 'done', ...r });
          } catch (err) {
            enCurso = false;
            const estuvoOculta = !!ocultaDesde;
            if (motivo === 'usuario') return;
            if (!otraVez && (motivo === 'volver' || (estuvoOculta && err?.name !== 'AbortError'))) return intentar(true);
            if (motivo === 'mudo') { emit({ type: 'error', error: { code: 'sin-respuesta', message: 'La IA no respondió a tiempo. Vuelve a intentarlo.' } }); return; }
            if (err?.name !== 'AbortError') emit({ type: 'error', error: { code: err?.code || 'error', message: err?.message || String(err) } });
          } finally { clearInterval(vigia); }
        };
        try { await intentar(false); } catch (err) { emit({ type: 'error', error: { code: err?.code || 'error', message: err?.message || String(err) } }); }
      }
    };
  }

  globalThis.chrome = {
    storage: { local, session, onChanged: { addListener: (f) => oyentes.add(f), removeListener: (f) => oyentes.delete(f) } },
    runtime: {
      id: 'byu-movil',
      getURL: (p) => new URL(p, RAIZ).href,
      sendMessage: async (msg) => { try { return { ok: true, result: await responder(msg) }; } catch (err) { return { ok: false, error: { message: err?.message || String(err), code: err?.code } }; } },
      connect: () => puerto(),
      openOptionsPage: () => { location.href = RAIZ + 'src/options/options.html'; },
      onMessage: { addListener() {} }
    },
    permissions: { request: async () => true, contains: async () => true },
    // "Mark done" (canvas-write.js) pide la cookie CSRF de la sesión del navegador. Aquí Canvas va
    // con la llave por el puente, que no necesita CSRF (y no reenvía esa cabecera): basta un valor.
    cookies: { get: async ({ name } = {}) => (name === '_csrf_token' ? { name, value: 'puente' } : null) },
    tabs: { create: async ({ url }) => { window.open(url, '_blank'); return {}; } }
  };
  globalThis.BYU_MOVIL = { conexion, sincronizar, avisoLlave: (...a) => avisoLlave(...a), renovarLlave: () => renovarLlave(), RAIZ };

  // ---------- Hojas del teléfono (llave, compartir, copiar) ----------
  // Una hoja que sube desde abajo, en Shadow DOM (la página queda intacta). `cuerpo` es HTML propio.
  const ESTILO = `<style>
      :host { all: initial; }
      .bar { position: fixed; left: 12px; right: 12px; top: max(12px, env(safe-area-inset-top)); z-index: 2147483000; display: flex; gap: 10px; align-items: center; padding: 10px 12px;
        background: #fff7ed; color: #7c2d12; border: 1px solid #fdba74; border-radius: 12px; font: 15px/1.4 -apple-system, sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.12); }
      .bar span { flex: 1; } button { font: inherit; min-height: 44px; padding: 10px 14px; border-radius: 12px; border: 0; background: #002e5d; color: #fff; }
      .hoja { position: fixed; inset: 0; z-index: 2147483001; background: rgba(0,0,0,.35); display: flex; align-items: flex-end; }
      .caja { background: #fff; color: #1f2937; width: 100%; padding: 18px 18px max(18px, env(safe-area-inset-bottom)); border-radius: 16px 16px 0 0; font: 16px/1.5 -apple-system, sans-serif; }
      ol { padding-left: 20px; margin: 8px 0 12px; } a { color: #1d4ed8; }
      textarea { width: 100%; box-sizing: border-box; min-height: 70px; font: 16px ui-monospace, monospace; padding: 8px; border-radius: 10px; border: 1px solid #d1d5db; }
      .fila { display: flex; gap: 8px; margin-top: 12px; } .fila button { flex: 1; } .gris { background: #e5e7eb; color: #111827; }
      .msg { min-height: 1.4em; margin-top: 8px; font-size: 15px; }
      @media (prefers-color-scheme: dark) { .caja { background: #1c1c1e; color: #f3f4f6; } textarea { background: #2c2c2e; color: #f3f4f6; border-color: #3a3a3c; } a { color: #60a5fa; } .gris { background: #3a3a3c; color: #f3f4f6; } }
    </style>`;
  function hoja(cuerpo) {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `${ESTILO}<div class="hoja"><div class="caja">${cuerpo}</div></div>`;
    document.body.appendChild(host);
    root.querySelector('.hoja').addEventListener('click', (e) => { if (e.target.classList.contains('hoja')) host.remove(); });
    return { root, cerrar: () => host.remove() };
  }

  // ---------- La llave de Canvas (BYU-Pathway la limita a 30 días) ----------
  // Se avisa unos días antes de que venza y cuando Canvas ya no la acepta; se renueva aquí mismo.
  // El estado se pregunta al puente como mucho una vez por hora (antes, en cada pantalla).
  const DIAS = 30;
  const ESTADO = 'byu-estado';
  let avisado = false;
  async function estado(fresco = false) {
    const c = conexion();
    if (!c) return null;
    try { const g = JSON.parse(localStorage.getItem(ESTADO) || 'null'); if (!fresco && g && Date.now() - g.at < 3600e3) return g.e; } catch { /* sin guardar */ }
    const r = await fetchReal(`${c.url}/functions/v1/byu-puente?accion=estado`, { headers: { 'x-memoria-token': c.token } }).catch(() => null);
    if (!r?.ok) return null;
    const e = await r.json();
    try { localStorage.setItem(ESTADO, JSON.stringify({ at: Date.now(), e })); } catch { /* sin guardar */ }
    return e;
  }
  const diasLlave = (e) => (e?.desde ? Math.max(0, Math.ceil(DIAS - (Date.now() - Date.parse(e.desde)) / 864e5)) : 0);
  async function estadoLlave() {
    const e = await estado();
    if (!e) return;
    if (!e.canvas) return avisoLlave('falta');
    const dias = diasLlave(e);
    if (dias <= 4) avisoLlave('vence', dias);
  }
  function avisoLlave(est, dias = 0) {
    if (avisado || !document.body) return;
    avisado = true;
    const texto = est === 'falta' ? 'Falta tu llave de Canvas.' : est === 'caducada' ? 'Tu llave de Canvas caducó.' : dias <= 1 ? 'Tu llave de Canvas vence hoy.' : `Tu llave de Canvas vence en ${dias} días.`;
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `${ESTILO}<div class="bar"><span>${texto}</span><button class="ren">Renovar</button></div>`;
    root.querySelector('.ren').addEventListener('click', () => renovarLlave());
    document.body.appendChild(host);
  }
  async function renovarLlave() {
    const { settings = {} } = await local.get('settings');
    const origen = settings.canvasOrigin || 'https://byupw.instructure.com';
    const h = hoja(`<b>Renovar la llave de Canvas</b><ol>
        <li><a href="${origen}/profile/settings" target="_blank" rel="noreferrer">Abre tu Configuración de Canvas</a>.</li>
        <li>Pulsa <b>+ Nuevo token de acceso</b>. Propósito: <i>BYU Companion móvil</i>. Vencimiento: la fecha más lejana que deje (30 días).</li>
        <li>Genera el token, cópialo entero y pégalo aquí:</li></ol>
        <textarea placeholder="Pega aquí la llave" autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>
        <div class="fila"><button class="gris cerrar">Luego</button><button class="guardar">Guardar</button></div><div class="msg"></div>`);
    h.root.querySelector('.cerrar').addEventListener('click', h.cerrar);
    h.root.querySelector('.guardar').addEventListener('click', async () => {
      const msg = h.root.querySelector('.msg');
      const token = h.root.querySelector('textarea').value.trim();
      const c = conexion();
      if (!token) { msg.textContent = 'Pega primero la llave.'; return; }
      if (!c) { msg.textContent = 'Este teléfono no está conectado.'; return; }
      msg.textContent = 'Comprobando con Canvas…';
      const r = await fetchReal(`${c.url}/functions/v1/byu-puente?accion=llave`, { method: 'POST', headers: { 'x-memoria-token': c.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ token, origin: origen }) }).catch(() => null);
      const j = r ? await r.json().catch(() => ({})) : {};
      if (!r?.ok) { msg.textContent = j.error || 'No se pudo guardar. Inténtalo otra vez.'; return; }
      try { localStorage.removeItem(ESTADO); } catch { /* nada */ }
      const vence = new Date(Date.now() + DIAS * 864e5).toLocaleDateString('es', { day: 'numeric', month: 'long' });
      msg.textContent = `Lista${j.nombre ? ', ' + j.nombre : ''}. Vence hacia el ${vence}.`;
      setTimeout(() => location.reload(), 1500);
    });
  }

  // ---------- Guardar o enviar un archivo (el Word, el Excel) ----------
  // En el iPhone la descarga de la app de inicio es poco fiable: se abre la hoja de compartir de iOS
  // (Guardar en Archivos, o Canvas Student para entregarlo). La app nunca entrega por él.
  // Compartir exige un toque reciente; si el archivo tardó en armarse, se pide un toque más.
  async function compartir(blob, nombre) {
    let file = new File([blob], nombre, { type: blob.type || 'application/octet-stream' });
    // Una página exportada (.json, .md) es texto: si iOS no deja compartir su tipo, va como texto
    // con su nombre (AirDrop o Archivos la guardan igual, 30-11).
    if (!navigator.canShare?.({ files: [file] }) && /json|markdown/.test(file.type)) file = new File([blob], nombre, { type: 'text/plain' });
    if (!navigator.canShare?.({ files: [file] })) return false;
    const enviar = () => navigator.share({ files: [file] }).catch((err) => { if (err?.name !== 'AbortError') throw err; });
    try { await enviar(); }
    catch (err) {
      if (err?.name !== 'NotAllowedError') return false;
      const h = hoja(`<b>${nombre.replace(/[<>&]/g, '')}</b><p class="msg">${/\.json$/i.test(nombre) ? 'Guarda la copia en una carpeta privada de Archivos.' : 'Listo. Guárdalo en Archivos o ábrelo con Canvas Student para entregarlo.'}</p><div class="fila"><button class="gris cerrar">Cerrar</button><button class="ir">Guardar o enviar</button></div>`);
      h.root.querySelector('.cerrar').addEventListener('click', h.cerrar);
      h.root.querySelector('.ir').addEventListener('click', () => { h.cerrar(); enviar(); });
    }
    return true;
  }
  // Los archivos se recuerdan al crear su dirección blob: así compartir sale en el mismo toque.
  const blobs = new Map();
  const crearURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (obj) => { const u = crearURL(obj); if (obj instanceof Blob) blobs.set(u, obj); return u; };
  const soltarURL = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (u) => { blobs.delete(u); soltarURL(u); };
  const descarga = (a) => a?.hasAttribute?.('download') && /^blob:/.test(a.href || '');
  const clicReal = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!descarga(this)) return clicReal.call(this);
    const a = this;
    const b = blobs.get(a.href);
    const p = b ? compartir(b, a.download || 'archivo') : fetchReal(a.href).then((r) => r.blob()).then((x) => compartir(x, a.download || 'archivo'));
    p.then((ok) => { if (!ok) clicReal.call(a); }).catch(() => clicReal.call(a));
  };
  document.addEventListener('click', (e) => {
    const a = e.composedPath().find((n) => n.tagName === 'A');
    if (!descarga(a) || e.defaultPrevented) return;
    e.preventDefault();
    HTMLAnchorElement.prototype.click.call(a);
  }, true);

  // ---------- Copiar ----------
  // Safari solo deja copiar justo tras un toque: si antes hubo que esperar (armar el texto), falla.
  // Entonces sale una hoja con un botón Copiar (un toque nuevo) y la promesa espera a ese toque.
  const copiarReal = navigator.clipboard?.writeText?.bind(navigator.clipboard);
  if (copiarReal) {
    navigator.clipboard.writeText = (texto) => copiarReal(texto).catch((err) => {
      if (err?.name !== 'NotAllowedError') throw err;
      return new Promise((ok, mal) => {
        const h = hoja(`<b>Copiar</b><p class="msg">El texto está listo.</p><div class="fila"><button class="gris cerrar">Cerrar</button><button class="ir">Copiar</button></div>`);
        h.root.querySelector('.cerrar').addEventListener('click', () => { h.cerrar(); mal(err); });
        h.root.querySelector('.ir').addEventListener('click', () => { copiarReal(texto).then(ok, mal); h.cerrar(); });
      });
    });
  }

  // ---------- Opciones: la parte del teléfono ----------
  // En el teléfono Opciones muestra solo lo que aplica aquí (las demás secciones llevan
  // .solo-extension) y una sección propia: la llave de Canvas y desconectar.
  async function opcionesDelTelefono() {
    const sec = document.getElementById('telefono');
    if (!sec) return;
    const e = await estado(true);
    const dias = diasLlave(e);
    const llave = !e ? 'no responde' : !e.canvas ? 'falta' : dias <= 0 ? 'caducó' : `se renueva sola · vence en ${dias} día${dias === 1 ? '' : 's'}`;
    sec.querySelector('#tel-llave').textContent = llave;
    // "Renovar ahora", solo si hace falta (se renueva sola a los 20 días: 30-11, pulido).
    sec.querySelector('#tel-renovar-box').hidden = !!(e && e.canvas && dias > 7);
    sec.querySelector('#tel-renovar').addEventListener('click', () => renovarLlave());
    sec.querySelector('#tel-salir').addEventListener('click', async ev => {
      const b = ev.currentTarget;
      const aviso = sec.querySelector('#tel-estado');
      b.disabled = true;
      try {
        const st = await (await memoriaP()).status();
        if (st.pending || duranteBajada.size || bajando) {
          aviso.textContent = 'Cambios pendientes. Sincroniza antes de desconectar.';
          return;
        }
        const conflictos = (await db()).transaction('kv').objectStore('kv').getAllKeys();
        const claves = await new Promise((ok, mal) => { conflictos.onsuccess = () => ok(conflictos.result); conflictos.onerror = () => mal(conflictos.error); });
        if (claves.some(k => String(k).startsWith('conflictos:'))) {
          aviso.textContent = 'Hay versiones locales sin revisar. Resuélvelas en la tarea antes de desconectar.';
          return;
        }
        if (!b.dataset.seguro) {
          b.dataset.seguro = '1';
          aviso.textContent = 'Se borrará la memoria de este dispositivo. El código de conexión seguirá siendo válido.';
          b.textContent = 'Confirmar desconexión';
          return;
        }
        clearTimeout(subirTimer);
        (await db()).close();
        dbp = null;
        await new Promise((ok, mal) => {
          const r = indexedDB.deleteDatabase('byu-companion');
          r.onblocked = () => { aviso.textContent = 'Cierra las demás pestañas de la app para terminar.'; };
          r.onsuccess = () => ok();
          r.onerror = () => mal(r.error);
        });
        localStorage.removeItem(CONEXION); localStorage.removeItem(ESTADO);
        location.replace(RAIZ);
      } catch { aviso.textContent = 'No se pudo confirmar el borrado. Vuelve a intentarlo.'; }
      finally { b.disabled = false; }
    });
  }

  // ---------- Cambiar de pantalla (y estrenar la versión nueva, si espera) ----------
  // La versión nueva de la app (sw.js) se estrena justo antes de cambiar de pantalla: la pantalla
  // que se va era entera de la vieja y la que llega es entera de la nueva.
  let registro = null;
  const estrenar = () => {
    const w = registro?.waiting;
    if (!w || !navigator.serviceWorker.controller) return Promise.resolve();
    return new Promise((ok) => {
      navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true });
      setTimeout(ok, 1500);
      w.postMessage('estrenar');
    });
  };
  // `dir`: 'atras' al volver (la pantalla nueva entra desde la izquierda); si no, adelante.
  const ir = (p, dir) => {
    try { if (dir) sessionStorage.setItem(DIR, dir); else sessionStorage.removeItem(DIR); } catch { /* sin almacén */ }
    estrenar().then(() => { location.href = p; });
  };

  // ---------- Moverse como una app (docs/16, Fase 3) ----------
  // Las pantallas entran deslizándose: adelante, desde la derecha; al volver, la que se va sale
  // hacia la derecha (tokens.css). "‹ Tareas" vuelve de verdad a la pantalla de antes: si el
  // teléfono la tiene guardada tal cual (bfcache), aparece al instante como estaba; si no, se
  // carga y la lista vuelve a donde ibas. La entrada (index.html) solo redirige: sin deslizar.
  if (!/\/(index\.html)?$/.test(location.pathname)) {
    const st = document.createElement('style');
    st.textContent = '@view-transition { navigation: auto; }';
    document.head.append(st);
  }
  const sentido = () => { let d = null; try { d = sessionStorage.getItem(DIR); sessionStorage.removeItem(DIR); } catch { /* sin almacén */ } return d; };
  const tipoNav = performance.getEntriesByType?.('navigation')?.[0]?.type;
  const volviendo = sentido() === 'atras' || tipoNav === 'back_forward';
  if (volviendo) document.documentElement.dataset.dir = 'atras';
  else delete document.documentElement.dataset.dir;
  // Vuelta desde lo guardado (bfcache): este script no corre otra vez; el sentido se pone al revelarse.
  let primeraVez = true;
  // Si una transición no puede hacerse (app en segundo plano, pantalla ya mostrada), se salta sola:
  // sin avisos de error en la consola.
  const callar = (vt) => { vt?.ready?.catch(() => {}); vt?.finished?.catch(() => {}); vt?.updateCallbackDone?.catch(() => {}); };
  addEventListener('pageswap', (e) => callar(e.viewTransition));
  addEventListener('pagereveal', (e) => {
    callar(e.viewTransition);
    if (primeraVez) { primeraVez = false; return; }
    document.documentElement.dataset.dir = sentido() || 'atras';
  });
  // De dónde se vino, en la propia entrada del historial: la vuelta usa el historial si es esa pantalla.
  try {
    const ref = document.referrer ? new URL(document.referrer) : null;
    if (ref && ref.origin === location.origin && !history.state?.de) history.replaceState({ ...(history.state || {}), de: ref.href }, '');
  } catch { /* sin historial */ }
  const mismaPantalla = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.pathname === y.pathname && (x.search === y.search || x.pathname.endsWith('/panel.html')); } catch { return false; } };
  const volverA = (p) => {
    // Con versión nueva esperando, se carga (así se estrena); si no, atrás en el historial.
    if (!registro?.waiting && history.length > 1 && mismaPantalla(history.state?.de, p)) {
      try { sessionStorage.setItem(DIR, 'atras'); } catch { /* sin almacén */ }
      history.back();
      return;
    }
    ir(p, 'atras');
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a.back');
    if (!a || e.defaultPrevented) return;
    const p = propia(a.getAttribute('href') || '');
    if (!p) return;
    e.preventDefault();
    Promise.resolve(globalThis.BYU_MOVIL?.guardar?.()).then(() => volverA(p)).catch(() => {
      const m = document.querySelector('#msg');
      if (m) { m.hidden = false; m.textContent = 'No se pudo guardar. Vuelve a intentarlo.'; }
    });
  }, true);
  // La lista recuerda dónde ibas. La posición se apunta mientras estás en la pantalla y se congela
  // al irte: lo que pase después (la transición, Safari subiéndola al mostrarla de nuevo) no la
  // pisa. Al volver se recupera: si iOS muestra la pantalla guardada tal cual (bfcache), en el acto
  // (con la restauración "manual", Safari la dejaba arriba: 30-11, en el iPhone); si la cargó otra
  // vez, en cuanto su contenido llega a esa altura. Tocar la pantalla lo cancela.
  const claveScroll = () => 'byu-scroll:' + location.pathname + location.search;
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  let ultimaPos = 0;
  let fuera = false;
  addEventListener('scroll', () => { if (!fuera) ultimaPos = Math.max(0, Math.round(scrollY)); }, { passive: true });
  addEventListener('pagehide', () => {
    if (!fuera) ultimaPos = Math.max(0, Math.round(scrollY)); // donde está al irse (el aviso de desplazamiento puede no haber llegado)
    fuera = true;
    try { sessionStorage.setItem(claveScroll(), String(ultimaPos)); } catch { /* sin almacén */ }
  });
  const recuperarScroll = (y) => {
    if (!(y > 0)) return;
    let hecho = false;
    const ro = new ResizeObserver(() => intentar());
    const parar = () => { hecho = true; ro.disconnect(); };
    const intentar = (ya) => { if (hecho) return; if (ya || document.documentElement.scrollHeight - innerHeight >= y - 2) { scrollTo(0, y); parar(); } };
    ro.observe(document.body);
    addEventListener('touchstart', parar, { once: true, passive: true });
    setTimeout(() => intentar(true), 2500);
    intentar();
  };
  if (volviendo) addEventListener('DOMContentLoaded', () => { let y = 0; try { y = +sessionStorage.getItem(claveScroll()) || 0; } catch { /* sin almacén */ } recuperarScroll(y); });
  addEventListener('pageshow', (e) => { if (!e.persisted) return; const y = ultimaPos; fuera = false; recuperarScroll(y); });

  // ---------- Abrir pantallas: en la misma app ----------
  // En la extensión cada tarea se abre en otra pestaña. En el iPhone eso falla: Safari bloquea
  // la ventana nueva cuando se abre tras preparar la tarea (pasó el 27-11: "Preparando…" y nada),
  // y la app de la pantalla de inicio abriría la pantalla fuera, sin la conexión ni lo guardado.
  // Aquí las pantallas propias se abren en la misma app (cada una trae su "‹ Tareas"); lo de fuera
  // (Canvas, el correo) sigue abriéndose en Safari.
  const propia = (href) => {
    try { const u = new URL(href, location.href); return u.origin === location.origin && /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
  };
  const abrirReal = window.open.bind(window);
  window.open = (url, target, ...resto) => {
    const p = propia(url);
    if (p) { ir(p); return window; }
    return abrirReal(url, target, ...resto);
  };
  document.addEventListener('click', (e) => {
    const a = e.composedPath().find((n) => n.tagName === 'A' && n.target === '_blank');
    if (!a || e.defaultPrevented || a.hasAttribute('download')) return;
    const p = propia(a.getAttribute('href') || '');
    if (!p) return;
    e.preventDefault();
    ir(p);
  }, true);
  // Los enlaces de siempre (la vuelta a Tareas, Guardado, Opciones): si hay versión nueva esperando,
  // se estrena al pasar por ellos. Sin versión nueva, el enlace va solo, como siempre.
  document.addEventListener('click', (e) => {
    if (!registro?.waiting || e.defaultPrevented) return;
    const a = e.composedPath().find((n) => n.tagName === 'A');
    const href = a?.getAttribute('href') || '';
    if (!a || a.target || a.hasAttribute('download') || !href || href.startsWith('#')) return;
    const p = propia(href);
    if (!p) return;
    e.preventDefault();
    ir(p);
  });

  // Esperas que se ven (Fase 4): un aviso de espera ("Preparando los Destacados…", "Resumiendo la
  // lección…") lleva debajo unas líneas grises que laten donde va a aparecer el contenido
  // (tokens.css: .cargando). Cualquier ".wait" que termine en "…" es una espera; si su texto cambia
  // (llegó el contenido o un error), deja de serlo solo.
  const actualizarEspera = w => {
    w.classList.toggle('cargando', /…\s*$/.test(w.textContent));
    if (!w.hasAttribute('role')) w.setAttribute('role', 'status');
  };
  addEventListener('DOMContentLoaded', () => {
    new MutationObserver(registros => {
      const afectadas = new Set();
      for (const r of registros) {
        const padre = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        const espera = padre?.closest('.wait');
        if (espera) afectadas.add(espera);
        for (const n of r.addedNodes) if (n.nodeType === 1) {
          if (n.matches('.wait')) afectadas.add(n);
          for (const w of n.querySelectorAll('.wait')) afectadas.add(w);
        }
      }
      for (const w of afectadas) actualizarEspera(w);
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    document.querySelectorAll('.wait').forEach(actualizarEspera);
  });

  // El menú "•••" es una hoja sobre la página atenuada (tokens.css): tocar fuera la cierra.
  document.addEventListener('click', (e) => {
    const d = e.target?.closest?.('details.menu[open]');
    if (d && e.target === d) { e.preventDefault(); d.open = false; }
  }, true);

  // La app guardada en el teléfono (sw.js, en la raíz publicada): abre al instante y sin red.
  // Al abrir se mira si hay versión nueva publicada; si la hay, se baja entera por detrás y se
  // estrena al cambiar de pantalla (ir), nunca a mitad de una.
  if ('serviceWorker' in navigator && /^https:|^http:\/\/(localhost|127\.0\.0\.1)/.test(location.href)) {
    navigator.serviceWorker.register(RAIZ + 'sw.js', { scope: RAIZ, updateViaCache: 'none' })
      .then((reg) => { registro = reg; return reg.update().catch(() => {}); })
      .catch((err) => console.warn('[BYU Companion] app sin guardar:', err?.message));
  }

  // Al abrir: lo nuevo de la nube, antes de pintar nada que dependa de ello; y la llave. Al volver
  // a la app (iOS la deja abierta por detrás), otra vez, para traer lo que se hizo en la computadora.
  if (conexion()) {
    sincronizar().catch((err) => console.warn('[BYU Companion] sincronizar:', err?.message));
    addEventListener('DOMContentLoaded', () => { estadoLlave().catch(() => {}); opcionesDelTelefono().catch(() => {}); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || Date.now() - ultimaSync < 60 * 1000) return;
      sincronizar().catch((err) => console.warn('[BYU Companion] sincronizar:', err?.message));
    });
  }
})();
