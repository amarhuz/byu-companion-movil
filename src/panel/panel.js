// "Qué toca": todo lo pendiente de todos los cursos, sin navegar Canvas, en dos vistas:
// Tareas (la lista, por día de entrega) y Avisos (notas del grader, anuncios, mensajes y la nota
// del curso). Al pulsar algo se abre su extracto (se saca por la API si aún no está guardado).
// Hoy, el plan del día, se quitó el 28-11: Daniel trabaja desde la lista, adelantando o
// atrasándose, y el reparto no le servía. En el teléfono las dos vistas son pestañas abajo.

import { catalogo, tituloBreve, asunto } from '../core/cursos.js';
import { getSettings, saveSettings } from '../core/settings.js';
import { humanError } from '../core/errores.js';
import { todoSnapshot, listAnnouncements, listFeedback, listConversations, listCourses, courseGrade, isDelivered, parseItemUrl, sinEntrega } from '../core/canvas-api.js';
import { api, extractItem, isTramite, isOpcional } from '../core/canvas.js';
import { saveExtract, listExtracts, getExtract, sameUrl, updateExtract } from '../core/library.js';
import { avanceDe, estadoEntregable } from '../core/avance.js';
import { moduleOrder, pathKey } from '../core/carga.js';
import { sortWork, dayStart, plazo, proximoCambio } from '../core/orden.js';
import { prepararCola, olvidarGenerado } from '../core/preparar.js';
import { prepararAnuncio } from '../core/anuncio.js';
import { probarModelo } from '../core/modelos.js';
import { ask } from '../core/messaging.js';
import { confirmarLectura } from '../core/canvas-write.js';
import { limpiarRestos } from '../core/limpieza.js';
import { titulosEs, traducirTitulos } from '../core/titulos.js';
import { icon } from '../ui/icons.js';

const $ = (s) => document.querySelector(s);
const DAY = 864e5;
const SEEN_DAYS = 14;    // cuanto se quedan a la vista los avisos ya vistos

let origin = '';
let items = [];
let todoState = null; // null mientras no haya ninguna lectura, ni siquiera de la caché
let refreshFailed = false;
let courseFilter = ''; // '' = todos
let matricula = [], cursos = [], filtros = {};
let abiertas = false;
let secuencia = 0;
let medida = false;
const periodo = () => origin + '/' + [...new Set(matricula.map(c => c.term || c.id))].sort().join('|');
const deCurso = f => {
  if (f.courseId) return cursos.find(c => c.id === String(f.courseId));
  const conNombre = cursos.filter(c => c.name === f.course);
  return conNombre.length === 1 ? conNombre[0] : null;
};
const elegido = f => !courseFilter || deCurso(f)?.id === courseFilter;
const rotulo = (f, extra) => {
  const txt = [cursos.length > 1 && deCurso(f)?.label, extra].filter(Boolean).join(' · ');
  return txt ? `<span class="curso">${esc(txt)}</span>` : '';
};
let showDone = false;  // las entregadas, plegadas al final (se usan poco)
let anns = [];          // anuncios de la instructora, los mas nuevos primero
let showOldAnns = false; // los avisos ya vistos, plegados al final
let grades = [];        // calificaciones con comentario del grader
let inbox = [];         // mensajes de la bandeja de Canvas
let goals = {};
let notasGuardadas = true;
let courseGrades = [];  // nota actual por curso
let tab = 'tareas';     // 'tareas' | 'avisos'; se recuerda la ultima

init().catch((err) => note(err?.message || String(err)));

// Lo nuevo de la nube (lo que hizo el otro aparato) se baja al abrir Qué toca. La lista no lo
// espera para pintarse; abrir una tarea sí (como mucho 3 s), para usar la página que ya hizo el
// teléfono o la computadora en vez de generar otra (28-11: el W06 Devotional salió dos veces).
const nube = ask('cloud-sync', { suave: true }).catch(() => null);
const nubeLista = () => Promise.race([nube, new Promise((r) => setTimeout(r, 3000))]);

async function init() {
  limpiarRestos().catch((err) => console.warn('[BYU Companion] limpieza:', err?.message)); // una vez por aparato (limpieza.js)
  const s = await getSettings();
  origin = s.canvasOrigin || '';
  if (!origin) {
    note('Todavía no sé dónde está tu Canvas. Abre cualquier página de tu curso una vez y vuelve aquí.');
    return;
  }
  $('#refresh').addEventListener('click', () => { $('#menu').open = false; refresh(); });
  $('#retry').addEventListener('click', refresh);
  $('#canvas-link').href = origin;
  // Rehacer la semana: dos toques (cuesta IA); el segundo, con lo que va a pasar escrito.
  $('#rehacer')?.addEventListener('click', (e) => {
    const b = e.currentTarget;
    if (!b.dataset.seguro) { b.dataset.seguro = '1'; b.textContent = 'Toca otra vez: Destacados, versiones cortas y preguntas sin empezar, de nuevo'; setTimeout(() => { delete b.dataset.seguro; b.textContent = 'Rehacer lo de esta semana'; }, 6000); return; }
    delete b.dataset.seguro; b.textContent = 'Rehacer lo de esta semana';
    $('#menu').open = false;
    rehacerSemana().then(() => { prepProgress = 'Semana rehecha'; paintStamp(); setTimeout(() => { if (prepProgress === 'Semana rehecha') { prepProgress = ''; paintStamp(); } }, 5000); })
      .catch((err) => { prepProgress = ''; paintStamp(); note('No se pudo rehacer la semana: ' + humanError(err)); });
  });
  $('#open-options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  const { matriculaCache, filtrosCurso } = await chrome.storage.local.get(['matriculaCache', 'filtrosCurso']);
  if (matriculaCache?.origin === origin) matricula = matriculaCache.cursos;
  filtros = filtrosCurso || {};
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && $('#menu').open) { $('#menu').open = false; $('#menu summary').focus(); }
  });
  const { todoCache, annCache, gradeCache, inboxCache, courseGradeCache, courseGoals, panelTab } = await chrome.storage.local.get(['todoCache', 'annCache', 'gradeCache', 'inboxCache', 'courseGradeCache', 'courseGoals', 'panelTab']);
  // La vista: la del enlace (#avisos, al volver de un aviso), o la última que se usó.
  tab = location.hash === '#avisos' ? 'avisos' : location.hash === '#tareas' ? 'tareas' : panelTab === 'avisos' ? 'avisos' : 'tareas';
  for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => {
    sessionStorage.setItem('scroll:' + tab, String(scrollY));
    tab = b.dataset.tab;
    chrome.storage.local.set({ panelTab: tab });
    history.replaceState(history.state, '', '#' + tab); // sin perder de dónde se vino (plataforma.js)
    render().then(() => window.scrollTo(0, Number(sessionStorage.getItem('scroll:' + tab)) || 0));
  });
  Object.assign(fechas, { annCache, gradeCache, inboxCache, courseGradeCache });
  if (annCache?.items) anns = annCache.items;
  if (gradeCache?.items) grades = gradeCache.items;
  if (inboxCache?.items) inbox = inboxCache.items;
  goals = courseGoals || {};
  if (courseGradeCache?.items && courseGradeCache.origin === origin) {
    courseGrades = courseGradeCache.items;
    notasGuardadas = courseGradeCache.stale || needsRefresh(courseGradeCache);
  }
  if (Array.isArray(todoCache?.items)) {
    todoState = todoCache;
    items = todoCache.items;
    stamp(todoCache.at);
  }
  await render(); // Avisos y una lista vacía confirmada también deben aparecer al volver.
  // Lo marcado o avanzado en otra pestaña (leída, visto, partes redactadas) se refleja aquí
  // solo, sin pulsar Actualizar. Mientras se prepara la semana, cada extracto guardado
  // dispararía un redibujo: se espera al final (prepararSemana redibuja una vez).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || preparing) return;
    if (Object.keys(changes).some((k) => k === 'readMarks' || k.startsWith('extract:'))) soonRender();
  });
  // Al volver a la pestaña solo se redibuja si algo cambió de verdad (marcas, extractos, día).
  const alVolver = async () => {
    // Datos de Canvas de hace más de diez minutos: se vuelven a leer solos.
    const { todoCache: tc } = await chrome.storage.local.get('todoCache');
    if ($('#refresh').disabled) return;
    if (refreshFailed || needsRefresh(tc)) { refresh(); return; }
    if (tc.at !== todoState?.at || todoState?.partial) {
      todoState = tc;
      items = tc.items;
      stamp(tc.at);
      render();
    }
    // Si acaba de subir algo en Canvas, la fila pasa a entregadas sola.
    const snapshot = todoState;
    if (await checkDeliveries() && !$('#refresh').disabled && snapshot === todoState) {
      await chrome.storage.local.set({ todoCache: { ...tc, items } });
      render();
      return;
    }
    const h = await huella(); if (h !== lastHuella) soonRender();
  };
  window.addEventListener('focus', alVolver);
  document.addEventListener('visibilitychange', actualizarPlazos);
  // En el teléfono, volver a Tareas desde una tarea la muestra tal como estaba (bfcache, Fase 3):
  // lo avanzado en la tarea (su estado en la fila) se repinta, y lo viejo de Canvas se relee.
  window.addEventListener('pageshow', (e) => { if (e.persisted) { soonRender(); alVolver(); } });
  if (globalThis.BYU_MOVIL) { tirarParaActualizar(); deslizarFilas(); }
  // Al abrir, solo se lee Canvas si lo guardado tiene más de diez minutos (Actualizar
  // siempre lee). Así abrir y cerrar Qué toca no cuesta 18 peticiones cada vez.
  // El modelo de la nube: si hay uno más nuevo de su familia, se avisa arriba de Tareas.
  ask('model-check').then((m) => { if (m?.newer && m.newer !== m.dismissed) { modelUpdate = m; render(); } }).catch(() => {});
  if (needsRefresh(todoState) || courseGradeCache?.origin !== origin || courseGrades.some((g) => g.minimum === undefined)) await refresh();
  else prepararSemana();
}

