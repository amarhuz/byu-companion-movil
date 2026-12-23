import { EXTRACT_V, extractItem, parseItemUrl } from '../core/canvas.js';
import { esEncuestaExterna, isTramite } from '../core/canvas-api.js';
import { esperarGuardado, getExtract, removeExtract, saveExtract, updateExtract } from '../core/library.js';
import { fetchPage } from '../core/crawl.js';
import { build } from '../core/canvas.js';
import { ensureVideoTranscripts, renderAnnouncementBrief } from './announcement.js';
import { ask } from '../core/messaging.js';
import { guardarEdicion } from './campos.js';
import { guardarJuego } from './juego.js';
import { guardarRespuestas, renderResponder } from './responder.js';
import { readAgenda, renderGatheringBrief } from './gathering.js';
import { renderFeedback, renderRubric, wire } from './grading.js';
import { abreDentro, abrirDentro, renderMaterials } from './materials.js';
import { renderQuizBrief, renderMock } from './quiz.js';
import { ensureTranscript, renderReadMark, renderReadingBrief, renderReadingLinks } from './reading.js';
import { $, OUTLINE_KINDS, S, TASK_KINDS, confirmInline, fail, note, prep, render, tituloEnPantalla } from './shared.js';
import { closedNow, loadTodoStatus, paintDue, renderBrief, renderSteps, renderTramite, renderOpcional } from './task.js';
import { renderMessage } from './message.js';
import { montarPasosSiToca } from './pasos.js';
import { translateAll } from './translate.js';
import { montarLector } from './lector.js';

// Vista de la extraccion: entrada. Carga el extracto, decide que vista aplica (tarea,
// lectura, anuncio, Gathering, devocional, cuestionario) y arranca sus modulos. Cada
// vista vive en su archivo; el estado comun y las utilidades, en shared.js.

init().catch(fail);

// La versión abierta permanece visible mientras se escribe. El usuario puede comparar
// las respuestas en disputa y copiar la variante que quiera conservar.
function continuidad() {
  const id = S.data.id;
  const key = 'extract:' + id;
  const copia = 'conflictos:' + key;
  const box = $('#continuidad'), estado = box.querySelector('span'), btn = box.querySelector('button');
  const versiones = box.querySelector('details');
  const sala = versiones.querySelector('div');
  let consultando = false, aviso = '', cambiado = false, anteriores = '';
  async function pintar() {
    const datos = await chrome.storage.local.get([copia, 'cloudSync']);
    const pendientes = datos[copia] || [];
    const guardando = datos.cloudSync?.dirty?.[key];
    const texto = aviso || (cambiado ? 'Hay cambios de otro dispositivo. Vuelve a abrir la tarea para revisarlos.' :
      guardando ? 'Guardado aquí · pendiente de sincronizar' : '');
    if (estado.textContent !== texto) estado.textContent = texto;
    btn.hidden = consultando || !(guardando || cambiado || aviso.includes('sincronizar'));
    btn.textContent = cambiado ? 'Volver a abrir' : 'Sincronizar';
    versiones.hidden = pendientes.length === 0;
    box.hidden = !texto && versiones.hidden;
    if (anteriores === JSON.stringify(pendientes)) return;
    anteriores = JSON.stringify(pendientes);
    sala.replaceChildren();
    for (const { cambio } of pendientes) {
      const entrada = document.createElement('pre');
      const valor = v => typeof v === 'string' ? v : JSON.stringify(v, null, 2);
      entrada.textContent = [cambio.campo.join(' › '), 'En este dispositivo', valor(cambio.aqui), 'En la nube', valor(cambio.nube)].join('\n');
      sala.append(entrada);
    }
  }
  versiones.querySelector('button').onclick = async () => {
    if (!confirm('¿Ya guardaste el texto que necesitas? Se quitarán las copias de esta comparación.')) return;
    const actuales = (await chrome.storage.local.get(copia))[copia] || [];
    if (JSON.stringify(actuales) === anteriores) await chrome.storage.local.remove(copia);
    await pintar();
  };
  const guardar = async () => {
    await Promise.all([guardarEdicion(), guardarRespuestas(), guardarJuego()]);
    await esperarGuardado(id);
  };
  if (globalThis.BYU_MOVIL) BYU_MOVIL.guardar = guardar;
  document.addEventListener('visibilitychange', () => { if (document.hidden) guardar().catch(fail); });
  window.addEventListener('pagehide', () => guardar().catch(fail));
  btn.onclick = async () => {
    await guardar();
    if (cambiado) { location.reload(); return; }
    consultando = true; aviso = 'Sincronizando…'; await pintar();
    try { await ask('cloud-sync', { reintentar: true }); aviso = ''; }
    catch { aviso = 'No se pudo sincronizar. Revisa la conexión.'; }
    finally { consultando = false; await pintar(); }
  };
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local') return;
    if (c[copia] || c.cloudSync) pintar();
    if (c[key]?.newValue) {
      const v = c[key].newValue;
      if (['campos','respuestas','encargo','archivo'].some(k => JSON.stringify(v[k]) !== JSON.stringify(S.data[k]) && JSON.stringify(v[k]) !== JSON.stringify(c[key].oldValue?.[k]))) {
        cambiado = true;
        pintar();
      }
    }
  });
  document.addEventListener('click', e => {
    if (!e.target.closest?.('#q-gen, #cam-go, #fix-go') || (versiones.hidden && !cambiado)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    versiones.open = true;
    box.scrollIntoView({ block: 'center' });
  }, true);
  let volver = false;
  document.addEventListener('click', e => { if (e.target.closest?.('#entrega a, #open-canvas')) volver = true; }, true);
  window.addEventListener('focus', async () => {
    if (!volver) return;
    volver = false; consultando = true; aviso = 'Comprobando entrega…'; await pintar();
    const visto = await loadTodoStatus().catch(() => false);
    aviso = !visto ? 'Canvas no pudo confirmar la entrega.' : S.todoStatus?.done ? 'Entrega confirmada por Canvas' : 'Sin entrega confirmada en Canvas';
    consultando = false; paintDue(); renderSteps(); await pintar();
  });
  pintar();
}

