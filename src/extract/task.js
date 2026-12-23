import { mountReadMark, paintReadMark } from './reading.js';
import { api, linksOf } from '../core/canvas.js';
import { plazo, proximoCambio } from '../core/orden.js';
import { isDelivered } from '../core/canvas-api.js';
import { briefingInput, knownLinks as knownLinksOf, lessonsFromBriefing, normUrl } from '../core/preparar.js';
import { humanError } from '../core/errores.js';
import { updateExtract, weekOf } from '../core/library.js';
import { stream } from '../core/messaging.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { vigentePara } from '../core/avance.js';
import { deliveryFresh } from './campos.js';
import { paraClaudeCode } from './encargo.js';
import { agendaMaterial, guideMaterial } from './gathering.js';
import { renderMaterials } from './materials.js';
import { enPasos, irPaso, montarPasos, quitarPasos } from './pasos.js';
import { $, OUTLINE_KINDS, S, TASK_KINDS, escapeHtml, inline, materialsChangedNotice, noteIfStale } from './shared.js';
import { icon } from '../ui/icons.js';

// ---------- Briefing en español ----------



export const LABELS = ['Piden', 'Preparar', 'Entregar', 'Ojo'];
export const LABEL_ES = { Piden: 'Qué piden', Preparar: 'Antes de empezar', Entregar: 'Qué se entrega', Ojo: 'Ojo con' };

// Devuelve una promesa que se resuelve cuando el briefing esta pintado Y las lecciones que
// manda estudiar estan adjuntas: las preguntas de Responder esperan a eso (P5).

export async function renderBrief(force = false) {
  const box = $('#brief');
  if (!TASK_KINDS.has(S.data.kind)) { box.hidden = true; return; }
  box.hidden = false;
  S.onMaterialsChanged = () => materialsChangedNotice(() => renderBrief(true));
  const head = `<h2>Destacados <button class="act" id="brief-redo">Rehacer</button></h2>${dueLine()}`;
  if (S.data.briefing && S.data.briefingKind !== 'task') force = true; // hecho con otro molde
  if (S.data.briefing && !force) {
    box.innerHTML = head + briefHtml(S.data.briefing, await readMarks());
    $('#brief-redo').addEventListener('click', () => renderBrief(true));
    noteIfStale();
    await attachFromBriefing().catch(() => {});
    return;
  }
  box.innerHTML = head + '<p class="wait">Preparando los Destacados…</p>';
  $('#brief-redo').addEventListener('click', () => renderBrief(true));
  const settings = await getSettings();
  const provider = heavyProvider(settings);
  let text = '';
  await new Promise((resolve) => {
    stream(
      { kind: 'briefing', input: briefingInput(S.data), provider },
      {
        onChunk: (t) => { text += t; },
        onDone: async (r) => {
          text = (r?.text ?? text ?? '').trim() || text.trim();
          if (!text) { box.querySelector('.wait').textContent = 'No se pudieron preparar los Destacados.'; resolve(); return; }
          S.data.briefing = text; S.data.briefingKind = 'task';
          await updateExtract(S.data.id, { briefing: text, briefingKind: 'task' });
          box.innerHTML = head + briefHtml(S.data.briefing, await readMarks());
          $('#brief-redo').addEventListener('click', () => renderBrief(true));
          await attachFromBriefing().catch(() => {});
          resolve();
        },
        onError: (e) => { box.querySelector('.wait').textContent = 'No se pudieron preparar los Destacados: ' + humanError(e); resolve(); }
      }
    );
  });
}


// Lo que Canvas dice de una entrega, en limpio (06-10, W05 entregada tarde: la linea decia
// "entregada · 0 de 70 pts", con el 0 que Canvas puso por falta y sin decir que fue tarde).
// La nota solo cuenta si es de esta entrega: tras entregar algo que estaba en "falta", Canvas
// conserva el 0 automatico hasta que la profesora califica (grade_matches_current_submission).
export function estadoEntrega(sub, due, types = []) {
  const tarde = !!sub.late || (!!sub.submitted_at && !!due && Date.parse(sub.submitted_at) > Date.parse(due));
  const vigente = sub.workflow_state === 'graded' && sub.grade_matches_current_submission !== false && sub.score != null;
  const label = sub.excused ? 'exenta' : vigente ? (tarde ? 'calificada (entregada tarde)' : 'calificada') : tarde ? 'entregada tarde' : 'entregada';
  return { done: isDelivered(sub, types), label, score: vigente ? sub.score : null, pendiente: !sub.excused && !vigente };
}