const FRESH_MS = 10 * 60e3;

// Lecturas marcadas como leidas desde la extension (sin tocar Canvas): { [url]: fecha }.
let readMarks = {};

function needsRefresh(state) {
  // Un vacío de una versión anterior pudo ser un error. Verificarlo una vez.
  return !state?.at || !Array.isArray(state.items) || state.partial || (!state.items.length && state.partial === undefined) || Date.now() - state.at > FRESH_MS;
}

function paintWarning() {
  const box = $('#todo-warning');
  box.hidden = !refreshFailed && !todoState?.partial;
  if (box.hidden) return;
  const missing = todoState?.missing || [];
  const problem = refreshFailed ? 'No se pudieron actualizar las tareas.'
    : missing.length ? 'Falta actualizar ' + missing.join(', ') + '.'
    : 'Canvas solo devolvió parte de la lista.';
  const date = todoState?.at && new Date(todoState.at).toLocaleString('es', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  box.querySelector('span').textContent = problem + (date ? ' Última lista completa del ' + date + '.' : '');
}

let ultimaConsulta = 0;
const fuentes = { annCache: 'Anuncios', gradeCache: 'Comentarios', inboxCache: 'Mensajes', courseGradeCache: 'Notas' };
const fechas = {};
async function actualizarAvisos(cs, at) {
  const consultas = [
    listAnnouncements(origin, { courses: cs || undefined }),
    listFeedback(origin, cs || undefined), listConversations(origin),
    cs ? Promise.all(cs.map(c => courseGrade(origin, c, goals[goalKey(c.id)]))) : Promise.reject()
  ];
  await Promise.all(Object.keys(fuentes).map(async (key, i) => {
    const datos = await consultas[i].catch(() => null);
    if (at !== ultimaConsulta) return;
    const fallo = !datos;
    if (key === 'courseGradeCache') notasGuardadas = fallo;
    const previo = fechas[key] || {};
    const cache = { origin, at: fallo ? previo.at : at, items: datos || previo.items || [], stale: fallo };
    fechas[key] = cache;
    if (datos) [() => { anns = datos; }, () => { grades = datos; }, () => { inbox = datos; }, () => { courseGrades = datos; }][i]();
    await chrome.storage.local.set({ [key]: cache });
    if (at === ultimaConsulta) soonRender();
  }));
}

async function refresh() {
  if ($('#refresh').disabled) return;
  $('#retry').disabled = true;
  $('#refresh').disabled = true;
  $('#stamp').textContent = 'Leyendo Canvas…';
  try {
    const at = Date.now();
    ultimaConsulta = at;
    const cs = await listCourses(origin).catch(() => null);
    if (cs) matricula = cs;
    const todo = await todoSnapshot(origin, { courses: cs, previous: todoState });
    await chrome.storage.local.set({ todoCache: todo, ...(cs ? { matriculaCache: { origin, cursos: cs } } : {}) });
    todoState = todo;
    items = todoState.items;
    refreshFailed = false;
    stamp(todoState.at);
    note('');
    await render();
    actualizarAvisos(cs, at).catch(() => { notasGuardadas = true; soonRender(); });
    if (!todoState.partial) prepararSemana();
  } catch (err) {
    refreshFailed = true;
    notasGuardadas = true;
    paintStamp();
    render();
    if (err.code === 'canvas-login' && globalThis.BYU_MOVIL) {
      // En el teléfono no hay sesión de navegador: Canvas va con la llave (docs/14-movil.md).
      note('Canvas no aceptó la llave del teléfono.');
      BYU_MOVIL.renovarLlave();
    } else if (err.code === 'canvas-login') {
      $('#msg').innerHTML = `La sesión de Canvas caducó. <a href="${origin}" target="_blank" rel="noreferrer">Abre Canvas e inicia sesión</a>, y luego pulsa Actualizar.`;
      $('#msg').hidden = false;
    } else console.warn('[BYU Companion] actualización de tareas:', err.message);
  } finally {
    $('#retry').disabled = false;
    paintWarning();
    $('#refresh').disabled = false;
  }
}

// Lo pendiente de la semana se prepara en segundo plano (extracto, material, Destacados,
// preguntas, version corta), de uno en uno y en el orden en que toca: abrir algo es
// instantaneo. Despues, los anuncios recientes sin ver (sus videos transcritos y sus
// Destacados): lo que se va a abrir igual, listo antes. Cuando termina, la lista se redibuja
// una vez. Mientras, arriba, por donde va.
// Solo la computadora prepara por adelantado (Daniel, 28-11: en el teléfono la IA se paga por
// API; ahí se genera solo lo que abre). Lo que prepara la computadora llega por la nube.
// Lo de la semana que se prepara: lo pendiente que vence antes del domingo que viene (sin
// trámites ni opcionales) y los anuncios recientes sin ver.
async function deLaSemana() {
  // Las marcas de leido y visto se leen aqui: al abrir, render() corre a la vez y puede no
  // haberlas cargado, y entonces lo ya leido (o los anuncios ya vistos) se preparaba igual.
  const { readMarks: marks = {} } = await chrome.storage.local.get('readMarks');
  const weekEnd = sundayOf(Date.now()) + 8 * DAY;
  const pending = items.filter((it) => !it.submitted && !marks[it.url] && !it.excused && it.due && Date.parse(it.due) < weekEnd && !isOpcional(it.title) && !isTramite(it.title) && ['Tarea', 'Discusión', 'Cuestionario', 'Lectura', 'Devocional', 'Gathering'].includes(it.kind) && parseItemUrl(it.url));
  const ordered = sortWork(pending);
  // Solo anuncios de los ultimos 10 dias, sin ver, hasta 4 (los mas nuevos): uno viejo sin
  // abrir no se paga por adelantado; si Daniel lo abre, se genera entonces.
  const unseen = anns.filter((a) => !marks[a.url] && parseItemUrl(a.url) && Date.now() - Date.parse(a.posted || 0) < 10 * DAY).slice(0, 4);
  return { ordered, unseen };
}

// Rehacer la semana (computadora, menú •••; Daniel, 30-11): lo generado de lo de esta semana se
// olvida (core/preparar.js: olvidarGenerado, nunca su trabajo) y se prepara otra vez, con su avance
// arriba. La IA se paga una vez por cada cosa, como al preparar la semana.
async function rehacerSemana() {
  if (!origin || globalThis.BYU_MOVIL) return;
  while (preparing) await new Promise((r) => setTimeout(r, 500)); // una preparación en marcha: se espera
  prepProgress = 'Rehaciendo la semana…'; paintStamp();
  await nubeLista();
  const { ordered, unseen } = await deLaSemana();
  const index = await listExtracts();
  const de = (url) => { const ref = parseItemUrl(url); return index.find((e) => sameUrl(e.url) === sameUrl(url) || (ref && sameUrl(e.url) === sameUrl(ref.url))); };
  for (const x of [...ordered, ...unseen]) {
    const e = de(x.url);
    if (!e) continue;
    const data = await getExtract(e.id).catch(() => null);
    if (data) await updateExtract(e.id, olvidarGenerado(data));
  }
  await prepararSemana({ rehaciendo: true });
}

async function prepararSemana({ rehaciendo = false } = {}) {
  if (!origin || preparing || globalThis.BYU_MOVIL) return;
  if (!rehaciendo && (await getSettings()).actividad?.preparar === false) return;
  if (preparing) return;
  preparing = true;
  let changed = false;
  let showTimer = null;
  try {
    // Primero lo que ya preparó el otro aparato (la nube): si no, el teléfono rehacía lo que la
    // computadora ya tenía listo (y pagaba la IA dos veces), y al revés.
    // Evita generar en paralelo a una bajada que aún podría traer ese trabajo.
    const resultado = await nube;
    if (!resultado || (await chrome.storage.local.get('cloudSync')).cloudSync?.failedAt) return;
    const { ordered, unseen } = await deLaSemana();
    // "Preparando la semana: 3 de 9" (sin girar nada): abrir algo antes de que llegue su
    // turno lo genera en ese momento, y sin esto no se sabia por que (22-09). Solo aparece
    // si tarda: con todo ya hecho, la pasada dura un instante. Rehaciendo, desde el principio.
    const total = ordered.length + unseen.length;
    let done = 0;
    let shown = rehaciendo;
    const label = () => { if (shown) { prepProgress = `${rehaciendo ? 'Rehaciendo' : 'Preparando'} la semana: ${Math.min(done + 1, total)} de ${total}`; paintStamp(); } };
    label();
    if (!rehaciendo) showTimer = setTimeout(() => { shown = true; label(); }, 1500);
    await prepararCola(origin, ordered, (it, ok) => { if (ok) changed = true; done++; label(); });
    for (const a of unseen) {
      try { if (await prepararAnuncio(a.url)) changed = true; }
      catch (err) { console.warn('[BYU Companion] No se pudo preparar un anuncio.'); }
      done++; label();
    }
  } finally {
    preparing = false;
    clearTimeout(showTimer);
    prepProgress = '';
    paintStamp();
  }
  if (changed) soonRender();
}
let preparing = false;
let prepProgress = '';
let renderTimer = null;
function soonRender() { clearTimeout(renderTimer); renderTimer = setTimeout(render, 300); }

// El sello solo aparece si lo leido de Canvas es viejo: "datos de hace 3 h". Mientras se
// prepara la semana, en su lugar, por donde va.
let stampAt = 0;
function stamp(at) { stampAt = at; paintStamp(); }
function paintStamp() {
  const h = stampAt ? Math.round((Date.now() - stampAt) / 36e5) : 0;
  $('#stamp').textContent = prepProgress || (stampAt && h >= 3 ? `Datos de hace ${h < 48 ? h + ' h' : Math.round(h / 24) + ' días'}` : '');
}

// ---------- Entregas y cambios ----------

// Las tareas que vencen estos días se preguntan una a una a Canvas (≤6 GET): si alguna ya
// está entregada, pasa a entregadas sin pulsar nada.
async function checkDeliveries() {
  const now = Date.now();
  const cerca = items.filter((it) => !it.submitted && it.courseId && it.due && Math.abs(Date.parse(it.due) - now) < 3 * DAY && /\/assignments\/\d+/.test(it.url || ''));
  let changed = false;
  await Promise.all(cerca.slice(0, 6).map(async (it) => {
    const id = /\/assignments\/(\d+)/.exec(it.url)[1];
    try {
      const a = await api(origin, `/courses/${it.courseId}/assignments/${id}?include[]=submission`);
      const sub = a?.submission;
      // El 0 que pone Canvas por falta sale "graded": no es una entrega.
      const done = isDelivered(sub, a.submission_types || []);
      if (done && !it.submitted) { it.submitted = true; it.canvasHecho = true; it.graded = sub.workflow_state === 'graded'; changed = true; }
    } catch { /* sin red: se vera al Actualizar */ }
  }));
  return changed;
}

// Una huella barata de lo que puede cambiar la lista desde fuera: marcas de leído, el índice
// de extractos (con su avance) y el día.
let lastHuella = '';
async function huella() {
  const { readMarks: rm = {}, library: extractIndex = [] } = await chrome.storage.local.get(['readMarks', 'library']);
  return JSON.stringify([Object.keys(rm).length, (extractIndex || []).map((e) => e.id + ':' + e.at).join(','), dayStart(Date.now())]);
}

async function render() {
  const turno = ++secuencia;
  lastHuella = await huella();
  readMarks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  // La marca de la extension vale para lecturas y tambien para tramites y opcionales que
  // Canvas no registra como entregados (encuestas externas).
  // Lo que Canvas da por hecho y lo marcado aquí, por separado: desmarcar una lectura (deslizando
  // su fila, en el teléfono) la devuelve a la lista. Antes la marca se quedaba hasta releer Canvas.
  // Lo guardado antes del 08-12 puede traer la dirección de la entrega (".../submissions/…"): la de la
  // tarea, que es con la que se marca.
  for (const it of items) { it.url = sinEntrega(it.url); if (!('canvasHecho' in it)) it.canvasHecho = !!it.submitted; it.submitted = it.canvasHecho || (marcable(it) && !!readMarks[it.url]); }
  if (turno !== secuencia) return;
  if (tab === 'tareas' && !refreshFailed && todoState && !todoState.partial && ordenando !== items) {
    ordenando = items;
    attachOrder(items).then(cambio => { if (cambio) soonRender(); });
  }
  paintWarning();
  renderCourses();
  for (const b of document.querySelectorAll('[data-tab]')) { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-pressed', String(b.dataset.tab === tab)); }
  const titulo = tab === 'avisos' ? 'Avisos' : 'Tareas';
  const t = $('#titulo'); if (t) t.textContent = titulo;
  document.title = globalThis.BYU_MOVIL ? titulo : 'Qué toca';
  pintarInsignia();
  if (tab === 'avisos') titulos = await titulosEs().catch(() => ({}));
  if (turno === secuencia) return tab === 'avisos' ? renderAvisos() : renderTareas(turno);
}

// El orden del modulo de Canvas en cada elemento (una llamada por curso, guardada un
// dia): dentro de cada dia, las tareas van como el curso las pone.
let ordenando;
async function attachOrder(items) {
  const courses = [...new Set(items.map((it) => it.courseId).filter(Boolean))];
  const orders = {};
  // Las rutas de lo pendiente: si el orden guardado no las conoce, se vuelve a leer (carga.js).
  const pend = (c) => items.filter((it) => it.courseId === c && !it.submitted && !it.excused).map((it) => pathKey(it.url));
  await Promise.all(courses.map(async (c) => { orders[c] = await moduleOrder(origin, c, pend(c)).catch(() => ({})); }));
  let cambio = false;
  for (const it of items) {
    const n = orders[it.courseId]?.[pathKey(it.url)] ?? null;
    if (n !== (it.orden ?? null)) cambio = true;
    it.orden = n;
  }
  return cambio;

}

// Avance de cada tarea pendiente segun lo guardado en la Memoria (esqueleto, partes
// redactadas, entregable). El porcentaje por sí solo no determina el siguiente paso.
async function avances(work) {
  const out = {};
  const tasks = work.filter((it) => (it.kind === 'Tarea' || it.kind === 'Discusión') && !isTramite(it.title));
  if (!tasks.length) return out;
  const index = await listExtracts();
  const porUrl = new Map(index.map(e => [sameUrl(e.url), 'extract:' + e.id]));
  const key = it => porUrl.get(sameUrl(it.url));
  const keys = [...new Set(tasks.map(key).filter(Boolean))];
  const datos = keys.length ? await chrome.storage.local.get(keys) : {};
  for (const it of tasks) {
    const data = datos[key(it)];
    if (data) out[it.key] = { progreso: avanceDe(data), estado: estadoEntregable(data) };
  }
  return out;
}

// ---------- Tareas: lo pendiente, por día de entrega ----------

const KIND_ICON = { Tarea: 'tarea', 'Discusión': 'discusion', Cuestionario: 'cuestionario', Lectura: 'lectura', Devocional: 'devocional', Gathering: 'gathering', Evento: 'evento', Anuncio: 'anuncio', Mensaje: 'mail' };
const CHEV = '<svg class="chev" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5 6.5 6.5l-5 5"/></svg>';
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

async function renderTareas(turno) {
  const snapshot = todoState;
  const list = items.filter(elegido);
  const pending = list.filter((it) => !it.submitted && !it.excused);
  const done = list.filter((it) => it.submitted || it.excused);
  const [avance, settings] = await Promise.all([avances(pending), getSettings()]);
  const now = Date.now();
  const at = (it) => Date.parse(it.due);
  const late = pending.filter((it) => at(it) <= now);
  const dated = pending.filter((it) => at(it) > now);
  const undated = pending.filter((it) => !Number.isFinite(at(it)));
  const fila = (it) => filaTarea(it, now, avance[it.key] || {});
  const out = [modelNotice()];
  const atrasadas = late.length ? `<details id="atrasadas" ${abiertas || !dated.length ? 'open' : ''}><summary class="retraso">Atrasadas · ${late.length}</summary>${grupo('Revisar en Canvas', sortWork(late).map(fila), 'late')}</details>` : '';
  const dias = new Map();
  for (const it of sortWork(dated)) { const d = dayStart(at(it)); if (!dias.has(d)) dias.set(d, []); dias.get(d).push(it); }
  const grupos = [...dias].map(([d, its]) => grupo(diaDe(d, now), its.map(fila), d === dayStart(now) ? 'today' : ''));
  out.push(atrasadas, ...grupos);
  out.push(askGatheringDay(settings));
  if (undated.length) out.push(grupo('Sin fecha', sortWork(undated).map(fila)));
  if (!pending.length && !refreshFailed && !todoState?.partial) {
    const confirmed = todoState?.at && (todoState.items.length || todoState.partial === '');
    out.push(`<p class="empty">${confirmed ? 'Sin pendientes en el periodo consultado.' : 'Consultando Canvas…'}</p>`);
  }
  // Las entregadas, plegadas y discretas al final: se miran poco (Daniel, 28-11).
  if (done.length) {
    out.push(`<p class="discreto"><button class="link" id="toggle-done">${showDone ? 'Ocultar las entregadas' : `Ver las entregadas (${done.length})`}</button></p>`);
    if (showDone) out.push(grupo('Completadas', [...done].sort((a, b) => (b.due ? Date.parse(b.due) : 0) - (a.due ? Date.parse(a.due) : 0)).map((it) => filaTarea(it, now, 0)), 'done'));
  }
  if (turno !== secuencia || tab !== 'tareas' || snapshot !== todoState) return;
  $('#out').innerHTML = out.join('');
  wire();
  programarPlazos(now);
  if (!medida && $('#out .fila')) {
    medida = true;
    chrome.storage.local.set({ ultimaLista: { ms: Math.round(performance.now()), cursos: cursos.length, filas: $('#out').querySelectorAll('.fila').length } }).catch(() => {});
  }
}

// Un temporizador para toda la lista. Mientras no cambie el grupo de día
// solo cambia el texto, para mantener el foco y el gesto de deslizar.
let timerPlazos = null;
let diaPintado;
function programarPlazos(now) {
  clearTimeout(timerPlazos);
  if (document.hidden || tab !== 'tareas') return;
  diaPintado = dayStart(now);
  let proximo = Infinity;
  for (const el of document.querySelectorAll('#out [data-plazo]')) {
    proximo = Math.min(proximo, proximoCambio(+el.dataset.plazo, now));
  }
  if (Number.isFinite(proximo)) timerPlazos = setTimeout(actualizarPlazos, Math.max(1, proximo - Date.now() + 20));
}

function actualizarPlazos() {
  clearTimeout(timerPlazos);
  if (document.hidden || tab !== 'tareas') return;
  const now = Date.now();
  if (diaPintado !== dayStart(now)) return renderTareas(secuencia);
  for (const el of document.querySelectorAll('#out [data-plazo]')) {
    const p = plazo(+el.dataset.plazo, now);
    if (p.late !== el.classList.contains('late')) return renderTareas(secuencia);
    const texto = textoPlazo(p);
    if (el.textContent !== texto) el.textContent = texto;
    el.classList.toggle('soon', !p.late && (p.hoy || !!p.aviso));
  }
  programarPlazos(now);
}

function textoPlazo(p) {
  return p.aviso ? p.hora + ' · ' + p.aviso : p.hora;
}

// Un curso con Gathering y sin día conocido: se pregunta una vez, en una línea. El día lo usa el
// plan de cada tarea para no preguntarlo (juego.js, conocidosDe). Lo preguntaba Hoy; al quitarlo
// (28-11), un curso nuevo se quedaba sin preguntar.
const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
function askGatheringDay(settings) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (it.kind !== 'Gathering' || !it.courseId || seen.has(it.courseId) || !elegido(it) || it.submitted) continue;
    seen.add(it.courseId);
    const d = settings.gatheringDay?.[it.courseId];
    out.push(`<details class="ask" ${d == null ? 'open' : ''}><summary>Gathering · ${esc(deCurso(it)?.label)} · ${d == null ? 'Elige el día' : WEEKDAYS[d]}</summary><span class="chips">${WEEKDAYS.map((dia, k) => `<button aria-pressed="${k === d}" data-gday="${k}" data-course="${esc(it.courseId)}">${dia}</button>`).join('')}</span></details>`);
  }
  return out.join('');
}

