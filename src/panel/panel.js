// "Qué toca": todo lo pendiente de todos los cursos, sin navegar Canvas. Al pulsar una
// tarea se abre su extracto (se saca por la API si aún no está en la biblioteca).

import { getSettings, saveSettings } from '../core/settings.js';
import { humanError } from '../core/errores.js';
import { listTodo, listAnnouncements, listFeedback, listConversations, listCourses, courseGrade, isDelivered, parseItemUrl } from '../core/canvas-api.js';
import { api, extractItem, isTramite, isOpcional } from '../core/canvas.js';
import { saveExtract, listExtracts, getExtract, sameUrl } from '../core/library.js';
import { avanceDe } from '../core/avance.js';
import { measureAll, moduleOrder, pathKey } from '../core/carga.js';
import { pesosDe } from '../core/pesos.js';
import { repartir, sortWork, dayStart, meetingDay } from '../core/hoy.js';
import { prepararCola } from '../core/preparar.js';
import { prepararAnuncio } from '../core/anuncio.js';
import { probarModelo } from '../core/modelos.js';
import { ask } from '../core/messaging.js';
import { icon } from '../ui/icons.js';

const $ = (s) => document.querySelector(s);
const DAY = 864e5;
const SEEN_DAYS = 14;    // cuanto se quedan a la vista los avisos ya vistos

let origin = '';
let items = [];
let courseFilter = ''; // '' = todos
let showDone = false;
let showLater = false;
let anns = [];          // anuncios de la instructora, los mas nuevos primero
let showOldAnns = false;
let grades = [];        // calificaciones con comentario del grader
let inbox = [];         // mensajes de la bandeja de Canvas
let courseGrades = [];  // nota actual por curso
let tab = 'hoy';        // 'hoy' | 'todo'; se recuerda la ultima
let hoySeq = 0;         // para descartar un calculo de Hoy que llega tarde
let busyUntil = 0;      // hasta cuando Hoy esta calculando (los cambios propios no redibujan)

init().catch((err) => note(err?.message || String(err)));

// Lo nuevo de la nube (lo que hizo el otro aparato) se baja al abrir Qué toca. Hoy no lo
// espera para pintarse; abrir una tarea sí (como mucho 3 s), para usar la página que ya hizo el
// teléfono o la computadora en vez de generar otra (28-11: el W06 Devotional salió dos veces).
const nube = ask('cloud-sync', { suave: true }).catch(() => null);
const nubeLista = () => Promise.race([nube, new Promise((r) => setTimeout(r, 3000))]);

async function init() {
  const s = await getSettings();
  origin = s.canvasOrigin || '';
  if (!origin) {
    note('Todavía no sé dónde está tu Canvas. Abre cualquier página de tu curso una vez y vuelve aquí.');
    return;
  }
  $('#refresh').addEventListener('click', () => { $('#menu').open = false; refresh(); });
  $('#open-options').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  // Buscar en lo guardado: por titulo, sin acentos; al escribir, sustituye la lista.
  $('#q').addEventListener('input', () => buscar($('#q').value));
  const { todoCache, annCache, gradeCache, inboxCache, courseGradeCache, panelTab } = await chrome.storage.local.get(['todoCache', 'annCache', 'gradeCache', 'inboxCache', 'courseGradeCache', 'panelTab']);
  if (panelTab === 'todo') tab = 'todo';
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => { tab = b.dataset.tab; chrome.storage.local.set({ panelTab: tab }); render(); });
  if (annCache?.items) anns = annCache.items;
  if (gradeCache?.items) grades = gradeCache.items;
  if (inboxCache?.items) inbox = inboxCache.items;
  if (courseGradeCache?.items) courseGrades = courseGradeCache.items;
  if (todoCache?.items?.length) { items = todoCache.items; stamp(todoCache.at); render(); }
  // Lo marcado o avanzado en otra pestana (leida, visto, partes redactadas) se refleja
  // aqui solo, sin pulsar Actualizar. Tambien al volver a esta pestana.
  // Solo cambios hechos fuera de esta pagina: mientras Hoy calcula (y medio segundo
  // despues) se ignoran, porque el propio calculo escribe en el almacen y si no se
  // redibujaria en bucle (parpadeo).
  let t = null;
  const soon = () => { clearTimeout(t); t = setTimeout(() => { if (Date.now() - busyUntil > 0) render(); else soon(); }, 300); };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    // Mientras se prepara la semana en segundo plano, cada extracto guardado dispararia un
    // redibujo: se espera al final (prepararSemana redibuja una vez).
    if (preparing) return;
    if (Object.keys(changes).some((k) => k === 'readMarks' || k.startsWith('extract:'))) soon();
  });
  // Al volver a la pestana solo se redibuja si algo cambio de verdad (marcas, extractos,
  // dia): si no, Hoy volveria a medir y a pedir pesos sin motivo.
  window.addEventListener('focus', async () => {
    // Datos de Canvas de hace mas de diez minutos: se vuelven a leer solos.
    const { todoCache: tc } = await chrome.storage.local.get('todoCache');
    if (!tc?.at || Date.now() - tc.at > FRESH_MS) { refresh(); return; }
    // Si acaba de subir algo en Canvas, la fila se va sola: se comprueban las tareas de hoy.
    if (await checkDeliveries()) { await chrome.storage.local.set({ todoCache: { at: tc.at, items } }); render(); return; }
    const h = await huella(); if (h !== lastHuella) soon();
  });
  // Al abrir, solo se lee Canvas si lo guardado tiene mas de diez minutos (Actualizar
  // siempre lee). Asi abrir y cerrar Que toca no cuesta 18 peticiones cada vez.
  // El modelo de la nube: si hay uno más nuevo de su familia, se avisa arriba de Hoy.
  ask('model-check').then((m) => { if (m?.newer && m.newer !== m.dismissed) { modelUpdate = m; render(); } }).catch(() => {});
  if (!todoCache?.at || Date.now() - todoCache.at > FRESH_MS) await refresh();
  else prepararSemana();
}

