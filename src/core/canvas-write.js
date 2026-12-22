// Lo único que la extensión escribe en Canvas: la marca "Mark done" de un elemento del
// módulo (lectura, devocional, opcional), y solo cuando Daniel marca o desmarca en la
// extensión. Es el mismo clic que daría él en Canvas; nada más se escribe nunca.
//
// Canvas exige en cada escritura con sesión de navegador la cabecera X-CSRF-Token con el
// valor de la cookie _csrf_token: se lee con chrome.cookies (permiso "cookies").

import { apiAll, canvasFetch } from './canvas-api.js';
import { pathKey } from './carga.js';

const TTL = 864e5;

async function csrf(origin) {
  const c = await chrome.cookies.get({ url: origin, name: '_csrf_token' });
  if (!c?.value) throw new Error('No encuentro la sesión de Canvas (cookie _csrf_token).');
  return decodeURIComponent(c.value);
}

// El elemento de módulo que corresponde a una dirección de Canvas: { moduleId, itemId }.
// Los módulos del curso se leen una vez al día.
export async function moduleItemFor(origin, courseId, url) {
  const key = 'moduleItemsCache';
  const { [key]: cache = {} } = await chrome.storage.local.get(key);
  let hit = cache[courseId];
  if (!hit || Date.now() - hit.at > TTL) {
    const mods = await apiAll(origin, `/courses/${courseId}/modules?include[]=items&per_page=50`);
    const items = {};
    const seg = { Page: 'pages', Assignment: 'assignments', Quiz: 'quizzes', Discussion: 'discussion_topics' };
    for (const mod of mods) for (const it of mod.items || []) {
      const id = it.type === 'Page' ? it.page_url : it.content_id;
      if (!seg[it.type] || !id) continue;
      const k = `/courses/${courseId}/${seg[it.type]}/${String(id).toLowerCase()}`;
      if (!items[k]) items[k] = { moduleId: mod.id, itemId: it.id, requirement: it.completion_requirement?.type || '' };
    }
    hit = { at: Date.now(), items };
    cache[courseId] = hit;
    await chrome.storage.local.set({ [key]: cache });
  }
  return hit.items[pathKey(url)] || null;
}

// Marca (o desmarca) "Mark done" en Canvas. Devuelve true si había un elemento de módulo
// que marcar; false si la página no está en ningún módulo (entonces no hay nada que hacer).
export async function markDone(origin, courseId, url, done) {
  const item = await moduleItemFor(origin, courseId, url);
  if (!item) return false;
  const r = await canvasFetch(`${origin}/api/v1/courses/${courseId}/modules/${item.moduleId}/items/${item.itemId}/done`, {
    method: done ? 'PUT' : 'DELETE',
    headers: { 'X-CSRF-Token': await csrf(origin), Accept: 'application/json' }
  });
  if (r.status === 401) throw Object.assign(new Error('La sesión de Canvas caducó: abre Canvas e inicia sesión.'), { code: 'canvas-login' });
  if (!r.ok) throw new Error(`Canvas respondió ${r.status} al marcar.`);
  return true;
}

// Solo para acciones explícitas del usuario. Serializar también Deshacer.
const envios = new Map();
export function confirmarLectura(ref, url, on) {
  const key = 'marcaCanvas:' + url;
  const anterior = envios.get(url) || Promise.resolve();
  const actual = anterior.catch(() => {}).then(async () => {
    await chrome.storage.local.set({ [key]: { on } });
    await markDone(ref.origin, ref.courseId, url, on);
    await chrome.storage.local.remove(key);
  });
  envios.set(url, actual);
  const terminar = () => { if (envios.get(url) === actual) envios.delete(url); };
  actual.then(terminar, terminar);
  return actual;
}