// "Hoy · sábado 28", "Mañana · domingo 29", "Martes 1"; de la semana siguiente en adelante, con mes.
function diaDe(d, now) {
  const hoy = dayStart(now);
  const nombre = new Date(d).toLocaleDateString('es', d - hoy > 6 * DAY ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'long', day: 'numeric' });
  if (d === hoy) return `Hoy · ${nombre}`;
  if (d === dayStart(hoy + 30 * 36e5)) return `Mañana · ${nombre}`;
  return cap(nombre);
}

function grupo(title, rows, cls = '') {
  return `<section class="grupo ${cls}"><h2>${title}</h2><div class="filas">${rows.join('')}</div></section>`;
}

// Una fila: el tipo (icono), el título y una línea con el tipo, los puntos y su estado. La
// fecha la dice el grupo y la hora va debajo para dejar espacio al título.
function filaTarea(it, now, a) {
  const due = it.due ? Date.parse(it.due) : null;
  const done = it.submitted || it.excused;
  // Un trámite (encuesta, asistencia, reporte) no es una tarea: su propio icono (antes, el de tarea).
  const k = isTramite(it.title) && it.kind !== 'Gathering' ? 'tramite' : KIND_ICON[it.kind] || 'tarea';
  const canOpen = !!(it.ref || parseItemUrl(it.url));
  const tipo = isTramite(it.title) && it.kind !== 'Gathering' ? 'Trámite' : it.kind + (isOpcional(it.title) ? ' · opcional' : '');
  const { titulo, semana } = tituloBreve(it.title);
  const meta = [tipo];
  if (it.points) meta.push(`${it.points} pts`);
  const p = done ? null : plazo(due, now);
  const clase = p?.late ? 'late' : p?.hoy || p?.aviso ? 'soon' : '';
  const tiempo = p ? `<span class="${clase}" data-plazo="${due}">${textoPlazo(p)}</span>` : '';
  const lado = done ? `<span class="ok">${doneLabel(it)}</span>` : '';
  const attrs = canOpen ? `href="#" data-open="${esc(it.url)}"` : `href="${esc(it.url)}" target="_blank" rel="noreferrer"`;
  return `<a class="fila${done ? ' done' : ''}" ${attrs}${marcaDe(it)}><span class="k k-${k}">${icon(k)}</span><span class="cuerpo">${rotulo(it, semana)}<span class="t" title="${esc(it.title)}">${esc(titulo)}</span><span class="m">${esc(meta.join(' · '))}${tiempo}${done ? '' : estadoDe(it, a)}</span></span><span class="lado">${lado}</span>${CHEV}</a>`;
}

