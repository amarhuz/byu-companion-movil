// Tarea "de archivo": la entrega es un libro de Excel construido siguiendo pasos (no un
// texto). La extension toma la tarea como suya: pregunta solo lo que decide Daniel (con
// una sugerencia lista para aceptar), construye el archivo desde los pasos y se lo da
// para descargar. Sin campos, sin traduccion.
//
// Estado en el extracto: S.data.preguntas = { modo: 'archivo', lista: [{ id, texto,
// sugerencia }], nota, at }, S.data.respuestas = { [id]: texto } y S.data.archivo =
// { spec, nombre, recomendaciones, at }.

import { respuestasExcel, entregaVigente } from '../core/avance.js';
import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { aiCalls, askAi } from '../core/messaging.js';
import { parseJson } from '../core/prompts.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { esArchivo as esArchivoDe, prepararPreguntasArchivo, preguntasXlsxViejas } from '../core/preparar.js';
import { plantillaXlsxDe } from '../core/materiales.js';
import { celdasDeEntrada, celdasValidas, comprobar, graficosValidos, leerXlsx, rellenarXlsx, vistaPlantilla } from '../core/xlsxplantilla.js';
import { applyDictated, buildXlsx, cellsInSteps, dictatedInSteps, missingBySheet, missingCells, sheetHtml, sheetText, splitRange, splitRef, splitSteps } from '../core/xlsx.js';
import { ensureStudentName, shortName, templateBytes } from './campos.js';
import { estimarSolo, renderRubric } from './grading.js';
import { renderEntrega } from './entrega.js';
import { paraClaudeCode, pintarEncargo, prepararEncargo } from './encargo.js';
import { renderSteps } from './task.js';
import { $, S, busy, confirmInline, escapeHtml, hint, idle, inline, markHint, note } from './shared.js';
import { icon } from '../ui/icons.js';

// Es de archivo cuando Canvas solo acepta Excel.
export const esArchivo = () => esArchivoDe(S.data);

const instructions = () => (S.data.sections || []).find((x) => /instrucciones|consigna/i.test(x.title))?.body || '';
// Los pasos: la pagina "Instructions" adjunta como material (la mas larga si hay varias).
function stepsText() {
  const mats = (S.data.materials || []).filter((m) => m.text);
  const named = mats.filter((m) => /instruction|instrucci/i.test(m.title || ''));
  const pick = (named.length ? named : mats).sort((a, b) => b.text.length - a.text.length)[0];
  return pick?.text || '';
}

export async function renderArchivo(force = false) {
  const box = $('#outline');
  box.hidden = false;
  if (!S.data.preguntas || S.data.preguntas.modo !== 'archivo' || force || preguntasXlsxViejas(S.data)) {
    box.innerHTML = `<h2>Responder</h2><p class="wait">${plantillaXlsxDe(S.data) ? 'Leyendo la plantilla de Excel para ver qué decides tú…' : 'Leyendo los pasos para ver qué hace falta de ti…'}</p>`;
    try {
      await prepararPreguntasArchivo(S.data, { force: true });
    } catch (err) {
      box.innerHTML = `<h2>Responder</h2><p class="wait">No se pudo leer la tarea: ${escapeHtml(humanError(err))} <button class="ghost" id="q-retry">Intentar de nuevo</button></p>`;
      $('#q-retry')?.addEventListener('click', () => renderArchivo(true));
      return;
    }
  }
  paint();
}

