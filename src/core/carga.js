// En qué orden pone el curso cada cosa pendiente (lectura → tarea → cuestionario), leído de
// los módulos de Canvas. Sin DOM: sirve igual en el panel y en el service worker.
// (Hasta el 28-11 también medía el tamaño de cada elemento para los pesos de Hoy; Hoy se quitó.)

import { apiAll } from './canvas-api.js';

const DAY = 864e5;
const ORDER_TTL = DAY;

// La ruta del elemento sin dominio ni adornos: es lo que comparten el planificador y los
// módulos ("/courses/1/pages/w01-lesson", "/courses/1/assignments/2").
export function pathKey(url) {
  try { const u = new URL(url); return decodeURIComponent(u.pathname).replace(/\/+$/, '').toLowerCase(); } catch { return ''; }
}

// Posición de cada elemento en los módulos del curso: módulo × 1000 + orden dentro. Los
// que no están en ningún módulo no aparecen. Se guarda un día por curso; pero si no conoce
// algo pendiente (`needed`: sus rutas) y tiene más de una hora, se vuelve a leer. Una semana
// nueva que el curso abre a mitad del día quedaba sin posición en el aparato que leyó antes:
// la computadora y el teléfono ordenaban Todo distinto (27-11).
const ORDER_RETRY = 36e5;
export async function moduleOrder(origin, courseId, needed = []) {
  const key = 'moduleOrderCache';
  const { [key]: cache = {} } = await chrome.storage.local.get(key);
  const hit = cache[courseId];
  const age = hit ? Date.now() - hit.at : Infinity;
  const falta = hit && needed.some((k) => k && hit.order[k] === undefined);
  if (hit && age < ORDER_TTL && !(falta && age > ORDER_RETRY)) return hit.order;
  const mods = await apiAll(origin, `/courses/${courseId}/modules?include[]=items&per_page=50`);
  const order = {};
  // El html_url de un elemento de módulo apunta al módulo ("/modules/items/…"), no al
  // elemento: la ruta real se arma con el tipo y el id (o el slug de la página).
  for (const [m, mod] of mods.entries()) {
    for (const [n, it] of (mod.items || []).entries()) {
      const k = moduleItemKey(courseId, it);
      if (k && order[k] === undefined) order[k] = (mod.position ?? m + 1) * 1000 + (it.position ?? n + 1);
    }
  }
  cache[courseId] = { at: Date.now(), order };
  await chrome.storage.local.set({ [key]: cache });
  return order;
}

const MODULE_PATH = { Page: 'pages', Assignment: 'assignments', Quiz: 'quizzes', Discussion: 'discussion_topics' };

function moduleItemKey(courseId, it) {
  const seg = MODULE_PATH[it.type];
  const id = it.type === 'Page' ? it.page_url : it.content_id;
  return seg && id ? `/courses/${courseId}/${seg}/${String(id).toLowerCase()}` : '';
}