// Lo que se marca deslizando la fila (teléfono): lecturas, devocionales, trámites y opcionales, como
// su botón "Marcar como leída / lista"; las tareas no (se entregan). Lo que Canvas ya da por
// hecho no se desmarca desde aquí.
const DE_ENTREGA = new Set(['Tarea', 'Discusión', 'Cuestionario', 'Gathering']);
function marcable(it) {
  return !DE_ENTREGA.has(it.kind) || ((isTramite(it.title) || isOpcional(it.title)) && it.kind !== 'Gathering');
}
function marcaDe(it) {
  if (!marcable(it) || it.canvasHecho || it.excused || !it.url) return '';
  return ` data-marca="${esc(it.url)}" data-tipo="lectura" data-hecha="${readMarks[it.url] ? 1 : 0}"`;
}

// El estado de una tarea escrita según lo hecho en la extensión (avance.js).
function estadoDe(it, a) {
  if (it.missing) return ' <span class="estado falta">Falta</span>';
  if (!['Tarea', 'Discusión'].includes(it.kind) || isTramite(it.title)) return '';
  if (a.estado) {
    const lista = ['Lista para subir', 'Pegar en Canvas'].includes(a.estado);
    return ` <span class="estado ${lista ? 'listo' : 'curso'}">${esc(a.estado)}</span>`;
  }
  if (a.progreso > 0.05) return ` <span class="estado curso">En progreso · ${Math.round(a.progreso * 100)} %</span>`;
  return '';
}

