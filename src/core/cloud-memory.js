// Memoria en la nube (Supabase): copia sincronizada de lo que la extension guarda en este
// Chrome, para no perderla y para buscar por significado. Sin DOM: sirve igual en el
// service worker y en las paginas. Solo se sube lo que es memoria (extractos, indice,
// marcas, subtitulos); nunca ajustes ni claves.

import { getSettings, saveSettings } from './settings.js';
import { sameUrl } from './library.js';

const SYNC_KEY = 'cloudSync'; // { last, dirty: {key: true}, emb: {key: hash} }
const EMBED_MODEL = 'text-embedding-3-small';

export const isMemoryKey = (k) => /^(extract:|captions:)/.test(k) || ['library', 'readMarks'].includes(k);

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

// ---------- Juntar en vez de pisar (02-12) ----------
// La nube guardaba la última subida entera: el 02-12 la computadora, con la tarea W06 abierta y una
// copia de antes, subió algo y borró el encargo que Daniel acababa de preparar en el teléfono. Ahora
// cada aparato apunta, por clave, la última versión que sabe que está en la nube ("base": su fecha y
// la huella de cada campo de primer nivel; al bajar y al subir). Antes de subir, si la nube tiene una
// más nueva (otro aparato escribió entre medias), se juntan: de cada campo, el de aquí si cambió aquí;
// si no, el de la nube. Sin base (lo de antes de este cambio): lo de aquí, y lo que solo tiene la nube.
const BASE = 'nubeBase:';
const esObjeto = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const huellaDe = (x) => hash(JSON.stringify(x ?? null));
const huellas = (v) => (esObjeto(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, huellaDe(x)])) : null);
export function juntar(local, remoto, base) {
  if (!esObjeto(local) || !esObjeto(remoto)) return local;
  const out = {};
  for (const k of new Set([...Object.keys(remoto), ...Object.keys(local)])) {
    const aqui = base ? huellaDe(local[k]) !== (base[k] ?? huellaDe(null)) : k in local;
    const v = aqui ? local[k] : remoto[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}
// El índice de lo guardado ('library') es una lista: también se junta (07-12: un aparato subió su
// índice sin las páginas de la semana, el otro lo bajó, dejó de verlas y las volvió a leer de Canvas
// con otro nombre: todo W07 dos veces y la IA pagada dos veces). Por id, la entrada más nueva; nunca
// dos de la misma dirección (la más nueva); lo que se borró en un lado no vuelve del otro.
export function juntarIndice(a, b) {
  const porId = new Map();
  for (const e of [...(b || []), ...(a || [])]) { if (!e?.id) continue; const y = porId.get(e.id); if (!y || (e.at || 0) >= (y.at || 0)) porId.set(e.id, e); }
  const porUrl = new Map(); const sinUrl = [];
  for (const e of porId.values()) { if (!e.url) { sinUrl.push(e); continue; } const u = sameUrl(e.url); const y = porUrl.get(u); if (!y || (e.at || 0) > (y.at || 0)) porUrl.set(u, e); }
  return [...porUrl.values(), ...sinUrl].sort((x, y) => (y.at || 0) - (x.at || 0));
}
async function juntarLibreria(local, remoto, c) {
  const m = juntarIndice(local, remoto);
  const enLocal = new Set((local || []).map((e) => e.id)); const enRemoto = new Set((remoto || []).map((e) => e.id));
  const borrados = new Set();
  // Solo en la nube: ¿se borró aquí? (su ficha está marcada como borrada allá).
  const soloRemoto = m.filter((e) => !enLocal.has(e.id)).map((e) => 'extract:' + e.id);
  if (soloRemoto.length && c) { const r = await remotas(c, soloRemoto, 'key,deleted'); for (const k of soloRemoto) if (r[k]?.deleted) borrados.add(k); }
  // Solo aquí: ¿se borró en el otro aparato? (su ficha ya no está aquí).
  const soloLocal = m.filter((e) => !enRemoto.has(e.id)).map((e) => 'extract:' + e.id);
  if (soloLocal.length) { const ex = await chrome.storage.local.get(soloLocal); for (const k of soloLocal) if (!(k in ex)) borrados.add(k); }
  return m.filter((e) => !borrados.has('extract:' + e.id));
}
const esLista = (k, v) => k === 'library' && Array.isArray(v);

const enLista = (keys) => `(${keys.map((k) => `"${String(k).replace(/"/g, '')}"`).join(',')})`;
async function remotas(c, keys, cols) {
  const out = {};
  for (let i = 0; i < keys.length; i += 40) {
    const r = await fetch(`${c.url}/rest/v1/memoria?select=${cols}&key=in.${encodeURIComponent(enLista(keys.slice(i, i + 40)))}`, { headers: headers(c) });
    if (!r.ok) throw new Error(`Supabase respondió ${r.status} al comparar la memoria.`);
    for (const row of await r.json()) out[row.key] = row;
  }
  return out;
}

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
const BACKOFF_MS = 5 * 60 * 1000; // 30 min dejaba un aparato sin subir media hora sin decir nada (02-12)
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
  // Lo que otro aparato escribió después de lo último que este vio se junta, no se pisa (arriba: juntar).
  const bases = await chrome.storage.local.get(keys.map((k) => BASE + k));
  const fechas = await remotas(c, keys, 'key,updated_at,deleted');
  const choque = keys.filter((k) => { const r = fechas[k]; const b = bases[BASE + k]; return r && !r.deleted && (esObjeto(local[k]) || esLista(k, local[k])) && (!b || Date.parse(r.updated_at) > Date.parse(b.at)); });
  if (choque.length) {
    const remos = await remotas(c, choque, 'key,value,updated_at');
    const juntados = {};
    for (const k of choque) {
      if (!remos[k]) continue;
      const m = esLista(k, local[k]) ? await juntarLibreria(local[k], remos[k].value, c) : juntar(local[k], remos[k].value, bases[BASE + k]?.f);
      if (JSON.stringify(m) !== JSON.stringify(local[k])) { local[k] = m; juntados[k] = m; }
    }
    if (Object.keys(juntados).length) await chrome.storage.local.set(juntados);
  }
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
        // Lo subido es lo que ahora tiene la nube: su base, y no se vuelve a subir si nada cambia.
        const nuevas = {};
        for (const row of slice) { delete st.dirty[row.key]; st.pulled[row.key] = huellaDe(row.value); if (esObjeto(row.value) || esLista(row.key, row.value)) nuevas[BASE + row.key] = { at: row.updated_at, f: huellas(row.value) }; }
        if (Object.keys(nuevas).length) await chrome.storage.local.set(nuevas);
        sent += slice.length;
        await setState(st);
      }
    }
  } catch (err) {
    st.failedAt = Date.now();
    st.error = String(err?.message || err).slice(0, 160);
    await setState(st);
    throw err;
  }
  delete st.failedAt; delete st.error;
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
  // Lo que se guardó aquí mientras la bajada estaba en camino (una marca, una respuesta) aún no está
  // apuntado como pendiente: se junta con lo bajado en vez de pisarlo (08-12: la encuesta W07, deslizada
  // en el teléfono justo al volver a la lista, volvía a salir). Lo de aquí que no cambió desde la
  // última vez (su base) toma lo de la nube, como antes.
  const objetos = rows.filter((row) => !row.deleted && !st.dirty[row.key] && esObjeto(row.value)).map((row) => row.key);
  const ahora = objetos.length ? await chrome.storage.local.get([...objetos, ...objetos.map((k) => BASE + k)]) : {};
  for (const row of rows) {
    if (st.dirty[row.key]) continue; // lo de aquí sin subir: al subir se junta con esto (juntar)
    if (row.deleted) { remove.push(row.key, BASE + row.key); delete st.pulled[row.key]; }
    else {
      let v = row.value;
      const base = ahora[BASE + row.key]?.f;
      if (base && esObjeto(v) && esObjeto(ahora[row.key])) {
        const m = juntar(ahora[row.key], v, base);
        if (JSON.stringify(m) !== JSON.stringify(v)) { v = m; st.dirty[row.key] = true; }
      }
      set[row.key] = v; st.pulled[row.key] = hash(JSON.stringify(row.value ?? null));
      if (esObjeto(row.value)) set[BASE + row.key] = { at: row.updated_at, f: huellas(row.value) };
    }
  }
  // El índice se junta con el de aquí en vez de sustituirlo (juntarIndice); si sale distinto de lo
  // bajado, se sube después.
  const lib = rows.find((r) => r.key === 'library' && !r.deleted && !st.dirty.library);
  if (lib) { delete set.library; delete set[BASE + 'library']; }
  if (Object.keys(set).length) await chrome.storage.local.set(set);
  if (remove.length) await chrome.storage.local.remove(remove);
  if (lib) {
    const { library: local = [] } = await chrome.storage.local.get('library');
    const m = await juntarLibreria(Array.isArray(local) ? local : [], lib.value || [], c);
    await chrome.storage.local.set({ library: m, [BASE + 'library']: { at: lib.updated_at, f: null } });
    if (JSON.stringify(m) !== JSON.stringify(lib.value)) st.dirty.library = true;
  }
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
  return { configured: !!(c.url && c.key), token: !!c.token, last: st.last, pending: Object.keys(st.dirty).length, failedAt: st.failedAt || null, error: st.error || '' };
}
