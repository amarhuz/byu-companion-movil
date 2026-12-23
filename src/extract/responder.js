// Responder: la pantalla donde Daniel pone sus ideas. Las preguntas salen de los campos
// del entregable (la plantilla) y de la rubrica; todas a la vista, una caja por pregunta,
// con dictado. Sin partes, sin redactar por pregunta: el trabajo lo hace Generar
// entregable (campos.js) con todas las respuestas juntas.
//
// Estado en el extracto: S.data.preguntas = { fields (si no hay plantilla), lista:
// [{ id, texto, campos, pista, ejemplo }], derivados, at } y S.data.respuestas = { [id]:
// texto, _previo?: texto }.

import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { askAi } from '../core/messaging.js';
import { parseJson } from '../core/prompts.js';
import { needsFieldsCheck, prepararPreguntas } from '../core/preparar.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { esArchivo, renderArchivo } from './archivo.js';
import { ACCEPT, readAttachment } from '../core/adjuntos.js';
import { camposHtml, wireCampos } from './campos.js';
import { renderMaterials } from './materials.js';
import { renderRubric } from './grading.js';
import { renderSteps } from './task.js';
import { $, S, busy, confirmInline, escapeHtml, hint, idle, inline, markHint, mdToHtml, note } from './shared.js';
import { icon } from '../ui/icons.js';
import { revisarSugerencias, flushJuego, juegoHtml, juegoResumen, wireJuego } from './juego.js';
import { paraClaudeCode, pintarEncargo, prepararEncargo } from './encargo.js';

// ---------- Preguntas ----------

export async function renderResponder(force = false) {
  // Si la entrega es un archivo de Excel, la extension lo construye: otra pantalla.
  if (esArchivo()) return renderArchivo(force);
  const box = $('#outline');
  box.hidden = false;
  const check = !force && needsFieldsCheck(S.data);
  if (!S.data.preguntas || S.data.preguntas.modo === 'archivo' || force || check) {
    box.innerHTML = '<h2>Responder</h2><p class="wait">Leyendo la plantilla, la rúbrica y tus tareas anteriores para armar las opciones…</p>';
    // 15-10: tras "Empezar de cero" tardo tres minutos con la misma frase y parecia parado.
    const lento = setTimeout(() => { const p = box.querySelector('p.wait'); if (p) p.textContent = 'Sigue armando las opciones: con lecciones largas tarda uno o dos minutos. No hace falta hacer nada.'; }, 20000);
    try {
      // Preguntas hechas con el detector de huecos anterior: se rehacen solo si hace falta.
      await prepararPreguntas(S.data, { force: !check });
      clearTimeout(lento);
    } catch (err) {
      clearTimeout(lento);
      // Si ya habia algo (un plan viejo, las preguntas de antes), se muestra eso en vez del error.
      if (!force && (S.data.preguntas?.plan || S.data.preguntas?.lista?.length) && S.data.preguntas.modo !== 'archivo') { paint(); return; }
      box.innerHTML = `<h2>Responder</h2><p class="wait">No se pudieron preparar las preguntas: ${escapeHtml(humanError(err))} <button class="ghost" id="q-retry">Intentar de nuevo</button></p>`;
      $('#q-retry')?.addEventListener('click', () => renderResponder(true));
      return;
    }
  }
  paint();
}

const labelOf = (id) => (S.data.preguntas?.fields || []).find((f) => f.id === id)?.label || id;
// Una pista que solo repite la pregunta no se muestra.
const words = (t) => new Set(String(t).toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, ' ').split(/\s+/).filter((w) => w.length > 4));
function sameAs(a, b) { const wa = words(a), wb = words(b); if (!wa.size) return true; let n = 0; for (const w of wa) if (wb.has(w)) n++; return n / wa.size > 0.6; }