// "PC101.065 - Life Skills" → "PC101 · Life Skills"
function shortCourse(name) {
  const m = /^([A-Z]{2,4}\s?\d{3})[.\d]*\s*[-–:]\s*(.+)$/.exec(String(name || ''));
  return m ? `${m[1].replace(/\s+/, '')} · ${m[2]}` : String(name || '');
}

// Un modelo de la nube más nuevo de la misma familia (lo mira el worker una vez al día): se
// avisa arriba de Tareas hasta que Daniel lo usa o dice "Ahora no". Usarlo lo prueba antes.
let modelUpdate = null;
function modelNotice() {
  const m = modelUpdate;
  if (!m?.newer || m.newer === m.dismissed) return '';
  const a = m.prices?.[m.from];
  const b = m.prices?.[m.newer];
  // "entrada $0,20 → $0,10 (−50 %) · salida $1,20 → $0,50 (−58 %)", por millón de tokens.
  const usd = (n) => '$' + n.toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  const pct = (x, y) => { const d = Math.round(((y - x) / x) * 100); return d === 0 ? 'igual' : (d > 0 ? '+' : '−') + Math.abs(d) + ' %'; };
  const precio = a && b ? `Precio por millón de tokens: entrada ${usd(a.input)} → ${usd(b.input)} (${pct(a.input, b.input)}) · salida ${usd(a.output)} → ${usd(b.output)} (${pct(a.output, b.output)}).` : 'La ficha de precios no se pudo leer: compruébalo en la web del proveedor antes de usarlo.';
  const caro = a && b && (b.output > a.output || b.input > a.input);
  return `<div class="item notice-model">
    <span class="title plain">Hay un modelo de IA más nuevo: ${esc(m.newer)}${a && b ? (caro ? ' · <span class="late">más caro</span>' : ' · más barato') : ''}</span>
    <div class="sub"><span>Sustituye a ${esc(m.from)}. ${esc(precio)} Se prueba antes de usarlo; si no responde bien, sigues con el actual.</span></div>
    <div class="side"><button class="primary" id="model-use">Probar y usar</button><button class="link" id="model-later">Ahora no</button></div>
  </div>`;
}
async function useNewerModel() {
  const m = modelUpdate;
  const btn = $('#model-use');
  if (!m?.newer || !btn) return;
  btn.disabled = true; btn.textContent = 'Probando…';
  try {
    await probarModelo(m.newer);
    await saveSettings({ cloud: { model: m.newer } });
    await chrome.storage.local.set({ modelCheck: { at: Date.now(), from: m.newer, newer: null, dismissed: null } });
    modelUpdate = null;
    note(`Listo: la IA de la nube es ahora ${m.newer}.`);
    render();
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Probar y usar';
    note(`${m.newer} no pasó la prueba (${humanError(err)}). Sigues con ${m.from}.`);
  }
}