function paint() {
  const box = $('#outline');
  const q = S.data.preguntas;
  const r = S.data.respuestas || {};
  const rows = q.lista.map((p, k) => `<div class="q">
      <p class="qt"><span class="n">${k + 1}</span>${inline(p.texto)}</p>
      ${p.sugerencia ? `<p class="qhint">Sugerencia: ${escapeHtml(p.sugerencia)} <button class="ghost tiny" data-sug="${p.id}">Usar</button></p>` : ''}
      <div class="lab"><span></span><button class="mic" data-mic="${p.id}" title="Dictar">${icon('mic')}</button></div>
      <textarea class="notes" data-answer="${p.id}" placeholder="${p.sugerencia ? 'Si lo dejas vacío, va la sugerencia.' : 'Con tus palabras.'}">${escapeHtml(r[p.id] || '')}</textarea>
    </div>`).join('');
  const nota = q.nota ? `<p class="hint">${inline(q.nota)}</p>` : '';
  const tpl = !!plantillaXlsxDe(S.data);
  const none = q.lista.length ? '' : `<p class="hint">${tpl ? 'La plantilla y los pasos lo fijan todo: no hace falta nada de ti.' : 'Los pasos ya lo fijan todo: no hace falta nada de ti.'}</p>`;
  const folded = !!S.data.archivo || !!S.data.encargo;
  const menu = `<details class="menu card-menu"><summary class="icon-btn" aria-label="Más">${icon('more')}</summary><div class="sheet"><button id="q-redo">Rehacer las preguntas</button><button id="q-reset">Borrar respuestas y archivo</button></div></details>`;
  box.innerHTML = `<h2>Responder ${menu}</h2>${nota}<details class="qfold" ${folded ? '' : 'open'}><summary><span class="sum">${q.lista.length ? q.lista.length + ' decisiones' : 'nada que decidir'}</span></summary>${none}${rows}</details><p class="btns"><button class="${folded ? '' : 'primary'}" id="q-gen">${tpl ? (folded ? 'Rellenar de nuevo' : 'Rellenar la plantilla') : folded ? 'Crear el archivo de nuevo' : 'Crear el archivo'}</button><span class="hint" id="q-st"></span></p>${archivoHtml()}`;
  wire();
  pintarEncargo();
  renderSteps();
  renderEntrega();
}

let saveTimer = null;
function wire() {
  const box = $('#outline');
  $('#q-redo')?.addEventListener('click', async (e) => { if (await confirmInline(e.currentTarget, '¿Rehacer las preguntas? Tus respuestas se conservan.')) renderArchivo(true); });
  $('#q-reset')?.addEventListener('click', async (e) => {
    if (!(await confirmInline(e.currentTarget, '¿Borrar tus respuestas, el archivo y la nota?'))) return;
    Object.assign(S.data, { respuestas: {}, preguntas: null, archivo: null, grading: null, filled: null });
    await updateExtract(S.data.id, { respuestas: {}, preguntas: null, archivo: null, grading: null, filled: null });
    renderArchivo(true);
    renderRubric();
  });
  // Un Excel se hace con un encargo para Claude Code (30-11, Daniel: los armados aquí casi nunca salían
  // bien). Crear el archivo aquí sigue en el código, sin botón.
  $('#q-gen')?.addEventListener('click', async () => { if (paraClaudeCode(S.data)) { await prepararEncargo(); renderSteps(); } else crearArchivo(); });
  for (const b of box.querySelectorAll('[data-sug]')) b.addEventListener('click', () => { const ta = $(`[data-answer="${b.dataset.sug}"]`); const p = S.data.preguntas.lista.find((x) => x.id === b.dataset.sug); if (ta && p) { ta.value = p.sugerencia; autosize(ta); flush(); } });
  for (const ta of box.querySelectorAll('[data-answer]')) { autosize(ta); ta.addEventListener('input', () => { autosize(ta); clearTimeout(saveTimer); saveTimer = setTimeout(flush, 400); }); }
  import('./responder.js').then(({ dictate }) => { for (const b of box.querySelectorAll('[data-mic]')) b.addEventListener('click', () => dictate(b.dataset.mic, b)); });
}

function autosize(ta) { ta.style.height = 'auto'; ta.style.height = Math.max(48, ta.scrollHeight + 2) + 'px'; }

async function flush() {
  clearTimeout(saveTimer);
  const r = S.data.respuestas || (S.data.respuestas = {});
  for (const ta of document.querySelectorAll('[data-answer]')) r[ta.dataset.answer] = ta.value.trim();
  await updateExtract(S.data.id, { respuestas: r });
  if (S.data.archivo) renderRubric();
}

// Lo que decide Daniel: su respuesta, o la sugerencia si la dejo vacia.
function answers() {
  return respuestasExcel(S.data);
}

