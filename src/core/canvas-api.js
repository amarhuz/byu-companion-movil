// La API de Canvas sin DOM: lo que sirve igual en una pagina de la extension y en el
// service worker (que no tiene DOMParser). Todo con la sesion del navegador (cookies),
// solo lecturas. Lo que convierte HTML a texto vive en canvas.js.

export const ITEM_URL = /^(https:\/\/[^/]+)\/courses\/(\d+)\/(assignments|pages|discussion_topics|quizzes)\/([^/?#]+)/;

// Respaldo de la sesión (19-12, Daniel: a veces salía "La sesión de Canvas caducó"): se pide con la
// sesión del navegador, como siempre (directo, sin intermediario); si Canvas la rechaza, se pide otra
// vez por el puente de la nube con la llave que usa el teléfono (supabase/functions/byu-puente), que
// se renueva sola. Si el puente tampoco puede, queda la respuesta de la sesión y su aviso de siempre.
// En el teléfono no: ahí todo va ya por el puente (movil/plataforma.js).
const sinSesion = (r) => r.status === 401 || (r.redirected && /\/login\b|\/saml|\/auth\b/i.test(r.url));
const esCanvas = (url) => { try { return new URL(url).hostname.endsWith('instructure.com'); } catch { return false; } };
export async function canvasFetch(url, init = {}) {
  const r = await fetch(url, { credentials: 'include', ...init });
  if (globalThis.BYU_MOVIL || !sinSesion(r) || !esCanvas(url)) return r;
  const p = await porPuente(url, init).catch(() => null);
  return p && !sinSesion(p) ? p : r;
}
async function porPuente(url, init) {
  const { getSettings } = await import('./settings.js');
  const s = (await getSettings()).supabase || {};
  if (!s.url || !s.token) return null;
  // Solo el tipo y el formato: el token de CSRF de "Mark done" no hace falta con la llave.
  const pedidas = new Headers(init.headers || {});
  const headers = new Headers({ 'x-memoria-token': s.token });
  for (const k of ['content-type', 'accept']) { const v = pedidas.get(k); if (v) headers.set(k, v); }
  const r = await fetch(`${String(s.url).replace(/\/+$/, '')}/functions/v1/byu-puente?u=${encodeURIComponent(url)}`, { method: init.method || 'GET', headers, body: init.body, signal: init.signal });
  // La dirección final (tras redirecciones) es la del sitio, no la del puente.
  const final = r.headers.get('x-puente-url');
  if (final) { try { Object.defineProperty(r, 'url', { value: final }); } catch { /* sin url: no importa */ } }
  return r;
}

export async function api(origin, path) {
  const r = await canvasFetch(`${origin}/api/v1${path}`, { headers: { Accept: 'application/json' } });
  if (r.status === 401 || r.redirected && /login|auth/.test(r.url)) throw Object.assign(new Error('La sesión de Canvas caducó: abre Canvas e inicia sesión.'), { code: 'canvas-login' });
  if (!r.ok) throw new Error(`Canvas respondió ${r.status} en ${path}`);
  return JSON.parse((await r.text()).replace(/^while\(1\);?/, ''));
}

// Listas largas: Canvas pagina con la cabecera Link. Se siguen hasta `max` páginas.
export async function apiAll(origin, path, max = 6) {
  return (await apiPages(origin, path, max)).rows;
}

async function apiPages(origin, path, max = 6) {
  const out = [];
  let url = `${origin}/api/v1${path}`;
  for (let i = 0; i < max && url; i++) {
    const r = await canvasFetch(url, { headers: { Accept: 'application/json' } });
    if (r.status === 401) throw Object.assign(new Error('La sesión de Canvas caducó: abre Canvas e inicia sesión.'), { code: 'canvas-login' });
    if (!r.ok) throw new Error(`Canvas respondió ${r.status} en ${path}`);
    out.push(...JSON.parse((await r.text()).replace(/^while\(1\);?/, '')));
    const next = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get('Link') || '');
    url = next ? next[1] : null;
  }
  return { rows: out, more: !!url };
}

export const isGathering = (title) => /\bgathering\b/i.test(String(title || ''));
export const isDevotional = (title) => /\bdevotional\b/i.test(String(title || ''));
// Burocracia y extras: encuestas, reportes de asistencia, practicas opcionales.
// 07-12: también la evaluación del curso ("W07 End-of-Course Evaluation" salía como tarea).
export const isTramite = (title) => /\b(survey|encuesta|attendance|check-?in|report|(end[- ]of[- ])?course evaluation)\b/i.test(String(title || '')) && !/\bapplication activity\b/i.test(String(title || ''));
// Una tarea que se entrega en una herramienta externa y cuyas instrucciones son una encuesta, se llame
// como se llame (07-12).
export const esEncuestaExterna = (data) => /herramienta externa/i.test(JSON.stringify(data?.meta || [])) && /\b(survey|questionnaire|encuesta)\b/i.test(String(data?.markdown || ''));
export const isOpcional = (title) => /\b(optional|practice|vocabulary list|typing skills|listening and speaking)\b/i.test(String(title || ''));

// ".../assignments/2/submissions/123" → ".../assignments/2" (la entrega es de la tarea).
export const sinEntrega = (url) => String(url || '').replace(/(\/courses\/\d+\/assignments\/\d+)\/submissions\/[^?#]*/, '$1');

export function parseItemUrl(url) {
  const m = ITEM_URL.exec(url || '');
  return m ? { origin: m[1], courseId: m[2], kind: m[3], id: m[4], url: m[0] } : null;
}

export function absolute(origin, url) {
  if (!url) return '';
  try { return new URL(url, origin).href; } catch { return url; }
}

export function when(iso) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' }); } catch { return String(iso); }
}

// ---------- Lo pendiente ----------

export async function listCourses(origin) {
  const list = await apiAll(origin, '/courses?enrollment_state=active&include[]=term&per_page=50');
  return list.filter((c) => c.name).map((c) => ({ id: String(c.id), name: c.name, code: c.course_code || '', term: c.term?.name || '' }));
}

// Lo que hay que hacer, de todos los cursos. Primero el planificador de Canvas (una sola
// lista con tareas, discusiones, cuestionarios y su estado de entrega); si la institución
// lo tiene apagado, se recorren las tareas de cada curso.
export async function listTodo(origin, options) {
  return (await todoSnapshot(origin, options)).items;
}

// Solo el planificador completo confirma ausencias. El listado por curso no incluye
// las lecturas y eventos. Si falta algo, lo ya visto se conserva con su fecha anterior.
export async function todoSnapshot(origin, { daysBack = 21, daysAhead = 60, courses, previous } = {}) {
  const now = Date.now();
  const start = new Date(now - daysBack * 864e5).toISOString();
  const end = new Date(now + daysAhead * 864e5).toISOString();
  let partial = '';
  const missing = [];
  let rows;
  try {
    const planner = await apiPages(origin, `/planner/items?start_date=${start}&end_date=${end}&per_page=50`);
    rows = planner.rows.map((i) => fromPlanner(i, origin)).filter(Boolean);
    if (planner.more) partial = 'limit';
  } catch (err) {
    if (err.code === 'canvas-login') throw err;
    const cs = courses || await listCourses(origin);
    if (!cs.length) throw err;
    partial = 'courses';
    rows = [];
    for (const c of cs) {
      try {
        const page = await apiPages(origin, `/courses/${c.id}/assignments?include[]=submission&order_by=due_at&per_page=100`);
        rows.push(...page.rows.map((a) => fromAssignment(a, c)));
        if (page.more) missing.push(c.name);
      } catch (failure) {
        if (failure.code === 'canvas-login') throw failure;
        missing.push(c.name);
      }
    }
    if (!rows.length && missing.length === cs.length) throw err;
  }
  // Las filas nuevas tienen prioridad. Una respuesta completa, incluso vacía, sustituye la anterior.
  if (partial && previous?.items) rows.push(...previous.items);
  const seen = new Set();
  const items = rows.filter((it) => {
    const key = sinEntrega(it.url) || it.courseId + ':' + (it.key || it.title);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => (a.due ? Date.parse(a.due) : Infinity) - (b.due ? Date.parse(b.due) : Infinity));
  return { at: partial ? previous?.at || 0 : now, items, partial, missing };
}

// Lo que cuenta como pendiente. Los anuncios y las notas no son tareas: fuera.
const PLANNABLE = { assignment: 'Tarea', discussion_topic: 'Discusión', quiz: 'Cuestionario', wiki_page: 'Lectura', calendar_event: 'Evento' };

function fromPlanner(i, origin) {
  const type = i.plannable_type;
  if (!PLANNABLE[type]) return null;
  const p = i.plannable || {};
  const s = i.submissions && typeof i.submissions === 'object' ? i.submissions : {};
  // Lecturas y eventos no se "entregan": valen la marca de completado del planificador de
  // Canvas y, para los eventos, que ya hayan pasado.
  const dueMs = Date.parse(p.due_at || i.plannable_date || '');
  // Un trámite calificado está hecho: la encuesta externa avisa a Canvas con la nota, sin "entrega"
  // (08-12: la W07 End-of-Course Evaluation, 1 de 1 en Canvas, seguía en la lista del teléfono).
  // Solo trámites: en una tarea, "calificada sin entrega" puede ser el 0 por no entregarla.
  const titulo = p.title || p.name;
  const marcable = type === 'wiki_page' || type === 'calendar_event' || isTramite(titulo) || isOpcional(titulo);
  const markedOnly = !!(marcable && i.planner_override?.marked_complete && !s.submitted);
  const done = markedOnly || !!s.submitted || !!s.excused
    || (!!s.graded && !s.missing && isTramite(p.title || p.name))
    || (type === 'calendar_event' && dueMs < Date.now());
  // El planificador da los enlaces sin dominio ("/courses/1/assignments/2"), y los de lo entregado o
  // calificado apuntan a la entrega (".../assignments/2/submissions/<alumno>"): se quedan en la tarea,
  // la dirección con la que se marca y se guarda (08-12: la marca de la vista no casaba con la lista).
  const url = i.html_url ? sinEntrega(new URL(i.html_url, origin).href) : '';
  const ref = parseItemUrl(url);
  return {
    key: `${type}:${i.plannable_id}`,
    kind: type === 'quiz' && isGathering(p.title) ? 'Gathering' : type === 'wiki_page' && isDevotional(p.title) ? 'Devocional' : PLANNABLE[type],
    title: p.title || p.name || '(sin título)',
    course: i.context_name || '',
    courseId: i.course_id != null ? String(i.course_id) : (ref?.courseId || ''),
    due: p.due_at || i.plannable_date || '',
    points: p.points_possible ?? null,
    url,
    ref,
    submitted: done,
    markedOnly,
    graded: !!s.graded,
    missing: !!s.missing,
    late: !!s.late,
    excused: !!s.excused
  };
}

// Entregada de verdad: con fecha de envio, exenta, enviada o en revision, o calificada sin
// estar "missing". Una tarea vencida sin entregar puede salir "graded" con el 0 que pone Canvas
// por falta (W05 Managing Finances, 03-10: la vista decia "Ya la entregaste" y escondia Responder).
// Calificada sin envio: lo que no se entrega en linea, si; lo que se sube, solo si la profesora
// le dio puntos. El 0 por falta se queda aunque la profesora mueva la fecha, y entonces Canvas
// ya no lo marca "missing" (W06 Informative Essay, 13-10: fecha nueva al 17, el 0 del 11 sin
// "missing": salia entregada y la vista escondia Responder).
export function isDelivered(s, types = []) {
  if (!s) return false;
  if (s.excused || s.submitted_at || ['submitted', 'pending_review'].includes(s.workflow_state)) return true;
  if (s.workflow_state !== 'graded') return false;
  const offline = types.length > 0 && types.every((t) => ['none', 'on_paper', 'not_graded'].includes(t));
  return offline || (Number(s.score) > 0 && !s.missing);
}

function fromAssignment(a, c) {
  const s = a.submission || {};
  const done = isDelivered(s, a.submission_types || []);
  const kind = a.quiz_id ? (isGathering(a.name) ? 'Gathering' : 'Cuestionario') : a.discussion_topic ? 'Discusión' : 'Tarea';
  return {
    key: `assignment:${a.id}`,
    kind,
    title: a.name || '(sin título)',
    course: c.name,
    courseId: c.id,
    due: a.due_at || '',
    points: a.points_possible ?? null,
    url: a.html_url || '',
    ref: parseItemUrl(a.html_url),
    submitted: done,
    graded: s.workflow_state === 'graded',
    missing: !!s.missing || (!done && !!a.due_at && Date.parse(a.due_at) < Date.now()),
    late: !!s.late,
    excused: !!s.excused
  };
}

// ---------- Anuncios y calificaciones, en crudo (sin DOM) ----------

// Los anuncios de los cursos activos, con el HTML del mensaje tal cual.
export async function listAnnouncementsRaw(origin, { daysBack = 120, courses = null } = {}) {
  courses = courses || await listCourses(origin);
  if (!courses.length) return { courses, raw: [] };
  const start = new Date(Date.now() - daysBack * 864e5).toISOString().slice(0, 10);
  const end = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const codes = courses.map((c) => `context_codes[]=course_${c.id}`).join('&');
  const raw = await apiAll(origin, `/announcements?${codes}&start_date=${start}&end_date=${end}&per_page=50`);
  return { courses, raw: raw.filter((a) => a.title) };
}

// Los videos del reproductor de Canvas incrustados en un HTML.
export function videosOf(html) {
  const out = [];
  const seen = new Set();
  for (const m of String(html || '').matchAll(/media_attachments_iframe\/(\d+)/g)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ id: m[1], key: 'canvas:' + m[1], title: '' });
  }
  return out;
}

// Texto aproximado de un HTML sin DOM (para contar y para el service worker).
export const stripHtml = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();

// Anuncios listos para la lista de Que toca y para el aviso del icono.
export async function listAnnouncements(origin, opts) {
  const { courses, raw } = await listAnnouncementsRaw(origin, opts);
  const byId = new Map(courses.map((c) => [c.id, c.name]));
  return raw.map((a) => {
    const courseId = String(a.context_code || '').replace('course_', '');
    return {
      id: String(a.id), courseId, course: byId.get(courseId) || courseId, title: a.title,
      posted: a.posted_at || a.created_at || '',
      url: absolute(origin, a.html_url) || `${origin}/courses/${courseId}/discussion_topics/${a.id}`,
      videos: videosOf(a.message).length,
      chars: stripHtml(a.message).length
    };
  }).sort((a, b) => Date.parse(b.posted || 0) - Date.parse(a.posted || 0));
}

// Entregas calificadas por una persona (grader positivo) con comentario, de todos los
// cursos activos. Sin DOM: el texto del comentario va en crudo.
export async function listFeedback(origin, courses = null) {
  courses = courses || await listCourses(origin);
  const out = [];
  for (const c of courses) {
    const subs = await apiAll(origin, `/courses/${c.id}/students/submissions?student_ids[]=self&include[]=submission_comments&include[]=assignment&per_page=100`);
    for (const s of subs) {
      if (s.workflow_state !== 'graded' || !(s.grader_id > 0)) continue;
      const comments = (s.submission_comments || []).filter((x) => x.comment && x.author_id !== s.user_id);
      if (!comments.length) continue;
      out.push({ id: String(s.id), courseId: String(c.id), course: c.name, assignmentId: String(s.assignment_id), title: s.assignment?.name || 'Tarea', url: absolute(origin, s.assignment?.html_url) || `${origin}/courses/${c.id}/assignments/${s.assignment_id}`, score: s.score, points: s.assignment?.points_possible, gradedAt: s.graded_at || '', by: comments[0].author_name || '' });
    }
  }
  return out.sort((a, b) => Date.parse(b.gradedAt || 0) - Date.parse(a.gradedAt || 0));
}

// ---------- Mensajes de la bandeja (Canvas Inbox) ----------

// Conversaciones de la bandeja, las mas nuevas primero. `state` es el de Canvas (unread/read).
export async function listConversations(origin) {
  const raw = await apiAll(origin, '/conversations?scope=inbox&per_page=50', 2);
  return raw.map((c) => ({
    id: String(c.id),
    subject: c.subject || '(sin asunto)',
    state: c.workflow_state,
    at: c.last_message_at || '',
    last: String(c.last_message || '').trim(),
    from: (c.participants || []).filter((p) => p.name && !/molina/i.test(p.name)).map((p) => p.name).join(', '),
    courseId: /^course_\d+$/.test(c.context_code) && c.context_code.slice(7) || '',
    course: c.context_name || '',
    count: c.message_count || 0,
    url: `${origin}/conversations#filter=type=inbox&byu-open=${encodeURIComponent(c.subject || '')}`
  })).sort((a, b) => Date.parse(b.at || 0) - Date.parse(a.at || 0));
}

// Una conversacion entera: mensajes en orden cronologico con autor.
export async function getConversation(origin, id) {
  // Sin marcarlo como leido en Canvas: leerlo aqui no cambia nada alla.
  const c = await api(origin, `/conversations/${id}?auto_mark_as_read=false`);
  const names = new Map((c.participants || []).map((p) => [String(p.id), p.name]));
  return {
    id: String(c.id), subject: c.subject || '(sin asunto)', course: c.context_name || '', url: `${origin}/conversations#filter=type=inbox&byu-open=${encodeURIComponent(c.subject || '')}`,
    messages: (c.messages || []).slice().reverse().map((m) => ({ by: names.get(String(m.author_id)) || 'Alguien', at: m.created_at || '', body: String(m.body || '').replace(/\r/g, '').trim() }))
  };
}

// ---------- Nota del curso ----------

// Progresión de PathwayConnect: C en cada PC. No extrapolar a certificados ni Religión.
// https://www.byupathway.edu/help-faqs
// https://studentservices.byupathway.edu/studentservices/course-grade-posting
export function minimoPC(course) {
  return [course.code, course.name].some((s) => /^PC[ -]?10[123](?:[.\s_-]|$)/i.test(String(s || '').trim())) ? 74 : null;
}

// Canvas informa de la nota actual. Los fallos del cálculo nunca la sustituyen.
export async function courseGrade(origin, course, goal = null) {
  const id = String(course.id);
  const minimum = minimoPC(course);
  goal ??= minimum;
  const result = { courseId: id, course: course.name, minimum, score: null, grade: '', estimate: null };
  const path = `/courses/${id}`;
  const enr = await api(origin, path + '/enrollments?user_id=self').catch(() => null);
  const grades = Array.isArray(enr) && enr.find((e) => e?.type === 'StudentEnrollment')?.grades;
  if (!grades) return { ...result, unavailable: true };
  result.score = Number.isFinite(grades.current_score) ? grades.current_score : null;
  result.grade = typeof grades.current_grade === 'string' ? grades.current_grade : '';
  if (!Number.isFinite(goal) || goal <= 0 || goal > 100 || result.score == null) return result;
  const info = await api(origin, path).catch(() => null);
  if (info?.apply_assignment_group_weights !== false) return { ...result, weighted: info?.apply_assignment_group_weights === true };
  const page = await apiPages(origin, path + '/assignments?include[]=submission&per_page=100').catch(() => null);
  if (!page || page.more) return result;
  let earned = 0, graded = 0, total = 0;
  const ids = new Set();
  for (const a of page.rows) {
    if (a?.published === false || a?.omit_from_final_grade || a?.submission?.excused || a?.grading_type === 'not_graded') continue;
    if (!a?.published || a.id == null || ids.has(a.id) || !Number.isFinite(a.points_possible) || a.points_possible < 0) return result;
    ids.add(a.id);
    const s = a.submission;
    total += a.points_possible;
    if (s?.workflow_state === 'graded') {
      if (!Number.isFinite(s.score) || s.grade_matches_current_submission === false) return result;
      earned += s.score;
      graded += a.points_possible;
    } else if (!['unsubmitted', 'submitted', 'pending_review'].includes(s?.workflow_state) || s.score != null) return result;
  }
  // Si el recuento no reproduce la nota de Canvas, puede haber reglas especiales.
  if (graded > 0 && Math.abs(100 * earned / graded - result.score) <= 0.011) {
    const need = Math.max(0, Math.round((goal * total / 100 - earned) * 100) / 100);
    result.estimate = { goal, need, total, earned };
  }
  return result;
}