function wire() {
  for (const f of document.querySelectorAll('.fila[data-marca]')) {
    const b = document.createElement('button');
    b.className = 'marca-directa';
    b.textContent = f.dataset.hecha === '1' ? 'Quitar marca' : f.dataset.tipo === 'aviso' ? 'Marcar visto' : 'Marcar leída';
    b.onclick = () => marcarFila(f);
    f.after(b);
  }
  $('#atrasadas')?.addEventListener('toggle', e => { abiertas = e.target.open; });
  for (const form of document.querySelectorAll('form[data-goal]')) form.addEventListener('submit', guardarMeta);
  $('#model-use')?.addEventListener('click', useNewerModel);
  $('#model-later')?.addEventListener('click', async () => { await ask('model-dismiss').catch(() => {}); modelUpdate = null; render(); });
  $('#toggle-done')?.addEventListener('click', () => { showDone = !showDone; render(); });
  $('#toggle-anns')?.addEventListener('click', () => { showOldAnns = !showOldAnns; render(); });
  for (const b of $('#out').querySelectorAll('[data-gday]')) b.addEventListener('click', async () => {
    const s = await getSettings();
    await saveSettings({ gatheringDay: { ...(s.gatheringDay || {}), [b.dataset.course]: Number(b.dataset.gday) } });
    render();
  });
  for (const a of $('#out').querySelectorAll('[data-open]')) a.addEventListener('click', (e) => { e.preventDefault(); open(a); });
  for (const a of $('#out').querySelectorAll('[data-msg]')) a.addEventListener('click', (e) => { e.preventDefault(); window.open(`../extract/view.html?msg=${encodeURIComponent(a.dataset.msg)}&desde=avisos`, '_blank'); });
}

// ---------- Avisos: notas, anuncios y mensajes ----------

// Los anuncios de la instructora: los que no has visto, arriba; los ya vistos, plegados.
// Se abren en la extension (texto en espanol y resumen de sus videos), no en Canvas.
// Las calificaciones con comentario del grader van en la misma lista, como un anuncio mas.
function noticeList() {
  return [
    ...grades.filter(elegido).map((g) => ({ ...g, grade: true, key: 'grade:' + g.id, posted: g.gradedAt })),
    ...inbox.filter(elegido).map((m) => ({ ...m, msg: true, key: 'msg:' + m.id, posted: m.at })),
    ...anns.filter(elegido).map((a) => ({ ...a, key: a.url }))
  ].sort((a, b) => Date.parse(b.posted || 0) - Date.parse(a.posted || 0));
}

function renderAvisos() {
  clearTimeout(timerPlazos);
  const now = Date.now();
  const list = noticeList();
  // Como los anuncios: solo cuenta la marca de la extensión, no el estado de Canvas. Los
  // vistos caducan a las dos semanas (lo abierto está en Guardado) y van plegados al final:
  // se miran poco (Daniel, 28-11). Los no vistos se quedan hasta que los veas.
  const isSeen = (a) => !!readMarks[a.key];
  const fresh = list.filter((a) => !isSeen(a));
  const seen = list.filter((a) => isSeen(a) && now - Date.parse(a.posted || 0) < SEEN_DAYS * DAY);
  const fila = (a) => a.grade ? gradeRow(a) : a.msg ? msgRow(a) : annRow(a);
  const resumen = notaDelCurso();
  const info = Object.entries(fuentes).map(([k, nombre]) => {
    const f = fechas[k];
    return nombre + ' · ' + (f?.at ? new Date(f.at).toLocaleString('es', {dateStyle:'short',timeStyle:'short'}) : 'sin actualizar') + (f?.stale ? ' · pendiente' : '');
  });
  const parcial = Object.keys(fuentes).some(k => !fechas[k]?.at || fechas[k]?.stale || fechas[k].at < (todoState?.at || 0));
  const out = [cursos.length > 1 && !courseFilter && resumen ? `<details class="grades" id="resumen" ${$('#resumen')?.open ? 'open' : ''}><summary>Calificaciones · ${courseGrades.length} cursos</summary>${resumen}</details>` : resumen];
  out.push(`<details class="discreto"><summary>${parcial ? 'Hay secciones pendientes de actualizar' : 'Última actualización por sección'}</summary>${info.map(t => `<p>${esc(t)}</p>`).join('')}</details>`);
  out.push(fresh.length ? grupo('Sin ver', fresh.map(fila)) : parcial ? '' : '<p class="empty">Nada nuevo. Cuando la instructora publique un anuncio, te califiquen o te escriban, aparece aquí.</p>');
  if (seen.length) {
    out.push(`<p class="discreto"><button class="link" id="toggle-anns">${showOldAnns ? 'Ocultar los vistos' : `Ver los vistos (${seen.length})`}</button></p>`);
    if (showOldAnns) out.push(grupo('Vistos', seen.map(fila), 'done'));
  }
  $('#out').innerHTML = out.join('');
  wire();
  // Los títulos de anuncios y mensajes, en español (02-12): los que falten se traducen una vez y la
  // lista se repinta con ellos.
  const sinEs = list.filter((a) => !a.grade).map((a) => (a.msg ? asunto(a.subject) : a.title)).filter((t) => t && !titulos[t.trim()]);
  if (sinEs.length) traducirTitulos(sinEs).then((n) => { if (n) soonRender(); }).catch(() => {});
}

// Títulos de anuncios y mensajes en español (core/titulos.js); el original, al pasar el ratón.
let titulos = {};
const enEs = (t) => titulos[String(t || '').trim()] || t;
const tituloHtml = (t) => `<span class="t"${enEs(t) !== t ? ` title="${esc(t)}"` : ''}>${esc(enEs(t))}</span>`;

// Cuántos avisos sin ver: el número de la pestaña Avisos.
function pintarInsignia() {
  const n = noticeList().filter((a) => !readMarks[a.key]).length;
  for (const b of document.querySelectorAll('.insignia')) { b.textContent = n; b.hidden = !n; }
}

