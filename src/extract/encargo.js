// El encargo para Claude Code (30-11, Daniel): una tarea que se entrega en PowerPoint o en Excel no
// se arma aquí. La extensión reúne todo (lo que pide la tarea, la rúbrica con sus niveles, las ideas
// de Daniel de Responder, el material, sus entregas anteriores que la tarea usa) y lo deja en un
// encargo para pegar en Claude Code, que hace el archivo bonito y profesional y lo comprueba. Así
// con las presentaciones (aquí no hay cómo armar un .pptx) y con los Excel (los armados aquí casi
// nunca salían bien: los hacía en Claude Code o a mano). Sin IA: el encargo se arma sin modelo.

import { api, canvasFetch } from '../core/canvas.js';
import { humanError } from '../core/errores.js';
import { getExtract, listExtracts, updateExtract } from '../core/library.js';
import { attachmentsOf, lessonMaterials } from '../core/materiales.js';
import { esArchivo, instructionsOf } from '../core/preparar.js';
import { getSettings } from '../core/settings.js';
import { shortName } from './campos.js';
import { answersForFill, flushAnswers } from './responder.js';
import { $, OUTLINE_KINDS, S, busy, escapeHtml, idle } from './shared.js';
import { icon } from '../ui/icons.js';
import { esExtra } from '../core/rubrica.js';

const formatosDe = (data) => ((data?.meta || []).find(([k]) => /formatos/i.test(k)) || [])[1] || '';
export const esPresentacion = (data) => /\bpptx?\b/i.test(formatosDe(data)) && !/\b(docx?|pdf)\b/i.test(formatosDe(data));
/** ¿Esta tarea se hace con un encargo para Claude Code? (presentación o Excel) */
export const paraClaudeCode = (data) => !!data && OUTLINE_KINDS.has(data.kind) && !data.tramite && (esPresentacion(data) || esArchivo(data));

const limpio = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
const extDe = (nombre, porDefecto) => (/\.(\w{2,5})(\?|$)/.exec(String(nombre || ''))?.[1] ? '.' + /\.(\w{2,5})(\?|$)/.exec(String(nombre))[1].toLowerCase() : porDefecto);
const corta = (t, n) => { t = String(t || '').trim(); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + ' […]' : t; };