async function crearArchivo() {
  if (plantillaXlsxDe(S.data)) return rellenarPlantilla();
  const btn = $('#q-gen'); const st = $('#q-st');
  if (st) st.textContent = '';
  try {
    await flush();
    const name = await ensureStudentName();
    busy(btn, 'Construyendo el libro de Excel…');
    const settings = await getSettings();
    const steps = stepsText();
    const input = { task: S.data.title, instructions: instructions(), steps, rubric: S.data.rubric || [], answers: answers(), studentName: name };
    // Las pestanas: las dijo el paso de preguntas o se sacan de los pasos ("Rename the tab: Budget").
    let hojas = S.data.preguntas?.hojas || [];
    if (!hojas.length) hojas = [...new Set([...steps.matchAll(/rename the tab:?\s*\**\s*([^*.\n]+?)\s*\**\s*(?:\.|\n|$)/gi)].map((m) => m[1].trim()).filter((n) => n && n.length <= 31))].slice(0, 6);
    // Cada hoja se pide con sus propios pasos (los de las otras hojas, fuera): respuestas
    // cortas y sin mezclar. Lo que los pasos dictan por celda (textos y formulas) lo escribe
    // la extension, no el modelo: el modelo pone formato, combinaciones, tablas y sus datos.
    const { intro, segments } = splitSteps(steps, hojas);
    const pedirUna = async (hoja, faltan = []) => {
      const r = await askAi({ kind: 'hoja-calculo', input: { ...input, steps: hoja ? intro + '\n' + segments[hoja] : steps, faltan, hoja, hojas }, provider: heavyProvider(settings) });
      const j = parseJson(r?.text || '');
      if (!j?.hojas?.length) { console.warn('[BYU Companion] hoja-calculo, respuesta cruda:', r?.text); throw new Error(hoja ? `El modelo no devolvió la hoja ${hoja}.` : 'El modelo no devolvió las hojas.'); }
      if (!hoja) return j;
      const h = j.hojas.find((x) => String(x.nombre || '').trim().toLowerCase() === hoja.toLowerCase()) || j.hojas[0];
      return { ...j, hojas: [applyDictated({ ...h, nombre: hoja }, dictatedInSteps(segments[hoja]))] };
    };
    let j;
    if (!hojas.length) {
      j = await pedirUna('');
    } else {
      j = { hojas: [], recomendaciones: [], archivo: '' };
      for (const [k, hoja] of hojas.entries()) {
        busy(btn, `Construyendo la hoja ${hoja} (${k + 1} de ${hojas.length})…`);
        const one = await pedirUna(hoja);
        j.hojas.push(one.hojas[0]);
        j.recomendaciones.push(...(one.recomendaciones || []));
        j.archivo = j.archivo || one.archivo || '';
      }
    }
    // Un intento anterior no se tira: se junta con el nuevo, para que pulsar otra vez solo
    // pueda completar, nunca empeorar. Si cambio sus respuestas, se parte de cero.
    const prev = S.data.archivo?.spec;
    if (prev?.hojas?.length && S.data.archivo.de === JSON.stringify(answers())) j = mergeSpecs(j, prev, (n) => segments[n] || steps);
    // Se comprueba, hoja por hoja, contra las celdas que sus pasos nombran; lo que falte se
    // vuelve a pedir (hasta tres rondas) solo para esa hoja. Un solo clic tiene que bastar.
    const faltasDe = () => hojas.length ? missingBySheet(j, steps, hojas) : { '': missingCells(j, steps) };
    let faltas = faltasDe();
    let faltan = Object.values(faltas).flat();
    for (let ronda = 1; faltan.length && ronda <= 3; ronda++) {
      busy(btn, `Faltan ${faltan.length} celdas (${faltan.slice(0, 4).join(', ')}…): completando, ronda ${ronda}…`);
      for (const [hoja, list] of Object.entries(faltas)) {
        if (!list.length) continue;
        const again = await pedirUna(hoja, list);
        j = hoja ? { ...j, hojas: j.hojas.map((h) => h.nombre === hoja ? mergeSpecs({ hojas: [h] }, again, () => segments[hoja]).hojas[0] : h) } : mergeSpecs(j, again, () => steps);
      }
      faltas = faltasDe();
      const f2 = Object.values(faltas).flat();
      if (f2.length >= faltan.length) { faltan = f2; break; }
      faltan = f2;
    }
    // Lo dictado, por si la mezcla trajo algo viejo encima.
    if (hojas.length) j.hojas = j.hojas.map((h) => applyDictated(h, dictatedInSteps(segments[h.nombre] || '')));
    // Se construye ya, para que un error de formato salga ahora y no al descargar.
    await buildXlsx(j);
    const clean = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    S.data.archivo = { spec: { hojas: j.hojas }, nombre: clean(j.archivo) || clean(S.data.title), recomendaciones: (j.recomendaciones || []).map(String).filter(Boolean).slice(0, 3), faltan, de: JSON.stringify(input.answers), at: Date.now() };
    S.data.grading = null;
    await updateExtract(S.data.id, { archivo: S.data.archivo, grading: null });
    idle(btn);
    paint();
    renderRubric();
    $('#outline .post.archivo')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    estimarSolo(); // Paso 3: creado, la nota se estima sola
  } catch (err) {
    idle(btn);
    if (st) st.textContent = 'No se pudo crear: ' + humanError(err);
  }
}

