import { parseItemUrl } from '../core/canvas.js';
import { markDone } from '../core/canvas-write.js';
import { humanError } from '../core/errores.js';
import { listExtracts, updateExtract } from '../core/library.js';
import { isInstructionsTitle } from '../core/materiales.js';
import { MATERIALS_V, cleanTalkTitle, finishShort, prepararTranscripcion, readingBriefRequest, readingMaterials, readingShortRequest, repairShort } from '../core/preparar.js';
import { tituloEs, traducirTitulos } from '../core/titulos.js';
import { stream } from '../core/messaging.js';
import { getSettings } from '../core/settings.js';
import { renderMaterials } from './materials.js';
import { $, S, TASK_KINDS, escapeHtml, inline, materialsChangedNotice, mdToHtml, note, noteIfStale, render } from './shared.js';
import { autolink } from './task.js';
import { translateAll } from './translate.js';
import { icon } from '../ui/icons.js';

// ---------- Devocionales: la transcripcion del discurso es el contenido de verdad ----------

// La logica (buscar el discurso, traerlo, guardarlo) esta en core/preparar.js: Que toca la
// hace en segundo plano. Aqui solo se repinta si llego algo nuevo.
export async function ensureTranscript() {
  if (!(await prepararTranscripcion(S.data))) return;
  S.esUnits = null; S.parsed = null;
  render();
}

// ---------- Lecturas: idea principal, puntos clave y los enlaces que trae ----------

export async function renderReadingBrief(force = false) {
  const box = $('#brief');
  box.hidden = false;
  const tr = S.data.transcript;
  // Un devocional (02-12, Daniel): sin la línea aparte con título y orador ni la fecha; arriba, una
  // fila más con el mismo formato, "Devocional", con su título en español; sin "Para qué te sirve".
  const head = `<h2>Destacados <button class="act" id="brief-redo">Rehacer</button></h2>`;
  const titulo = tr ? (await tituloDevocional(tr)) || cleanTalkTitle(tr.title) : '';
  // El boton de "leida" vive aqui, a la vista, y no arriba en la barra donde se olvida. El original
  // y el discurso, en el menú ••• (30-11): aquí eran dos botones más que casi nunca se usan.
  const foot = '<p class="orig split"><span id="read-slot"></span></p>';
  if (S.data.briefing && S.data.briefingKind !== 'reading') force = true; // hecho con otro molde
  if (S.data.briefing && !force) {
    const b = readingBriefParse(S.data.briefing);
    if (tr) { b.devocional = titulo; b.sirve = ''; }
    box.innerHTML = head + readingBriefHtml(b) + foot;
    $('#brief-redo').addEventListener('click', () => renderReadingBrief(true));
    mountReadMark();
    S.onMaterialsChanged = noteMaterialsChanged;
    noteIfStale();
    // Una pasarela CON lecciones dentro es lectura de esas lecciones (su version corta es lo
    // que hay que estudiar); "preparacion" plegada es solo la que no trae contenido propio.
    const bridge = b.tipo === 'preparación' && !(S.data.lessons || []).length;
    $('#short').hidden = true;
    if (bridge) markPrep(); else if (isInstructionsTitle(S.data.title)) markInstructions(); else renderShort(force);
    return;
  }
  box.innerHTML = head + '<p class="wait">Leyendo…</p>' + foot;
  $('#brief-redo').addEventListener('click', () => renderReadingBrief(true));
  mountReadMark();
  const settings = await getSettings();
  let text = '';
  stream(
    readingBriefRequest(S.data, settings),
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { box.querySelector('.wait').textContent = 'No se pudo resumir.'; return; } S.data.briefing = text; S.data.briefingKind = 'reading'; S.data.short = ''; await updateExtract(S.data.id, { briefing: text, briefingKind: 'reading', short: '' }); renderReadingBrief(); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo resumir: ' + humanError(e); }
    }
  );
}

// El título del discurso en español: el que ya trae la versión corta («…»), el guardado o, si no,
// traducido una vez (core/titulos.js) y vuelve a pintar Destacados.
async function tituloDevocional(tr) {
  const en = cleanTalkTitle(tr.title);
  const deCorta = /«([^»\n]{3,120})»/.exec(String(S.data.short || '').slice(0, 600))?.[1];
  if (deCorta) return deCorta.trim();
  const ya = await tituloEs(en).catch(() => '');
  if (ya) return ya;
  traducirTitulos([en]).then((n) => { if (n && S.data.briefing) renderReadingBrief(); }).catch(() => {});
  return '';
}

// ---------- La version corta: lo que se lee en vez de la leccion ----------