const FRESH_MS = 10 * 60e3;

// Lecturas marcadas como leidas desde la extension (sin tocar Canvas): { [url]: fecha }.
let readMarks = {};

async function refresh() {
  $('#refresh').disabled = true;
  $('#stamp').textContent = 'Leyendo Canvas…';
  try {
    // Los cursos una sola vez; lo demas a la vez: Actualizar tarda lo que la peticion mas
    // lenta, no la suma. Lo pendiente manda (si falla, se avisa); el resto, si falla, se
    // queda con lo de antes.
    const at = Date.now();
    const cs = await listCourses(origin).catch(() => null);
    const [todo, a, g, m, cg] = await Promise.allSettled([
      listTodo(origin),
      listAnnouncements(origin, { courses: cs || undefined }),
      listFeedback(origin, cs || undefined),
      listConversations(origin),
      cs ? Promise.all(cs.map((c) => courseGrade(origin, c))) : Promise.reject(new Error('sin cursos'))
    ]);
    if (todo.status === 'rejected') throw todo.reason;
    items = todo.value;
    const put = {};
    put.todoCache = { at, items };
    if (a.status === 'fulfilled') { anns = a.value; put.annCache = { at, items: anns }; } else console.warn('[BYU Companion] anuncios:', a.reason?.message);
    if (g.status === 'fulfilled') { grades = g.value; put.gradeCache = { at, items: grades }; } else console.warn('[BYU Companion] calificaciones:', g.reason?.message);
    if (m.status === 'fulfilled') { inbox = m.value; put.inboxCache = { at, items: inbox }; } else console.warn('[BYU Companion] mensajes:', m.reason?.message);
    if (cg.status === 'fulfilled') { courseGrades = cg.value; put.courseGradeCache = { at, items: courseGrades }; } else console.warn('[BYU Companion] nota del curso:', cg.reason?.message);
    await chrome.storage.local.set(put);
    stamp(at);
    note('');
    render();
    prepararSemana();
  } catch (err) {
    if (err.code === 'canvas-login' && globalThis.BYU_MOVIL) {
      // En el teléfono no hay sesión de navegador: Canvas va con la llave (docs/14-movil.md).
      note('Canvas no aceptó la llave del teléfono.');
      BYU_MOVIL.renovarLlave();
    } else if (err.code === 'canvas-login') {
      $('#msg').innerHTML = `La sesión de Canvas caducó. <a href="${origin}" target="_blank" rel="noreferrer">Abre Canvas e inicia sesión</a>, y luego pulsa Actualizar.`;
      $('#msg').hidden = false;
    } else note('No se pudo leer Canvas: ' + humanError(err));
  } finally {
    $('#refresh').disabled = false;
  }
}

