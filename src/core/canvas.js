// La API de Canvas, con la sesión del navegador (cookies): lo que Daniel ve en Canvas lo
// puede leer la extensión sin pedirle credenciales. Solo lecturas (GET).
//
// Dos usos: sacar un elemento del curso limpio (tarea, página, discusión, cuestionario) y
// listar lo que hay pendiente. Funciona igual desde un content script en Canvas y desde una
// página de la extensión (el permiso de host para *.instructure.com deja pasar las cookies).

import { fragmentToMarkdown, fragmentToText, htmlToMarkdown, pickMain } from './html-to-md.js';
import { DOCX_V, docxToMarkdown } from './docx.js';
import { leerXlsx, vistaPlantilla } from './xlsxplantilla.js';
import { pdfToText } from './pdf.js';
import { citaLeccion, enunciadoDe, temaEnTexto, cleanTitle, dedupeMaterials, isFileUrl, isHowTo, isLessonTitle, isWeekLesson, linkRoles, linksWithContext, namedPages, normUrl } from './materiales.js';

// Los bytes de los .docx bajados al reunir material, por URL, para que la vista no los
// vuelva a bajar al leer los campos de la plantilla (misma pestana, en memoria).
export const fileBytes = new Map();
import { ITEM_URL, api, apiAll, isGathering, isDevotional, parseItemUrl, absolute, when, listCourses, listTodo, listAnnouncements, listFeedback, videosOf, listConversations, getConversation, courseGrade, isTramite, isOpcional, esEncuestaExterna, canvasFetch } from './canvas-api.js';
export { ITEM_URL, api, isGathering, isDevotional, parseItemUrl, when, listCourses, listTodo, listAnnouncements, listFeedback, videosOf, listConversations, getConversation, courseGrade, isTramite, isOpcional, canvasFetch };


const SUBMISSION = {
  online_text_entry: 'escribir el texto en Canvas',
  online_upload: 'subir un archivo',
  online_url: 'entregar un enlace',
  media_recording: 'grabación de audio o video',
  discussion_topic: 'responder en la discusión',
  online_quiz: 'cuestionario',
  on_paper: 'en papel',
  external_tool: 'herramienta externa',
  not_graded: 'sin calificación',
  none: 'sin entrega'
};

const KIND_LABEL = { assignments: 'Tarea', pages: 'Lectura', discussion_topics: 'Discusión', quizzes: 'Cuestionario' };

// ---------- Un elemento del curso, limpio ----------



// El nombre del curso cambia una vez por trimestre: se guarda un dia y se ahorra una llamada
// por cada elemento abierto.
// Con sus profesores (13-10): el encabezado de un ensayo lleva el nombre de la instructora, y no
// estaba en ninguna parte (el plan ponia "[falta: nombre del instructor]").
async function courseName(origin, courseId) {
  const key = 'courseNames';
  // Al guardar desde una página el script aislado no tiene acceso al almacén del perfil.
  const cacheLocal = !!globalThis.BYU_MOVIL || !/^https?:$/.test(globalThis.location?.protocol);
  const { [key]: cache = {} } = cacheLocal ? await chrome.storage.local.get(key) : {};
  const hit = cache[courseId];
  if (hit?.profes && Date.now() - hit.at < 864e5) return hit.name;
  const course = await api(origin, `/courses/${courseId}?include[]=teachers`).catch(() => null);
  const name = course?.name || hit?.name || `Curso ${courseId}`;
  const profes = (course?.teachers || []).map((t) => t?.display_name || t?.name).filter(Boolean);
  cache[courseId] = { name, profes, at: Date.now() };
  if (cacheLocal) await chrome.storage.local.set({ [key]: cache });
  return name;
}