// La tabla del ejemplo del instructor, tal cual (en espanol si esta traducida), recortada
// a la cabecera y tres filas: se ve como tabla, no como texto corrido.
function sampleTable() {
  const ej = (S.data.materials || []).find((m) => m.kind === 'ejemplo');
  const text = ej?.textEs || ej?.text || '';
  const lines = text.split('\n');
  const i = lines.findIndex((l, k) => /^\s*\|/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[k + 1] || ''));
  if (i < 0) return '';
  const rows = [];
  for (let k = i; k < lines.length && /^\s*\|/.test(lines[k]) && rows.length < 5; k++) {
    if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[k])) continue;
    rows.push(lines[k].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
  }
  if (!rows.length) return '';
  // Las cabeceras combinadas (un dia sobre Activities | Time) vienen como celda + vacias:
  // se pintan con colspan para que queden encima de sus columnas.
  const width = Math.max(...rows.map((r) => r.length));
  const cell = (r, tag) => {
    // Cabecera de grupos: si trae k nombres seguidos y luego vacias (lectura antigua) o
    // nombre + vacias alternados, cada nombre abarca width/k columnas.
    const names = r.filter(Boolean);
    const grouped = tag === 'th' && names.length && names.length < width && width % names.length === 0;
    if (grouped) return names.map((v) => `<th colspan="${width / names.length}">${escapeHtml(v)}</th>`).join('');
    return Array.from({ length: width }, (_, j) => `<${tag}>${escapeHtml(r[j] || '')}</${tag}>`).join('');
  };
  const headers = rows.filter((r, k) => k < 2 && r.some(Boolean) && rows.length > 2);
  const body = rows.slice(headers.length);
  return `<table><thead>${headers.map((r) => `<tr>${cell(r, 'th')}</tr>`).join('')}</thead><tbody>${body.map((r) => `<tr>${cell(r, 'td')}</tr>`).join('')}</tbody></table>`;
}

// Lo secundario (rehacer, empezar de cero) va en el menu de la tarjeta.
const menuHtml = (juego) => `<details class="menu card-menu"><summary class="icon-btn" aria-label="Más">${icon('more')}</summary><div class="sheet"><button id="q-redo">${juego ? 'Rehacer las opciones' : 'Rehacer las preguntas'}</button><button id="q-reset">Borrar respuestas y entregable</button></div></details>`;
// Adjuntar un archivo propio (el registro de gastos, un PDF del banco, notas): entra en
// Material como datos suyos y los prompts lo usan literalmente. Cuenta como respuesta.
function attachHtml() {
  const adj = (S.data.materials || []).filter((m) => m.kind === 'adjunto');
  return `<span class="attach"><button class="ghost" id="q-attach">${icon('plus')} Adjuntar archivo</button><input type="file" id="q-file" accept="${ACCEPT}" hidden />${adj.length ? `<span class="hint">${adj.length === 1 ? 'Adjunto: ' + escapeHtml(adj[0].title) : adj.length + ' adjuntos'} (en Material)</span>` : ''}</span>`;
}
// Preguntas de seguimiento de Generar (le falto algo): una caja por pregunta, en ambar, con
// opciones que se tocan si el modelo las dio. La opcion elegida es la primera linea de la
// respuesta; lo que dijo con sus palabras va debajo y tocar una opcion no lo borra.
const opcionDe = (v, ops) => ops.find((o) => v === o || v.startsWith(o + '\n')) || '';
const opRow = (id, o, on) => `<button class="jg-op${on ? ' on' : ''}" data-extra="${id}" data-v="${escapeHtml(o).replace(/"/g, '&quot;')}" aria-pressed="${on}"><span class="jg-mark">${on ? icon('check') : ''}</span><span class="jg-txt">${escapeHtml(o)}</span></button>`;
const extraHtml = (p, k, lista, r, verbo = 'escribir') => {
  const ops = p.opciones || [];
  const elegida = opcionDe(String(r[p.id] || '').trim(), ops);
  return `<div class="q extra">
      ${!lista[k - 1]?.extra ? `<p class="qhead">Antes de ${verbo}, falta esto:</p>` : ''}
      <p class="qt">${inline(p.texto)}</p>
      ${ops.length ? `<div class="jg"><div class="jg-ops">${ops.map((o) => opRow(p.id, o, o === elegida)).join('')}</div></div>` : ''}
      <div class="lab"><span></span><button class="mic" data-mic="${p.id}" title="Dictar">${icon('mic')}</button></div>
      <textarea class="notes" data-answer="${p.id}" placeholder="${ops.length ? 'O con tus palabras.' : 'Con tus palabras.'}">${escapeHtml(r[p.id] || '')}</textarea>
    </div>`;
};

// Con entregable, lo elegido se pliega pero el boton de reescribir queda fuera, a la vista: dentro
// del pliegue no se encontraba (05-11, dos veces). Una pregunta de seguimiento sin contestar abre
// el pliegue: "Escribir de nuevo" puede devolverlas y quedaban escondidas.
const extraPendiente = (q, r) => q.lista.some((p) => p.extra && !String(r[p.id] || '').trim());

