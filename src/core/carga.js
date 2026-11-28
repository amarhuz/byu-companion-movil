// Cuánto pesa cada cosa pendiente y en qué orden la pone el curso. Sin DOM: sirve igual
// en el panel y en el service worker.
//
// Dos piezas: `moduleOrder` lee los módulos del curso (la secuencia que el curso pretende:
// lectura → tarea → cuestionario) y `sizeOf` saca de Canvas las señales de tamaño de un
// elemento (palabras, videos, criterios, preguntas…). Los pesos relativos los pone luego
// el modelo con estas señales delante; aquí solo se miden.

import { api, apiAll, stripHtml, videosOf, isTramite, isOpcional } from './canvas-api.js';
import { isFileUrl, isLessonTitle, isWeekLesson } from './materiales.js';

const DAY = 864e5;
const ORDER_TTL = DAY;
const SIZE_TTL = 7 * DAY;

const words = (html) => { const t = stripHtml(html); return t ? t.split(' ').length : 0; };
const imgs = (html) => (String(html || '').match(/<img\b/gi) || []).length;
// Videos de otros reproductores (Brightcove, YouTube, Vimeo, <video>): el devocional y
// varias lecciones no usan el de Canvas.
const otherVideos = (html) => (String(html || '').match(/<iframe\b[^>]*src="[^"]*(?:brightcove|youtube|youtu\.be|vimeo)[^"]*"|<video\b/gi) || []).length;
// Un enlace a un archivo de Word en las instrucciones: hay plantilla que rellenar.
const hasTemplate = (html) => /\.docx?\b/i.test(String(html || '')) || /files\/\d+\/download/i.test(String(html || '')) && /\bword\b|template|plantilla/i.test(String(html || ''));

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

// Las señales de tamaño de varios elementos pendientes (de `listTodo`). Una llamada a
// Canvas por elemento nuevo; se guardan una semana. Se leen y escriben de una vez: si
// cada elemento guardara por su cuenta en paralelo, el último pisaría a los demás.
export async function sizesOf(origin, items) {
  const key = 'sizeCache';
  const { [key]: cache = {} } = await chrome.storage.local.get(key);
  const now = Date.now();
  let changed = false;
  const out = await Promise.all(items.map(async (it) => {
    const hit = cache[it.key];
    if (hit && now - hit.at < SIZE_TTL) return hit.size;
    const size = await measure(origin, it);
    cache[it.key] = { at: now, size };
    changed = true;
    return size;
  }));
  if (changed) {
    for (const k of Object.keys(cache)) if (now - cache[k].at > SIZE_TTL) delete cache[k];
    await chrome.storage.local.set({ [key]: cache });
  }
  return out;
}

async function measure(origin, item) {
  const ref = item.ref;
  const base = { tipo: item.kind, tramite: isTramite(item.title) && item.kind !== 'Gathering', opcional: isOpcional(item.title) };
  if (!ref) return base;
  const { courseId, kind, id } = ref;
  try {
    if (kind === 'pages') {
      const p = await api(origin, `/courses/${courseId}/pages/${decodeURIComponent(id)}`);
      const size = { ...base, palabras: words(p.body), videos: videosOf(p.body).length + otherVideos(p.body), imagenes: imgs(p.body) };
      // En Canvas la lección es una página puente de cien palabras; la lección real vive en
      // el Resource Center (público). Lo que pesa es aquella.
      // Una pagina de preparacion puede mandar a varias: se suman todas.
      const lessons = await linkedLessons(p.body, p.title || item.title);
      if (lessons.length) { size.lecciones = lessons.length; size.leccion = lessons[0].url; for (const l of lessons) { size.palabras += l.palabras; size.videos += l.videos; } }
      return size;
    }
    if (kind === 'assignments') {
      const a = await api(origin, `/courses/${courseId}/assignments/${id}`);
      if (a.quiz_id) return { ...base, ...(await quizSize(origin, courseId, a.quiz_id)) };
      return {
        ...base,
        palabras: words(a.description),
        videos: videosOf(a.description).length,
        criterios: (a.rubric || []).length,
        entrega: (a.submission_types || []).join(', '),
        plantilla: hasTemplate(a.description),
        puntos: a.points_possible ?? null
      };
    }
    if (kind === 'quizzes') return { ...base, ...(await quizSize(origin, courseId, id)) };
    if (kind === 'discussion_topics') {
      const d = await api(origin, `/courses/${courseId}/discussion_topics/${id}`);
      const m = /repl(?:y|ies) to (?:at least )?(\w+)/i.exec(stripHtml(d.message));
      return { ...base, palabras: words(d.message), videos: videosOf(d.message).length, criterios: (d.assignment?.rubric || []).length, respuestas: m ? m[1] : '', puntos: d.assignment?.points_possible ?? null };
    }
  } catch (err) {
    console.warn('[BYU Companion] tamaño de', item.title, err?.message);
  }
  return base;
}

const LESSON_LINK = /href="(https?:\/\/resourcecenter\.byupathway\.(?:org|edu)\/[^"]+)"/gi;

// Las lecciones enlazadas del Resource Center (no el glosario ni las FAQ), medidas. Hasta
// ocho, sin repetir.
// Mismas reglas que canvas.js: sin archivos, y la leccion de la semana solo cuenta desde su
// propia pagina (una preparacion que la enlaza de paso no la suma otra vez).
async function linkedLessons(html, title = '') {
  const self = isLessonTitle(title);
  const urls = [];
  for (const m of String(html || '').matchAll(LESSON_LINK)) {
    const url = m[1].replace(/&amp;/g, '&').split('#')[0];
    if (/glossary|faq|how-do-i/i.test(url) || isFileUrl(url) || urls.includes(url)) continue;
    if (!self && isWeekLesson(url)) continue;
    urls.push(url);
    if (urls.length >= 12) break;
  }
  const out = await Promise.all(urls.map(async (url) => {
    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (!res.ok) return null;
      const page = (await res.text()).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '');
      const main = /<main[\s\S]*?<\/main>/i.exec(page)?.[0] || page;
      return { url, palabras: words(main), videos: new Set([...page.matchAll(/data-video-id="(\d+)"/g)].map((v) => v[1])).size };
    } catch (err) {
      console.warn('[BYU Companion] lección enlazada:', err?.message);
      return null;
    }
  }));
  return out.filter(Boolean);
}

async function quizSize(origin, courseId, quizId) {
  const q = await api(origin, `/courses/${courseId}/quizzes/${quizId}`);
  return { preguntas: q.question_count ?? null, minutos: q.time_limit ?? null, intentos: q.allowed_attempts ?? null, palabras: words(q.description), puntos: q.points_possible ?? null };
}

// Todo junto para los pendientes: orden del módulo y tamaño de cada uno. Devuelve los
// mismos elementos con `orden` y `size`.
export async function measureAll(origin, items) {
  const courses = [...new Set(items.map((it) => it.courseId).filter(Boolean))];
  const orders = {};
  await Promise.all(courses.map(async (c) => { orders[c] = await moduleOrder(origin, c, items.filter((it) => it.courseId === c).map((it) => pathKey(it.url))).catch(() => ({})); }));
  const sizes = await sizesOf(origin, items);
  return items.map((it, i) => ({ ...it, orden: orders[it.courseId]?.[pathKey(it.url)] ?? null, size: sizes[i] }));
}