export async function extractItem({ origin, courseId, kind, id, url }) {
  const curso = await courseName(origin, courseId);
  const link = url || `${origin}/courses/${courseId}/${kind}/${id}`;
  const common = { courseId: String(courseId), canvasKind: kind, canvasId: String(id), course: curso };

  if (kind === 'assignments') {
    const a = await api(origin, `/courses/${courseId}/assignments/${id}`);
    // Un quiz o una discusión también tienen su "assignment" (la dirección de su nota, la que
    // abre el aviso de calificación). Se extrae lo de verdad: si no, el W03 Math Quiz y el
    // Gathering de PC102 salían como tarea, duplicados y con Destacados y juego de tarea.
    if (a.quiz_id) return extractItem({ origin, courseId, kind: 'quizzes', id: a.quiz_id });
    if (a.discussion_topic?.id) return extractItem({ origin, courseId, kind: 'discussion_topics', id: a.discussion_topic.id });
    return build({
      ...common,
      url: a.html_url || link,
      title: a.name || 'Tarea',
      kind: 'Tarea',
      due: a.due_at || '',
      points: a.points_possible,
      meta: [
        ['Curso', curso],
        ['Tipo', 'Tarea'],
        ['Entrega', when(a.due_at)],
        ['Disponible desde', when(a.unlock_at)],
        ['Cierra', when(a.lock_at)],
        ['Puntos', a.points_possible],
        ['Cómo se entrega', (a.submission_types || []).map((t) => SUBMISSION[t] || t).join(', ')],
        ['Formatos aceptados', (a.allowed_extensions || []).join(', ')],
        ['Intentos permitidos', a.allowed_attempts > 0 ? a.allowed_attempts : '']
      ],
      sections: [{ title: 'Instrucciones', body: fragmentToMarkdown(a.description, origin) }],
      rubric: rubricOf(a.rubric)
    });
  }

  if (kind === 'pages') {
    const p = await api(origin, `/courses/${courseId}/pages/${decodeURIComponent(id)}`);
    const devotional = isDevotional(p.title);
    const sections = [{ title: 'Contenido', body: fragmentToMarkdown(p.body, origin) }];
    // En Canvas la leccion suele ser una pagina puente de cien palabras que enlaza a la
    // leccion real del Resource Center: se abre esa directamente. La direccion (y la marca
    // de leida) sigue siendo la de Canvas, que es la que mira Que toca.
    // Una pagina de preparacion puede mandar a varias lecciones: todas, cada una en su
    // seccion, y la pagina de Canvas al final.
    const lessons = !devotional ? await linkedLessons(p.body, p.title) : [];
    for (const l of [...lessons].reverse()) sections.unshift({ title: l.title, body: l.text });
    return build({
      ...common,
      url: p.html_url || link,
      lessonUrl: lessons[0]?.url || '',
      lessons: lessons.map((l) => ({ title: l.title, url: l.url, text: l.text })),
      title: p.title || 'Lectura',
      kind: devotional ? 'Devocional' : 'Lectura',
      meta: [['Curso', curso], ['Tipo', devotional ? 'Devocional' : 'Lectura'], ['Actualizada', when(p.updated_at)], ['Lección', lessons[0]?.url || '']],
      sections
    });
  }

  if (kind === 'discussion_topics') {
    const d = await api(origin, `/courses/${courseId}/discussion_topics/${id}`);
    // Un anuncio de la instructora es, para Canvas, una discusion mas; para Daniel no.
    if (d.is_announcement) return announcementItem(origin, d, curso, common);
    return build({
      ...common,
      url: d.html_url || link,
      title: d.title || 'Discusión',
      kind: 'Discusión',
      due: d.assignment?.due_at || d.todo_date || '',
      points: d.assignment?.points_possible,
      meta: [
        ['Curso', curso],
        ['Tipo', 'Discusión'],
        ['Entrega', when(d.assignment?.due_at || d.todo_date)],
        ['Puntos', d.assignment?.points_possible],
        ['Cierra', when(d.lock_at)],
        ['Respuestas publicadas', d.discussion_subentry_count]
      ],
      sections: [{ title: 'Consigna', body: fragmentToMarkdown(d.message, origin) }],
      rubric: rubricOf(d.assignment?.rubric)
    });
  }

  const q = await api(origin, `/courses/${courseId}/quizzes/${id}`);
  // Un "quiz" de una pregunta llamado Gathering es el reporte de asistencia a la reunion.
  const gathering = isGathering(q.title) && (q.question_count || 0) <= 2;
  return build({
    ...common,
    url: q.html_url || link,
    title: q.title || 'Cuestionario',
    kind: gathering ? 'Gathering' : 'Cuestionario',
    due: q.due_at || '',
    points: q.points_possible,
    meta: [
      ['Curso', curso],
      ['Tipo', 'Cuestionario'],
      ['Entrega', when(q.due_at)],
      ['Puntos', q.points_possible],
      ['Preguntas', q.question_count],
      ['Tiempo límite', q.time_limit ? `${q.time_limit} minutos` : ''],
      ['Intentos permitidos', q.allowed_attempts === -1 ? 'sin límite' : q.allowed_attempts]
    ],
    sections: [{ title: 'Instrucciones', body: fragmentToMarkdown(q.description, origin) }]
  });
}