// Se genera una vez y se guarda con la lectura (`short`). La leccion completa queda
// plegada debajo, con su barra de idioma, por si hace falta el original. Lo que la IA lee
// (la pagina y las lecciones que siguen en "Para estudiar") lo decide core/preparar.js.
export async function renderShort(force = false) {
  const box = $('#short');
  if (!box) return;
  box.hidden = false;
  const paint = (md) => {
    box.innerHTML = `<h2>Versión corta <button class="act" id="short-redo">Rehacer</button></h2><div class="doc short">${mdToHtml(repairShort(md, S.data))}</div><details class="full"><summary>Lección completa (inglés · español)</summary></details>`;
    $('#short-redo').addEventListener('click', () => renderShort(true));
    const d = box.querySelector('details.full');
    const sync = () => { $('#out').hidden = !d.open; $('.lang').hidden = !d.open; };
    d.addEventListener('toggle', sync);
    sync();
  };
  if (S.data.short && !force) { paint(S.data.short); return; }
  box.innerHTML = '<h2>Versión corta</h2><p class="wait">Resumiendo la lección…</p>';
  $('#out').hidden = true; $('.lang').hidden = true;
  const settings = await getSettings();
  let text = '';
  stream(
    readingShortRequest(S.data, settings),
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = finishShort((r?.text ?? text).trim(), S.data); if (!text) { box.querySelector('.wait').textContent = 'No se pudo resumir.'; $('#out').hidden = false; $('.lang').hidden = false; return; } S.data.short = text; await updateExtract(S.data.id, { short: text }); paint(text); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo resumir: ' + humanError(e); $('#out').hidden = false; $('.lang').hidden = false; }
    }
  );
}

// Una pagina de preparacion (repite la tarea, manda a leer otras) no merece ni tiempo ni
// espacio: tarjeta minima y texto plegado. La marca de leida la pone Daniel, nunca sola:
// marcarla aqui la sacaba de la lista sin que hubiera leido lo que la pagina manda leer.
export async function markPrep() {
  $('#out').hidden = true;
  if (!$('#prep-show')) {
    const p = document.createElement('p');
    p.className = 'wait';
    p.innerHTML = 'Es una página de preparación: no enseña contenido propio; lo que manda leer está en Material. <button class="ghost" id="prep-show">Ver el texto en español</button>';
    $('#brief').appendChild(p);
    // En español, como las demás lecturas (02-12, Daniel: salía en inglés); Inglés, en el menú •••.
    $('#prep-show').addEventListener('click', async () => {
      p.remove();
      const out = $('#out');
      out.hidden = false;
      for (const l of document.querySelectorAll('.lang')) l.hidden = false;
      if (!S.esUnits) out.innerHTML = '<p class="wait">Traduciendo…</p>';
      const ok = !!S.esUnits || await translateAll().catch(() => false);
      S.lang = ok ? 'es' : 'en';
      for (const x of document.querySelectorAll('[data-lang]')) x.classList.toggle('on', x.dataset.lang === S.lang);
      render();
    });
  }
  await paintReadMark();
}

// Las instrucciones paso a paso de una tarea (Excel) no se resumen: un paso que falta es un
// punto menos. Se leen enteras (ingles o espanol) y se apunta a la tarea.
export async function markInstructions() {
  $('#out').hidden = false; $('.lang').hidden = false;
  if ($('#instr-note')) return;
  const name = S.data.title.replace(/^.*?instructions?\s*[-–:]\s*/i, '').trim().toLowerCase();
  const hit = name ? (await listExtracts()).find((e) => (e.title || '').trim().toLowerCase() === name) : null;
  const p = document.createElement('p');
  p.className = 'wait'; p.id = 'instr-note';
  p.innerHTML = `Son las instrucciones paso a paso de una tarea: se leen enteras, sin versión corta.${hit ? ` La tarea: <a href="view.html?id=${encodeURIComponent(hit.id)}">${escapeHtml(hit.title)}</a>.` : ''}`;
  $('#brief').appendChild(p);
  await paintReadMark();
}

// Cuando el material cambia (x o Incluir), lo derivado ya no vale: se avisa donde se lee,
// con su boton, en vez de obligar a subir a buscar Rehacer.
export function noteMaterialsChanged() {
  materialsChangedNotice(async () => { S.data.short = ''; await updateExtract(S.data.id, { short: '' }); renderReadingBrief(true); }, 'El material cambió: Destacados y versión corta se hicieron con el anterior.');
}

export function readingBriefParse(text) {
  const out = { tipo: 'lectura', idea: '', claves: [], sirve: '' };
  let mode = null;
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = /^\**\s*Tipo\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.tipo = /prepar/i.test(m[1]) ? 'preparación' : 'lectura'; continue; }
    if ((m = /^\**\s*Idea\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.idea = m[1]; mode = 'idea'; continue; }
    if (/^\**\s*Claves\s*:?\**\s*:?/i.test(line)) { mode = 'claves'; continue; }
    if ((m = /^\**\s*Sirve\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.sirve = m[1]; mode = 'sirve'; continue; }
    if (/^[-•*]\s+/.test(line)) { out.claves.push(line.replace(/^[-•*]\s+/, '')); continue; }
    if (mode === 'idea') out.idea += ' ' + line; else if (mode === 'sirve') out.sirve += ' ' + line;
  }
  return out;
}