/** El texto del encargo (puro: sin red ni página; probado en tests/run.mjs). */
export function textoEncargo(data, { respuestas = [], archivos = [], estudiante = '' } = {}) {
  const ppt = esPresentacion(data);
  const ext = ppt ? '.pptx' : '.xlsx';
  const quien = shortName(estudiante);
  const nombre = `${quien ? quien + ' - ' : ''}${limpio(data.title).slice(0, 80)}${ext}`;
  const vence = data.due ? new Date(data.due).toLocaleString('es', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }) : '';
  const puntos = ((data.meta || []).find(([k]) => /puntos/i.test(k)) || [])[1] || data.points || '';
  const equipo = /\bteam\b/i.test(data.markdown || '');
  const L = [];
  L.push(`# Encargo para Claude Code: ${data.title}`, '');
  L.push(`Hazme el archivo para entregar esta tarea de BYU-Pathway${data.course ? ` (${data.course})` : ''}, listo para subir a Canvas, con la mejor nota posible según la rúbrica de abajo.`, '');
  L.push(`- **Entregable:** ${ppt ? 'una presentación de PowerPoint (.pptx)' : 'una hoja de cálculo de Excel (.xlsx)'}, **en inglés** (el curso es en inglés; las ideas de Daniel están en español).`);
  L.push(`- **Nombre del archivo:** "${nombre}". Guárdalo en ~/Downloads.`);
  if (vence || puntos) L.push(`- **Entrega:** ${[vence, puntos ? `vale ${puntos} puntos` : ''].filter(Boolean).join(' · ')}.`);
  if (equipo) L.push('- **Es trabajo de equipo:** cada miembro sube el mismo archivo. Daniel quiere llegar con él hecho para compartirlo con su equipo.');
  if (archivos.length) {
    L.push('', '## Archivos que acompañan (en ~/Downloads)', '');
    for (const a of archivos) L.push(`- "${a.nombre}": ${a.que}.`);
  }
  L.push('', '## Lo que pide la tarea (original)', '');
  const secciones = (data.sections || []).filter((s) => String(s.body || '').trim() && !/r[úu]brica|rubric/i.test(s.title || '')); // la rúbrica va abajo, con sus niveles
  L.push(secciones.length ? secciones.map((s) => `### ${s.title}\n\n${String(s.body).trim()}`).join('\n\n') : (instructionsOf(data) || String(data.markdown || '').trim()));
  if ((data.rubric || []).length) {
    L.push('', '## Rúbrica (así se califica)', '');
    for (const r of data.rubric) {
      L.push(`- **${r.criterio}** (${r.puntos} pts${esExtra(r) ? ', crédito extra: opcional, no cuenta como falta' : ''})${r.detalle ? `: ${r.detalle}` : ''}`);
      for (const n of r.niveles || []) L.push(`  - ${n.nombre || ''} (${n.puntos} pts): ${n.texto || ''}`);
    }
  }
  if (respuestas.length) {
    L.push('', '## Las ideas de Daniel (de Responder, en español: úsalas, son lo suyo)', '');
    for (const p of respuestas) L.push(`- **${String(p.name || '').replace(/\s*→.*$/, '')}**\n  ${String(p.text || '').trim().replace(/\n/g, '\n  ')}`);
  }
  const adj = attachmentsOf(data);
  if (adj.length) {
    L.push('', '## Lo que adjuntó Daniel (úsalo tal cual)', '');
    for (const a of adj) L.push(`### ${a.title}`, '', corta(a.text, 8000), '');
  }
  const mat = lessonMaterials(data, 4);
  if (mat.length) {
    L.push('', '## Material de la semana (lo que enseña el curso: úsalo para el contenido y los términos)', '');
    for (const m of mat) L.push(`### ${m.title}`, '', corta(m.text, 6000), '');
  }
  L.push('', '## Cómo hacerlo', '');
  if (ppt) {
    L.push(
      '- Con python-pptx. Una diapositiva por cada una que pide la tarea, en su orden, con su contenido completo.',
      '- **Notas del presentador en cada diapositiva**: el guion que Daniel diría (60–120 palabras, natural, en inglés).',
      '- **Diseño profesional y coherente** con el negocio de la tarea: un tema (colores y fuentes) aplicado a todas, títulos claros, letra grande y legible, poco texto por diapositiva.',
      '- **Imágenes y gráficos** que ayuden al mensaje (formas, iconos, gráficos nativos de PowerPoint con los datos reales; nada decorativo de relleno).',
      '- **La misma transición sutil en todas las diapositivas** (python-pptx no la trae: añade el XML `<p:transition>`).',
      '- Los números salen de los archivos que acompañan; no inventes datos.'
    );
  } else {
    L.push(
      '- Con openpyxl, sobre la plantilla si la hay (consérvala: formatos, validaciones y listas; ojo, openpyxl borra las listas x14), con fórmulas de verdad donde la tarea las pide.',
      '- Gráficos y formato como los pide la tarea.',
      '- Ábrelo en el Excel real del Mac (AppleScript) para que calcule y comprueba los resultados y las comprobaciones de la plantilla; QuickLook no calcula.'
    );
  }
  L.push(
    '- Antes de terminar, revísalo contra la rúbrica criterio por criterio y dime qué nota sacaría en cada uno y qué falta (si falta algo que solo sé yo, pregúntamelo).',
    `- Ábrelo en ${ppt ? 'PowerPoint' : 'Excel'} en el Mac para comprobar que se ve bien, y dime dónde quedó.`
  );
  return L.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// Sus entregas anteriores que la tarea usa: una tarea de semanas antes cuyo nombre sale en esta