export // Una lectura de Canvas guardada antes de que la vista abriera la leccion real (sin el
// campo `lessonUrl`): se vuelve a extraer una vez, con la leccion dentro.
// Una lectura extraida con reglas anteriores (sin `lessonUrl`, o de otra version de la
// extraccion) se vuelve a extraer al abrirla: si el contenido cambia, Destacados y version
// corta se rehacen sobre el contenido bueno.
async function refreshOldReading() {
  if (S.data.lessonUrl !== undefined && S.data.extractV === EXTRACT_V) return;
  const ref = parseItemUrl(S.data.url);
  if (!ref || ref.kind !== 'pages') return;
  try {
    const fresh = await extractItem(ref);
    if (S.data.due && !fresh.due) fresh.due = S.data.due;
    const id = await saveExtract(fresh);
    S.data = await getExtract(id);
    S.esUnits = null; S.parsed = null;
    render();
  } catch (err) { console.warn('[BYU Companion] no se pudo refrescar la lectura:', err?.message); }
}

// Empezar de cero: fuera todo lo generado y lo trabajado de esta pagina (Destacados, version
// corta, material, preguntas, respuestas, entregable, calificacion), se vuelve a extraer de
// Canvas y se abre limpia, como si nunca se hubiera abierto. Las marcas de leida (por
// direccion) se conservan.
async function resetPage() {
  const btn = $('#reset-page');
  const ok = await confirmInline(btn, '¿Borrar todo lo generado y volver a extraer la página? Se pierden respuestas y entregable.');
  if (!ok) return;
  $('#menu').open = false;
  btn.disabled = true; btn.textContent = 'Extrayendo de nuevo…';
  try {
    const ref = parseItemUrl(S.data.url);
    let fresh;
    if (ref) fresh = await extractItem(ref);
    else { const page = await fetchPage(S.data.url, S.data.title); fresh = build({ url: S.data.url, title: page.title, kind: 'Lectura', meta: (S.data.meta || []).filter(([k]) => k === 'Curso' || k === 'Sitio'), sections: [{ title: 'Contenido', body: page.text }] }); }
    if (S.data.due && !fresh.due) fresh.due = S.data.due;
    await removeExtract(S.data.id);
    const id = await saveExtract(fresh);
    location.replace(`view.html?id=${encodeURIComponent(id)}`);
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Empezar de cero';
    note('No se pudo volver a extraer: ' + (err?.message || err));
  }
}