export async function loadTodoStatus() {
  if (S.data.kind === 'Anuncio') return; // no se entrega nada
  const { todoCache } = await chrome.storage.local.get('todoCache');
  const it = (todoCache?.items || []).find((x) => normUrl(x.url) === normUrl(S.data.url));
  // El planificador puede traer una prórroga posterior al extracto guardado.
  if (it?.due) S.data.due = it.due;
  S.todoStatus = it ? { done: !!(it.submitted || it.excused), label: it.excused ? 'exenta' : it.graded ? 'calificada' : 'entregada' } : null;
  // Lo fiable es Canvas: la entrega de esta tarea, ahora mismo.
  if (!S.data.courseId || !S.data.canvasId) return;
  try {
    const origin = new URL(S.data.url).origin;
    let a = null;
    if (S.data.canvasKind === 'assignments') a = await api(origin, `/courses/${S.data.courseId}/assignments/${S.data.canvasId}?include[]=submission`);
    else if (S.data.canvasKind === 'quizzes') { const q = await api(origin, `/courses/${S.data.courseId}/quizzes/${S.data.canvasId}`); if (q.assignment_id) a = await api(origin, `/courses/${S.data.courseId}/assignments/${q.assignment_id}?include[]=submission`); }
    else if (S.data.canvasKind === 'discussion_topics') { const d = await api(origin, `/courses/${S.data.courseId}/discussion_topics/${S.data.canvasId}`); if (d.assignment_id) a = await api(origin, `/courses/${S.data.courseId}/assignments/${d.assignment_id}?include[]=submission`); }
    if (a?.due_at) S.data.due = a.due_at;
    const sub = a?.submission;
    if (!sub) return;
    const types = a.submission_types || [];
    const done = isDelivered(sub, types);
    // Canvas, ahora mismo, manda sobre lo que tenia Que toca, tambien para quitar un
    // "entregada". Salvo en lo que no se entrega en linea: de eso solo se sabe si Daniel lo
    // marco como hecho en el planificador.
    const offline = types.length > 0 && types.every((t) => ['none', 'on_paper', 'not_graded'].includes(t));
    if (done || !S.todoStatus?.done || !offline) S.todoStatus = estadoEntrega(sub, S.data.due, types);
    // Hasta cuando la acepta Canvas (null: sin fecha de cierre).
    S.todoStatus.lockAt = a.lock_at || null;
    return true;
  } catch (err) { console.warn('[BYU Companion] estado de entrega:', err?.message); }
}

// La linea de entrega, repintada sola cuando llega el estado de Canvas (sin rehacer el
// briefing, que puede estar en marcha).
let timerEntrega;
export function paintDue() {
  clearTimeout(timerEntrega);
  // En una lectura o un devocional, no (02-12, Daniel): la fecha ya se ve en Tareas al abrirla.
  if (['Lectura', 'Devocional'].includes(S.data?.kind)) return;
  const now = Date.now();
  const raw = Date.parse(S.data.due);
  if (!document.hidden && !S.todoStatus?.done && Number.isFinite(raw) && S.data.kind !== 'Gathering') {
    const cierre = Date.parse(S.todoStatus?.lockAt);
    const proximo = Math.min(proximoCambio(raw, now), cierre > now ? cierre : Infinity);
    timerEntrega = setTimeout(paintDue, proximo - now + 20);
  }
  const line = dueLine();
  const cur = document.querySelector('#brief .due');
  if (cur) { cur.outerHTML = line; return; }
  const h2 = document.querySelector('#brief h2');
  if (h2 && line) h2.insertAdjacentHTML('afterend', line);
}