// Las lecciones reales enlazadas desde una pagina puente de Canvas (Resource Center,
// publico): solo si la pagina es corta (si tiene contenido propio, no es puente). Hasta
// seis, sin glosario ni FAQ, en el orden en que la pagina las enlaza.
const LESSON_LINK = /href="(https?:\/\/resourcecenter\.byupathway\.(?:org|edu)\/[^"#?]+)/gi;
// Una pagina de preparacion ("Writing Prep") enlaza de paso a la leccion de la semana:
// esa no se incrusta (es otra lectura, la primera de la semana; incrustarla la duplicaba y
// dejaba fuera las lecciones propias de la preparacion por el tope). Solo la propia pagina
// de la leccion ("W04 Lesson: …") incrusta su leccion del Resource Center.
async function linkedLessons(html, title = '') {
  if (fragmentToText(html).split(/\s+/).length > 500) return [];
  const self = isLessonTitle(title);
  const urls = [];
  for (const m of String(html || '').matchAll(LESSON_LINK)) {
    const url = m[1].replace(/&amp;/g, '&').replace(/\/+$/, '');
    if (/glossary|faq|how-do-i/i.test(url) || isFileUrl(url) || urls.includes(url)) continue;
    if (!self && isWeekLesson(url)) continue;
    urls.push(url);
    if (urls.length >= 12) break;
  }
  const got = await Promise.all(urls.map(async (url) => {
    try {
      const r = await fetch(url, { credentials: 'omit' });
      if (!r.ok) return null;
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      const text = htmlToMarkdown(pickMain(doc), url);
      if (!text.trim()) return null;
      const title = (doc.querySelector('h1')?.textContent || doc.title || 'Lección').replace(/\s+/g, ' ').trim();
      return { url, title, text: text.slice(0, 40000) };
    } catch (err) {
      console.warn('[BYU Companion] lección enlazada:', err?.message);
      return null;
    }
  }));
  return got.filter(Boolean);
}

// ---------- Calificaciones con comentario del grader ----------

// Entregas calificadas por una persona (los cuestionarios automaticos llevan grader
// negativo) que traen comentario. Es lo que merece aviso: ahi esta lo que aprender.
// La calificacion de una tarea concreta, con comentarios y rubrica marcada.
export async function getFeedback(origin, courseId, assignmentId) {
  const s = await api(origin, `/courses/${courseId}/assignments/${assignmentId}/submissions/self?include[]=submission_comments&include[]=rubric_assessment`);
  if (s.workflow_state !== 'graded') return null;
  const submissionUrl = `${origin}/courses/${courseId}/assignments/${assignmentId}/submissions/${s.user_id}`;
  const fb = feedbackOf(s);
  // La API pierde los parrafos del comentario; la pagina de la entrega los tiene como
  // HTML (<br><br>). Se lee de ahi la version con formato y se empareja por contenido.
  try {
    const html = await (await canvasFetch(submissionUrl)).text();
    for (const c of fb.comments) { const rich = richComment(html, c.text); if (rich) c.text = rich; }
  } catch { /* se queda la version sin parrafos */ }
  return { human: s.grader_id > 0, submissionId: String(s.id), submissionUrl, ...fb };
}

// El comentario con formato va en la pagina de la entrega como HTML escapado dentro de
// un atributo ("&lt;p&gt;Hi Daniel,&lt;br&gt;&lt;br&gt;…"). Se localiza por una frase del
// comentario, se toma el atributo entero, se desescapa y se leen sus parrafos.
function richComment(html, plain) {
  const words = plain.split(/\s+/).filter((w) => /^[a-z]+$/i.test(w));
  // Una frase de en medio, sin puntuacion: dentro de un mismo tramo de texto.
  for (let start = 5; start + 4 <= words.length && start < 40; start += 3) {
    const probe = words.slice(start, start + 4).join(' ');
    const i = html.indexOf(probe);
    if (i < 0) continue;
    let a = i; while (a > 0 && html[a] !== '"' && html[a] !== '>') a--;
    let b = i; while (b < html.length && html[b] !== '"' && html[b] !== '<') b++;
    if (html[a] !== '"' || html[b] !== '"') continue;
    const un = html.slice(a + 1, b).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    if (!/<(br|p|div)\b/i.test(un)) return '';
    const el = new DOMParser().parseFromString('<div>' + un + '</div>', 'text/html').body.firstChild;
    return htmlParagraphs(el);
  }
  return '';
}