// ("break-even analysis" en W06 Slide Presentation → su Excel de W05). Se busca en lo guardado y se
// pide a Canvas su entrega (solo leer). Hasta tres.
async function previasDe(data) {
  // La tarea, sus Destacados y las lecciones de la semana: W06 nombra la W05 en "Prepare: Team Project".
  const texto = [data.markdown, data.briefing, ...(data.materials || []).filter((m) => m.kind === 'leccion').map((m) => m.text)].filter(Boolean).join('\n').toLowerCase();
  const hasta = Date.parse(data.due || '') || Date.now();
  const out = [];
  for (const e of await listExtracts()) {
    if (e.id === data.id || !['Tarea', 'Discusión'].includes(e.kind)) continue;
    if (e.dueAt && Date.parse(e.dueAt) >= hasta) continue;
    const nombre = String(e.title || '').split(':').slice(1).join(':').trim();
    if (nombre.length < 8 || !texto.includes(nombre.toLowerCase())) continue;
    const full = await getExtract(e.id).catch(() => null);
    if (!full?.canvasId || !full.courseId || !full.url) continue;
    try {
      const sub = await api(new URL(full.url).origin, `/courses/${full.courseId}/assignments/${full.canvasId}/submissions/self`);
      const nota = full.feedback?.score != null ? ` (nota ${full.feedback.score}${full.points ? ' de ' + full.points : ''})` : '';
      for (const a of sub?.attachments || []) out.push({ nombre: `${limpio(full.title)} - entrega de Daniel${extDe(a.display_name || a.filename, '')}`, url: a.url, que: `su entrega de «${full.title}»${nota}: de aquí salen los datos que la tarea pide` });
    } catch { /* sin entrega o sin red: el encargo sale igual */ }
    if (out.length >= 3) break;
  }
  return out;
}

/** Prepara el encargo (desde el botón de Responder). */
export async function prepararEncargo() {
  const btn = $('#q-gen'); const st = $('#q-st');
  if (btn) busy(btn, 'Preparando el encargo…');
  if (st) st.textContent = '';
  try {
    await flushAnswers({ escribir: true });
    const { studentName } = await getSettings();
    const archivos = (S.data.materials || []).filter((m) => m.kind === 'plantilla' && m.download)
      .map((m) => ({ nombre: `${limpio(S.data.title)} - plantilla${extDe(m.title || m.download, esPresentacion(S.data) ? '.pptx' : '.xlsx')}`, url: m.download, que: 'la plantilla del curso: úsala como base' }));
    archivos.push(...(await previasDe(S.data)));
    const texto = textoEncargo(S.data, { respuestas: answersForFill(), archivos, estudiante: studentName });
    S.data.encargo = { at: Date.now(), texto, archivos };
    await updateExtract(S.data.id, { encargo: S.data.encargo });
    if (btn) idle(btn);
    // Preparado: las preguntas se pliegan en una línea (se abren para cambiar algo; 02-12).
    const fold = $('#outline .qfold');
    if (fold) fold.open = false;
    pintarEncargo();
    $('#outline .post.encargo')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  } catch (err) {
    if (btn) idle(btn);
    if (st) st.textContent = 'No se pudo preparar el encargo: ' + humanError(err);
  }
}