export function dueLine() {
  const due = ((S.data.meta || []).find(([k]) => k === 'Entrega') || [])[1];
  if (!due && !S.data.due) return '';
  // La fecha viene formateada en español; la clase de urgencia sale del dato crudo si existe.
  // Lo ya entregado no "vencio": se dice entregada o calificada, en verde.
  // La hora de entrega y el cierre de Canvas pueden ser diferentes.
  const raw = S.data.due ? Date.parse(S.data.due) : NaN;
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  if (S.todoStatus?.done) return `<p class="due ok">${cap(S.todoStatus.label)}${S.todoStatus.score != null && S.data.points ? ` · ${S.todoStatus.score} de ${S.data.points} pts` : S.todoStatus.pendiente ? ' · falta que la califiquen' : ''}</p>`;
  if (isNaN(raw)) return `<p class="due">Entrega: ${escapeHtml(due)}</p>`;
  const now = Date.now();
  const p = plazo(raw, now);
  const cls = p.late ? 'late' : raw < now + 2 * 864e5 ? 'soon' : '';
  const dia = new Date(raw).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });
  const aviso = p.aviso || (p.diasRestantes === 1 ? 'mañana' : p.diasRestantes > 1 ? `en ${p.diasRestantes} días` : '');
  const texto = p.late ? cap(aviso) + ' · ' + p.hora + lateNote(raw)
    : `Vence ${dia}, ${p.hora}` + (aviso ? ' · ' + aviso : '');
  return `<p class="due ${cls}">${escapeHtml(texto)}</p>`;
}

// Vencida sin entregar: lo que importa es hasta cuando la acepta Canvas (su fecha de cierre).
// Solo con el dato de Canvas en la mano (`lockAt` llega con el estado de entrega).
function lateNote(raw) {
  if (raw > Date.now() || S.todoStatus?.lockAt === undefined) return '';
  if (closedNow()) return ' · Canvas ya no la acepta';
  if (!S.todoStatus.lockAt) return ' · Canvas aún la acepta';
  return ' · Canvas la acepta hasta el ' + new Date(S.todoStatus.lockAt).toLocaleDateString('es', { weekday: 'short', day: 'numeric', month: 'short' });
}

/** Vencida, sin entregar y con la fecha de cierre pasada: ya no se puede entregar. */
export const closedNow = () => !S.todoStatus?.done && !!S.todoStatus?.lockAt && Date.parse(S.todoStatus.lockAt) <= Date.now();

// Lo que el briefing manda estudiar en "Preparar" se adjunta al material (core/preparar.js)
// y, si entro algo nuevo, se repinta Material.
export async function attachFromBriefing() {
  const added = await lessonsFromBriefing(S.data);
  if (added) renderMaterials(false, S.data.kind === 'Cuestionario' ? 'Para estudiar' : 'Material');
  return added;
}

export { dedupeMaterials, fetchExternal } from '../core/preparar.js';
export { normUrl };
export const knownLinks = () => knownLinksOf(S.data);

// Los nombres de los enlaces del enunciado (y del material) que aparezcan en el briefing se
// vuelven hipervinculos, para ir a lo que pide sin buscarlo.
export function autolink(text) {
  const links = knownLinks();
  // En un Gathering, "la agenda" y "la guía" del texto en español apuntan a la agenda y a la
  // guía aunque el modelo no escriba el nombre exacto.
  if (S.data.kind === 'Gathering') {
    const ag = agendaMaterial(); const gd = guideMaterial();
    if (ag) links.push({ text: 'agenda de la Semana ' + (weekOf(S.data.title) || ''), url: ag.url }, { text: 'la agenda', url: ag.url }, { text: 'Agenda', url: ag.url });
    if (gd) links.push({ text: 'Guía de reuniones', url: gd.url }, { text: 'Guía del Gathering', url: gd.url }, { text: 'la Guía', url: gd.url }, { text: 'Gathering Guide', url: gd.url });
  }
  // Un mismo nombre puede apuntar a dos sitios (la leccion de Canvas y la del Resource
  // Center): se agrupan y se decide por aparicion segun lo que diga alrededor.
  links.sort((a, b) => b.text.length - a.text.length);
  const byText = new Map();
  for (const l of links) { const k = l.text.toLowerCase(); if (!byText.has(k)) byText.set(k, { text: l.text, urls: [] }); const g = byText.get(k); if (!g.urls.includes(l.url)) g.urls.push(l.url); }
  const isRC = (u) => /resourcecenter\.byupathway/.test(u);
  // El texto va en trozos: lo ya enlazado queda protegido, y un nombre nunca se busca
  // dentro de un enlace anterior ("Accounting" dentro de …/basic-accounting-… lo partia).
  let parts = [{ t: String(text), done: false }];
  for (const g of byText.values()) {
    const re = new RegExp('(?<![\\[\\w])' + g.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w\\]])', 'gi');
    const next = [];
    for (const part of parts) {
      if (part.done || !re.test(part.t)) { next.push(part); continue; }
      re.lastIndex = 0;
      let last = 0;
      for (const m of part.t.matchAll(re)) {
        let url = g.urls[0];
        if (g.urls.length > 1) {
          const around = part.t.slice(Math.max(0, m.index - 80), m.index + m[0].length + 80);
          const wantsRC = /resource\s*center/i.test(around);
          url = g.urls.find((u) => isRC(u) === wantsRC) || g.urls[0];
        }
        if (m.index > last) next.push({ t: part.t.slice(last, m.index), done: false });
        next.push({ t: `[${m[0]}](${url})`, done: true });
        last = m.index + m[0].length;
      }
      if (last < part.t.length) next.push({ t: part.t.slice(last), done: false });
    }
    parts = next;
  }
  return parts.map((p) => p.t).join('');
}