// Lo pendiente de la semana se prepara en segundo plano (extracto, material, Destacados,
// preguntas, version corta), de uno en uno y en el orden en que toca: abrir algo es
// instantaneo. Despues, los anuncios recientes sin ver (sus videos transcritos y sus
// Destacados): lo que se va a abrir igual, listo antes. Cuando termina, Hoy se redibuja una
// vez. Mientras, arriba, por donde va.
// Solo la computadora prepara por adelantado (Daniel, 28-11: en el teléfono la IA se paga por
// API; ahí se genera solo lo que abre). Lo que prepara la computadora llega por la nube.
async function prepararSemana() {
  if (!origin || preparing || globalThis.BYU_MOVIL) return;
  preparing = true;
  let changed = false;
  let showTimer = null;
  try {
    // Primero lo que ya preparó el otro aparato (la nube): si no, el teléfono rehacía lo que la
    // computadora ya tenía listo (y pagaba la IA dos veces), y al revés.
    await nubeLista();
    // Las marcas de leido y visto se leen aqui: al abrir, render() corre a la vez y puede no
    // haberlas cargado, y entonces lo ya leido (o los anuncios ya vistos) se preparaba igual.
    const { readMarks: marks = {} } = await chrome.storage.local.get('readMarks');
    const weekEnd = sundayOf(Date.now()) + 8 * DAY;
    const pending = items.filter((it) => !it.submitted && !marks[it.url] && !it.excused && it.due && Date.parse(it.due) < weekEnd && !isOpcional(it.title) && !isTramite(it.title) && ['Tarea', 'Discusión', 'Cuestionario', 'Lectura', 'Devocional', 'Gathering'].includes(it.kind) && parseItemUrl(it.url));
    const ordered = sortWork(pending).sort((a, b) => Date.parse(a.due) - Date.parse(b.due));
    // Solo anuncios de los ultimos 10 dias, sin ver, hasta 4 (los mas nuevos): uno viejo sin
    // abrir no se paga por adelantado; si Daniel lo abre, se genera entonces.
    const unseen = anns.filter((a) => !marks[a.url] && parseItemUrl(a.url) && Date.now() - Date.parse(a.posted || 0) < 10 * DAY).slice(0, 4);
    // "Preparando la semana: 3 de 9" (sin girar nada): abrir algo antes de que llegue su
    // turno lo genera en ese momento, y sin esto no se sabia por que (22-09). Solo aparece
    // si tarda: con todo ya hecho, la pasada dura un instante.
    const total = ordered.length + unseen.length;
    let done = 0;
    let shown = false;
    const label = () => { if (shown) { prepProgress = `Preparando la semana: ${Math.min(done + 1, total)} de ${total}`; paintStamp(); } };
    showTimer = setTimeout(() => { shown = true; label(); }, 1500);
    await prepararCola(origin, ordered, (it, ok) => { if (ok) changed = true; done++; label(); });
    for (const a of unseen) {
      try { if (await prepararAnuncio(a.url)) changed = true; }
      catch (err) { console.warn('[BYU Companion] preparar anuncio', a.title, err?.message); }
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
function soonRender() { clearTimeout(renderTimer); renderTimer = setTimeout(() => { if (Date.now() - busyUntil > 0) render(); else soonRender(); }, 500); }

// El sello solo aparece si lo leido de Canvas es viejo: "datos de hace 3 h". Mientras se
// prepara la semana, en su lugar, por donde va.
let stampAt = 0;
function stamp(at) { stampAt = at; paintStamp(); }
function paintStamp() {
  const h = stampAt ? Math.round((Date.now() - stampAt) / 36e5) : 0;
  $('#stamp').textContent = prepProgress || (stampAt && h >= 3 ? `Datos de hace ${h < 48 ? h + ' h' : Math.round(h / 24) + ' días'}` : '');
}

// ---------- Buscar en lo guardado ----------

const fold = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
async function buscar(q) {
  q = fold(q).trim();
  if (!q) { render(); return; }
  const all = await listExtracts();
  const words = q.split(/\s+/).filter(Boolean);
  // Primero los titulos que empiezan por lo escrito, luego los que contienen todas las palabras.
  const score = (e) => { const t = fold(e.title); if (t.startsWith(q)) return 2; return words.every((w) => t.includes(w)) ? 1 : 0; };
  const hits = all.map((e) => ({ e, s: score(e) })).filter((x) => x.s).sort((a, b) => b.s - a.s || (b.e.at || 0) - (a.e.at || 0)).slice(0, 30);
  $('#out').innerHTML = `<h2>Guardado <span class="n">${hits.length}</span></h2>` + (hits.length ? hits.map(({ e }) => `<div class="item"><a class="title" href="../extract/view.html?id=${encodeURIComponent(e.id)}" target="_blank" rel="noreferrer">${esc(e.title)}</a><div class="sub"><span class="tag">${esc(e.kind)}</span><span>${esc(e.course)}</span></div><div class="side"><span>${e.due ? esc(e.due) : ''}</span></div></div>`).join('') : '<p class="empty">Nada con ese título. <a href="../library/library.html">Buscar por significado en Guardado</a></p>');
}

// ---------- Agrupación ----------

// Las tareas de hoy (las del plan fijado) se preguntan una a una a Canvas (≤4 GET): si
// alguna ya esta entregada, se marca y desaparece de Hoy sin pulsar nada.
async function checkDeliveries() {
  const { hoyPlan } = await chrome.storage.local.get('hoyPlan');
  const keys = new Set((hoyPlan?.rows || []).map((r) => r.key));
  const todays = items.filter((it) => keys.has(it.key) && !it.submitted && it.courseId && /\/assignments\/\d+/.test(it.url || ''));
  let changed = false;
  await Promise.all(todays.slice(0, 6).map(async (it) => {
    const id = /\/assignments\/(\d+)/.exec(it.url)[1];
    try {
      const a = await api(origin, `/courses/${it.courseId}/assignments/${id}?include[]=submission`);
      const sub = a?.submission;
      // El 0 que pone Canvas por falta sale "graded": no es una entrega (se iba de Hoy sin hacerla).
      const done = isDelivered(sub, a.submission_types || []);
      if (done && !it.submitted) { it.submitted = true; it.graded = sub.workflow_state === 'graded'; changed = true; }
    } catch { /* sin red: se vera al Actualizar */ }
  }));
  return changed;
}

// Una huella barata de lo que puede cambiar Hoy desde fuera: marcas de leido, el indice de
// extractos (con su avance) y el dia.
let lastHuella = '';
async function huella() {
  const { readMarks: rm = {}, library: extractIndex = [] } = await chrome.storage.local.get(['readMarks', 'library']);
  return JSON.stringify([Object.keys(rm).length, (extractIndex || []).map((e) => e.id + ':' + e.at).join(','), dayStart(Date.now())]);
}

async function render() {
  lastHuella = await huella();
  readMarks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  // La marca de la extension vale para lecturas y tambien para tramites y opcionales que
  // Canvas no registra como entregados (encuestas externas).
  for (const it of items) if (readMarks[it.url]) it.submitted = true;
  await attachOrder();
  renderCourses();
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('on', b.dataset.tab === tab);
  if (tab === 'hoy') return renderHoy();
  hoySeq++;
  renderTodo();
}

// El orden del modulo de Canvas en cada elemento (una llamada por curso, guardada un
// dia): Hoy y Todo se ordenan igual, como el curso lo pretende.
async function attachOrder() {
  const courses = [...new Set(items.map((it) => it.courseId).filter(Boolean))];
  const orders = {};
  // Las rutas de lo pendiente: si el orden guardado no las conoce, se vuelve a leer (carga.js).
  const pend = (c) => items.filter((it) => it.courseId === c && !it.submitted && !it.excused).map((it) => pathKey(it.url));
  await Promise.all(courses.map(async (c) => { orders[c] = await moduleOrder(origin, c, pend(c)).catch(() => ({})); }));
  for (const it of items) it.orden = orders[it.courseId]?.[pathKey(it.url)] ?? null;
}

// ---------- Hoy: solo lo de hoy, en orden ----------

// Lo pendiente se mide (Canvas), se pesa (modelo, guardado por elemento) y se reparte
// (aritmetica) entre los dias que quedan hasta la entrega que mas aprieta.
async function renderHoy() {
  const now = Date.now();
  const seq = ++hoySeq;
  busyUntil = Infinity;
  try { await renderHoyNow(now, seq); } finally { busyUntil = Date.now() + 600; }
}

async function renderHoyNow(now, seq) {
  const list = items.filter((it) => !courseFilter || it.course === courseFilter);
  // La semana se planifica con lo de la semana (hasta el domingo incluido). Lo de la
  // siguiente no entra nunca: entra cuando llegue su semana. Si esta ya esta hecha, Hoy
  // queda vacio.
  const weekEnd = sundayOf(now) + 8 * DAY;
  const pending = list.filter((it) => !it.submitted && !it.excused && it.due && Date.parse(it.due) < weekEnd);
  const notices = modelNotice() + freshNotices(now);
  if (!pending.length) { $('#out').innerHTML = hoyHeader(now, null) + notices + '<p class="empty">Nada pendiente esta semana.</p>'; wire(); return; }
  $('#out').innerHTML = hoyHeader(now, null) + notices + '<p class="empty">Preparando el día…</p>';
  wire();
  let work;
  try {
    // El plan del día y los pesos pueden venir del otro aparato: primero la nube.
    await nubeLista();
    if (seq !== hoySeq) return;
    work = await pesosDe(await measureAll(origin, pending));
  } catch (err) {
    if (seq !== hoySeq) return;
    $('#out').innerHTML = hoyHeader(now, null) + notices + `<p class="empty">No se pudo medir lo pendiente: ${esc(humanError(err))}</p>`;
    wire();
    return;
  }
  if (seq !== hoySeq) return;
  const settings = await getSettings();
  const avance = await avances(work);
  if (seq !== hoySeq) return;
  // Lo ya hecho dentro de la extension descuenta: una tarea a medio redactar pesa menos.
  const plan = work.map((it) => withGathering({ ...it, avance: avance[it.key] || 0, peso: Math.max(0.5, it.peso * (1 - (avance[it.key] || 0))), saltar: isOpcional(it.title), fijo: it.kind === 'Evento', at: it.kind === 'Evento' ? Date.parse(it.due) : null, done: false }, settings, now));
  const r = repartir(plan, now, CALENDARIO);
  const hoy = await pinToday(r, plan, now);
  if (seq !== hoySeq) return;
  const rows = hoy.map((it) => hoyRow(it, now)).join('');
  // Hecho lo de hoy: lo siguiente del plan, de una en una y con nombre, por si quiere
  // adelantar (Daniel, 22-09: "de una en una, no de dos"). Hecha esa, se ofrece la siguiente.
  const next = hoyDone ? r.hoy.filter((it) => !it.fijo).slice(0, 1) : [];
  const ahead = next.length ? ` <button class="link" id="adelantar">Adelantar: ${esc(next[0].title)}${next[0].sesiones ? ` (sesión ${next[0].sesion} de ${next[0].sesiones})` : ''}</button>` : '';
  const empty = r.descanso ? 'Hoy es descanso. Lo de la semana empieza el lunes.' : hoyDone ? 'Hoy está hecho.' + ahead : 'Nada pendiente hasta la próxima entrega.';
  $('#out').innerHTML = hoyHeader(now, r) + askGatheringDay(plan, settings) + notices + (rows || `<p class="empty">${empty}</p>`) + proximosDias(plan, hoy, now);
  for (const b of $('#out').querySelectorAll('[data-gday]')) b.addEventListener('click', async () => {
    const gd = { ...(settings.gatheringDay || {}), [b.dataset.course]: Number(b.dataset.gday) };
    await saveSettings({ gatheringDay: gd });
    render();
  });
  $('#adelantar')?.addEventListener('click', async () => {
    const { hoyPlan } = await chrome.storage.local.get('hoyPlan');
    await chrome.storage.local.set({ hoyPlan: { ...hoyPlan, rows: [...(hoyPlan?.rows || []), ...next] } });
    render();
  });
  wire();
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// Los próximos días, plegados (28-09): el reparto ya se calculaba para toda la semana, pero
// solo se veía hoy, y Daniel quería revisarlo al empezar la semana. Solo para mirar: cada día
// se vuelve a calcular con lo que quede, así que puede cambiar si hoy se hace más o menos.
// Se reparte desde mañana dando por hecho lo fijado para hoy (su parte, si va partido): el
// plan recalculado sin eso ponía una tarea en su sesión 1 hoy y entera otra vez el martes.
function proximosDias(plan, hoy, now) {
  const hecho = new Map();
  for (const h of hoy) if (!h.fijo) hecho.set(h.key, (hecho.get(h.key) || 0) + (h.frac ?? 1));
  const resto = plan.map((it) => {
    const f = hecho.get(it.key);
    if (!f) return it;
    // Lo que hoy lleva una sesión sigue con su número: el resto es la sesión 2, no "corta".
    return f >= 0.99 ? { ...it, done: true } : { ...it, peso: it.peso * (1 - f), previas: 1 };
  });
  const t = new Date(now);
  const manana = new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, 8).getTime();
  const days = (repartir(resto, manana, CALENDARIO).plan || []).filter((d) => d.hoy.length);
  if (!days.length) return '';
  const sesion = (it) => { const p = it.previas || 0; return it.sesiones || p ? `sesión ${p + (it.sesion || 1)} de ${p + (it.sesiones || 1)}` : ''; };
  const row = (it) => `<li>${esc(it.title)} <small>${esc(it.fijo ? 'reunión' : sesion(it) || SIZE(it.peso))}</small></li>`;
  return `<details class="semana"><summary>Ver los próximos días</summary>${days.map((d) => `<div class="dia"><b>${esc(cap(new Date(d.at).toLocaleDateString('es', { weekday: 'long', day: 'numeric' })))}</b><ul>${d.hoy.map(row).join('')}</ul></div>`).join('')}</details>`;
}

// El plan del dia se fija la primera vez que se calcula ese dia. Despues, lo hecho
// desaparece y no entra nada nuevo (si no, terminar lo de hoy traeria mas trabajo a hoy);
// solo se anade lo que haya que tener hoy (su fecha, o la vispera del Gathering). Manana se
// calcula de nuevo con lo que quede: ahi se acumula lo que no se hizo. Si cambia la forma
// de repartir (HOY_V), el dia se vuelve a calcular solo, sin boton.
// Lo guardado es lo fijado (hecho o no), no lo que queda: antes se guardaba la lista ya
// filtrada y, al terminar, el siguiente redibujo no sabia que el dia habia tenido cosas
// ("Hoy esta hecho" pasaba a "Nada pendiente" y se perdia Adelantar; 22-09).
const HOY_V = 6; // 6: el Gathering no gasta el día (26-10) · 5: sábado libre (26-10) · 2: el plan mas parejo entre ritmos (22-09) · 3: la vispera del Gathering y el devocional antes (22-09) · 4: ritmo por tramos y orden del curso (28-09)
let hoyDone = false;
async function pinToday(r, plan, now) {
  const today = dayStart(now);
  const { hoyPlan } = await chrome.storage.local.get('hoyPlan');
  const pending = new Map(plan.map((it) => [it.key, it]));
  const hastaHoy = (it) => (it.hasta ?? dayStart(Date.parse(it.due))) <= today;
  let rows;
  let pinned;
  if (hoyPlan?.day === today && hoyPlan.v === HOY_V) {
    // Lo fijado que siga pendiente, con el avance al dia; mas lo que haya que tener hoy y no estuviera.
    const have = new Set(hoyPlan.rows.map((x) => x.key));
    const added = r.hoy.filter((it) => !have.has(it.key) && hastaHoy(it));
    pinned = [...hoyPlan.rows, ...added];
    rows = pinned.filter((row) => pending.has(row.key)).map((row) => ({ ...row, ...pick(pending.get(row.key)) }));
    hoyDone = !rows.length && pinned.length > 0;
  } else {
    rows = r.hoy;
    pinned = rows;
    hoyDone = false;
  }
  await chrome.storage.local.set({ hoyPlan: { day: today, v: HOY_V, rows: pinned } });
  return rows;
}

// Lo que cambia de un elemento a lo largo del dia sin cambiar el plan.
const pick = (it) => ({ avance: it.avance, peso: it.peso, motivo: it.motivo });

// Avance de cada tarea pendiente segun lo guardado en la Memoria (esqueleto, partes
// redactadas, entregable). { [key]: 0..1 }
async function avances(work) {
  const out = {};
  const tasks = work.filter((it) => (it.kind === 'Tarea' || it.kind === 'Discusión') && !isTramite(it.title));
  if (!tasks.length) return out;
  const index = await listExtracts();
  await Promise.all(tasks.map(async (it) => {
    const e = index.find((x) => sameUrl(x.url) === sameUrl(it.url));
    if (!e) return;
    const data = await getExtract(e.id).catch(() => null);
    const a = avanceDe(data);
    if (a > 0) out[it.key] = a;
  }));
  return out;
}

// El domingo no se estudia; el sabado remata, no carga.
// Sábado y domingo, descanso (26-10, Daniel: "dejar el sábado libre"; antes el sábado era
// ligero y remataba lo corto de lo que vence ese día). Lo que vence el sábado se termina el
// viernes; el sábado solo cuenta si se llega a él con algo que vence ese día.
const CALENDARIO = { descanso: [0, 6], ligero: [] };
const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// El Gathering en Canvas es un reporte de asistencia con fecha de sabado; el trabajo es la
// reunion de una hora, un dia fijo de la semana (por curso; miercoles si aun no se sabe).
// Pasada la reunion, queda solo el reporte: un minuto.
function withGathering(it, settings, now) {
  if (it.kind !== 'Gathering') return it;
  const wd = settings.gatheringDay?.[it.courseId] ?? 3;
  const at = meetingDay(it.due, wd).getTime() + 18 * 36e5;
  if (dayStart(at) < dayStart(now)) return { ...it, peso: 1, motivo: 'Reporte de asistencia, un minuto', fijo: false, at: null };
  return { ...it, fijo: true, at, motivo: it.motivo || 'Reunión semanal, una hora' };
}

// Un curso con Gathering y sin dia conocido: se pregunta una vez, en una linea.
function askGatheringDay(plan, settings) {
  const seen = new Set();
  const out = [];
  for (const it of plan) {
    if (it.kind !== 'Gathering' || !it.courseId || seen.has(it.courseId) || settings.gatheringDay?.[it.courseId] != null) continue;
    seen.add(it.courseId);
    out.push(`<p class="ask">¿Qué día es el Gathering de ${esc(it.course)}? ${[1, 2, 3, 4, 5].map((d) => `<button data-gday="${d}" data-course="${esc(it.courseId)}">${WEEKDAYS[d]}</button>`).join('')}</p>`);
  }
  return out.join('');
}

function hoyHeader(now, r) {
  const day = cap(new Date(now).toLocaleDateString('es', { weekday: 'long', day: 'numeric', month: 'long' }));
  const next = r?.entrega ? ` · próxima entrega ${new Date(r.entrega).toLocaleDateString('es', { weekday: 'long', day: 'numeric' })} (${r.dias === 1 ? 'hoy' : r.dias + ' días'})` : '';
  // La ruedita recalcula el plan del dia desde cero (lo normal es no tocarla).
  return `<p class="today"><span><b>${esc(day)}</b>${esc(next)}</span></p>`;
}

const SIZE = (peso) => (peso <= 2 ? 'corta' : peso <= 5 ? 'media' : 'larga');

// La fila de Hoy dice lo justo: titulo; una linea con tipo, curso y tamano; a la derecha
// cuando vence; el avance, una barra fina bajo el titulo. El motivo del peso es interno.
function hoyRow(it, now) {
  const due = Date.parse(it.due);
  const canOpen = !!(it.ref || parseItemUrl(it.url));
  const size = it.sesiones ? `sesión ${it.sesion} de ${it.sesiones}` : SIZE(it.peso);
  const when = it.fijo && it.at ? 'reunión ' + new Date(it.at).toLocaleDateString('es', { weekday: 'short', day: 'numeric' }) : due < now ? 'vencida' : 'vence ' + new Date(due).toLocaleDateString('es', { weekday: 'short', day: 'numeric' });
  const kindLabel = isTramite(it.title) && it.kind !== 'Gathering' ? 'trámite' : it.kind.toLowerCase();
  return `<div class="item hoy${it.avance ? ' started' : ''}">
    ${canOpen ? `<a class="title" href="#" data-open="${esc(it.url)}">${esc(it.title)}</a>` : `<a class="title" href="${esc(it.url)}" target="_blank" rel="noreferrer">${esc(it.title)}</a>`}
    <div class="sub"><span>${esc(kindLabel)}</span><span>${esc(shortCourse(it.course))}</span><span>${esc(size)}</span>${it.avance ? `<span class="avance" title="${Math.round(it.avance * 100)} % hecho"><i style="width:${Math.round(it.avance * 100)}%"></i></span>` : ''}</div>
    <div class="side">
      <span class="due ${due < now ? 'late' : ''}">${esc(when)}</span>
      <a class="canvas" href="${esc(it.url)}" target="_blank" rel="noreferrer" title="Abrir en Canvas">Canvas ${icon('external')}</a>
    </div>
  </div>`;
}

// "PC101.065 - Life Skills" → "PC101 · Life Skills"
function shortCourse(name) {
  const m = /^([A-Z]{2,4}\s?\d{3})[.\d]*\s*[-–:]\s*(.+)$/.exec(String(name || ''));
  return m ? `${m[1].replace(/\s+/, '')} · ${m[2]}` : String(name || '');
}

// Un modelo de la nube más nuevo de la misma familia (lo mira el worker una vez al día): se
// avisa arriba de Hoy hasta que Daniel lo usa o dice "Ahora no". Usarlo lo prueba antes.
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

// Avisos sin ver (anuncios, mensajes, notas): siempre arriba de Hoy, sin cabecera.
function freshNotices(now) {
  return noticeList().filter((a) => !readMarks[a.key]).map((a) => a.grade ? gradeRow(a, now) : a.msg ? msgRow(a, now) : annRow(a, now)).join('');
}

function wire() {
  $('#model-use')?.addEventListener('click', useNewerModel);
  $('#model-later')?.addEventListener('click', async () => { await ask('model-dismiss').catch(() => {}); modelUpdate = null; render(); });
  $('#toggle-done')?.addEventListener('click', () => { showDone = !showDone; render(); });
  $('#toggle-later')?.addEventListener('click', () => { showLater = !showLater; render(); });
  $('#toggle-anns')?.addEventListener('click', () => { showOldAnns = !showOldAnns; render(); });
  for (const a of $('#out').querySelectorAll('[data-open]')) a.addEventListener('click', (e) => { e.preventDefault(); open(a); });
  for (const a of $('#out').querySelectorAll('[data-msg]')) a.addEventListener('click', (e) => { e.preventDefault(); window.open(`../extract/view.html?msg=${encodeURIComponent(a.dataset.msg)}`, '_blank'); });
}

// ---------- Todo: la lista completa por semanas ----------

function renderTodo() {
  const now = Date.now();
  // Semanas del curso, no "los proximos siete dias": de domingo a sabado, para que la
  // semana termine con la entrega del sabado a las 23:59.
  const weekStart = sundayOf(now);
  const weekEnd = weekStart + 7 * DAY;
  const list = items.filter((it) => !courseFilter || it.course === courseFilter);
  const pending = list.filter((it) => !it.submitted && !it.excused);
  const done = list.filter((it) => it.submitted || it.excused);
  const at = (it) => Date.parse(it.due);
  const late = pending.filter((it) => it.due && at(it) < now);
  const week = pending.filter((it) => it.due && at(it) >= now && at(it) < weekEnd);
  // Solo esta semana a la vista; lo demas, plegado en Despues.
  const later = pending.filter((it) => it.due && at(it) >= weekEnd);
  const undated = pending.filter((it) => !it.due);

  const out = [];
  out.push(announcements(now));
  if (late.length) out.push(section('Atrasadas', late, 'late'));
  out.push(section(`Esta semana <small>${range(weekStart, weekEnd)}</small>`, week));
  if (later.length) {
    // Lo de mas adelante, plegado: lo que importa es esta semana y la que viene.
    out.push(`<h2>Después <span class="n">${later.length}</span><button id="toggle-later">${showLater ? 'Ocultar' : 'Ver'}</button></h2>`);
    if (showLater) out.push(sortWork(later).map((it) => row(it, now)).join(''));
  }
  if (undated.length) out.push(section('Sin fecha', undated));
  if (done.length) {
    out.push(`<h2>Entregadas <span class="n">${done.length}</span><button id="toggle-done">${showDone ? 'Ocultar' : 'Ver'}</button></h2>`);
    // Las entregadas, de la mas reciente a la mas antigua: lo que se busca es lo ultimo.
    if (showDone) out.push([...done].sort((a, b) => (b.due ? Date.parse(b.due) : 0) - (a.due ? Date.parse(a.due) : 0)).map((it) => row(it, now)).join(''));
  }
  $('#out').innerHTML = out.join('');
  wire();
}

// Los anuncios de la instructora: los que no has visto, arriba; los ya vistos, plegados.
// Se abren en la extension (texto en espanol y resumen de sus videos), no en Canvas.
// Las calificaciones con comentario del grader van en la misma lista, como un anuncio mas.
function noticeList() {
  return [
    ...grades.filter((g) => !courseFilter || g.course === courseFilter).map((g) => ({ ...g, grade: true, key: 'grade:' + g.id, posted: g.gradedAt })),
    ...inbox.filter((m) => !courseFilter || m.course === courseFilter).map((m) => ({ ...m, msg: true, key: 'msg:' + m.id, posted: m.at })),
    ...anns.filter((a) => !courseFilter || a.course === courseFilter).map((a) => ({ ...a, key: a.url }))
  ].sort((a, b) => Date.parse(b.posted || 0) - Date.parse(a.posted || 0));
}

function announcements(now) {
  const list = noticeList();
  if (!list.length) return '';
  // Como los anuncios: solo cuenta la marca de la extension, no el estado de Canvas.
  // Los vistos caducan a las dos semanas: lo que abriste esta en Guardado, y la lista no
  // crece sin fin con dos o tres cursos. Los no vistos se quedan hasta que los veas.
  const isSeen = (a) => !!readMarks[a.key];
  const fresh = list.filter((a) => !isSeen(a));
  const seen = list.filter((a) => isSeen(a) && now - Date.parse(a.posted || 0) < SEEN_DAYS * DAY);
  const head = `<h2>Anuncios <span class="n">${fresh.length ? fresh.length + ' nuevo' + (fresh.length > 1 ? 's' : '') : ''}</span>${seen.length ? `<button id="toggle-anns">${showOldAnns ? 'Ocultar vistos' : `Ver vistos (${seen.length})`}</button>` : ''}</h2>`;
  const rows = [...fresh, ...(showOldAnns ? seen : [])].map((a) => a.grade ? gradeRow(a, now) : a.msg ? msgRow(a, now) : annRow(a, now)).join('');
  // Sin anuncios nuevos, solo la cabecera con el boton de ver los vistos: nada que estorbe.
  return head + rows;
}

// Una calificacion con comentario, en la lista de anuncios: nota, de quien, y abre la tarea.
function gradeRow(g, now) {
  const at = g.gradedAt ? Date.parse(g.gradedAt) : null;
  const vis = !!readMarks[g.key];
  return `<div class="item${vis ? ' done' : ''}">
    <a class="title" href="#" data-open="${esc(g.url)}">${esc(g.title)}</a>
    <div class="sub"><span class="tag Nota">Calificación ${g.score ?? '?'}${g.points != null ? ' / ' + g.points : ''}</span><span>${esc(g.course)}</span>${g.by ? `<span>comentario de ${esc(g.by)}</span>` : ''}</div>
    <div class="side">
      <span class="due ${vis ? 'ok' : 'soon'}">${vis ? 'vista' : 'nueva'}</span>
      <span>${at == null ? '' : new Date(at).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      <a href="${esc(g.url)}" target="_blank" rel="noreferrer">Abrir en Canvas ${icon('external')}</a>
    </div>
  </div>`;
}

// Un mensaje de la bandeja: asunto, de quien, y abre la vista del mensaje en la extension.
function msgRow(m, now) {
  const at = m.at ? Date.parse(m.at) : null;
  const vis = !!readMarks[m.key];
  return `<div class="item${vis ? ' done' : ''}">
    <a class="title" href="#" data-msg="${esc(m.id)}">${esc(m.subject)}</a>
    <div class="sub"><span class="tag Mensaje">Mensaje</span><span>${esc(m.from || '')}</span><span>${esc(m.course)}</span></div>
    <div class="side">
      <span class="due ${vis ? 'ok' : 'soon'}">${vis ? 'leído' : 'nuevo'}</span>
      <span>${at == null ? '' : new Date(at).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      <a href="${esc(m.url)}" target="_blank" rel="noreferrer">Abrir en Canvas ${icon('external')}</a>
    </div>
  </div>`;
}

function annRow(a, now) {
  const posted = a.posted ? Date.parse(a.posted) : null;
  const seen = !!readMarks[a.url];
  const extra = [a.videos ? `${a.videos} video${a.videos > 1 ? 's' : ''}` : '', a.chars ? '' : 'solo video'].filter(Boolean);
  return `<div class="item${seen ? ' done' : ''}">
    <a class="title" href="#" data-open="${esc(a.url)}">${esc(a.title)}</a>
    <div class="sub"><span class="tag Anuncio">Anuncio</span><span>${esc(a.course)}</span>${extra.map((t) => `<span>${esc(t)}</span>`).join('')}</div>
    <div class="side">
      <span class="due ${seen ? 'ok' : posted != null && now - posted < 2 * DAY ? 'soon' : ''}">${seen ? 'visto' : 'nuevo'}</span>
      <span>${posted == null ? '' : new Date(posted).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' })}</span>
      <a href="${esc(a.url)}" target="_blank" rel="noreferrer">Abrir en Canvas ${icon('external')}</a>
    </div>
  </div>`;
}

function section(title, list, cls = '') {
  const body = list.length ? sortWork(list).map((it) => row(it, Date.now())).join('') : '<p class="empty">Nada pendiente.</p>';
  return `<h2 class="${cls}">${title} <span class="n">${list.length || ''}</span></h2>${body}`;
}

// Lo hecho no "vencio": se dice que esta entregada, calificada o revisada. El rojo se queda
// solo para lo que no se entrego y ya paso la fecha.
function doneLabel(it) {
  if (it.excused) return 'exenta';
  if (it.graded) return 'calificada';
  if (it.kind === 'Lectura' || it.kind === 'Devocional') return 'revisada';
  if (it.kind === 'Evento') return 'pasó';
  return 'entregada';
}

function row(it, now) {
  const due = it.due ? Date.parse(it.due) : null;
  const done = it.submitted || it.excused;
  const dueCls = done ? 'ok' : due == null ? '' : due < now ? 'late' : due < now + 2 * DAY ? 'soon' : '';
  const status = !done && it.missing ? tag('falta', 'late') : '';
  const extra = isTramite(it.title) && it.kind !== 'Gathering' ? tag('trámite', 'tramite') : isOpcional(it.title) ? tag('opcional', 'opcional') : '';
  const canOpen = !!(it.ref || parseItemUrl(it.url));
  return `<div class="item${done ? ' done' : ''}">
    ${canOpen ? `<a class="title" href="#" data-open="${esc(it.url)}">${esc(it.title)}</a>` : `<a class="title" href="${esc(it.url)}" target="_blank" rel="noreferrer">${esc(it.title)}</a>`}
    <div class="sub"><span class="tag ${esc(it.kind)}">${esc(it.kind)}</span>${extra}<span>${esc(it.course)}</span>${it.points != null ? `<span>${it.points} pts</span>` : ''}${status}</div>
    <div class="side">
      <span class="due ${dueCls}">${done ? doneLabel(it) : due == null ? 'sin fecha' : relative(due, now)}</span>
      <span>${due == null ? '' : new Date(due).toLocaleString('es', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
      <a href="${esc(it.url)}" target="_blank" rel="noreferrer">Abrir en Canvas ${icon('external')}</a>
    </div>
  </div>`;
}

const tag = (t, cls = '') => `<span class="tag ${cls}">${t}</span>`;

// Domingo a las 00:00, hora local, de la semana en la que cae `ms`. La semana del curso
// va de domingo a sabado: termina con la entrega del sabado a las 23:59.
function sundayOf(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  return d.getTime();
}

// "8 – 14 sep" (el fin es exclusivo: se muestra el ultimo dia incluido).
function range(start, end) {
  const f = (ms, withMonth) => new Date(ms).toLocaleDateString('es', withMonth ? { day: 'numeric', month: 'short' } : { day: 'numeric' });
  const last = end - DAY;
  const sameMonth = new Date(start).getMonth() === new Date(last).getMonth();
  return `${f(start, !sameMonth)} – ${f(last, true)}`;
}

function relative(due, now) {
  const d = Math.round((due - now) / DAY);
  const h = Math.round((due - now) / 36e5);
  if (due < now) return d === 0 ? 'venció hoy' : d === -1 ? 'venció ayer' : `venció hace ${-d} días`;
  if (h < 24) return h <= 1 ? 'vence en menos de una hora' : `vence en ${h} horas`;
  if (d === 1) return 'vence mañana';
  return `vence en ${d} días`;
}

// La nota de cada curso: lo que llevas y lo que hace falta para el 74 % con lo que queda.
function renderGrades() {
  const box = $('#grades');
  if (!box) return;
  const list = courseGrades.filter((g) => !courseFilter || g.course === courseFilter);
  if (!list.length) { box.hidden = true; return; }
  box.hidden = false;
  // Compacto: por curso, la nota de lo calificado, una barra del avance del curso con la
  // marca del 74 %, y debajo los puntos y lo que falta para pasar. Todo a la vista: nada
  // en tooltips (tardan un segundo y no se ven).
  const pts = (n) => String(Math.round((+n || 0) * 10) / 10);
  box.innerHTML = list.map((g) => {
    const now = g.score != null ? Math.round(g.score) : null;                 // nota de lo calificado
    const total = g.totalPossible ? Math.round(100 * g.earned / g.totalPossible) : null; // ganado sobre el curso entero
    // Dos preguntas, dos datos: el numero grande es la nota de lo calificado; la linea de
    // abajo, cuanto del curso lleva ganado y que falta para aprobar (los puntos calificados
    // sobran: son el mismo dato que la nota).
    let verdict = '';
    if (g.needForPass == null) verdict = '';
    else if (g.needForPass === 0) verdict = '<span class="ok">Curso aprobado</span>';
    else if (g.canPass === false) verdict = '<span class="bad">Curso reprobado</span>';
    else verdict = `faltan ${pts(g.needForPass)} pts para aprobar`;
    const line = [total == null ? '' : `Llevas ${total} % del curso`, verdict].filter(Boolean).join(' · ');
    return `<div class="grade"><div class="gh"><b>${esc(shortCourse(g.course))}</b><span class="now ${now != null && now < 74 ? 'low' : ''}">${now == null ? '—' : now + ' %'}</span>${g.grade ? `<span class="letter">${esc(g.grade)}</span>` : ''}</div>
      <div class="track"><i class="mark" style="left:74%"></i><div class="fill ${total != null && total < 74 ? 'low' : ''}" style="width:${total || 0}%"></div></div>
      ${line ? `<div class="ms">${line}</div>` : ''}
    </div>`;
  }).join('');
}

function renderCourses() {
  renderGrades();
  const ids = new Map();
  for (const it of items) if (it.course && it.courseId) ids.set(it.course, it.courseId);
  const names = [...ids.keys()].sort();
  // Modulos del curso y correo institucional, en el menu. Con un solo curso no hace falta
  // nombrarlo; con varios, un enlace por curso (o solo el filtrado).
  const modules = (name) => `<a href="${origin}/courses/${ids.get(name)}/modules" target="_blank" rel="noreferrer">${names.length < 2 ? 'Módulos del curso' : 'Módulos · ' + esc(shortCourse(name))} ${icon('external')}</a>`;
  const mail = `<a href="https://outlook.office365.com/mail/" target="_blank" rel="noreferrer">Correo institucional ${icon('external')}</a>`;
  $('#menu-links').innerHTML = (courseFilter ? [courseFilter] : names).map(modules).join('') + mail;
  // El filtro por curso solo tiene sentido con dos o mas.
  if (names.length < 2) { $('#courses').innerHTML = ''; return; }
  $('#courses').innerHTML = [['', 'Todos'], ...names.map((n) => [n, n])]
    .map(([v, l]) => `<button data-course="${esc(v)}" class="${v === courseFilter ? 'on' : ''}">${esc(l)}</button>`).join('');
  for (const b of $('#courses').querySelectorAll('button')) b.addEventListener('click', () => { courseFilter = b.dataset.course; render(); });
}

// ---------- Abrir el extracto ----------

async function open(a) {
  const url = a.dataset.open;
  const ref = parseItemUrl(url);
  if (!ref) { window.open(url, '_blank'); return; }
  a.classList.add('busy');
  const label = a.textContent;
  a.textContent = 'Preparando…';
  try {
    await nubeLista();
    // Si ya está en la biblioteca y es de hoy, se reutiliza; si no, se saca de nuevo. Un
    // anuncio no cambia: el guardado vale siempre (con sus videos y Destacados preparados).
    const known = (await listExtracts()).find((e) => e.url === url || e.url === ref.url);
    let id = known && (Date.now() - known.at < DAY || known.kind === 'Anuncio') ? known.id : null;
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
    window.open(`../extract/view.html?id=${encodeURIComponent(id)}`, '_blank');
    a.classList.remove('busy');
    a.textContent = label;
  } catch (err) {
    a.classList.remove('busy');
    a.textContent = label;
    note('No se pudo preparar la tarea: ' + humanError(err));
  }
}

// ---------- Menudencias ----------

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function note(text) {
  const el = $('#msg');
  el.textContent = text || '';
  el.hidden = !text;
}
