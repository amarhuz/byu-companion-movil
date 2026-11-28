// Memoria en la nube (Supabase): copia sincronizada de lo que la extension guarda en este
// Chrome, para no perderla y para buscar por significado. Sin DOM: sirve igual en el
// service worker y en las paginas. Solo se sube lo que es memoria (extractos, indice,
// marcas, subtitulos); nunca ajustes ni claves.

import { getSettings, saveSettings } from './settings.js';

const SYNC_KEY = 'cloudSync'; // { last, dirty: {key: true}, emb: {key: hash} }
const EMBED_MODEL = 'text-embedding-3-small';

// hoyPlan y pesoCache (28-11): Hoy reparte igual en el teléfono y en la computadora; el primer
// aparato que calcula el día lo fija y el otro lo usa.
export const isMemoryKey = (k) => /^(extract:|captions:)/.test(k) || ['library', 'readMarks', 'hoyPlan', 'pesoCache'].includes(k);

async function cfg() {
  const s = await getSettings();
  const c = s.supabase || {};
  return { url: (c.url || '').replace(/\/+$/, ''), key: c.key || '', token: c.token || '', cloud: s.cloud || {} };
}

export async function isConfigured() {
  const c = await cfg();
  return !!(c.url && c.key);
}

function headers(c, extra = {}) {
  return { apikey: c.key, Authorization: `Bearer ${c.key}`, 'x-memoria-token': c.token, 'Content-Type': 'application/json', ...extra };
}

// El token se genera aqui y se registra una sola vez en el proyecto. Si el proyecto ya
// tiene uno (otro equipo lo registro), hay que traerlo con la exportacion de la Memoria.
async function ensureToken(c) {
  if (c.token) return c;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  const r = await fetch(`${c.url}/rest/v1/rpc/register_token`, { method: 'POST', headers: headers({ ...c, token }), body: JSON.stringify({ t: token }) });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status} al registrar el token.`);
  const ok = await r.json();
  if (ok !== true) throw Object.assign(new Error('Este proyecto ya tiene un token registrado desde otro equipo. Importa aquí la exportación de la Memoria de ese equipo (trae el token).'), { code: 'token-taken' });
  await saveSettings({ supabase: { token } });
  return { ...c, token };
}

async function state() {
  const { [SYNC_KEY]: st = { last: '', dirty: {}, emb: {} } } = await chrome.storage.local.get(SYNC_KEY);
  return st;
}
async function setState(st) { await chrome.storage.local.set({ [SYNC_KEY]: st }); }

// Marca claves cambiadas (desde storage.onChanged) para subirlas en la proxima pasada.
export async function markDirty(keys) {
  const st = await state();
  for (const k of keys) if (isMemoryKey(k)) st.dirty[k] = true;
  await setState(st);
}

function rowOf(key, value) {
  const row = { key, kind: '', course: '', title: '', value: value ?? null, text_for_search: '', updated_at: new Date().toISOString(), deleted: value == null };
  if (key.startsWith('extract:') && value) {
    row.kind = value.kind || '';
    row.course = ((value.meta || []).find(([k]) => k === 'Curso' || k === 'Sitio') || [])[1] || value.course || '';
    row.title = value.title || '';
    row.text_for_search = `${value.title || ''}\n${String(value.briefing || '').slice(0, 1500)}\n${String(value.markdown || '').slice(0, 6000)}`;
  }
  return row;
}

const hash = (t) => { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return String(h); };

// ¿Este valor es el que trajo la última bajada? (el teléfono, para no volver a subir lo bajado)
export const fromPull = (st, key, value) => st?.pulled?.[key] === hash(JSON.stringify(value ?? null));

// Vectores para buscar por significado: con la key de la nube, en lotes; si no hay key,
// la memoria se sube igual, sin vector.
async function embed(c, texts) {
  if (!c.cloud?.apiKey || !texts.length) return null;
  const r = await fetch(`${(c.cloud.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '')}/embeddings`, {
    method: 'POST', headers: { Authorization: `Bearer ${c.cloud.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts.map((t) => t.slice(0, 8000)) })
  });
  if (!r.ok) { console.warn('[BYU Companion] embeddings:', r.status); return null; }
  const j = await r.json();
  return (j.data || []).sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