// ---------- La plantilla de Excel (25-11) ----------
// El modelo da las celdas; la extension las escribe en la plantilla, la calcula como Excel y mira sus
// propias comprobaciones (✓). Si alguna no sale "C", o quedan celdas por rellenar, una vuelta mas con
// lo que dicen (como haria Daniel en Excel). Un solo clic tiene que bastar.
const libros = new Map();
async function libroDe(tpl, say) {
  if (!libros.has(tpl.download)) libros.set(tpl.download, await leerXlsx(await templateBytes(tpl, say)));
  return libros.get(tpl.download);
}
async function rellenarPlantilla() {
  const btn = $('#q-gen'); const st = $('#q-st');
  if (st) st.textContent = '';
  try {
    await flush();
    const name = await ensureStudentName();
    const tpl = plantillaXlsxDe(S.data);
    const libro = await libroDe(tpl, (t) => busy(btn, t));
    const settings = await getSettings();
    const input = { task: S.data.title, instructions: instructions(), steps: stepsText(), rubric: S.data.rubric || [], answers: answers(), studentName: name };
    let cambios = []; let graficos = []; let recs = []; let previo = null; let chequeo = null;
    for (let ronda = 0; ronda < 3; ronda++) {
      busy(btn, ronda ? `La plantilla marca ${previo.mal.length || previo.vacias.length} cosa${(previo.mal.length || previo.vacias.length) === 1 ? '' : 's'} por revisar: corrigiendo…` : 'Rellenando la plantilla…');
      const r = await askAi({ kind: 'xlsx-rellenar', input: { ...input, vista: vistaPlantilla(libro, cambios).texto, previo }, provider: heavyProvider(settings) });
      const j = parseJson(r?.text || '');
      if (!j) { if (ronda) break; throw new Error('El modelo no devolvió las celdas.'); }
      const nuevas = celdasValidas(libro, j.celdas);
      // Lo nuevo manda; lo que la vuelta anterior ya tenia y esta no repite se conserva.
      const porRef = new Map(cambios.map((c) => [c.hoja + '!' + c.ref, c]));
      for (const c of nuevas) porRef.set(c.hoja + '!' + c.ref, c);
      cambios = [...porRef.values()];
      const gs = graficosValidos(libro, j.graficos);
      if (gs.length) graficos = gs;
      if (Array.isArray(j.recomendaciones) && j.recomendaciones.length) recs = j.recomendaciones.map(String).filter(Boolean).slice(0, 2);
      chequeo = comprobar(libro, cambios);
      const hechas = new Set(cambios.map((c) => c.hoja + '!' + c.ref));
      const vacias = libro.hojas.filter((h) => h.visible).flatMap((h) => celdasDeEntrada(libro, h).filter((ref) => !hechas.has(h.nombre + '!' + ref) && h.celdas.get(ref)?.v == null && !h.celdas.get(ref)?.f).map((ref) => ref));
      previo = { mal: chequeo.mal, vacias };
      if (!chequeo.mal.length && chequeo.total >= chequeo.posibles) break;
      if (ronda && !chequeo.mal.length) break;
    }
    // Se escribe ya, para que un error salga ahora y no al descargar.
    busy(btn, 'Escribiendo la plantilla…');
    await rellenarXlsx(await templateBytes(tpl), cambios, graficos);
    const who = shortName(name);
    const clean = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    S.data.archivo = { plantilla: true, cambios, graficos, comprobacion: chequeo, vista: vistaPlantilla(libro, cambios).texto, nombre: clean(`${who ? who + ' - ' : ''}${S.data.title}`), recomendaciones: recs, de: JSON.stringify(input.answers), at: Date.now() };
    S.data.grading = null;
    await updateExtract(S.data.id, { archivo: S.data.archivo, grading: null });
    idle(btn);
    paint();
    renderRubric();
    $('#outline .post.archivo')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    estimarSolo(); // Paso 3: creado, la nota se estima sola
  } catch (err) {
    idle(btn);
    if (st) st.textContent = 'No se pudo rellenar: ' + humanError(err);
  }
}