// Una tarjeta por decisión. La rúbrica orienta, la calificación la decide el curso.
function paintJuego() {
  const box = $('#outline');
  const q = S.data.preguntas;
  const r = S.data.respuestas || {};
  const hecho = !!S.data.campos?.es;
  // Con el entregable escrito (o el encargo para Claude Code preparado, 02-12), las preguntas se
  // pliegan en una línea; se abren para cambiar algo.
  const folded = (hecho || !!S.data.encargo) && !extraPendiente(q, r);
  const extras = q.lista.map((p, k) => (p.extra ? extraHtml(p, k, q.lista, r) : '')).join('');
  const previo = r._previo ? `<details class="qprev"><summary>Lo que ya dijiste antes (se usa igual)</summary><p>${escapeHtml(r._previo).replace(/\n/g, '<br>')}</p></details>` : '';
  box.innerHTML = `<h2>Responder ${menuHtml(true)}</h2>${hint('juego', 'Elige lo que coincida con tu experiencia.')}<details class="qfold" ${folded ? '' : 'open'}><summary><span class="sum">${juegoResumen()}</span></summary>${previo}${juegoHtml()}${extras}${hecho ? `<p class="btns">${attachHtml()}</p>` : ''}</details><p class="btns"><button class="${folded ? '' : 'primary'}" id="q-gen">${hecho ? 'Escribir de nuevo' : 'Escribir la tarea'}</button><span class="hint" id="q-st" role="status"></span>${hecho ? '' : attachHtml()}</p>${S.data.campos ? camposHtml() : ''}`;
  wire();
  wireJuego();
  wireCampos();
  pintarEncargo(); // presentación o Excel: el encargo para Claude Code en vez del entregable
  renderSteps();
}

function paint() {
  const box = $('#outline');
  const q = S.data.preguntas;
  if (q?.modo === 'juego' && q.plan) return paintJuego();
  const r = S.data.respuestas || {};
  const fieldsById = Object.fromEntries((q.fields || []).map((f) => [f.id, f]));
  const table = sampleTable();
  const rows = q.lista.map((p, k) => {
    if (p.extra) return extraHtml(p, k, q.lista, r, 'generar');
    const isTable = p.campos.some((id) => fieldsById[id]?.type === 'table');
    const ejemplo = isTable && table ? `<div class="qtbl">${table}</div>` : p.ejemplo ? `<blockquote>${escapeHtml(p.ejemplo).replace(/\n/g, '<br>')}</blockquote>` : '';
    return `<div class="q${p.extra ? ' extra' : ''}">
      ${p.extra && !q.lista[k - 1]?.extra ? '<p class="qhead">Antes de generar, falta esto:</p>' : ''}
      <p class="qt"><span class="n">${k + 1}</span>${inline(p.texto)}</p>
      ${p.pista && !sameAs(p.pista, p.texto) ? `<p class="qhint">${inline(p.pista)}</p>` : ''}
      ${ejemplo ? `<details class="qex"><summary>Ejemplo del instructor</summary>${ejemplo}</details>` : ''}
      <div class="lab"><span></span><button class="mic" data-mic="${p.id}" title="Dictar">${icon('mic')}</button></div>
      <textarea class="notes" data-answer="${p.id}" placeholder="Con tus palabras.">${escapeHtml(r[p.id] || '')}</textarea>
    </div>`;
  }).join('');
  const previo = r._previo ? `<details class="qprev"><summary>Lo que ya dijiste antes (se usa igual)</summary><p>${escapeHtml(r._previo).replace(/\n/g, '<br>')}</p></details>` : '';
  const answered = q.lista.filter((p) => (r[p.id] || '').trim()).length;
  // Con entregable generado, las preguntas se pliegan (una linea con el recuento); lo
  // secundario (rehacer, empezar de cero) va en el menu de la tarjeta.
  const hecho = !!S.data.campos?.es;
  // Con el entregable escrito (o el encargo para Claude Code preparado, 02-12), las preguntas se
  // pliegan en una línea; se abren para cambiar algo.
  const folded = (hecho || !!S.data.encargo) && !extraPendiente(q, r);
  const menu = menuHtml(false);
  const adj = (S.data.materials || []).filter((m) => m.kind === 'adjunto');
  const attach = attachHtml();
  const canGen = answered || r._previo || adj.length;
  box.innerHTML = `<h2>Responder ${menu}</h2>${hint('responder', 'Contesta con ideas, en el orden que quieras; el entregable se escribe con todo junto.')}<details class="qfold" ${folded ? '' : 'open'}><summary><span class="sum">${answered}/${q.lista.length} respuestas</span></summary>${previo}${rows}${hecho ? `<p class="btns">${attach}</p>` : ''}</details><p class="btns"><button class="${folded ? '' : 'primary'}" id="q-gen" ${canGen ? '' : 'disabled'}>${hecho ? 'Generar de nuevo' : 'Generar entregable'}</button><span class="hint" id="q-st" role="status">${answered}/${q.lista.length} contestadas</span>${hecho ? '' : attach}</p>${S.data.campos ? camposHtml() : ''}`;
  wire();
  wireCampos();
  pintarEncargo();
  renderSteps();
}