// Sube lo pendiente. Devuelve cuantas filas fueron. Si un lote falla, lo ya subido queda
// limpio y los vectores calculados quedan apuntados: la siguiente pasada no repite ni
// subidas ni embeddings (del 16 al 21-09 un borrado que la tabla rechazaba hacia fallar
// cada pasada, y cada minuto se volvian a pedir los mismos vectores y a subir las mismas
// filas). Tras un fallo se espera BACKOFF antes de volver a intentarlo.
const BACKOFF_MS = 30 * 60 * 1000;
export async function push({ all = false } = {}) {
  let c = await cfg();
  if (!c.url || !c.key) return 0;
  c = await ensureToken(c);
  const st = await state();
  if (!all && st.failedAt && Date.now() - st.failedAt < BACKOFF_MS) return 0;
  // Solo lo pendiente (o toda la memoria si `all`): leer el almacen entero en cada pasada
  // costaba megas cada pocos minutos.
  const local = all ? await chrome.storage.local.get(null) : await chrome.storage.local.get(Object.keys(st.dirty));
  // Lo que acaba de bajar de la nube no se vuelve a subir (evita el ping-pong entre equipos).
  st.pulled = st.pulled || {};
  const keys = (all ? Object.keys(local).filter(isMemoryKey) : Object.keys(st.dirty)).filter((k) => !(st.pulled[k] && st.pulled[k] === hash(JSON.stringify(local[k] ?? null))));
  for (const k of Object.keys(st.dirty)) if (!keys.includes(k)) delete st.dirty[k];
  if (!keys.length) { await setState(st); return 0; }
  const rows = keys.map((k) => rowOf(k, local[k]));
  // Vectores solo para extractos cuyo texto cambio; se apuntan en cuanto se calculan.
  const need = rows.filter((r) => r.key.startsWith('extract:') && !r.deleted && r.text_for_search && st.emb[r.key] !== hash(r.text_for_search));
  for (let i = 0; i < need.length; i += 20) {
    const batch = need.slice(i, i + 20);
    const vecs = await embed(c, batch.map((r) => r.text_for_search)).catch(() => null);
    if (vecs) { batch.forEach((r, k) => { r.embedding = JSON.stringify(vecs[k]); st.emb[r.key] = hash(r.text_for_search); }); await setState(st); }
  }
  // Supabase exige que todas las filas de una subida tengan las mismas columnas: las que
  // llevan vector van aparte de las que no (asi no se pisa un vector ya guardado con null).
  let sent = 0;
  try {
    for (const group of [rows.filter((r) => r.embedding), rows.filter((r) => !r.embedding)]) {
      for (let i = 0; i < group.length; i += 50) {
        const slice = group.slice(i, i + 50);
        const r = await fetch(`${c.url}/rest/v1/memoria?on_conflict=key`, { method: 'POST', headers: headers(c, { Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(slice) });
        if (!r.ok) throw new Error(`Supabase respondió ${r.status} al subir la memoria: ${(await r.text()).slice(0, 200)}`);
        for (const row of slice) delete st.dirty[row.key];
        sent += slice.length;
        await setState(st);
      }
    }
  } catch (err) {
    st.failedAt = Date.now();
    await setState(st);
    throw err;
  }
  delete st.failedAt;
  st.last = new Date().toISOString();
  await setState(st);
  return sent;
}

// Baja lo que cambio en la nube desde la ultima vez (otro equipo) y lo aplica aqui.
// Lo cambiado aqui y aun no subido no se pisa.
export async function pull() {
  let c = await cfg();
  if (!c.url || !c.key) return 0;
  c = await ensureToken(c);
  const st = await state();
  const since = st.last || '1970-01-01T00:00:00Z';
  const r = await fetch(`${c.url}/rest/v1/memoria?select=key,value,updated_at,deleted&updated_at=gt.${encodeURIComponent(since)}&order=updated_at.asc&limit=1000`, { headers: headers(c) });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status} al bajar la memoria.`);
  const rows = await r.json();
  const set = {}, remove = [];
  st.pulled = st.pulled || {};
  for (const row of rows) {
    if (st.dirty[row.key]) continue;
    if (row.deleted) { remove.push(row.key); delete st.pulled[row.key]; }
    else { set[row.key] = row.value; st.pulled[row.key] = hash(JSON.stringify(row.value ?? null)); }
  }
  if (Object.keys(set).length) await chrome.storage.local.set(set);
  if (remove.length) await chrome.storage.local.remove(remove);
  if (rows.length) st.last = rows[rows.length - 1].updated_at;
  await setState(st);
  return rows.length;
}

// Buscar por significado: el texto se vectoriza con la nube y Supabase devuelve lo mas parecido.
export async function search(query, { course = '', k = 8, queryEn = '' } = {}) {
  let c = await cfg();
  if (!c.url || !c.key) throw new Error('La memoria en la nube no está configurada (Opciones → Memoria).');
  c = await ensureToken(c);
  // Los textos estan en ingles: se busca con la pregunta en ingles (y la original detras).
  const vecs = await embed(c, [queryEn ? `${queryEn}\n${query}` : query]);
  if (!vecs) throw new Error('Para buscar por significado hace falta la API key de la nube (Opciones → Nube).');
  const r = await fetch(`${c.url}/rest/v1/rpc/match_memoria`, { method: 'POST', headers: headers(c), body: JSON.stringify({ query_embedding: JSON.stringify(vecs[0]), match_count: k, course_filter: course }) });
  if (!r.ok) throw new Error(`Supabase respondió ${r.status} al buscar.`);
  return r.json();
}

export async function status() {
  const st = await state();
  const c = await cfg();
  return { configured: !!(c.url && c.key), token: !!c.token, last: st.last, pending: Object.keys(st.dirty).length, failedAt: st.failedAt || null };
}