const corta = (iso) => (iso ? new Date(Date.parse(iso)).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' }) : '');
// La fecha de un aviso: a la derecha en la computadora; en el teléfono, en la línea de abajo
// (a la derecha le quitaba ancho al título, que salía cortado).
const fechaAncha = (iso) => (iso ? `<span class="solo-extension">${esc(corta(iso))}</span>` : '');
const fechaMovil = (iso) => (iso ? `<span class="solo-movil">· ${esc(corta(iso))}</span>` : '');

// Una calificación con comentario: nota, de quién, y abre la tarea (con lo que dijo el grader).
function gradeRow(g) {
  const vis = !!readMarks[g.key];
  const meta = `Nota ${g.score ?? '?'}${g.points != null ? ' / ' + g.points : ''}`; // quién califica no dice nada
  return `<a class="fila${vis ? ' done' : ''}" href="#" data-open="${esc(g.url)}" data-marca="${esc(g.key)}" data-tipo="aviso" data-hecha="${vis ? 1 : 0}"><span class="k k-nota">${icon('nota')}</span><span class="cuerpo">${rotulo(g)}<span class="t">${esc(g.title)}</span><span class="m">${esc(meta)}${fechaMovil(g.gradedAt)}</span></span><span class="lado">${fechaAncha(g.gradedAt)}</span>${CHEV}</a>`;
}

// Un mensaje de la bandeja: asunto, de quién, y abre la vista del mensaje en la extensión.
function msgRow(m) {
  const vis = !!readMarks[m.key];
  return `<a class="fila${vis ? ' done' : ''}" href="#" data-msg="${esc(m.id)}" data-marca="${esc(m.key)}" data-tipo="aviso" data-hecha="${vis ? 1 : 0}"><span class="k k-mensaje">${icon('mail')}</span><span class="cuerpo">${rotulo(m)}${tituloHtml(asunto(m.subject))}<span class="m"><span class="remitente">${esc(['Mensaje', m.from?.split(', ')[0]].filter(Boolean).join(' · '))}</span>${fechaMovil(m.at)}</span></span><span class="lado">${fechaAncha(m.at)}</span>${CHEV}</a>`;
}

function annRow(a) {
  const seen = !!readMarks[a.url];
  const extra = [a.videos ? `${a.videos} video${a.videos > 1 ? 's' : ''}` : '', a.chars ? '' : 'solo video'].filter(Boolean);
  return `<a class="fila${seen ? ' done' : ''}" href="#" data-open="${esc(a.url)}" data-marca="${esc(a.url)}" data-tipo="aviso" data-hecha="${seen ? 1 : 0}"><span class="k k-anuncio">${icon('anuncio')}</span><span class="cuerpo">${rotulo(a)}${tituloHtml(a.title)}<span class="m">${esc(['Anuncio', ...extra].join(' · '))}${fechaMovil(a.posted)}</span></span><span class="lado">${fechaAncha(a.posted)}</span>${CHEV}</a>`;
}

// Lo hecho no "vencio": se dice que esta entregada, calificada o revisada. El rojo se queda
// solo para lo que no se entrego y ya paso la fecha.
function doneLabel(it) {
  if (it.excused) return 'exenta';
  if (isTramite(it.title)) return 'completado';
  if (it.graded) return 'calificada';
  if (it.kind === 'Lectura' || it.kind === 'Devocional') return 'revisada';
  if (it.kind === 'Evento') return 'pasó';
  return it.canvasHecho && !it.markedOnly ? 'entregada' : 'marcada';
}

// Domingo a las 00:00, hora local, de la semana en la que cae `ms`. La semana del curso
// va de domingo a sabado: termina con la entrega del sabado a las 23:59.
function sundayOf(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d.getTime();
}

// La meta es personal y se guarda por instancia y curso, nunca por nombre o código.
const goalKey = (id) => `${origin}/courses/${id}`;
const num = (n) => n.toLocaleString('es', { maximumFractionDigits: 2 });

function notaDelCurso() {
  const list = courseGrades.filter(elegido);
  if (!list.length) return '';
  const label = notasGuardadas ? 'Última nota guardada de Canvas' : 'Nota actual de Canvas';
  return `<section class="grades"><strong>${label}</strong>${list.map((g) => {
    const value = goals[goalKey(g.courseId)];
    const personal = Number.isFinite(value) && value > 0 && value <= 100 ? value : null;
    const minimum = g.minimum === 74 ? 74 : null;
    const goal = personal ?? minimum;
    const score = Number.isFinite(g.score) ? num(g.score) + ' %' : g.unavailable ? 'No disponible' : g.grade ? '' : 'Sin nota';
    const e = g.estimate;
    let line = '';
    if (goal && !notasGuardadas && Number.isFinite(g.score)) {
      if (e?.goal === goal) {
        const diff = e.need ? `faltan ${num(e.need)} pts` : 'puntos cubiertos';
        line = `Estimación al ${num(goal)} % · ${diff} con ${num(e.total)} pts publicados.`;
      } else line = g.weighted ? 'Curso ponderado. No se estiman puntos.' : 'Sin datos suficientes para estimar puntos.';
    }
    return `<div class="grade"><div class="gh"><b>${esc(deCurso(g)?.label || shortCourse(g.course))}</b><span class="now">${score}</span>${g.grade ? `<span class="letter">${esc(g.grade)}</span>` : ''}</div>
      <details class="goal"><summary>${minimum ? 'Mínimo para avanzar · C (74 %)' : personal ? '' : 'Fijar mi meta'}${personal ? (minimum ? '<br>' : '') + 'Mi meta · ' + num(personal) + ' %' : ''}</summary>
        <form data-goal="${esc(g.courseId)}"><label>Meta (%) <input type="number" inputmode="decimal" required min="0.01" max="100" step="0.01" value="${goal || ''}"></label>
        <button type="submit" class="primary">Guardar</button>${personal ? '<button type="submit" name="remove" formnovalidate>Quitar</button>' : ''}</form>
      </details>${line ? `<div class="ms">${line}</div>` : ''}</div>`;
  }).join('')}</section>`;
}

async function guardarMeta(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const value = event.submitter?.name === 'remove' ? null : form.querySelector('input').valueAsNumber;
  if (value !== null && !(value > 0 && value <= 100)) return;
  try {
    const key = goalKey(form.dataset.goal);
    const next = { ...goals, [key]: value };
    await chrome.storage.local.set({ courseGoals: next });
    goals = next;
    renderAvisos();
    await refresh();
  } catch { note('No se pudo guardar la meta. Inténtalo otra vez.'); }
}

function renderCourses() {
  cursos = catalogo(matricula, [...items, ...anns, ...grades, ...inbox, ...courseGrades]);
  courseFilter = cursos.length > 1 && cursos.some(c => c.id === filtros[periodo()]) ? filtros[periodo()] : '';
  const modules = c => `<a href="${esc(origin)}/courses/${encodeURIComponent(c.id)}/modules" target="_blank" rel="noreferrer">Módulos · ${esc(c.label)} ${icon('external')}</a>`;
  $('#menu-links').innerHTML = cursos.filter(c => !courseFilter || c.id === courseFilter).map(modules).join('') +
    `<a class="solo-extension" href="https://outlook.office365.com/mail/" target="_blank" rel="noreferrer">Correo institucional ${icon('external')}</a>`;
  const html = cursos.length < 2 ? '' : `<select aria-label="Curso"><option value="">Todos los cursos</option>${cursos.map(c => `<option value="${esc(c.id)}" title="${esc(c.name)}">${esc(c.label)}</option>`).join('')}</select>`;
  const box = $('#courses');
  if (box.dataset.lista !== html) {
    box.innerHTML = html;
    box.dataset.lista = html;
    box.onchange = e => {
      filtros[periodo()] = e.target.value;
      chrome.storage.local.set({ filtrosCurso: filtros });
      render();
      window.scrollTo(0, 0);
    };
  }
  if (box.firstChild) box.firstChild.value = courseFilter;
}

// ---------- Abrir el extracto ----------

async function open(a) {
  const url = a.dataset.open;
  const ref = parseItemUrl(url);
  if (!ref) { window.open(url, '_blank'); return; }
  // "Preparando…" a la derecha de la fila, sin deshacerla (antes se cambiaba todo su texto y, al
  // volver, la fila quedaba sin icono ni formato hasta redibujar).
  a.classList.add('busy');
  const lado = a.querySelector('.lado');
  const antes = lado?.innerHTML ?? '';
  if (lado) lado.innerHTML = '<span class="soon">Preparando…</span>';
  const listo = () => { a.classList.remove('busy'); if (lado) lado.innerHTML = antes; };
  try {
    await nubeLista();
    // Si ya está en la biblioteca y es de hoy, se reutiliza; si no, se saca de nuevo. Un
    // anuncio no cambia: el guardado vale siempre (con sus videos y Destacados preparados).
    const known = (await listExtracts()).find((e) => e.url === url || e.url === ref.url);
    const clave = known && 'extract:' + known.id;
    const conflicto = clave && 'conflictos:' + clave;
    const local = known ? await chrome.storage.local.get(['cloudSync', conflicto]) : {};
    let id = known && (Date.now() - known.at < DAY || known.kind === 'Anuncio' || local.cloudSync?.dirty?.[clave] || local[conflicto]?.length) ? known.id : null;
    // Lecturas extraidas antes de que la vista abriera la leccion real: se vuelven a sacar.
    if (id && ref.kind === 'pages') { const d = await getExtract(id).catch(() => null); if (d && d.lessonUrl === undefined) id = null; }
    if (!id) {
      const data = await extractItem(ref);
      // Las lecturas no tienen entrega propia en Canvas: se guarda la fecha del planificador.
      const it = items.find((x) => x.url === url);
      if (it?.due && !data.due) { data.due = it.due; data.meta = [...data.meta, ['Entrega', new Date(it.due).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })]]; }
      id = await saveExtract(data);
    }
    // En otra pestana: Que toca se queda abierto para seguir con lo siguiente.
    window.open(`../extract/view.html?id=${encodeURIComponent(id)}${tab === 'avisos' ? '&desde=avisos' : ''}`, '_blank');
    listo();
  } catch (err) {
    listo();
    note('No se pudo preparar la tarea: ' + humanError(err));
  }
}