let saveTimer = null;
function wire() {
  const box = $('#outline');
  $('#q-attach')?.addEventListener('click', () => $('#q-file').click());
  $('#q-file')?.addEventListener('change', async () => {
    const file = $('#q-file').files[0];
    if (!file) return;
    const b = $('#q-attach');
    b.disabled = true; b.textContent = 'Leyendo…';
    try {
      const got = await readAttachment(file);
      S.data.materials = (S.data.materials || []).filter((m) => !(m.kind === 'adjunto' && m.title === got.title));
      S.data.materials.push({ kind: 'adjunto', title: got.title, url: 'adjunto:' + got.title.toLowerCase(), text: got.text, size: got.size, at: Date.now() });
      await updateExtract(S.data.id, { materials: S.data.materials });
      renderMaterials(false, 'Material');
      paint();
      note(`"${got.title}" añadido a Material: sus datos se usan tal cual en el entregable.`);
    } catch (err) { note('No se pudo adjuntar: ' + humanError(err)); paint(); }
  });
  const juego = S.data.preguntas?.modo === 'juego';
  $('#q-redo')?.addEventListener('click', async (e) => { if (await confirmInline(e.currentTarget, juego ? '¿Rehacer las opciones? Lo que elegiste se pierde; lo que dijiste con tus palabras se conserva.' : '¿Rehacer las preguntas? Tus respuestas se conservan.')) renderResponder(true); });
  $('#q-reset')?.addEventListener('click', async (e) => {
    if (!(await confirmInline(e.currentTarget, '¿Borrar tus respuestas, el entregable y la nota?'))) return;
    Object.assign(S.data, { respuestas: {}, preguntas: null, juego: null, campos: null, delivery: null, work: null, outline: '', grading: null, fix: null, fixLog: null, filled: null });
    await updateExtract(S.data.id, { respuestas: {}, preguntas: null, juego: null, campos: null, delivery: null, work: null, outline: '', grading: null, fix: null, fixLog: null, filled: null });
    renderResponder(true);
    renderRubric();
  });
  $('#q-gen')?.addEventListener('click', async () => {
    if (juego && !revisarSugerencias()) return;
    markHint(juego ? 'juego' : 'responder');
    if (paraClaudeCode(S.data)) { await prepararEncargo(); renderSteps(); return; } // presentación o Excel
    if (S.data.campos?.es && !(await confirmInline($('#q-gen'), juego ? '¿Escribir de nuevo? Lo editado en los campos se pierde.' : '¿Generar de nuevo? Lo editado en los campos se pierde.'))) return;
    await flushAnswers({ escribir: true });
    // La revision va dentro de Generar: si al modelo le falta algo, devuelve preguntas en
    // vez de campos, y aparecen aqui (una sola llamada, no dos).
    const { generateCampos } = await import('./campos.js'); generateCampos();
  });
  // Las opciones de una pregunta de seguimiento siguen al texto: marcada la que encabeza la respuesta.
  const ops = (id) => [...box.querySelectorAll(`[data-extra="${id}"]`)];
  const marcar = (id, v) => {
    const elegida = opcionDe(v.trim(), ops(id).map((x) => x.dataset.v));
    for (const x of ops(id)) { const on = x.dataset.v === elegida; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); x.querySelector('.jg-mark').innerHTML = on ? icon('check') : ''; }
  };
  for (const ta of box.querySelectorAll('[data-answer]')) {
    autosize(ta);
    ta.addEventListener('input', () => { autosize(ta); marcar(ta.dataset.answer, ta.value); scheduleSave(); });
  }
  for (const b of box.querySelectorAll('[data-mic]')) b.addEventListener('click', () => dictate(b.dataset.mic, b));
  // Tocar una opcion la pone (o la quita) como primera linea; lo que dijo con sus palabras se queda.
  for (const b of box.querySelectorAll('[data-extra]')) b.addEventListener('click', () => {
    const id = b.dataset.extra;
    const ta = box.querySelector(`[data-answer="${id}"]`);
    if (!ta) return;
    const v = ta.value.trim();
    const actual = opcionDe(v, ops(id).map((x) => x.dataset.v));
    const resto = actual ? v.slice(actual.length).trim() : v;
    ta.value = [actual === b.dataset.v ? '' : b.dataset.v, resto].filter(Boolean).join('\n');
    marcar(id, ta.value);
    autosize(ta); scheduleSave();
  });
}