// Las marcas de leida, con las dos direcciones de cada leccion (Canvas y Resource Center):
// lo que Preparar manda estudiar y ya esta leido se ve como hecho, no como pendiente.
async function readMarks() {
  const marks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  const done = new Set(Object.keys(marks).map(normUrl));
  for (const m of S.data.materials || []) if (m.alias && (done.has(normUrl(m.url)) || done.has(normUrl(m.alias)))) { done.add(normUrl(m.url)); done.add(normUrl(m.alias)); }
  return done;
}

export function briefHtml(text, done = new Set()) {
  const parts = [];
  let cur = null;
  const seen = (html) => html.replace(/<a href="([^"]+)"[^>]*>[^<]*<\/a>([.,;:]?)/g, (m, url, punct) => done.has(normUrl(url)) ? `${m} <span class="tag ok">leída</span>` : m);
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^\**\s*(Piden|Preparar|Entregar|Califican|Ojo|Tiempo)\s*:?\**\s*:?\s*(.*)$/i.exec(line);
    if (m) { cur = { label: LABELS.find((l) => l.toLowerCase() === m[1].toLowerCase()) || m[1], text: m[2].trim(), items: [] }; parts.push(cur); continue; }
    if (/^[-•*]\s+/.test(line) && cur) { cur.items.push(line.replace(/^[-•*]\s+/, '')); continue; }
    if (cur) cur.text = (cur.text + ' ' + line).trim();
  }
  if (!parts.length) return `<p>${escapeHtml(text)}</p>`;
  return '<dl>' + parts.map((p) => {
    // Entregar y Ojo van siempre en texto corrido; Ojo desaparece si no hay nada concreto.
    const flat = p.label === 'Entregar' || p.label === 'Ojo';
    const text = flat ? [p.text, ...p.items].join(' ').replace(/\s+/g, ' ').trim() : p.text;
    if (p.label === 'Ojo' && (/^nada\b/i.test(text) || !text)) return '';
    const mark = (html) => (p.label === 'Preparar' ? seen(html) : html);
    const list = !flat && p.items.length ? (p.label === 'Piden' ? `<ol>${p.items.map((i) => `<li>${inline(i)}</li>`).join('')}</ol>` : `<ul>${p.items.map((i) => `<li>${mark(inline(i))}</li>`).join('')}</ul>`) : '';
    return `<dt>${escapeHtml(LABEL_ES[p.label] || p.label)}</dt><dd>${text ? `<p>${mark(inline(text))}</p>` : ''}${list}</dd>`;
  }).join('') + '</dl>';
}

// ---------- Barra de pasos de una tarea: donde estoy y que falta ----------