async function init() {
  const params = new URLSearchParams(location.search);
  // Volver a donde se vino: Avisos (un anuncio, una nota, un mensaje) o Tareas (lo demás).
  if (params.get('desde') === 'avisos') { const back = $('.bar .back'); if (back) { back.href = '../panel/panel.html#avisos'; back.lastChild.textContent = 'Avisos'; } }
  // Una lectura abierta desde el Material de una tarea vuelve a esa tarea (en el teléfono, al
  // paso donde estaba), no a la lista.
  else if (params.get('desde')) { const back = $('.bar .back'); if (back) { back.href = 'view.html?id=' + encodeURIComponent(params.get('desde')); back.lastChild.textContent = 'Tarea'; } }
  // Un mensaje de la bandeja tiene su propia vista.
  if (params.get('msg')) { wire(); await renderMessage(params.get('msg')); return; }
  const id = params.get('id') || '';
  S.hintsSeen = (await chrome.storage.local.get('hintsSeen')).hintsSeen || {};
  S.data = id ? await getExtract(id) : null;
  if (!S.data || !S.data.markdown) {
    // Sin extracto que mostrar: a la Memoria.
    if (!id) { location.replace('../library/library.html'); return; }
    for (const sel of ['.lang', '#out']) $(sel).hidden = true;
    throw new Error('Esta página ya no está guardada. Ábrela desde Guardado o vuelve a guardarla desde la página.');
  }
  // Para la metrica por tarea: cuando se abrio por primera vez (el fin es la descarga).
  if (!S.data.openedAt) { S.data.openedAt = Date.now(); updateExtract(S.data.id, { openedAt: S.data.openedAt }).catch(() => {}); }
  if (OUTLINE_KINDS.has(S.data.kind)) continuidad();
  document.title = S.data.title || 'Tarea';
  $('#doc-title').textContent = S.data.title || 'Tarea';
  // La dirección cruda arriba sobraba (30-11): "Abrir en Canvas" está en el menú •••.
  $('#doc-link').hidden = true;
  // En el teléfono, los "Rehacer" de las tarjetas van al menú ••• (30-11, pulido): se usan poco y en
  // cada cabecera eran ruido. Se listan al abrirlo, los de lo que se ve en ese momento.
  const REHACER = { 'brief-redo': 'Rehacer Destacados', 'mat-redo': 'Rehacer el material', 'short-redo': 'Rehacer la versión corta', 'lead-redo': 'Rehacer la guía para dirigir' };
  $('#menu').addEventListener('toggle', () => {
    const box = $('#menu-rehacer');
    if (!$('#menu').open || !box) return;
    const vis = Object.keys(REHACER).map((id) => document.getElementById(id)).filter((b) => b?.closest('.card')?.offsetParent);
    // Y lo del "•••" de Responder (en el teléfono no sale: dos ••• en la misma pantalla confundían).
    // Piden confirmación: se pregunta aquí mismo, en el menú (shared.js: confirmInline).
    const deTarjeta = [...document.querySelectorAll('.card-menu .sheet button[id]')].filter((b) => b.closest('.card')?.offsetParent);
    box.innerHTML = vis.map((b) => `<button data-rehacer="${b.id}">${REHACER[b.id]}</button>`).join('')
      + deTarjeta.map((b) => `<button data-tarjeta="${b.id}">${b.textContent}</button>`).join('')
      + (vis.length || deTarjeta.length ? '<hr />' : '');
    for (const x of box.querySelectorAll('[data-rehacer]')) x.addEventListener('click', () => { $('#menu').open = false; document.getElementById(x.dataset.rehacer)?.click(); });
    for (const x of box.querySelectorAll('[data-tarjeta]')) x.addEventListener('click', () => {
      const real = document.getElementById(x.dataset.tarjeta);
      if (!real) return;
      real.desde = x; real.click(); delete real.desde;
    });
  });
  // Los enlaces del texto (enunciado, Destacados, versión corta, guía, lo que dijo el grader) que van a
  // una página del curso o a una lección se abren aquí (02-12; materials.js: abrirDentro).
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('#out a[href], #brief a[href], #short a[href], #lead a[href], #feedback a[href]');
    // Los botones a Canvas ("Reportar asistencia", "Hacerlo en Canvas", "Ir al cuestionario") van a
    // Canvas: el 02-12 este atajo se los quedaba y no hacían nada. Un enlace a esta misma tarea, también.
    if (!a || a.classList.contains('btn') || e.defaultPrevented || e.metaKey || e.ctrlKey || !abreDentro(a.href, S.data?.url)) return;
    e.preventDefault();
    if (a.classList.contains('busy')) return;
    a.classList.add('busy');
    abrirDentro(a.href, a.textContent.trim()).catch((err) => note('No se pudo abrir: ' + (err?.message || err))).finally(() => a.classList.remove('busy'));
  });
  // El enlace a la página original, en el menú (salía en la ficha de datos del texto, quitada el 30-11).
  // En una lectura, la lección de verdad (la del Resource Center) si la hay; en un devocional, también el discurso.
  const original = S.data.lessonUrl || S.data.url || '';
  if (/^https?:/.test(original)) { const o = $('#open-canvas'); o.href = original; o.hidden = false; if (!/instructure\.com/.test(original)) o.textContent = 'Abrir el original'; }
  if (S.data.transcript?.url) { const t = $('#open-talk'); t.href = S.data.transcript.url; t.hidden = false; }
  wire();
  $('#reset-page')?.addEventListener('click', resetPage);
  render();
  // En el teléfono, la tarea en pasos desde el primer momento (pasos.js): sin ver antes la página
  // entera y luego recogerse.
  await montarPasosSiToca().catch((err) => console.warn('[BYU Companion] pasos:', err?.message));
  // El estado de entrega no depende del material: se pide a la vez (P2/P6). La vista
  // pinta la fecha con lo que sepa y la corrige al llegar.
  document.addEventListener('visibilitychange', () => {
    if (S.data?.kind !== 'Gathering' && S.data?.due) paintDue();
  });
  const status = loadTodoStatus().then(() => { renderReadMark(); paintDue(); if (OUTLINE_KINDS.has(S.data.kind)) renderSteps(); });
  renderReadMark();
  // Material primero (el briefing lo lee); luego el briefing; el desarrollo se genera
  // cuando Daniel lo pide; la rubrica aparece al calificar.
  if (S.data.kind === 'Gathering') {
    // Gathering: de que va la reunion, que preparar y reportar la asistencia.
    $('#out').hidden = true; $('.lang').hidden = true;
    await renderMaterials(false, 'Para el Gathering');
    await readAgenda();
    renderGatheringBrief();
    return;
  }
  if (S.data.kind === 'Cuestionario') {
    // Cuestionario: que evalua y con que se repasa. Sin texto debajo, sin desarrollo.
    $('#out').hidden = true; $('.lang').hidden = true;
    await renderMaterials(false, 'Para estudiar');
    renderQuizBrief();
    renderMock();
    return;
  }
  if (S.data.kind === 'Anuncio') {
    // Anuncio de la instructora: se transcriben sus videos y se dice si vale la pena verlos.
    // El anuncio entero, plegado y en español (30-11): Destacados ya dice lo que importa.
    plegarTexto('Anuncio completo');
    tituloEnPantalla(S.data.title).catch(() => {}); // y su título, en español (02-12)
    await ensureVideoTranscripts();
    renderAnnouncementBrief();
    return;
  }
  // Lo ya guardado se vuelve a mirar con la regla de ahora (07-12: la evaluación del curso de W07
  // quedó guardada como tarea).
  if (!S.data.tramite && S.data.kind !== 'Gathering' && TASK_KINDS.has(S.data.kind) && (isTramite(S.data.title) || esEncuestaExterna(S.data))) S.data.tramite = true;
  // Un tramite (encuesta, reporte, check-in) no lleva material ni desarrollo: una nota de
  // que piden y el boton para hacerlo en Canvas.
  if (S.data.tramite && TASK_KINDS.has(S.data.kind)) { renderTramite(); return; }
  // Lo opcional (practicas, vocabulario, listening): lo minimo, y un boton por si aun asi
  // quiere hacerlo; entonces se abre la vista completa que le toque.
  if (S.data.opcional && !S.data.tramite && !S.data.showFull) { renderOpcional(); return; }
  // En una tarea el enunciado original va plegado: lo que hace falta esta en Destacados.
  if (OUTLINE_KINDS.has(S.data.kind) && !S.data.tramite && !S.data.opcional) plegarTexto('Enunciado original');
  const isTask = OUTLINE_KINDS.has(S.data.kind) && !S.data.tramite && !S.data.opcional;
  if (isTask) { prep('material', S.data.materials && !S.data.materialsPartial ? 'done' : 'now'); prep('Destacados', S.data.briefing && S.data.briefingKind === 'task' ? 'done' : 'wait'); prep('preguntas', S.data.preguntas ? 'done' : 'wait'); }
  if (TASK_KINDS.has(S.data.kind)) await renderMaterials();
  if (isTask) prep('material', 'done');
  if (S.data.kind === 'Lectura' || S.data.kind === 'Devocional') { montarLector(); await refreshOldReading(); await ensureTranscript(); renderReadingBrief(); renderReadingLinks(); return; }
  // Las preguntas de Responder esperan a que los Destacados adjunten las lecciones que
  // mandan estudiar (P5): si ya estaban hechos, no esperan nada.
  const hadBrief = !!(S.data.briefing && S.data.briefingKind === 'task');
  if (isTask && !hadBrief) prep('Destacados', 'now');
  const briefP = renderBrief().then(() => { if (isTask) prep('Destacados', 'done'); });
  if (!hadBrief) await briefP;
  await status;
  // Un tramite (encuesta, reporte, check-in) no se desarrolla ni se califica: se hace en
  // Canvas en dos minutos. Lo opcional se marca para poder saltarlo.
  if (S.data.tramite || S.data.opcional) {
    $('#doc-title').insertAdjacentHTML('beforeend', ` <span class="flag">${S.data.tramite ? 'trámite' : 'opcional'}</span>`);
  }
  await refreshRubric();
  renderFeedback().catch((err) => console.warn('[BYU Companion] grader:', err?.message));
  // Vencida pero aun abierta en Canvas: es una tarea mas, con todo su desarrollo (la linea de
  // entrega dice hasta cuando la aceptan). Solo se pliega lo entregado o lo ya cerrado.
  const closed = closedNow();
  if ((S.todoStatus?.done || closed) && OUTLINE_KINDS.has(S.data.kind)) {
    // Ya entregada, o cerrada sin entregar: el desarrollo y la rubrica sobran. Si trabajo
    // aqui, puede verlos.
    const box = $('#outline');
    if (S.data.respuestas || S.data.campos || S.data.archivo || S.data.grading) {
      box.hidden = false;
      box.innerHTML = closed
        ? `<h2>Cerrada</h2><p class="wait">Venció y Canvas ya no la acepta. <button class="ghost" id="show-work">Ver lo que desarrollaste aquí</button></p>`
        : `<h2>Tarea entregada</h2><p class="wait">Ya la entregaste. <button class="ghost" id="show-work">Ver lo que desarrollaste aquí</button></p>`;
      $('#show-work').addEventListener('click', () => { renderResponder(); renderRubric(); });
    }
    return;
  }
  if (OUTLINE_KINDS.has(S.data.kind)) { if (isTask && !S.data.preguntas) prep('preguntas', 'now'); renderResponder().then(() => { if (isTask) { prep('preguntas', 'done'); setTimeout(() => { for (const k of ['material', 'Destacados', 'preguntas']) prep(k, null); }, 1500); } }); }
  else for (const k of ['material', 'Destacados', 'preguntas']) prep(k, null);
  renderRubric();
  renderSteps();
}