// Texto con parrafos a partir del HTML de un comentario (<br>, <p>, <div>).
function htmlParagraphs(el) {
  for (const br of el.querySelectorAll('br')) br.replaceWith('\n');
  for (const b of el.querySelectorAll('p, div, li')) { b.prepend('\n'); b.append('\n'); }
  return el.textContent.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function feedbackOf(s) {
  return {
    score: s.score,
    points: s.assignment?.points_possible,
    gradedAt: s.graded_at || '',
    // La API entrega el comentario sin sus saltos de linea ("Hi Daniel,Thank you…"): un
    // signo de puntuacion pegado a una mayuscula es donde habia un parrafo. Se recupera.
    comments: (s.submission_comments || []).filter((c) => c.comment && c.author_id !== s.user_id).map((c) => ({ by: c.author_name || '', at: c.created_at || '', text: (/<[a-z][^>]*>/i.test(c.comment) ? fragmentToText(c.comment) : String(c.comment)).replace(/\r/g, '').replace(/([.!?,:;])(?=[A-Z¡¿"“(])/g, '$1\n').replace(/[ \t]+\n/g, '\n').trim() })),
    // { idCriterio: { points, rating_id, comments } }
    rubric: s.rubric_assessment || null
  };
}

// ---------- Anuncios ----------

// Los anuncios de todos los cursos activos (ultimos `daysBack` dias), los mas nuevos primero.
// Los videos del reproductor de Canvas incrustados en un anuncio (sin subtitulos casi
// siempre): se transcriben desde la vista para poder resumirlos.
async function announcementItem(origin, d, curso, common) {
  const videos = videosOf(d.message);
  // El nombre del archivo ("PC101 Week 2 Overview.mp4") es lo unico que dice de que va el video.
  await Promise.all(videos.map(async (v) => {
    try {
      const info = await (await fetch(`${origin}/media_attachments/${v.id}/info`, { credentials: 'include' })).json();
      v.title = String(info.title || '').replace(/\.(mp4|mov|m4v|webm)$/i, '').trim();
    } catch { /* sin titulo */ }
  }));
  const posted = d.posted_at || d.created_at || '';
  return build({
    ...common,
    url: absolute(origin, d.html_url) || `${origin}/courses/${common.courseId}/discussion_topics/${d.id}`,
    title: d.title || 'Anuncio',
    kind: 'Anuncio',
    posted,
    videos,
    meta: [
      ['Curso', curso],
      ['Tipo', 'Anuncio'],
      ['Publicado', when(posted)],
      ['De', d.author?.display_name || d.user_name || ''],
      ['Videos', videos.length ? videos.map((v) => v.title || 'video').join(', ') : '']
    ],
    sections: [{ title: 'Anuncio', body: fragmentToMarkdown(d.message, origin) }]
  });
}

// El material de una semana del curso, leido del modulo "Week 0N": leccion, cuestionarios,
// tareas y paginas de instrucciones, hasta la cabecera "Optional". Es lo que hay que tener
// delante para juzgar un anuncio (que llega antes de que Daniel haya abierto nada).
export async function weekMaterial(origin, courseId, week, { onProgress, max = 10 } = {}) {
  if (!week) return [];
  const mods = await apiAll(origin, `/courses/${courseId}/modules?include[]=items&per_page=50`);
  const re = new RegExp(`\\bweek\\s*0*${week}\\b`, 'i');
  const wTitle = new RegExp(`^\\s*W0*${week}\\b`, 'i');
  const mod = mods.find((m) => re.test(m.name || '')) || mods.find((m) => (m.items || []).some((i) => wTitle.test(i.title || '')));
  if (!mod) return [];
  const items = [];
  for (const i of mod.items || []) {
    if (i.type === 'SubHeader' && /optional/i.test(i.title || '')) break;
    if (!['Assignment', 'Page', 'Quiz', 'Discussion'].includes(i.type) || !i.html_url) continue;
    items.push(i);
  }
  // De cuatro en cuatro (no uno a uno): son llamadas independientes.
  const list = items.slice(0, max);
  const out = [];
  let done = 0;
  const one = async (i) => {
    const ref = parseItemUrl(absolute(origin, i.html_url));
    if (!ref) return;
    try { out.push(await extractItem(ref)); } catch (err) { console.warn('[BYU Companion] material de la semana:', i.title, err?.message); }
    onProgress?.(`${++done}/${list.length}`);
  };
  for (let k = 0; k < list.length; k += 4) await Promise.all(list.slice(k, k + 4).map(one));
  return out;
}


// La rúbrica, estructurada (para la lista de comprobación) y como tabla (para el texto).
// La rubrica tal como la usa el grader: cada criterio con sus niveles (Good / Fair / Not
// Yet / Zero), el texto de cada nivel y sus puntos fijos.
function rubricOf(items) {
  if (!Array.isArray(items) || !items.length) return [];
  return items.map((c) => ({
    id: c.id || '',
    criterio: fragmentToText(c.description || '').replace(/[\u200b\u200c]/g, ''),
    puntos: c.points ?? '',
    detalle: fragmentToText(c.long_description || ''),
    niveles: (c.ratings || []).map((r) => {
      const t = fragmentToText(r.description || '');
      const m = /^([A-Za-z][A-Za-z ]{1,20}):\s*(.*)$/.exec(t);
      return { id: r.id || '', nombre: m ? m[1].trim() : '', texto: m ? m[2].trim() : t, puntos: r.points ?? '' };
    })
  }));
}

export function rubricTable(rubric) {
  if (!rubric?.length) return '';
  const cell = (t) => String(t ?? '').replace(/\|/g, '\\|');
  return ['| Criterio | Puntos | Niveles |', '| --- | --- | --- |',
    ...rubric.map((r) => `| ${cell(r.criterio)} | ${cell(r.puntos)} | ${cell((r.niveles || []).map((n) => `${n.puntos} ${n.nombre}: ${n.texto}`).join(' · ') || r.detalle)} |`)].join('\n');
}


// Texto final: título, datos, secciones y rúbrica. Se devuelven también las partes.
// Lo que es tramite (encuesta, reporte de asistencia, check-in) u opcional (practica,
// vocabulario) se etiqueta desde el titulo: no merece briefing largo ni desarrollo.

// Version de la extraccion: al cambiar lo que se incrusta (2: una preparacion ya no arrastra
// la leccion de la semana), lo extraido con la anterior se vuelve a extraer solo.
export const EXTRACT_V = 3; // 3 (25-11): las listas dentro de listas ("ol > ol") ya no se pierden

export function build({ title, kind, meta, sections, rubric = [], url, ...rest }) {
  const rows = [...meta, ['Enlace', url], ['Extraído', when(new Date().toISOString())]]
    .filter(([, v]) => v !== '' && v !== null && v !== undefined);
  const lines = [`# ${title}`, ''];
  for (const [k, v] of rows) lines.push(`- **${k}:** ${v}`);
  const parts = sections.filter((s) => (s.body || '').trim());
  if (rubric.length) parts.push({ title: 'Rúbrica', body: rubricTable(rubric) });
  for (const s of parts) lines.push('', '---', '', `## ${s.title}`, '', s.body.trim());
  const markdown = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
  return { ...rest, url, title, kind, meta: rows, sections: parts, rubric, markdown, extractV: EXTRACT_V, tramite: (isTramite(title) || esEncuestaExterna({ meta: rows, markdown })) && kind !== 'Gathering', opcional: isOpcional(title) };
}

// ---------- El material de una tarea ----------
//
// Lo que hace falta tener delante para hacerla, reunido solo: los archivos que enlaza (la
// plantilla de Word, leida por dentro), las paginas del curso que enlaza, la leccion de la
// semana (del modulo que contiene la tarea, elegida por las palabras del titulo) y los
// enlaces externos, listados. Las demas paginas del modulo quedan a un clic.

const STOP = new Set(['application', 'activity', 'assignment', 'quiz', 'lesson', 'prep', 'week', 'pathwayconnect', 'gathering', 'discussion', 'optional', 'practice']);
export const MAX_TEXT = 24000;

function keywords(title) {
  return String(title || '').toLowerCase().replace(/\bw\d+\b/g, ' ').split(/[^a-záéíóúñ]+/)
    .filter((w) => w.length >= 5 && !STOP.has(w));
}

export function linksOf(markdown) {
  const out = [];
  // Las imagenes (![alt](src)) no son enlaces, aunque vayan dentro de uno.
  for (const m of String(markdown || '').matchAll(/(!?)\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
    if (m[1] || /\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(m[3])) continue;
    out.push({ text: m[2].trim(), url: m[3] });
  }
  return out;
}

// Que es un enlace de Canvas, por su direccion.
export function kindOfUrl(url) {
  const ref = parseItemUrl(url);
  if (ref) return KIND_LABEL[ref.kind] || 'enlace';
  if (isFileUrl(url)) return 'Archivo';
  if (/^https?:\/\/[^/]*byupathway\.(org|edu)\//.test(url)) return 'Lectura';
  return 'enlace';
}

export async function gatherMaterials(origin, data) {
  const courseId = data.courseId;
  const errors = [];
  // Una pagina que manda a varias lecciones entra como cada una de sus lecciones (para que
  // el modelo las vea todas; si fueran una sola pieza solo veria la primera). Una pagina
  // que incrusta UNA leccion del Resource Center lleva esa direccion como alias: es la
  // misma leccion con dos direcciones, y asi no entra dos veces.
  const pageMaterials = (page) => {
    const lessons = page.lessons || [];
    if (lessons.length > 1) return [{ kind: 'leccion', title: page.title, url: page.url, prep: true, text: '', children: lessons.map((l) => ({ title: l.title, url: l.url })) }, ...lessons.map((l) => ({ kind: 'leccion', title: l.title, url: l.url, text: l.text.slice(0, MAX_TEXT) }))];
    return [{ kind: 'leccion', title: page.title, url: page.url, alias: lessons[0]?.url || '', text: sectionsText(page).slice(0, MAX_TEXT) }];
  };
  const sampleRe = /\b(sample|example|ejemplo|model)\b/i;
  const rcPage = (url) => /^https?:\/\/[^/]*byupathway\.(org|edu)\//.test(url) && !isFileUrl(url) && !isHowTo(url);

  // 1) Lo que enlaza el propio enunciado: cada enlace se resuelve a la vez que los demas
  // (no dependen entre si); el orden del enunciado se conserva al juntar. La frase en la
  // que va el enlace dice si es contenido (se lee) o ayuda opcional (queda a un clic).
  const linkTask = async ({ text, url, role }) => {
    text = cleanTitle(text);
    if (role === 'ruido') return [];
    if (/^https?:\/\/[^/]+\/(courses\/\d+\/)?files\/\d+/.test(url) && url.startsWith(origin)) {
      const id = /\/files\/(\d+)/.exec(url)[1];
      try {
        const f = await api(origin, courseId ? `/courses/${courseId}/files/${id}` : `/files/${id}`);
        const isDocx = /wordprocessingml|msword/.test(f['content-type'] || '') || /\.docx?$/i.test(f.display_name || '');
        const isPdf = /pdf/i.test(f['content-type'] || '') || /\.pdf$/i.test(f.display_name || '');
        const isXlsx = /spreadsheetml|ms-excel/.test(f['content-type'] || '') || /\.xlsx?$/i.test(f.display_name || '');
        let body = '';
        // Un Excel enlazado es la plantilla de la tarea (25-11): se lee por dentro, como la veria Daniel.
        if (isXlsx && f.url) {
          const r = await canvasFetch(f.url);
          if (r.ok) { const buf = await r.arrayBuffer(); fileBytes.set(f.url, buf); body = await leerXlsx(buf).then((l) => vistaPlantilla(l).texto).catch((err) => { errors.push(`leer ${f.display_name || text}: ${err.message}`); return ''; }); }
          const sampleX = sampleRe.test(`${text} ${f.display_name || ''}`);
          return [{ kind: sampleX ? 'ejemplo' : 'plantilla', xlsx: true, title: f.display_name || text || 'Archivo', url, download: f.url || '', size: f.size || 0, text: body.slice(0, MAX_TEXT) }];
        }
        if ((isDocx || isPdf) && f.url) {
          const r = await canvasFetch(f.url);
          if (r.ok) { const buf = await r.arrayBuffer(); fileBytes.set(f.url, buf); body = await (isDocx ? docxToMarkdown(buf) : pdfToText(buf)).catch((err) => { errors.push(`leer ${f.display_name || text}: ${err.message}`); return ''; }); }
        }
        // Un Word o PDF enlazado como "sample" o "example" es un ejemplo ya relleno, no la
        // plantilla: sirve para ver la forma, nunca para rellenarlo.
        const sample = sampleRe.test(`${text} ${f.display_name || ''}`);
        return [{ kind: isDocx ? (sample ? 'ejemplo' : 'plantilla') : isPdf && sample ? 'ejemplo' : 'archivo', title: f.display_name || text || 'Archivo', url, download: f.url || '', size: f.size || 0, text: body.slice(0, MAX_TEXT), ...(isDocx ? { docxV: DOCX_V } : {}) }];
      } catch (err) {
        errors.push(`archivo ${text || id}: ${err.message}`);
        return [{ kind: 'archivo', title: text || 'Archivo', url, text: '', error: err.message }];
      }
    }
    // Un PDF publico (byupathway o Google): se baja y se lee por dentro.
    if (/\.pdf(\?|$)/i.test(url) && /byupathway\.(org|edu)|googleusercontent|drive\.google/i.test(url)) {
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (!r.ok) throw new Error(`respondió ${r.status}`);
        const buf = await r.arrayBuffer();
        const body = await pdfToText(buf).catch(() => '');
        return [{ kind: sampleRe.test(`${text} ${url}`) ? 'ejemplo' : 'archivo', title: text || decodeURIComponent(url.split('/').pop()), url, download: url, size: buf.byteLength, text: body.slice(0, MAX_TEXT), optional: role === 'complementario', agenda: data.kind === 'Gathering' && /agenda/i.test(text) }];
      } catch (err) {
        errors.push(`archivo ${text || url}: ${err.message}`);
        return [{ kind: 'archivo', title: text || 'Archivo', url, text: '', error: err.message }];
      }
    }
    // La plantilla puede vivir en el Resource Center (publico): se baja y se lee igual.
    if (/^https?:\/\/[^/]*byupathway\.(org|edu)\/.*\.docx?(\?|$)/i.test(url)) {
      try {
        const r = await fetch(url, { credentials: 'omit' });
        if (!r.ok) throw new Error(`respondió ${r.status}`);
        const buf = await r.arrayBuffer();
        fileBytes.set(url, buf);
        const body = await docxToMarkdown(buf).catch(() => '');
        return [{ kind: sampleRe.test(`${text} ${url}`) ? 'ejemplo' : 'plantilla', title: text || decodeURIComponent(url.split('/').pop()), url, download: url, size: buf.byteLength, text: body.slice(0, MAX_TEXT), docxV: DOCX_V }];
      } catch (err) {
        errors.push(`archivo ${text || url}: ${err.message}`);
        return [{ kind: 'archivo', title: text || 'Archivo', url, text: '', error: err.message }];
      }
    }
    const ref = parseItemUrl(url);
    if (ref && ref.kind === 'pages' && url.startsWith(origin)) {
      if (role === 'complementario') return [{ kind: 'leccion', title: text || 'Página', url, text: '', optional: true }];
      try { return pageMaterials(await extractItem(ref)); }
      catch (err) { errors.push(`página ${text || url}: ${err.message}`); return [{ kind: 'leccion', title: text || 'Página', url, text: '', error: err.message }]; }
    }
    // Un documento de Google publico (una transcripcion publicada, una guia compartida) es
    // contenido: se lee como pagina; si no se deja (privado), queda como enlace.
    const gdoc = googleDocText(url);
    if (gdoc && role === 'principal') {
      try { const page = await fetchRcPage(gdoc, text); if (page.text.trim().length > 80) return [{ kind: 'leccion', title: text || page.title, url, text: page.text.slice(0, MAX_TEXT) }]; }
      catch (err) { console.warn('[BYU Companion] doc de Google:', err?.message); }
      return [{ kind: 'enlace', title: text || url, url, text: '' }];
    }
    // Una leccion del Resource Center enlazada como fuente ("use the list from W04 Lesson")
    // es contenido: se lee ya, sin esperar a que Destacados la nombre.
    if (rcPage(url) && role === 'principal') {
      try { const page = await fetchRcPage(url, text); return [{ kind: 'leccion', title: page.title, url, text: page.text.slice(0, MAX_TEXT) }]; }
      catch (err) { errors.push(`lección ${text || url}: ${err.message}`); return [{ kind: 'enlace', title: text || url, url, text: '', error: err.message }]; }
    }
    if (!url.startsWith(origin) || !/\/(courses|files)\//.test(url)) {
      return [{ kind: 'enlace', title: text || url, url, text: '', optional: role === 'complementario', agenda: data.kind === 'Gathering' && /agenda/i.test(text) && /byupathway\.(org|edu)/.test(url) }];
    }
    return [];
  };

  // 2) Los modulos del curso, pedidos a la vez que los enlaces.
  const modulesTask = async () => {
    if (!courseId || !data.canvasId) return null;
    try { return await apiAll(origin, `/courses/${courseId}/modules?include[]=items&per_page=50`); }
    catch (err) { errors.push('módulo: ' + err.message); return null; }
  };

  const [linkLists, mods] = await Promise.all([Promise.all(linkRoles(linksWithContext(data.markdown)).map(linkTask)), modulesTask()]);
  const materials = [];
  const seen = new Set();
  const add = (m) => { if (!seen.has(normUrl(m.url))) { seen.add(normUrl(m.url)); if (m.alias) seen.add(normUrl(m.alias)); materials.push(m); } };
  for (const list of linkLists) for (const m of list) add(m);

  // 3) Las paginas del curso que el enunciado NOMBRA, esten en el modulo que esten ("Using
  // what you have learned at W03 Writing Prep": la tarea de W04 usa una pagina de W03), y
  // las del modulo de la semana que hablan de lo mismo. La leccion de la semana entra solo
  // si la tarea la cita (por nombre o por enlace): si no, queda a un clic, como las demas.
  let module = null;
  if (mods) {
    const pageOf = (i) => ({ title: i.title, slug: i.page_url, url: `${origin}/courses/${courseId}/pages/${i.page_url}` });
    const allPages = mods.flatMap((m) => (m.items || []).filter((i) => i.type === 'Page' && i.page_url && i.page_url !== data.canvasId).map(pageOf));
    const named = new Set(namedPages(data.markdown, allPages).map((pg) => normUrl(pg.url)));
    const citesLesson = linksWithContext(data.markdown).some((l) => isWeekLesson(l.url)) || citaLeccion(data.markdown);
    const kindType = { assignments: 'Assignment', quizzes: 'Quiz', discussion_topics: 'Discussion', pages: 'Page' }[data.canvasKind];
    const mod = mods.find((m) => (m.items || []).some((i) => i.type === kindType
      && (kindType === 'Page' ? i.page_url === data.canvasId : String(i.content_id) === String(data.canvasId))));
    const pages = mod ? (mod.items || []).filter((i) => i.type === 'Page' && i.page_url && i.page_url !== data.canvasId).map(pageOf) : [];
    if (mod) module = { name: mod.name, pages };
    const words = keywords(data.title);
    const wanted = new Map();
    for (const pg of allPages) if (named.has(normUrl(pg.url))) wanted.set(normUrl(pg.url), pg);
    for (const pg of pages) {
      const k = normUrl(pg.url);
      if (wanted.has(k)) continue;
      const tw = pg.title.toLowerCase();
      // La leccion de la semana: si la tarea la cita, o si es un cuestionario que habla de lo
      // mismo ("W02 Quiz: Learning How to Learn" ↔ "W02 Lesson: Learning How to Learn").
      const shares = words.some((w) => tw.includes(w));
      if (isLessonTitle(pg.title)) { if (citesLesson || named.has(k) || (data.kind === 'Cuestionario' && shares) || temaEnTexto(pg.title, enunciadoDe(data))) wanted.set(k, pg); continue; }
      if (shares) wanted.set(k, pg);
    }
    const got = await Promise.all([...wanted.values()].filter((pg) => !seen.has(normUrl(pg.url))).map(async (pg) => {
      try { return pageMaterials(await extractItem({ origin, courseId, kind: 'pages', id: pg.slug, url: pg.url })); }
      catch (err) { errors.push(`página ${pg.title}: ${err.message}`); return []; }
    }));
    for (const list of got) for (const m of list) add(m);
    for (const pg of pages) pg.attached = seen.has(normUrl(pg.url));
  }
  return { module, materials: dedupeMaterials(materials), errors };
}

// Un documento de Google como pagina legible: los publicados (/pub) ya son HTML; los
// compartidos (/edit, /view) se piden como texto exportado.
export function googleDocText(url) {
  const m = /^https:\/\/docs\.google\.com\/document\/d\/(e\/[^/]+|[^/]+)\/(pub|edit|view)?/.exec(url);
  if (!m) return '';
  if (m[1].startsWith('e/')) return `https://docs.google.com/document/d/${m[1]}/pub`;
  return `https://docs.google.com/document/d/${m[1]}/export?format=html`;
}

// Una pagina publica del Resource Center, bajada y limpiada (solo HTML: un archivo no es
// una pagina). Igual que las lecciones enlazadas.
export async function fetchRcPage(url, title = '') {
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) throw new Error(`respondió ${r.status}`);
  if (!/html/i.test(r.headers.get('content-type') || 'text/html')) throw new Error('no es una página');
  const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
  const text = htmlToMarkdown(pickMain(doc), url);
  return { url, title: (doc.querySelector('h1')?.textContent || title || doc.title || 'Lección').replace(/\s+/g, ' ').trim(), text };
}

// Adjuntar una pagina mas del modulo, a peticion.
// Devuelve uno o varios materiales: la pagina, y si manda a varias lecciones, cada una.
export async function attachPage(origin, courseId, slug, url) {
  const page = await extractItem({ origin, courseId, kind: 'pages', id: slug, url });
  const lessons = page.lessons || [];
  if (lessons.length > 1) return [{ kind: 'leccion', title: page.title, url, prep: true, text: '', children: lessons.map((l) => ({ title: l.title, url: l.url })) }, ...lessons.map((l) => ({ kind: 'leccion', title: l.title, url: l.url, text: l.text.slice(0, MAX_TEXT) }))];
  return [{ kind: 'leccion', title: page.title, url, alias: lessons[0]?.url || '', text: sectionsText(page).slice(0, MAX_TEXT) }];
}

function sectionsText(item) {
  return (item.sections || []).map((s) => s.body).join('\n\n');
}