// La tarjeta del encargo (02-12, Daniel: "se ve medio fea"): cabecera con su estado, qué es en una
// línea, los archivos como fichas, el botón y "Ver el encargo" discreto al lado.
function encargoHtml() {
  const e = S.data.encargo;
  if (!e) return '';
  const n = (e.archivos || []).length;
  const ppt = esPresentacion(S.data);
  const puntos = ((S.data.meta || []).find(([k]) => /puntos/i.test(k)) || [])[1];
  const que = [ppt ? 'Presentación de PowerPoint' : 'Hoja de Excel', puntos ? `${puntos} puntos` : '', 'en inglés'].filter(Boolean).join(' · ');
  const ext = (a) => (/\.(\w+)$/.exec(a.nombre)?.[1] || 'archivo').toLowerCase();
  const ficha = (a) => `<li class="enc-ficha"><span class="enc-ext x-${escapeHtml(ext(a).slice(0, 4))}">${escapeHtml(ext(a).toUpperCase())}</span><span class="enc-nom">${escapeHtml(a.nombre.replace(/\.\w+$/, ''))}</span></li>`;
  const fichas = n ? `<ul class="enc-fichas">${e.archivos.map(ficha).join('')}</ul>` : '';
  return `<div class="post encargo">
    <div class="enc-cab"><span class="enc-ico">${icon('terminal')}</span><div class="enc-tit"><h3>Encargo para Claude Code</h3><p class="enc-que">${escapeHtml(que)}</p></div><span class="enc-estado" id="enc-estado">Listo</span></div>
    ${fichas}
    <p class="btns enc-acc"><button class="primary" id="enc-copy">${icon('copy')}Copiar el encargo</button><button class="link" id="enc-ver">Ver el encargo</button></p>
    <p class="enc-nota" id="enc-st">Pégalo en Claude Code: hace el archivo y lo deja en Descargas.${n ? `<span class="solo-extension"> Al copiarlo se ${n === 1 ? 'baja el archivo' : `bajan los ${n} archivos`} que necesita.</span>` : ''}</p>
    <pre class="encargo-txt" id="enc-txt" hidden>${escapeHtml(e.texto)}</pre>
  </div>`;
}

// Bajar los archivos que acompañan (solo en la computadora: Claude Code está ahí).
async function bajarArchivos(st) {
  if (globalThis.BYU_MOVIL) return 0;
  let n = 0;
  for (const a of S.data.encargo?.archivos || []) {
    try {
      const r = await canvasFetch(a.url);
      if (!r.ok) throw new Error('respondió ' + r.status);
      const blob = await r.blob();
      const el = document.createElement('a');
      el.href = URL.createObjectURL(blob); el.download = a.nombre; el.click();
      setTimeout(() => URL.revokeObjectURL(el.href), 10000);
      n++;
    } catch (err) { if (st) st.textContent = `No se pudo bajar «${a.nombre}»: ${humanError(err)}`; }
  }
  return n;
}

/** Pinta (o repinta) el encargo al final de Responder, y ajusta su botón. */
export function pintarEncargo() {
  if (!paraClaudeCode(S.data)) return;
  const gen = $('#q-gen');
  if (gen) { gen.textContent = S.data.encargo ? 'Preparar el encargo de nuevo' : 'Preparar el encargo para Claude Code'; gen.classList.toggle('primary', !S.data.encargo); }
  const box = $('#outline');
  box?.querySelector('.post.encargo')?.remove();
  if (!S.data.encargo || !box) return;
  box.insertAdjacentHTML('beforeend', encargoHtml());
  $('#enc-ver')?.addEventListener('click', (e) => { const t = $('#enc-txt'); t.hidden = !t.hidden; e.currentTarget.textContent = t.hidden ? 'Ver el encargo' : 'Ocultar el encargo'; });
  $('#enc-copy')?.addEventListener('click', async (e) => {
    const b = e.currentTarget; const st = $('#enc-st'); const estado = $('#enc-estado');
    try { await navigator.clipboard.writeText(S.data.encargo.texto); } catch { if (st) st.textContent = 'No se pudo copiar: ábrelo con "Ver el encargo" y cópialo a mano.'; return; }
    b.classList.remove('primary');
    b.innerHTML = `${icon('copy')}Copiar otra vez`;
    if (estado) { estado.textContent = 'Copiado'; estado.classList.add('ok'); }
    if (st) st.textContent = 'Ahora pégalo en Claude Code.';
    const n = await bajarArchivos(st);
    if (n && st && /^Ahora/.test(st.textContent)) st.textContent = `Ahora pégalo en Claude Code. ${n === 1 ? 'El archivo que necesita ya está' : `Los ${n} archivos que necesita ya están`} en Descargas.`;
  });
}