// Las extracciones de antes guardaban la rubrica sin niveles: se vuelve a leer de Canvas.
export async function refreshRubric() {
  if (!S.data.rubric?.length || S.data.rubric.some((r) => r.niveles?.length) || !S.data.courseId || !S.data.canvasId) return;
  try {
    const fresh = await extractItem({ origin: new URL(S.data.url).origin, courseId: S.data.courseId, kind: S.data.canvasKind, id: S.data.canvasId, url: S.data.url });
    if (fresh.rubric?.some((r) => r.niveles?.length)) {
      S.data.rubric = fresh.rubric; S.data.rubricEs = null;
      await updateExtract(S.data.id, { rubric: S.data.rubric, rubricEs: null });
    }
  } catch (err) { console.warn('[BYU Companion] rubrica:', err?.message); }
}

// El texto original, plegado al final (en una tarea, "Enunciado original"; en un anuncio, "Anuncio
// completo"): lo que hace falta ya está en Destacados.
function plegarTexto(etiqueta) {
  const fold = $('#docfold');
  fold.querySelector('summary > span').textContent = etiqueta;
  fold.hidden = false;
  $('#menu-lang').hidden = true; // el idioma del enunciado va en la cabecera de su sección
  // Se lee en español (Daniel, 30-11); Inglés, en la cabecera de la sección. Se traduce al
  // abrirlo, no antes: casi siempre ya está hecho (la computadora lo deja traducido con lo de
  // la semana) y, si no, en la computadora es gratis.
  S.lang = 'es';
  for (const x of document.querySelectorAll('[data-lang]')) x.classList.toggle('on', x.dataset.lang === S.lang);
  // El texto va dentro de la sección: así su cabecera (con el idioma) se queda arriba mientras se
  // lee, justo debajo de la barra del título (--barra: su alto).
  fold.append($('#out'));
  const alto = () => document.documentElement.style.setProperty('--barra', Math.round($('.bar').getBoundingClientRect().height) + 'px');
  alto(); window.addEventListener('resize', alto);
  const sync = async () => {
    $('#out').hidden = !fold.open;
    if (!fold.open || S.lang === 'en' || S.esUnits) return;
    $('#out').innerHTML = '<p class="wait">Traduciendo…</p>';
    if (!(await translateAll())) { S.lang = 'en'; for (const x of document.querySelectorAll('[data-lang]')) x.classList.toggle('on', x.dataset.lang === 'en'); }
    render();
  };
  fold.addEventListener('toggle', sync);
  sync();
}