// Dos intentos se juntan por hoja (mismo nombre): manda `a` (el intento nuevo); `b` solo
// rellena huecos, y solo en celdas que los pasos de esa hoja nombran o que caen dentro de
// una tabla o combinacion. De `b` entra contenido (texto, formula) solo si es dictado o
// esta en una tabla; en el resto, solo formato. Asi no se cuela lo inventado ni se mezclan
// dos versiones. `stepsFor(nombre)` da los pasos de la hoja.
function mergeSpecs(a, b, stepsFor) {
  const key = (h) => String(h.nombre || '').trim().toLowerCase();
  const uniq = (list, k) => [...new Map(list.map((x) => [k(x), x])).values()];
  const inside = (ref, range) => { const p = splitRef(ref), r = splitRange(range); return !!p && !!r && p.col >= r.c1 && p.col <= r.c2 && p.row >= r.r1 && p.row <= r.r2; };
  const hojas = a.hojas.map((h) => {
    const o = (b.hojas || []).find((x) => key(x) === key(h));
    if (!o) return h;
    const unir = uniq([...(h.unir || []), ...(o.unir || [])], (u) => String(u).toUpperCase());
    const tablas = uniq([...(h.tablas || []), ...(o.tablas || [])], (t) => String(t.rango).toUpperCase());
    const stepsOf = typeof stepsFor === 'function' ? stepsFor(h.nombre) : stepsFor;
    const named = new Set(cellsInSteps(stepsOf));
    const dict = dictatedInSteps(stepsOf);
    const inTable = (ref) => tablas.some((t) => inside(ref, t.rango));
    const allowed = (ref) => named.has(ref) || inTable(ref) || unir.some((u) => inside(ref, u));
    const cells = new Map();
    for (const c of h.celdas || []) { const ref = String(c.ref || '').toUpperCase(); cells.set(ref, { ...c, ref }); }
    for (const c of o.celdas || []) {
      const ref = String(c.ref || '').toUpperCase();
      if (!allowed(ref) || cells.has(ref)) continue;
      const cell = { ...c, ref };
      if (!dict[ref] && !inTable(ref)) { delete cell.texto; delete cell.formula; delete cell.numero; }
      if (Object.keys(cell).length > 1) cells.set(ref, cell);
    }
    return { ...h, anchos: { ...(o.anchos || {}), ...(h.anchos || {}) }, celdas: [...cells.values()], unir, tablas, condicional: uniq([...(h.condicional || []), ...(o.condicional || [])], (c) => String(c.rango).toUpperCase()) };
  });
  for (const o of b.hojas || []) if (!hojas.some((h) => key(h) === key(o))) hojas.push(o);
  return { ...a, hojas };
}