function scheduleSave() {
  clearTimeout(saveTimer); saveTimer = null;
  saveTimer = setTimeout(flushAnswers, 400);
}

// Preguntas de seguimiento que devuelve Generar cuando le falta algo: se anaden abajo,
// en ambar, y se pide contestarlas.
export async function addFollowUps(list) {
  const q = S.data.preguntas;
  const base = q.lista.length;
  q.lista.push(...list.map((t, k) => ({ id: 'f' + (base + k + 1) + '_' + Date.now().toString(36), texto: typeof t === 'string' ? t : t.texto, opciones: typeof t === 'string' ? [] : t.opciones || [], campos: [], pista: '', ejemplo: '', extra: true })));
  await updateExtract(S.data.id, { preguntas: q });
  paint();
  note('Antes de generar, contesta lo que falta (abajo).');
  document.querySelector('.q.extra')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' });
}

export function guardarRespuestas() { if (saveTimer) return flushAnswers(); }

export async function flushAnswers({ escribir = false } = {}) {
  clearTimeout(saveTimer); saveTimer = null;
  const r = S.data.respuestas || (S.data.respuestas = {});
  for (const ta of document.querySelectorAll('[data-answer]')) r[ta.dataset.answer] = ta.value.trim();
  const q = S.data.preguntas;
  if (q?.modo === 'juego') return flushJuego(escribir);
  const answered = q ? q.lista.filter((p) => (r[p.id] || '').trim()).length : 0;
  const st = $('#q-st'); if (st && q) st.textContent = `${answered}/${q.lista.length} contestadas`;
  const gen = $('#q-gen'); if (gen) gen.disabled = !(answered || r._previo || (S.data.materials || []).some((m) => m.kind === 'adjunto'));
  await updateExtract(S.data.id, { respuestas: r });
}

// Las respuestas como contexto para el relleno: la pregunta y lo que dijo.
export function answersForFill() {
  const q = S.data.preguntas; const r = S.data.respuestas || {};
  const out = [];
  if (r._previo) out.push({ name: 'Lo que ya dijo antes', text: r._previo });
  // Con su id y sus campos: quien escribe tiene que saber en que campo va cada cosa (campos.js, conDestino).
  for (const p of q?.lista || []) if ((r[p.id] || '').trim()) out.push({ id: p.id, name: p.texto, text: r[p.id].trim(), campos: p.campos || [] });
  return out;
}

export function autosize(ta, min = 64) {
  ta.style.height = 'auto';
  ta.style.height = Math.max(min, ta.scrollHeight + 2) + 'px';
}

// Dictado con el reconocimiento de voz de Chrome. Lo definitivo se va sumando a la caja;
// lo provisional se ve mientras habla. `target` es el id de la respuesta (o null para
// otras cajas, como la respuesta a un mensaje).
export function dictate(target, btn, ta = null) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { note('Este Chrome no tiene dictado por voz.'); return; }
  if (btn.rec) { btn.rec.stop(); return; }
  ta = ta || $(`[data-answer="${target}"]`) || $(`[data-notes="${target}"]`);
  if (!ta) return;
  const rec = new SR();
  rec.lang = 'es-419';
  rec.continuous = true;
  rec.interimResults = true;
  let base = ta.value.trim();
  rec.onresult = (e) => {
    let fin = '', interim = '';
    for (let k = e.resultIndex; k < e.results.length; k++) {
      const r = e.results[k];
      if (r.isFinal) fin += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    if (fin) base = (base + ' ' + fin).replace(/\s+/g, ' ').trim();
    ta.value = (base + (interim ? ' ' + interim : '')).trim();
    autosize(ta);
    if (ta.dataset.answer) scheduleSave();
  };
  rec.onerror = (e) => { note(e.error === 'not-allowed' ? 'Chrome no dejó usar el micrófono: permite el acceso en el candado de la barra de direcciones.' : 'Dictado: ' + e.error); };
  rec.onend = () => { btn.rec = null; btn.classList.remove('on'); btn.innerHTML = icon('mic'); };
  rec.start();
  btn.rec = rec;
  btn.classList.add('on');
  btn.innerHTML = icon('stop');
}

// El material que ven Corregir y el chat: la plantilla y las lecciones, como mucho cuatro.
export function planMaterials(max = 4) {
  const rank = (m) => (m.kind === 'plantilla' ? 0 : m.kind === 'ejemplo' ? 1 : /paragraph|essay|writing|sentence/i.test(m.title || '') ? 2 : 3);
  return (S.data.materials || []).filter((m) => m.text).sort((a, b) => rank(a) - rank(b)).slice(0, max).map((m) => ({ kind: m.kind, title: m.title, text: m.text }));
}
