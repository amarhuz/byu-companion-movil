// Que material es contenido de verdad y cual es complementario. Puro (sin DOM ni red): lo
// usan la recoleccion (canvas.js), la carga (carga.js), la preparacion y las vistas.
//
// Criterio (Daniel, 2026-09-18): principal es lo que la pagina ES o lo que la tarea exige
// estudiar (lo nombra o lo enlaza como fuente: "use the list from W04 Lesson", "using what
// you learned at W03 Writing Prep"); complementario es la ayuda por si hace falta (una
// guia de Excel, una FAQ, un video opcional, la leccion de la semana cuando la tarea no la
// cita): a un clic, fuera de resumenes y preguntas; ruido es lo que no es material (pie
// de honor academico, portal, glosario).

// El Resource Center se sirve en .edu y en .org (la tarea enlaza .edu, la pagina de Canvas
// .org): misma direccion.
export const normUrl = (u) => String(u || '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase().replace('resourcecenter.byupathway.edu', 'resourcecenter.byupathway.org');

export const isFileUrl = (u) => /\.(docx?|xlsx?|pptx?|pdf|zip|csv)(\?|#|$)/i.test(String(u || ''));
export const isHowTo = (u, text = '') => /\/faqs?\/|how-do-i-|\/help\//i.test(String(u || '')) || /^how (do|can) i\b/i.test(String(text || ''));
// Una página de inicio de sesión (help.byupathway.edu/Account/Login, en PC102 W01) no se puede
// leer ni enseña nada: al fallar dejaba el material "a medias" y el cuestionario sin Destacados.
export const isBoilerplate = (u, text = '') => /student-honor|honor-code|academic-integrity|\/privacy|\/accessibility|\/copyright|glossary|^https?:\/\/(www\.)?byupathway\.edu\/?$|portal\.byupathway|\/(account\/)?(log-?in|sign-?in)\b/i.test(String(u || '')) || /^(student honor|glossary|friends of the church glossary)$/i.test(String(text || '').trim());
// La leccion de una semana en el Resource Center: /PC-101-W03-Lesson-… (mayusculas o no).
export const isWeekLesson = (u) => /\/pc-?\d{3}-w\d{2}-lesson\b/i.test(String(u || ''));
// El titulo de la pagina de la leccion en Canvas ("W03 Lesson: …"), no una preparacion.
// La tarea cita la leccion de la semana sin nombrarla ni enlazarla: "apply the principles
// taught in this week's lesson material", "examples from the course reading" (W05 Managing
// Finances, 06-10: la leccion quedaba fuera y el plan de Responder no tenia ejemplos del curso).
// W06 Informative Essay (13-10): "You may choose to use the lesson for ideas".
export const citaLeccion = (md) => /\b(this|the)\s+week'?s\s+(lesson|reading)s?\b|\blesson\s+materials?\b|\bcourse\s+readings?\b|\b(read|study|review|use)\s+(this\s+week'?s|the)\s+lessons?\b(?!\s+(plan|page|discussion|template|board|video))/i.test(String(md || ''));
// El tema de una leccion ("W06 Lesson: Perseverance") aparece en la tarea ("What are two things a
// person can do to have more perseverance?"): esa leccion es su contenido aunque no la cite.
// Se mira solo el enunciado (no la cabecera ni la rubrica ni el texto fijo de las tareas) y
// tienen que aparecer TODAS las palabras del tema ("Thinking Errors" no entra por "grammar errors").
const VACIAS = new Set(['lesson', 'lessons', 'about', 'their', 'there', 'which', 'where', 'other', 'learn', 'learning', 'skills', 'review', 'writing', 'introduction', 'personal', 'essay', 'goals', 'week', 'weekly', 'part', 'basic', 'using', 'being']);
export const temaEnTexto = (titulo, texto) => {
  const tema = String(titulo || '').replace(/^.*?\blesson\b\s*[:\-–]?\s*/i, '');
  const palabras = (tema.toLowerCase().match(/[a-z]{5,}/g) || []).filter((w) => !VACIAS.has(w));
  const t = String(texto || '').toLowerCase();
  return palabras.length > 0 && palabras.every((w) => new RegExp('\\b' + w + '\\b').test(t));
};
/** El enunciado de una tarea: sus secciones sin la rubrica (o el markdown si no hay secciones). */
export const enunciadoDe = (data) => (data?.sections || []).filter((s) => !/r[uú]brica|rubric/i.test(s.title || '')).map((s) => s.body || '').join('\n') || String(data?.markdown || '');
export const isLessonTitle = (t) => /\blesson\b/i.test(String(t || '')) && !/\bprep\b/i.test(String(t || ''));
export const isInstructionsTitle = (t) => /^\s*instructions?\b/i.test(String(t || ''));

// Lo que dice el enunciado alrededor de un enlace decide si es contenido o ayuda opcional.
const OPTIONAL_CUES = /\b(if you (need|want|are not sure|don't|do not|have never|are unfamiliar)|optional|learn how to|for (more )?help|to learn more|more information|you may (also )?(want|wish|view|watch|find)|can also|not required|additional (help|resources?)|tutorial|(is not|isn't|not) perfect|give you some ideas|example of this)\b/i;
const REQUIRED_CUES = /\b(use the (instructions|list|steps)|using what you (have )?learned|found at|review|study|read|before (you|starting)|must|required|complete (the|this)|from the (lesson|reading))\b/i;

export const isVideoUrl = (u) => /players\.brightcove\.net|brightcove\.com|youtube\.com|youtu\.be|vimeo\.com|\.mp4(\?|$)/i.test(String(u || ''));
export const isTranscript = (text, url = '') => /\btranscripts?\b|\btranscripci[oó]n\b/i.test(String(text || '')) || (/docs\.google\.com/.test(String(url || '')) && /transcript/i.test(String(text || '')));

// Un titulo de enlace limpio: sin comillas sueltas ("CES Partnership Explained\" Transcript")
// ni puntuacion final.
export function cleanTitle(t) {
  let s = String(t || '').replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
  if ((s.match(/["“”]/g) || []).length % 2) s = s.replace(/["“”]/g, '');
  return s.replace(/^["“”']+|["“”']+$/g, '').trim();
}

// Los papeles de todos los enlaces de un enunciado. Con la transcripcion a mano, el video
// sobra como material (se lee la transcripcion, que ademas le llega a la IA): baja a
// complementario.
export function linkRoles(links) {
  const out = links.map((l) => ({ ...l, role: linkRole(l) }));
  const transcript = out.some((l) => l.role !== 'ruido' && isTranscript(l.text, l.url));
  return out.map((l) => (transcript && l.role === 'principal' && isVideoUrl(l.url) && !isTranscript(l.text, l.url) ? { ...l, role: 'complementario' } : l));
}

// 'principal' | 'complementario' | 'ruido'
export function linkRole({ text = '', url = '', context = '' }) {
  if (isBoilerplate(url, text)) return 'ruido';
  if (isHowTo(url, text)) return 'complementario';
  if (OPTIONAL_CUES.test(context) && !REQUIRED_CUES.test(context)) return 'complementario';
  return 'principal';
}

// Los enlaces del Markdown con la frase en la que van (la viñeta o la oracion).
export function linksWithContext(markdown) {
  const md = String(markdown || '');
  const out = [];
  for (const m of md.matchAll(/(!?)\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
    if (m[1] || /\.(png|jpe?g|gif|svg|webp)(\?|$)/i.test(m[3])) continue;
    const at = m.index;
    const lineStart = md.lastIndexOf('\n', at) + 1;
    const lineEndRaw = md.indexOf('\n', at);
    const line = md.slice(lineStart, lineEndRaw < 0 ? md.length : lineEndRaw);
    const pos = at - lineStart;
    // La oracion: desde el punto anterior hasta el siguiente, dentro de la linea.
    const before = line.slice(0, pos);
    const after = line.slice(pos + m[0].length);
    const s = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '));
    const e = after.search(/[.!?](\s|$)/);
    const context = (before.slice(s < 0 ? 0 : s + 2) + m[2] + (e < 0 ? after : after.slice(0, e + 1))).replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
    out.push({ text: m[2].trim(), url: m[3], context });
  }
  return out;
}

// Paginas del curso nombradas en el enunciado (en negrita o a secas) aunque no esten
// enlazadas: "Using what you have learned at **W03 Writing Prep: Basic Essay**".
export function namedPages(markdown, pages) {
  const text = String(markdown || '').toLowerCase().replace(/\s+/g, ' ');
  return (pages || []).filter((p) => { const t = String(p.title || '').toLowerCase().replace(/\s+/g, ' ').trim(); return t.length >= 8 && text.includes(t); });
}

// Sin repetidos, tambien cuando la misma leccion tiene dos direcciones: la pagina de Canvas
// y la leccion del Resource Center a la que manda (`alias`). Gana el que trae texto o
// lecturas dentro; el primero conserva su sitio en la lista.
export function dedupeMaterials(list) {
  const out = [];
  const index = new Map(); // direccion → material ya en `out`
  const keysOf = (m) => [normUrl(m.url), m.alias ? normUrl(m.alias) : ''].filter(Boolean);
  const rich = (m) => !!(m.text || m.children?.length);
  for (const m of list || []) {
    const keys = keysOf(m);
    const prev = keys.map((k) => index.get(k)).find(Boolean);
    if (!prev) { out.push(m); for (const k of keys) index.set(k, m); continue; }
    if (rich(m) && !rich(prev)) {
      out[out.indexOf(prev)] = m;
      for (const [k, v] of index) if (v === prev) index.set(k, m);
      for (const k of keys) index.set(k, m);
    } else {
      // Lo que el repetido sabe y el que queda no (la otra direccion, el aviso de opcional).
      if (m.alias && !prev.alias && normUrl(m.alias) !== normUrl(prev.url)) prev.alias = m.alias;
      if (prev.optional && !m.optional) prev.optional = false;
      for (const k of keys) if (!index.has(k)) index.set(k, prev);
    }
  }
  return out;
}

// Las direcciones que un conjunto de materiales ya cubre (con sus alias).
export function coveredUrls(list) {
  const s = new Set();
  for (const m of list || []) { if (m.text || m.children?.length) { s.add(normUrl(m.url)); if (m.alias) s.add(normUrl(m.alias)); } }
  return s;
}

// Las lecciones que ven los prompts (preguntas, campos, Destacados): solo lo principal, las
// tres mas utiles primero (la de la semana, las de escribir).
// Primero la leccion de la semana (el contenido); luego las que tratan lo que la rubrica califica
// ("Source Integration" ↔ "Introduction to Quote Integration", "Transitions"); luego las de
// redaccion. Cinco como mucho (13-10: con tres, la de la semana dejaba fuera la de citas).
// 13-10 (W04): primero la de la semana; luego, por cada criterio de la rubrica, la que mejor lo
// trata (la mas larga cuyo titulo nombra el criterio: "Parts of the Concluding Paragraph" para
// "Concluding Paragraph"); el resto, por orden. Antes el criterio de la conclusion se quedaba sin leccion.
const GENERICAS = new Set(['paragraph', 'conventions', 'purpose', 'audience', 'approach', 'statement', 'statements', 'activity', 'application', 'with', 'from', 'that', 'this', 'your', 'their', 'level', 'lower', 'higher']);
// Por vueltas y del criterio que mas pesa al que menos (W06: la fuente, 15 pts, antes que las
// transiciones, 10): cada criterio toma su mejor leccion, luego la segunda… hasta llenar.
export function lessonMaterials(data, max = 6) {
  const pool = (data.materials || []).filter((m) => m.text && !m.optional && m.kind !== 'plantilla' && m.kind !== 'ejemplo' && m.kind !== 'adjunto');
  const out = pool.filter((m) => /\blesson\b/i.test(m.title || ''));
  const criterios = [...(data.rubric || [])].sort((a, b) => (+b.puntos || 0) - (+a.puntos || 0)).map((r) => (String(r.criterio || '').toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !GENERICAS.has(w))).filter((c) => c.length);
  for (let vuelta = 0; vuelta < 3 && out.length < max; vuelta++) {
    for (const claves of criterios) {
      const mejor = pool.filter((m) => !out.includes(m) && claves.some((w) => (m.title || '').toLowerCase().includes(w))).sort((a, b) => b.text.length - a.text.length)[0];
      if (mejor && out.length < max) out.push(mejor);
    }
  }
  const resto = (m) => (/paragraph|essay|writing|sentence/i.test(m.title || '') ? 0 : 1);
  out.push(...pool.filter((m) => !out.includes(m)).sort((a, b) => resto(a) - resto(b)));
  return out.slice(0, max).map((m) => ({ kind: m.kind, title: m.title, text: m.text }));
}

// El texto de la plantilla de Word (sus instrucciones fuera de los huecos): "Review and follow all
// of the instructions on the template" (W07).
export const plantillaDe = (data) => (data.materials || []).find((m) => m.kind === 'plantilla' && m.text && !esXlsx(m))?.text || '';
// Un Excel del material (25-11): la plantilla de una tarea que se entrega en Excel. Los guardados antes
// de reconocerla quedaron como "archivo"; tambien valen.
export const esXlsx = (m) => !!m?.xlsx || /\.xlsx?(\?|#|$)/i.test(String(m?.title || ''));
export const plantillaXlsxDe = (data) => (data.materials || []).find((m) => (m.kind === 'plantilla' || m.kind === 'archivo') && esXlsx(m) && m.download) || null;

// Los archivos que Daniel adjunto a la tarea: sus datos, para usar literalmente.
export function attachmentsOf(data) {
  return (data.materials || []).filter((m) => m.kind === 'adjunto' && m.text).map((m) => ({ title: m.title, text: m.text }));
}