function plantillaHtml(a) {
  const when = new Date(a.at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
  const c = a.comprobacion || { total: 0, bien: 0, mal: [], posibles: 0 };
  const estado = !c.posibles ? '' : c.mal.length ? `<p class="falta">La plantilla marca ${c.mal.length} por revisar: ${c.mal.map((m) => `${escapeHtml(m.ref)} = ${escapeHtml(m.valor)}`).join(', ')}. Pulsa «Rellenar de nuevo» o corrígelo en Excel.</p>`
    : c.total < c.posibles ? `<p class="hint">Comprobaciones de la plantilla: ${c.bien} de ${c.posibles} en "C"; las demás no se pudieron calcular aquí: míralas al abrirlo en Excel.</p>`
    : `<p class="ok">✓ Las ${c.total} comprobaciones de la plantilla salen "C" (correcto).</p>`;
  const fila = (x) => `<tr><td>${escapeHtml(x.ref)}</td><td>${escapeHtml(x.formula != null ? '=' + x.formula : x.numero != null ? String(x.numero) : x.texto || '')}</td></tr>`;
  const graficos = (a.graficos || []).map((g) => `<li>Gráfico «${escapeHtml(g.titulo || '')}» en ${escapeHtml(g.ancla || '')}</li>`).join('');
  const recs = a.recomendaciones?.length ? `<ul class="recs">${a.recomendaciones.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>` : '';
  return `<div class="post archivo"><h3>Entregable</h3><p class="hint">${escapeHtml(a.nombre)}.xlsx · la plantilla del curso, rellenada · ${escapeHtml(when)}</p>${estado}<details class="full"><summary>Lo que se escribió (${a.cambios.length} celdas${a.graficos?.length ? ' y un gráfico' : ''})</summary><div class="tblwrap"><table><tbody>${a.cambios.map(fila).join('')}</tbody></table></div>${graficos ? `<ul>${graficos}</ul>` : ''}</details>${recs}</div>`; // descargar y subir: en Entregar, después de la nota (entrega.js)
}

export function archivoHtml() {
  const a = S.data.archivo;
  if (!a) return '';
  if (a.plantilla) return plantillaHtml(a);
  const when = new Date(a.at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
  const sheets = a.spec.hojas.map((h) => `<h4>${escapeHtml(h.nombre)}</h4><div class="tblwrap">${sheetHtml(h)}</div>`).join('');
  const recs = a.recomendaciones?.length ? `<ul class="recs">${a.recomendaciones.map((t) => `<li>${inline(t)}</li>`).join('')}</ul>` : '';
  const faltan = a.faltan?.length ? `<p class="falta">Los pasos nombran celdas que no están en el archivo: ${escapeHtml(a.faltan.join(', '))}. Pulsa «Crear el archivo de nuevo» o complétalas en Excel.</p>` : '';
  return `<div class="post archivo"><h3>Entregable</h3><p class="hint">${escapeHtml(a.nombre)}.xlsx · ${escapeHtml(when)}</p>${hint('archivo', 'Así queda cada hoja; las fórmulas se ven con su "=".')}${sheets}${faltan}${recs}</div>`; // descargar y subir: en Entregar, después de la nota (entrega.js)
}

export async function downloadXlsx() {
  const a = S.data.archivo;
  if (!a || !entregaVigente(S.data)) return;
  const btn = $('#arc-dl') || $('#grade-dl'); const st = $('#arc-st');
  try {
    busy(btn, 'Armando el archivo…');
    const tpl = a.plantilla ? plantillaXlsxDe(S.data) : null;
    if (a.plantilla && !tpl) throw new Error('No está la plantilla en el material.');
    const bytes = a.plantilla ? await rellenarXlsx(await templateBytes(tpl), a.cambios, a.graficos || []) : await buildXlsx(a.spec);
    if (a !== S.data.archivo || !entregaVigente(S.data)) { idle(btn); return; }
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const el = document.createElement('a');
    el.href = URL.createObjectURL(blob); el.download = `${a.nombre}.xlsx`; el.click();
    setTimeout(() => URL.revokeObjectURL(el.href), 10000);
    S.data.filled = { sourceAt: a.at, name: `${a.nombre}.xlsx`, at: Date.now(), calls: (S.data.filled?.calls || 0) + aiCalls.n };
    aiCalls.n = 0;
    await updateExtract(S.data.id, { filled: S.data.filled });
    idle(btn);
    renderRubric(); // y con ella Entregar: lo siguiente ya es subirlo
  } catch (err) { idle(btn); if (st) st.textContent = 'No se pudo descargar: ' + humanError(err); else note('No se pudo descargar: ' + humanError(err)); }
}

// Para Calificar: cada hoja como texto, celda a celda, con su formato.
export function partsForGradingArchivo() {
  const a = S.data.archivo;
  if (!a) return [];
  if (a.plantilla) return [{ name: 'The course\'s Excel template, filled (values as Excel calculates them; "=…" are formulas)', text: a.vista + (a.graficos?.length ? '\nCharts added: ' + a.graficos.map((g) => `${g.tipo} "${g.titulo}" (x axis "${g.ejeX}", y axis "${g.ejeY}", series ${g.series.map((s) => s.y).join(', ')}) in ${g.ancla}`).join('; ') : '') + (a.comprobacion?.posibles ? `\nThe template's own checks: ${a.comprobacion.bien} of ${a.comprobacion.posibles} show "C" (correct).` : '') }];
  return a.spec.hojas.map((h) => ({ name: `Sheet "${h.nombre}"`, text: sheetText(h) }));
}