// ---------- Tirar hacia abajo para actualizar (teléfono, docs/16 Fase 3) ----------
// Arriba de la lista, tirar hacia abajo y soltar lee Canvas y trae lo nuevo de la nube (lo mismo que
// "Actualizar desde Canvas"). El aviso vive encima de la lista: aparece con el rebote de iOS.
function tirarParaActualizar() {
  const ind = document.createElement('div');
  ind.className = 'tirar';
  ind.setAttribute('aria-hidden', 'true');
  ind.textContent = 'Tira para actualizar';
  document.body.prepend(ind);
  let y0 = null;
  const marcar = (ok) => { if (ok === ind.classList.contains('listo')) return; ind.classList.toggle('listo', ok); ind.textContent = ok ? 'Suelta para actualizar' : 'Tira para actualizar'; };
  window.addEventListener('touchstart', (e) => { y0 = scrollY <= 0 && e.touches.length === 1 && !$('#refresh').disabled && !$('#menu').open ? e.touches[0].clientY : null; }, { passive: true });
  window.addEventListener('touchmove', (e) => { if (y0 != null) marcar(e.touches[0].clientY - y0 > 110); }, { passive: true });
  window.addEventListener('touchend', () => {
    if (y0 == null) return;
    y0 = null;
    if (!ind.classList.contains('listo')) return;
    marcar(false);
    globalThis.BYU_MOVIL?.sincronizar?.().catch(() => {});
    refresh();
  });
}

// ---------- Deslizar una fila para marcarla (teléfono, docs/16 Fase 3) ----------
// Como en Mail: deslizar a la izquierda una lectura la marca como leída (también en Canvas, como su
// botón) y un aviso, como visto; lo ya marcado se desmarca igual. Un poco descubre el botón; más
// de la mitad, lo hace. El toque que termina un deslizamiento no abre la fila.
const ANCHO_BOTON = 96;
function deslizarFilas() {
  const out = $('#out');
  let fila = null, x0 = 0, y0 = 0, dx = 0, eje = '', abierta = null, tragar = false;
  const etiqueta = (f) => { const hecha = f.dataset.hecha === '1'; const aviso = f.dataset.tipo === 'aviso'; return hecha ? (aviso ? 'No visto' : 'No leída') : (aviso ? 'Visto' : 'Leída'); };
  const boton = (f) => { if (!f.querySelector('.desliz')) f.insertAdjacentHTML('beforeend', `<span class="desliz ${f.dataset.hecha === '1' ? 'quitar' : f.dataset.tipo}" role="button">${etiqueta(f)}</span>`); };
  const cerrar = (f) => {
    if (!f) return;
    f.style.transition = ''; f.style.transform = '';
    if (abierta === f) abierta = null;
    setTimeout(() => { if (abierta !== f) f.querySelector('.desliz')?.remove(); }, 260);
  };
  out.addEventListener('touchstart', (e) => {
    const f = e.target.closest('.fila[data-marca]');
    if (abierta && f !== abierta && !e.target.closest('.desliz')) cerrar(abierta);
    fila = f && e.touches.length === 1 ? f : null;
    if (!fila) return;
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; eje = '';
  }, { passive: true });
  out.addEventListener('touchmove', (e) => {
    if (!fila) return;
    const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
    if (!eje) { if (Math.abs(mx) < 8 && Math.abs(my) < 8) return; eje = Math.abs(mx) > Math.abs(my) ? 'x' : 'y'; }
    if (eje !== 'x') return;
    dx = Math.min(0, (fila === abierta ? -ANCHO_BOTON : 0) + mx);
    boton(fila);
    fila.style.transition = 'none';
    fila.style.transform = `translateX(${dx}px)`;
    fila.classList.toggle('lejos', -dx > fila.offsetWidth * 0.5);
  }, { passive: true });
  out.addEventListener('touchend', () => {
    const f = fila;
    fila = null;
    if (!f || eje !== 'x') return;
    tragar = true; setTimeout(() => { tragar = false; }, 450);
    f.style.transition = '';
    f.classList.remove('lejos');
    if (-dx > f.offsetWidth * 0.5) { f.style.transform = 'translateX(-100%)'; marcarFila(f); return; }
    if (-dx > ANCHO_BOTON / 2) { f.style.transform = `translateX(-${ANCHO_BOTON}px)`; abierta = f; }
    else cerrar(f);
  });
  out.addEventListener('click', (e) => {
    const b = e.target.closest('.desliz');
    const f = e.target.closest('.fila');
    if (b) { e.preventDefault(); e.stopPropagation(); marcarFila(b.closest('.fila')); return; }
    if (tragar || (f && f === abierta)) { e.preventDefault(); e.stopPropagation(); if (f === abierta) cerrar(f); }
  }, true);
}

async function marcarFila(f, deshaciendo = false) {
  const key = f.dataset.marca;
  const lectura = f.dataset.tipo === 'lectura';
  const m = (await chrome.storage.local.get('readMarks')).readMarks || {};
  const on = !m[key];
  const urls = [key];
  // Una lectura se marca con su lección del Resource Center, como en su vista.
  if (lectura) {
    const e = (await listExtracts()).find((x) => sameUrl(x.url) === sameUrl(key));
    const d = e ? await getExtract(e.id).catch(() => null) : null;
    if (d?.lessonUrl) urls.push(d.lessonUrl);
  }
  for (const u of urls) { if (on) m[u] = Date.now(); else delete m[u]; }
  await chrome.storage.local.set({ readMarks: m });
  // El mismo "Mark done" en Canvas que da su botón (lo único que se escribe en Canvas).
  const ref = lectura ? parseItemUrl(key) : null;
  if (ref?.kind === 'pages') confirmarLectura(ref, key, on).catch((err) => note('No se pudo marcar en Canvas: ' + humanError(err)));
  if (!deshaciendo) {
    $('#deshacer')?.remove();
    const barra = document.createElement('div');
    barra.id = 'deshacer';
    barra.setAttribute('role', 'status');
    barra.innerHTML = `${on ? 'Marcado' : 'Marca quitada'} <button>Deshacer</button>`;
    barra.querySelector('button').onclick = async () => {
      barra.remove();
      const { readMarks = {} } = await chrome.storage.local.get('readMarks');
      if (!!readMarks[key] === on) await marcarFila(f, true);
    };
    document.body.append(barra);
    setTimeout(() => barra.remove(), 9000);
  }
  render();
}

// ---------- Menudencias ----------

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function note(text) {
  const el = $('#msg');
  el.textContent = text || '';
  el.hidden = !text;
}