export function readingBriefHtml(out) {
  if (!out.idea && !out.claves.length) return `<p>${escapeHtml(out.idea || '')}</p>`;
  if (out.tipo === 'preparación') {
    return `<dl><dt>Preparación</dt><dd><p>${inline(out.idea.trim())}</p>${out.claves.length ? `<ul>${out.claves.slice(0, 4).map((c) => `<li>${inline(c)}</li>`).join('')}</ul>` : ''}</dd></dl>`;
  }
  return `<dl>${out.devocional ? `<dt>Devocional</dt><dd><p>«${escapeHtml(out.devocional)}»</p></dd>` : ''}${out.idea ? `<dt>Idea principal</dt><dd><p>${inline(out.idea.trim())}</p></dd>` : ''}${out.claves.length ? `<dt>Puntos clave</dt><dd><ul>${out.claves.map((c) => `<li>${inline(c)}</li>`).join('')}</ul></dd>` : ''}${out.sirve ? `<dt>Para qué te sirve</dt><dd><p>${inline(out.sirve.trim())}</p></dd>` : ''}</dl>`;
}

export async function renderReadingLinks(force = false) {
  // Que enlaces cuentan y cuales van a un clic lo decide core/preparar.js (readingMaterials);
  // Que toca ya lo deja hecho. Aqui solo se rehace si falta, es viejo o se pide.
  if (force || !Array.isArray(S.data.materials) || S.data.materialsV !== MATERIALS_V) {
    // Que se note que trabaja: si el resultado es el mismo, sin esto parece que no hizo nada.
    const box = $('#materials');
    box.hidden = false;
    box.innerHTML = '<h2>Para estudiar</h2><p class="wait">Reuniendo lo que manda estudiar…</p>';
    await readingMaterials(S.data);
  }
  // Si la página no manda a nada que estudiar, la tarjeta no aparece, aunque haya algún extra
  // a un clic (Daniel, 22-09: un recuadro que solo dice que no hay nada sobra).
  if (!(S.data.materials || []).some((m) => !m.optional)) { const box = $('#materials'); box.hidden = true; box.innerHTML = ''; return; }
  S.onMaterialsChanged = noteMaterialsChanged;
  await renderMaterials(false, 'Para estudiar', () => renderReadingLinks(true));
}

// ---------- Lecturas: marcar como leida (solo en la extension, sin tocar Canvas) ----------


export async function renderReadMark() {
  // Las tareas no se "marcan": se entregan. Salvo los tramites y opcionales, que Canvas no
  // siempre registra (encuestas externas) y se dan por listos a mano.
  if ((TASK_KINDS.has(S.data.kind) && !S.data.tramite && !S.data.opcional) || !S.data.url) return;
  // Se llama mas de una vez (al abrir y al llegar el estado de entrega): un solo boton.
  if (S.readBtn) { mountReadMark(); await paintReadMark(); return; }
  S.readBtn = document.createElement('button');
  S.readBtn.addEventListener('click', async () => {
    const marks = (await chrome.storage.local.get('readMarks')).readMarks || {};
    // La pagina de Canvas y la leccion real del Resource Center se marcan juntas.
    const urls = [S.data.url, S.data.lessonUrl].filter(Boolean);
    const on = !marks[S.data.url];
    if (!on) for (const u of urls) delete marks[u]; else for (const u of urls) marks[u] = Date.now();
    await chrome.storage.local.set({ readMarks: marks });
    paintReadMark();
    // El mismo clic en Canvas ("Mark done"), para que el modulo quede completo alla tambien.
    const ref = parseItemUrl(S.data.url);
    if (ref && ref.kind === 'pages') markDone(ref.origin, ref.courseId, S.data.url, on).catch((err) => note('No se pudo marcar en Canvas: ' + humanError(err)));
  });
  mountReadMark();
  await paintReadMark();
}

// La tarjeta de Destacados se vuelve a pintar entera; el boton se recoloca cada vez.
export function mountReadMark() {
  const slot = $('#read-slot');
  if (S.readBtn && slot && S.readBtn.parentNode !== slot) slot.replaceChildren(S.readBtn);
}

// Refleja siempre lo guardado: tambien cuando la pagina se marca sola (preparacion).
export async function paintReadMark() {
  if (!S.readBtn) return;
  const marks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  const on = !!marks[S.data.url];
  const ann = S.data.kind === 'Anuncio';
  const opt = (S.data.opcional && !S.data.showFull) || S.data.tramite;
  S.readBtn.textContent = on ? (ann ? '✓ Visto' : opt ? '✓ Lista' : '✓ Marcada como leída') : (ann ? 'Marcar como visto' : opt ? 'Marcar como lista' : 'Marcar como leída');
  // En un trámite lo azul es hacerlo en Canvas; marcarlo va después, sin destacar.
  S.readBtn.classList.toggle('primary', !on && !S.data.tramite);
  S.readBtn.title = on ? 'Pulsa para desmarcarla' : '';
}