// 1 Entender (briefing y material) · 2 Responder · 3 Entregable · 4 Nota. En la computadora,
// saltos dentro de la página; en el teléfono, pantallas (pasos.js).
export function renderSteps() {
  const nav = $('#steps');
  if (!OUTLINE_KINDS.has(S.data.kind) || S.todoStatus?.done || closedNow()) { nav.hidden = true; quitarPasos(); return; }
  const q = S.data.preguntas?.lista || [];
  const delivered = deliveryFresh();
  const graded = !!S.data.rubric?.length && vigentePara(S.data, S.data.grading);
  const cc = paraClaudeCode(S.data);
  const built = !!(S.data.campos || S.data.archivo || S.data.encargo);
  // Calificado: los cuatro pasos hechos (5 = ninguno pendiente).
  const cur = graded ? 5 : delivered ? 4 : built ? 3 : (q.length || S.data.preguntas) ? 2 : 1;
  // Sin rúbrica, el último paso es solo entregar.
  const ultimo = (S.data.rubric || []).length && !cc ? ['Nota', '#rubric', graded] : ['Entregar', '#entrega', false];
  const steps = [['Entender', '#brief', true], ['Responder', '#outline', !!q.length], [cc ? 'Encargo' : 'Entregable', built ? '#outline > .post' : '#outline', built], ultimo];
  nav.hidden = false;
  nav.setAttribute('aria-label', 'Pasos de la tarea');
  nav.innerHTML = '<button class="elegir-paso" type="button" aria-expanded="false"></button>' + steps.map(([name, sel, started], k) => {
    const n = k + 1;
    const cls = n < cur ? 'done' : n === cur ? 'now' : '';
    return `<a href="#" data-nombre="${name}" data-go="${sel}" data-paso="${n}" class="${cls}"><span class="n">${n < cur ? '✓' : n}</span>${name}</a>`;
  }).join('');
  const boton = nav.querySelector('.elegir-paso');
  const desplegar = on => { nav.classList.toggle('abierto', on); boton.setAttribute('aria-expanded', String(on)); };
  desplegar(false);
  boton.onclick = () => desplegar(!nav.classList.contains('abierto'));
  nav.onkeydown = e => { if (e.key === 'Escape') { desplegar(false); boton.focus(); } };
  for (const a of nav.querySelectorAll('[data-go]')) a.addEventListener('click', (e) => {
    e.preventDefault();
    desplegar(false);
    if (enPasos()) irPaso(+a.dataset.paso);
    else ($(a.dataset.go) || $('#outline'))?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  });
  montarPasos();
}

// ---------- Tramite: una nota breve y el boton para hacerlo en Canvas ----------

export async function renderTramite() {
  $('#out').hidden = true; $('.lang').hidden = true;
  const box = $('#brief');
  box.hidden = false;
  // Primero hacerlo en Canvas; después, marcarlo (30-11: el orden en que se hace).
  const link = `<p class="orig split"><span><a class="btn primary" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">Hacerlo en Canvas ${icon('external')}</a></span><span id="read-slot"></span></p>`;
  const paint = (text) => { box.innerHTML = `<h2>Trámite</h2>${dueLine()}<p>${inline(text)}</p>${link}`; mountReadMark(); };
  if (S.data.briefing && S.data.briefingKind === 'tramite') { paint(S.data.briefing); return; }
  box.innerHTML = `<h2>Trámite</h2>${dueLine()}<p class="wait">Leyendo qué piden…</p>${link}`;
  mountReadMark();
  const settings = await getSettings();
  let text = '';
  stream(
    { kind: 'tramite-brief', input: { title: S.data.title, markdown: S.data.markdown }, provider: heavyProvider(settings) },
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { paint('No se pudo leer qué piden; ábrelo en Canvas.'); return; } S.data.briefing = text; S.data.briefingKind = 'tramite'; await updateExtract(S.data.id, { briefing: text, briefingKind: 'tramite' }); paint(text); },
      onError: (e) => paint('No se pudo leer qué piden (' + humanError(e) + '); ábrelo en Canvas.')
    }
  );
}

// ---------- Opcional: lo minimo, y "Hacerlo igualmente" si aun asi quiere ----------

export async function renderOpcional() {
  $('#out').hidden = true; $('.lang').hidden = true;
  const box = $('#brief');
  box.hidden = false;
  const link = `<p class="orig split"><span id="read-slot"></span><span><button class="ghost" id="opt-go">Hacerlo igualmente</button></span></p>`; // Canvas, en el menú •••
  const paint = (text) => { box.innerHTML = `<h2>Opcional</h2>${dueLine()}<p>${inline(text)}</p>${link}`; wire(); };
  const wire = () => { $('#opt-go')?.addEventListener('click', async () => { S.data.showFull = true; await updateExtract(S.data.id, { showFull: true }); location.reload(); }); mountReadMark(); paintReadMark(); };
  if (S.data.briefing && S.data.briefingKind === 'opcional') { paint(S.data.briefing); return; }
  box.innerHTML = `<h2>Opcional</h2>${dueLine()}<p class="wait">Leyendo de qué va…</p>${link}`;
  wire();
  const settings = await getSettings();
  let text = '';
  stream(
    { kind: 'opcional-brief', input: { title: S.data.title, markdown: S.data.markdown }, provider: heavyProvider(settings) },
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { paint('No se pudo leer de qué va.'); return; } S.data.briefing = text; S.data.briefingKind = 'opcional'; await updateExtract(S.data.id, { briefing: text, briefingKind: 'opcional' }); paint(text); },
      onError: (e) => paint('No se pudo leer de qué va (' + humanError(e) + ').')
    }
  );
}
