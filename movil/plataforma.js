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

  const conexion = () => { try { return JSON.parse(localStorage.getItem(CONEXION) || 'null'); } catch { return null; } };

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

  const local = {
    async get(q) {
      if (q == null) return getAll();
      if (typeof q === 'string') return getKeys([q]);
      if (Array.isArray(q)) return getKeys(q);
      const got = await getKeys(Object.keys(q));
      return { ...q, ...got };
    },
    async set(items) {
      const antes = await getKeys(Object.keys(items));
      await tx('readwrite', (st) => { for (const [k, v] of Object.entries(items)) st.put(structuredClone(v), k); });
      const changes = {};
      for (const [k, v] of Object.entries(items)) changes[k] = { oldValue: antes[k], newValue: v };
      avisar(changes);
      alCambiar(Object.keys(items));
    },
    async remove(keys) {
      const ks = Array.isArray(keys) ? keys : [keys];
      const antes = await getKeys(ks);
      await tx('readwrite', (st) => { for (const k of ks) st.delete(k); });
      const changes = {};
      for (const k of ks) changes[k] = { oldValue: antes[k] };
      avisar(changes);
      alCambiar(ks);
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
  let subirTimer = null;
  async function alCambiar(keys) {
    if (bajando) return; // lo que baja de la nube no vuelve a subir
    const m = await memoriaP();
    await m.markDirty(keys.filter(m.isMemoryKey));
    clearTimeout(subirTimer);
    subirTimer = setTimeout(() => m.push().catch((err) => console.warn('[BYU Companion] subir:', err?.message)), 2500);
  }
  async function sincronizar() {
    const m = await memoriaP();
    let down = 0;
    bajando = true;
    try { down = await m.pull(); } finally { bajando = false; }
    const up = await m.push();
    return { configured: true, down, up, ...(await m.status()) };
  }

  // ---------- fetch: lo de fuera, por el puente ----------
  const fetchReal = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : String(input), location.href);
    const c = conexion();
    const propio = url.origin === location.origin || /\.supabase\.co$/.test(url.hostname) || url.protocol === 'blob:' || url.protocol === 'data:';
    if (propio || !c) return fetchReal(input, init);
    const method = (init.method || req?.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || req?.headers || {});
    headers.delete('authorization');
    headers.set('x-memoria-token', c.token);
    const r = await fetchReal(`${c.url}/functions/v1/byu-puente?u=${encodeURIComponent(url.href)}`, {
      method, headers, body: init.body ?? (req && method !== 'GET' ? await req.arrayBuffer() : undefined), signal: init.signal || req?.signal
    });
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
    const out = [];
    for (let i = 0; i < texts.length; i += 40) {
      const parte = texts.slice(i, i + 40);
      const user = `Translate each string of this JSON array into ${lengua}. Keep Markdown, links and line breaks exactly; translate nothing that is code or a name. Respond with ONLY a JSON object: {"t": [the translations, same order, same length]}.\n${JSON.stringify(parte)}`;
      const r = await complete({ system: 'You are a precise translator for a university student.', user, config: s.cloud, json: true });
      let t = [];
      try { const raw = String(r.text || ''); t = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)).t || []; } catch { t = []; }
      out.push(...parte.map((x, k) => (typeof t[k] === 'string' ? t[k] : x)));
    }
    return out;
  }

  // ---------- Mensajes: lo que en la extensión contestan el worker y el offscreen ----------
  async function responder(msg) {
    switch (msg.type) {
      case 'translate': return { text: (await traducirMuchos([msg.text], msg.from, msg.target))[0], provider: 'cloud' };
      case 'translate-many': return traducirMuchos(msg.texts || [], msg.from, msg.target);
      case 'detect': return { language: /[ñáéíóú¿¡]/i.test(msg.text || '') ? 'es' : 'en', confidence: 0.6 };
      case 'cloud-sync': return sincronizar();
      case 'cloud-status': return (await memoriaP()).status();
      case 'cloud-search': return (await memoriaP()).search(msg.query, msg);
      case 'get-captions': { const k = 'captions:' + msg.key; return (await local.get(k))[k] || null; }
      case 'save-captions': await local.set({ ['captions:' + msg.key]: { ...msg.data, savedAt: Date.now() } }); return true;
      case 'model-check': case 'model-dismiss': case 'background-check': case 'warm': case 'host-granted': return null;
      default: throw new Error(`En el teléfono no existe "${msg.type}".`);
    }
  }

  // La IA en flujo (el puerto 'byu-stream' de la extensión): providers/index.js, siempre a la nube.
  function puerto() {
    const msgL = new Set(), discL = new Set();
    let ctrl = null;
    const emit = (m) => { for (const f of msgL) f(m); };
    return {
      onMessage: { addListener: (f) => msgL.add(f), removeListener: (f) => msgL.delete(f) },
      onDisconnect: { addListener: (f) => discL.add(f), removeListener: (f) => discL.delete(f) },
      disconnect() { ctrl?.abort(); },
      async postMessage(req) {
        ctrl = new AbortController();
        try {
          const [{ ai }, { reasoningFor }] = await Promise.all([import(RAIZ + 'src/providers/index.js'), import(RAIZ + 'src/core/prompts.js')]);
          const s = await ajustes();
          const cloud = { ...s.cloud, ...(req.model ? { model: req.model } : {}), reasoningEffort: reasoningFor(req.kind) };
          const r = await ai(req.kind, req.input, { provider: 'cloud', config: { cloud }, signal: ctrl.signal, onChunk: (text) => emit({ type: 'chunk', text }) });
          emit({ type: 'done', ...r });
        } catch (err) {
          if (err?.name !== 'AbortError') emit({ type: 'error', error: { code: err?.code || 'error', message: err?.message || String(err) } });
        }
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
    cookies: { get: async () => null },
    tabs: { create: async ({ url }) => { window.open(url, '_blank'); return {}; } }
  };
  globalThis.BYU_MOVIL = { conexion, sincronizar, RAIZ };

  // Al abrir: lo nuevo de la nube, antes de pintar nada que dependa de ello.
  if (conexion()) sincronizar().catch((err) => console.warn('[BYU Companion] sincronizar:', err?.message));
})();
