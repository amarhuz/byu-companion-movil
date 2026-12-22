import { api, getFeedback } from '../core/canvas.js';
import { humanError } from '../core/errores.js';
import { parseJson } from '../core/prompts.js';
import { getExtract, listExtracts, updateExtract } from '../core/library.js';
import { ask, stream } from '../core/messaging.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { deliveryFresh, partsForGrading, partsForFix, applyFixed, renderCampos, translateCampos } from './campos.js';
import { planMaterials } from './responder.js';
import { lessonMaterials } from '../core/preparar.js';
import { $, OUTLINE_KINDS, S, busy, escapeHtml, flash, idle, inline, note, openDone, render, slug } from './shared.js';
import { currentMarkdown, translateAll } from './translate.js';
import { icon } from '../ui/icons.js';
import { vigentePara } from '../core/avance.js';
import { renderSteps } from './task.js';
import { renderEntrega } from './entrega.js';
import { paraClaudeCode } from './encargo.js';
import { esExtra, lineaCompleta, notaDe } from '../core/rubrica.js';

// ---------- Rúbrica como lista de comprobación ----------

// La rubrica se ensena como la usa el grader: cada criterio con sus niveles en fila. Tras
// calificar, el nivel elegido queda resaltado y, solo si no es el maximo, una nota de
// que falta. Sin casillas manuales: la nota la pone la calificacion.
// Tras la nota va Entregar (entrega.js): se repinta con ella, porque cambia con lo mismo.
export async function renderRubric() {
  try { await pintarRubrica(); } finally { renderEntrega(); renderSteps(); }
}

async function pintarRubrica() {
  const box = $('#rubric');
  const rub = S.data.rubric || [];
  // Presentación o Excel: la rúbrica va en el encargo y Claude Code se califica con ella (30-11).
  if (!rub.length || paraClaudeCode(S.data)) { box.hidden = true; return; }
  box.hidden = false;
  await ensureRubricEs();
  const g = S.data.grading || null;
  const rowOfGrade = (i) => (g && g.rows.find((x) => x.i === i)) || null;
  const canGrade = OUTLINE_KINDS.has(S.data.kind);
  // Con plantilla, solo se califica un entregable generado y al dia; sin plantilla, las partes.
  // Se califica el entregable traducido y al dia; si cambio el espanol, hay que traducir.
  const ready = deliveryFresh();
  const why = !ready ? (S.data.delivery ? 'Cambiaste texto: vuelve a traducir el entregable para calificarlo.' : S.data.preguntas?.modo === 'archivo' ? 'Cuando crees el archivo, aquí se califica.' : 'Cuando traduzcas el entregable, aquí se califica.') : '';
  // Corregido y traducido después de estimarla: la nota es de la versión de antes.
  const vieja = !!g && !vigentePara(S.data, g);
  const gradeBtn = canGrade ? `<button class="${g && !vieja ? 'act' : 'primary'}" id="grade-go" ${ready ? '' : 'disabled'}>${g ? 'Estimar de nuevo' : 'Estimar la nota'}</button>` : '';
  // Si la rubrica se abrio "para verla", se puede volver a plegar.
  const hideBtn = canGrade && !g && renderRubric.peek ? '<button class="ghost" id="rub-hide">Ocultar la rúbrica</button>' : '';
  // Hasta que Daniel califica, la rubrica queda plegada: el boton y un vistazo opcional.
  if (canGrade && !g && !renderRubric.peek) {
    box.innerHTML = `<h2>Cómo te califican</h2><p class="wait">${why || 'El grader elige un nivel por criterio; aquí verás cuál y por qué.'}</p><p>${gradeBtn} <button class="ghost" id="rub-peek">Ver la rúbrica</button></p><p class="wait" id="grade-st" hidden></p>`;
    $('#grade-go').addEventListener('click', grade);
    $('#rub-peek').addEventListener('click', () => { renderRubric.peek = true; renderRubric(); });
    return;
  }
  // Cada criterio, una línea: el nombre y sus puntos; si no llega al máximo, debajo lo que falta.
  // Sus niveles, al tocarlo (antes estaban todos abiertos y la nota quedaba al fondo: 30-11).
  // Viendo la rúbrica sin calificar, abiertos.
  // El crédito extra (08-12) no es algo que falte: sin color de aviso ni nota de lo que falta, y
  // aparte, plegado bajo "Puntos extra (opcionales)".
  const fila = (r, i) => {
    const es = S.data.rubricEs[i] || {};
    const gr = rowOfGrade(i);
    const extra = esExtra(r);
    const levels = r.niveles || [];
    const chosen = gr ? levels.findIndex((n) => +n.puntos === +gr.got) : -1;
    const cells = levels.map((n, k) => `<div class="lvl ${k === chosen ? (+n.puntos >= +r.puntos ? 'hit full' : extra ? 'hit extra' : 'hit') : ''}"><div class="lh"><b>${k === chosen ? '✓ ' : ''}${escapeHtml(n.nombre || '')}</b><span>${escapeHtml(n.puntos)} pts</span></div><p>${escapeHtml(es.niveles?.[k] || n.texto)}</p></div>`).join('');
    const part = gr && gr.got < gr.max && !extra;
    const ganado = gr && gr.got >= gr.max;
    const note = part && gr.comment ? `<p class="note">${escapeHtml(gr.comment)}</p>` : '';
    const score = gr ? `<span class="score ${part ? 'part' : ganado ? 'full' : ''}">${gr.got} / ${gr.max}</span>` : `<span class="score">${escapeHtml(r.puntos)} pts</span>`;
    const detalle = es.detalle?.trim() ? `<p class="cd">${escapeHtml(es.detalle)}</p>` : '';
    return `<details class="crit${gr ? (part ? ' part' : ganado ? ' full' : ' extra') : ''}"${g ? '' : ' open'}><summary><div class="ch"><span class="ct">${ganado ? '✓ ' : ''}${escapeHtml(es.criterio || r.criterio)}</span>${score}</div>${note}</summary>${detalle}${cells ? `<div class="lvls">${cells}</div>` : ''}</details>`;
  };
  const nota = notaDe(rub, g);
  const extras = rub.map((r, i) => (esExtra(r) ? fila(r, i) : '')).join('');
  const rows = rub.map((r, i) => (esExtra(r) ? '' : fila(r, i))).join('')
    + (extras ? `<details class="extras"${g ? '' : ' open'}><summary>Puntos extra (opcionales)${nota ? ` · ${nota.extraGot} de ${nota.extraMax}` : ''}</summary>${extras}</details>` : '');
  // Es una estimacion de la extension, no la nota: "Estimación" lo dice (el parentesis que lo
  // explicaba sobraba, 25-09), y cuando llega la real se comparan (renderFeedback). Con todo al
  // maximo, el comentario ("Nada: está completo.") repetiria lo que dice la linea de abajo.
  const full = !!nota && nota.got >= nota.max;
  // La nota, arriba (Daniel, 30-11: había que bajar hasta el fondo para verla): la cifra grande y,
  // si falta algo, qué falta en una línea. Debajo, el botón de corregir; los criterios, después.
  const total = g ? `<div class="resumen ${vieja ? 'vieja' : full ? 'full' : 'part'}"><p class="cifra"><strong>${nota.got}</strong> de ${nota.max}${nota.extraGot ? ` <span class="mas">+${nota.extraGot} extra</span>` : ''}</p><p class="que">${vieja ? (ready ? 'Versión anterior. Estima de nuevo.' : 'Estimación de la versión anterior.') : full ? lineaCompleta(nota) : escapeHtml(nota.comment || 'Algún criterio no llega al máximo.')}</p></div>` : '';
  const short = g && g.rows.some((r) => r.got < r.max && !esExtra(rub[r.i]));
  // Un archivo de Excel no se corrige por campos: se vuelve a crear desde Responder.
  const canFix = !S.data.archivo;
  // Descargar y subir van después, en Entregar (entrega.js).
  const log = S.data.fixLog && (!g || S.data.fixLog.at > (g.at || 0)) ? `<div class="fixlog"><b>Corregido:</b><ul>${S.data.fixLog.items.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>` : '';
  const arreglo = short && canGrade && !vieja ? (canFix ? fixHtml() : '<p class="fix">Para subirla, ajusta tu respuesta en Responder y pulsa «Crear el archivo de nuevo».</p>') : '';
  box.innerHTML = `<h2>${g ? 'Nota estimada' : 'Cómo te califican'} ${gradeBtn}${hideBtn}</h2><p class="wait" id="grade-st" hidden></p>${why ? `<p class="wait">${why}</p>` : ''}${total}${log}${arreglo}<div class="crits">${rows}</div>`;
  $('#grade-go')?.addEventListener('click', grade);
  $('#rub-hide')?.addEventListener('click', () => { renderRubric.peek = false; renderRubric(); });
  $('#fix-go')?.addEventListener('click', () => fix());
  $('#fix-send')?.addEventListener('click', () => fix($('#fix-answers').value.trim()));
}

// Rubrica en espanol (criterios, detalle y niveles), traducida en local una sola vez.
// Está traducida si casa con la rúbrica (mismos criterios y niveles) y algo cambió del inglés. Si la
// traducción falla (o vuelve igual), se usa el inglés en pantalla pero no se guarda: se reintenta al
// abrirla (07-12: la de W06 quedó guardada en inglés y la nota del grader salía en inglés).
const rubricaEsLista = (rub, es) => Array.isArray(es) && es.length === rub.length && es.every((e, i) => (e?.niveles || []).length === (rub[i].niveles || []).length) && es.some((e, i) => e.criterio !== rub[i].criterio || (e.niveles || []).some((t, k) => t !== rub[i].niveles[k]?.texto));
export async function ensureRubricEs({ aviso = true } = {}) {
  const rub = S.data.rubric || [];
  if (!rub.length || rubricaEsLista(rub, S.data.rubricEs)) return;
  const box = $('#rubric');
  if (aviso && box) box.innerHTML = '<h2>Cómo te califican</h2><p class="wait">Traduciendo la rúbrica…</p>';
  const enIngles = () => rub.map((r) => ({ criterio: r.criterio, detalle: r.detalle, niveles: (r.niveles || []).map((n) => n.texto) }));
  try {
    const texts = rub.flatMap((r) => [r.criterio, r.detalle, ...(r.niveles || []).map((n) => n.texto)]);
    const out = await ask('translate-many', { texts, from: 'en', target: 'es' });
    let k = 0;
    const es = rub.map((r) => ({ criterio: out[k++] || r.criterio, detalle: out[k++] || r.detalle, niveles: (r.niveles || []).map((n) => out[k++] || n.texto) }));
    if (!rubricaEsLista(rub, es)) { S.data.rubricEs = enIngles(); return; }
    S.data.rubricEs = es;
    await updateExtract(S.data.id, { rubricEs: es });
  } catch { S.data.rubricEs = enIngles(); }
}

// Comentarios anteriores del grader en este curso (de la Memoria): con ellos, la
// calificacion proyectada se parece mas a la real.
export async function graderHistory() {
  const norm = (c) => String(c || '').replace(/\s|-/g, '').toUpperCase().slice(0, 5);
  const out = [];
  for (const e of await listExtracts()) {
    if (e.id === S.data.id || norm(e.course) !== norm(S.data.course)) continue;
    const full = await getExtract(e.id);
    for (const c of full?.feedback?.comments || []) out.push({ task: e.title, score: full.feedback.score, points: full.points, text: c.text });
    if (out.length >= 4) break;
  }
  return out;
}

// ---------- Lo que dijo el grader: nota real, rubrica marcada y comentarios ----------

// Solo tareas calificadas por una persona. Se lee de Canvas al abrir, se guarda en la
// extraccion (asi queda en la Memoria) y se marca como vista a mano, como los anuncios.
export async function renderFeedback() {
  if (!OUTLINE_KINDS.has(S.data.kind) || !S.data.courseId || !S.data.canvasId) return;
  const origin = new URL(S.data.url).origin;
  let assignmentId = S.data.canvasId;
  if (S.data.canvasKind === 'discussion_topics') { const d = await api(origin, `/courses/${S.data.courseId}/discussion_topics/${S.data.canvasId}`); assignmentId = d.assignment_id; }
  if (!assignmentId) return;
  const fb = await getFeedback(origin, S.data.courseId, assignmentId);
  if (!fb || !fb.human || (!fb.comments.length && !fb.rubric)) return;
  // Comentarios en espanol (traduccion local), una vez.
  // Se retraduce si es nueva o si la guardada perdio los parrafos (version anterior).
  const nl = (t) => (String(t || '').match(/\n/g) || []).length;
  const stale = !S.data.feedback?.commentsEs || S.data.feedback.gradedAt !== fb.gradedAt || fb.comments.some((c, k) => nl(c.text) !== nl(S.data.feedback.commentsEs[k]));
  if (fb.comments.length && stale) {
    // Linea a linea, para que la traduccion conserve los parrafos del grader.
    try {
      const lines = fb.comments.flatMap((c, k) => c.text.split('\n').map((l) => ({ k, l })));
      const todo = lines.filter((x) => x.l.trim());
      const out = await ask('translate-many', { texts: todo.map((x) => x.l), from: 'en', target: 'es' });
      let j = 0;
      const es = fb.comments.map(() => []);
      for (const x of lines) es[x.k].push(x.l.trim() ? (out[j++] || x.l) : '');
      fb.commentsEs = es.map((a) => a.join('\n'));
    } catch { fb.commentsEs = null; }
  } else fb.commentsEs = S.data.feedback?.commentsEs || null;
  S.data.feedback = fb;
  await updateExtract(S.data.id, { feedback: fb });
  const box = $('#feedback');
  box.hidden = false;
  const key = 'grade:' + (fb.submissionId || '');
  const marks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  // La rúbrica, en español (también en las tareas de encargo, que no muestran la nota estimada).
  await ensureRubricEs({ aviso: false }).catch(() => {});
  // Como en la nota estimada (07-12, Daniel: en el teléfono se perdía el formato): primero lo que
  // perdió puntos, con su nivel y qué significa; lo que sacó completo, plegado en una línea. Sin el
  // código del curso ("PS 04.06.08:"). El comentario, en párrafos y con sus enlaces tocables.
  const nombreNivel = (n) => ({ good: 'Bien', fair: 'Regular', 'not yet': 'Aún no', zero: 'Cero', excellent: 'Excelente', proficient: 'Bien' })[String(n || '').trim().toLowerCase()] || n || '';
  const limpia = (t) => String(t || '').replace(/\bPS\s*\d+(?:\.\d+)*\s*:\s*/i, '');
  // El crédito extra que no ganó no es "perdido" (08-12): va aparte, plegado y sin color de aviso.
  const filas = (S.data.rubric || []).map((r, i) => {
    const a = fb.rubric?.[r.id];
    if (!a) return null;
    const es = S.data.rubricEs?.[i] || {};
    const extra = esExtra(r);
    const k = (r.niveles || []).findIndex((n) => n.id === a.rating_id);
    const nivel = k >= 0 ? k : (r.niveles || []).findIndex((n) => +n.puntos === +a.points);
    const full = +a.points >= +r.puntos;
    const que = !full && !extra && nivel >= 0 ? (es.niveles?.[nivel] || r.niveles[nivel].texto) : '';
    const nombre = !full && !extra && nivel >= 0 ? nombreNivel(r.niveles[nivel].nombre) : '';
    const html = `<li><span class="c">${escapeHtml(limpia(es.criterio || r.criterio))}</span><span class="g ${full ? 'full' : extra ? 'extra' : 'part'}">${a.points ?? '–'} / ${r.puntos}${nombre ? ' · ' + escapeHtml(nombre) : ''}</span>${que ? `<span class="note">${escapeHtml(que)}</span>` : ''}${a.comments ? `<span class="note">${escapeHtml(a.comments)}</span>` : ''}</li>`;
    return { full, extra, got: +a.points || 0, max: +r.puntos || 0, html };
  }).filter(Boolean);
  const perdidos = filas.filter((f) => !f.full && !f.extra);
  const completos = filas.filter((f) => f.full && !f.extra);
  const extras = filas.filter((f) => f.extra);
  const suma = (k) => extras.reduce((n, f) => n + f[k], 0);
  const rows = (perdidos.length ? `<ul class="fbr">${perdidos.map((f) => f.html).join('')}</ul>` : '')
    + (completos.length ? `<details class="fbr-ok"${perdidos.length ? '' : ' open'}><summary>Al máximo: ${completos.length} criterio${completos.length > 1 ? 's' : ''}</summary><ul class="fbr">${completos.map((f) => f.html).join('')}</ul></details>` : '')
    + (extras.length ? `<details class="fbr-ok fbr-extra"><summary>Puntos extra (opcionales): ${suma('got')} de ${suma('max')}</summary><ul class="fbr">${extras.map((f) => f.html).join('')}</ul></details>` : '');
  const parrafos = (t) => String(t || '').split(/\n+/).map((s) => s.trim()).filter(Boolean)
    .map((s) => `<p>${escapeHtml(s).replace(/(https?:\/\/[^\s<]+[^\s<.,;:)])/g, '<a href="$1" target="_blank" rel="noreferrer">$1</a>')}</p>`).join('');
  const comments = fb.comments.map((c, k) => `<div class="cm"><div class="who">${escapeHtml(c.by)}${c.at ? ' · ' + new Date(c.at).toLocaleDateString('es', { day: 'numeric', month: 'short' }) : ''}</div>${parrafos(fb.commentsEs?.[k] || c.text)}${fb.commentsEs?.[k] ? `<details><summary>En inglés</summary>${parrafos(c.text)}</details>` : ''}</div>`).join('');
  // Calibracion: la estimacion de la extension frente a la nota real, para saber cuanto fiarse.
  // Con el extra incluido, que es como lo suma Canvas.
  const n = vigentePara(S.data, S.data.grading) ? notaDe(S.data.rubric, S.data.grading) : null;
  const estimada = n ? n.got + n.extraGot : null;
  const est = estimada != null && fb.score != null ? `<p class="que">La estimación fue ${estimada}${Math.abs(estimada - fb.score) <= 1 ? ': acertó' : estimada > fb.score ? ': se pasó de optimista' : ': se quedó corta'}.</p>` : '';
  // La nota, grande y arriba, como la estimada (30-11).
  const full = fb.score != null && S.data.points && +fb.score >= +S.data.points;
  const conExtra = extras.length && suma('got') ? `<p class="que">Con ${suma('got')} de puntos extra.</p>` : '';
  box.innerHTML = `<h2>Nota del grader</h2><div class="resumen ${full ? 'full' : 'part'}"><p class="cifra"><strong>${fb.score ?? '?'}</strong>${S.data.points ? ' de ' + S.data.points : ''}</p>${conExtra}${est}</div>${rows}${comments}<p class="orig split"><span><button id="fb-seen" class="${marks[key] ? '' : 'primary'}">${marks[key] ? '✓ Visto' : 'Marcar como visto'}</button></span><span><a class="btn" href="${escapeHtml(fb.submissionUrl)}" target="_blank" rel="noreferrer">Ver el documento con anotaciones ${icon('external')}</a></span></p>`;
  // Al momento, sin volver a pedir la nota a Canvas (07-12, Daniel: "no funciona": en el teléfono
  // repintaba la tarjeta entera pidiéndola otra vez y, si no llegaba, el botón no cambiaba).
  $('#fb-seen').addEventListener('click', async (e) => {
    const b = e.currentTarget;
    const m = (await chrome.storage.local.get('readMarks')).readMarks || {};
    if (m[key]) delete m[key]; else m[key] = Date.now();
    await chrome.storage.local.set({ readMarks: m });
    b.textContent = m[key] ? '✓ Visto' : 'Marcar como visto';
    b.classList.toggle('primary', !m[key]);
  });
}

// ---------- Corregir: lo que la calificacion senala, con sus ideas intactas ----------

// Si a la correccion le falta informacion, pregunta; Daniel contesta y se vuelve a corregir.
export function fixHtml() {
  const f = S.data.fix || {};
  if (f.questions?.length) {
    return `<div class="fix"><p>Para corregir necesito saber:</p><ul>${f.questions.map((q) => `<li>${inline(q)}</li>`).join('')}</ul><textarea id="fix-answers" placeholder="Contesta aquí, en español, como te salga.">${escapeHtml(f.answers || '')}</textarea><p><button class="primary" id="fix-send">Enviar y corregir</button></p></div>`;
  }
  return `<p class="fix"><button class="primary" id="fix-go">Corregir lo que falta</button></p><p class="wait" id="fix-st" hidden></p>`;
}

export async function fix(answers = '') {
  const g = S.data.grading;
  if (!vigentePara(S.data, g) || !S.data.campos?.es) return;
  // El aviso, junto al botón que se pulsó (abajo), no arriba del todo.
  const st = $('#fix-st') || $('#grade-st');
  st.hidden = false; st.textContent = 'Corrigiendo según la rúbrica…';
  busy($('#fix-go') || $('#fix-send'), 'Corrigiendo…');
  for (const b of document.querySelectorAll('#fix-go, #fix-send')) b.disabled = true;
  // Se corrige sobre el espanol (lo que Daniel revisa); si una parte solo tiene ingles, ese.
  const parts = partsForFix();
  // El crédito extra no se "corrige": sería inventar que hizo algo opcional que no hizo (08-12).
  const rubric = (S.data.rubric || []).map((r, i) => { if (esExtra(r)) return null; const row = g.rows.find((x) => x.i === i); const top = (r.niveles || []).find((n) => +n.puntos === +r.puntos); return { criterio: r.criterio, detalle: r.detalle, max: r.puntos, got: row?.got, comment: row?.comment || '', top: top ? top.texto : '' }; }).filter(Boolean);
  const template = (S.data.materials || []).find((m) => m.kind === 'plantilla')?.text || '';
  const settings = await getSettings();
  let text = '';
  stream(
    { kind: 'fix', input: { json: heavyProvider(settings) === 'cloud', task: S.data.title, rubric, parts, template, answers, materials: [...planMaterials(3), ...lessonMaterials(S.data).filter((m) => !planMaterials(3).some((x) => x.title === m.title))].slice(0, 5), document: deliveryFresh() && S.data.delivery ? S.data.delivery.doc : '' }, provider: heavyProvider(settings) },
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => {
        text = (r?.text ?? text).trim();
        if (S.data.grading !== g || !vigentePara(S.data, g)) { renderRubric(); return; }
        const questions = [];
        const fixed = {};
        const changes = {};
        const j = parseJson(text);
        if (j && (j.preguntas || j.partes)) {
          for (const q of j.preguntas || []) if (String(q).trim()) questions.push(String(q).trim());
          for (const p of j.partes || []) { const k = (+p.n || 1) - 1; fixed[k] = String(p.texto || '') + '\n'; if (p.cambio) changes[k] = String(p.cambio); }
        }
        let cur = null;
        for (const raw of j ? [] : text.split('\n')) {
          const line = raw.trim();
          let m;
          if ((m = /^\**\s*Pregunta\s*:?\**\s*:?\s*(.+)$/i.exec(line))) { questions.push(m[1].trim()); cur = null; continue; }
          if ((m = /^\**\s*Cambio\s*(\d+)\s*:?\**\s*:?\s*(.+)$/i.exec(line))) { changes[+m[1] - 1] = m[2].trim(); cur = null; continue; }
          if ((m = /^\**\s*Parte\s*(\d+)\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { cur = +m[1] - 1; fixed[cur] = m[2] ? m[2] + '\n' : ''; continue; }
          if (cur != null) fixed[cur] += raw + '\n';
        }
        const formato = /^\**\s*Formato\s*:?\**\s*:?\s*(.+)$/im.exec(text)?.[1];
        if (formato && !Object.keys(fixed).length) {
          st.textContent = 'No hay que reescribir nada: es formato del documento (' + formato.trim() + '). Genera el entregable de nuevo; la sangría y el formato los pone el generador.';
          idle($('#fix-go') || $('#fix-send'));
          for (const b of document.querySelectorAll('#fix-go, #fix-send')) b.disabled = false;
          return;
        }
        if (questions.length && !Object.keys(fixed).length) {
          S.data.fix = { questions, answers: '' };
          await updateExtract(S.data.id, { fix: S.data.fix });
          st.hidden = true;
          renderRubric();
          return;
        }
        // El espanol corregido sustituye al campo; el ingles se rehace al Traducir.
        const changed = [];
        const fields = S.data.campos?.fields || [];
        const clean = {};
        for (const [k, v] of Object.entries(fixed)) {
          const t = v.trim();
          if (!t || !fields[+k] || fields[+k].type === 'choice' || fields[+k].type === 'pegar') continue; // ni las casillas ni lo pegado se corrigen
          clean[k] = t;
          changed.push(fields[+k].label.slice(0, 60) + (changes[+k] ? ': ' + changes[+k] : ''));
        }
        await applyFixed(clean);
        S.data.fix = null;
        S.data.fixLog = { at: Date.now(), items: changed };
        await updateExtract(S.data.id, { fix: null, fixLog: S.data.fixLog });
        // Sin esto el boton se quedaba en "Corrigiendo…" para siempre (04-11, W01 de PC 102).
        if (!changed.length) {
          renderRubric();
          const aviso = $('#fix-st') || $('#grade-st');
          if (aviso) { aviso.hidden = false; aviso.textContent = 'No cambió nada: Corregir solo reescribe los campos del entregable, y esto no se arregla ahí.'; }
          return;
        }
        st.hidden = true;
        renderCampos();
        renderRubric();
        // Corregido en español: se traduce y se vuelve a estimar solo (Paso 3).
        translateCampos();
      },
      onError: (e) => { st.textContent = 'No se pudo corregir: ' + humanError(e); idle($('#fix-go') || $('#fix-send')); for (const b of document.querySelectorAll('#fix-go, #fix-send')) b.disabled = false; }
    }
  );
}

// ---------- Calificar: como lo haria el grader, criterio por criterio ----------

// Paso 3 (30-11, pendiente desde el 02-10): tras escribir, corregir o traducir, la nota se estima
// sola: antes eran dos botones más ("Traducir", "Estimar la nota") y dos esperas. Solo si hay
// rúbrica, el entregable está al día y no se está estimando ya.
export async function estimarSolo() {
  if (paraClaudeCode(S.data)) return;
  if (!(S.data.rubric || []).length || !OUTLINE_KINDS.has(S.data.kind) || !deliveryFresh()) return;
  await renderRubric();
  const b = $('#grade-go');
  if (!b || b.disabled || b.classList.contains('busy')) return;
  grade();
}

export async function grade() {
  // Solo se califica lo actual: si cambio el espanol o el archivo, primero hay que traducir.
  if (!deliveryFresh()) { note(S.data.delivery ? 'Cambiaste texto: traduce de nuevo antes de calificar.' : 'Traduce el entregable antes de calificar.'); renderRubric(); return; }
  const version = S.data.archivo || S.data.delivery;
  const parts = partsForGrading();
  if (!parts.length) { note('Traduce el entregable antes de calificar.'); return; }
  // El avance, en el propio botón (el aviso de abajo quedaba fuera de la pantalla, 25-09).
  const st = $('#grade-st');
  const btn = $('#grade-go');
  st.hidden = true;
  busy(btn, 'Estimando…');
  const failed = (msg) => { idle(btn); st.hidden = false; st.textContent = msg; };
  const settings = await getSettings();
  const template = (S.data.materials || []).find((m) => m.kind === 'plantilla')?.text || '';
  // El grader ve el entregable de verdad: la plantilla con los textos dentro, leida como
  // documento. Si no se puede armar (sin plantilla, sin ingles), califica las partes.
  const document_ = deliveryFresh() && S.data.delivery ? S.data.delivery.doc : '';
  // Como califica el grader de este curso: sus comentarios anteriores, para afinar el criterio.
  const graderNotes = await graderHistory().catch(() => []);
  let text = '';
  stream(
    { kind: 'grade', input: { task: S.data.title, rubric: S.data.rubric, parts, template, document: document_, format: document_ ? S.data.delivery?.format || '' : '', graderNotes, json: heavyProvider(settings) === 'cloud' }, provider: heavyProvider(settings) },
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => {
        text = (r?.text ?? text).trim();
        const rows = [];
        let total = { got: 0, max: 0, comment: '' };
        const j = parseJson(text);
        if (j?.criterios) {
          for (const c of j.criterios) rows.push({ i: (+c.n || 1) - 1, got: +c.puntos || 0, max: +c.max || 0, comment: [c.nivel, c.comentario].filter(Boolean).join('. ') });
          if (j.total) total = { got: +j.total.puntos || 0, max: +j.total.max || 0, comment: String(j.total.comentario || '') };
        }
        for (const line of j?.criterios ? [] : text.split('\n')) {
          let m = /^\**\s*Criterio\s*(\d+)\s*:?\**\s*:?\s*([\d.,]+)\s*\/\s*([\d.,]+)\s*[—–-]?\s*(.*)$/i.exec(line.trim());
          if (m) { rows.push({ i: +m[1] - 1, got: +m[2].replace(',', '.'), max: +m[3].replace(',', '.'), comment: m[4].trim() }); continue; }
          m = /^\**\s*Total\s*:?\**\s*:?\s*([\d.,]+)\s*\/\s*([\d.,]+)\s*[—–-]?\s*(.*)$/i.exec(line.trim());
          if (m) total = { got: +m[1].replace(',', '.'), max: +m[2].replace(',', '.'), comment: m[3].trim() };
        }
        if (!rows.length) { failed('No entendí la calificación. Respuesta: ' + text.slice(0, 200)); return; }
        if (!total.max) total = { got: rows.reduce((n, r) => n + r.got, 0), max: rows.reduce((n, r) => n + r.max, 0), comment: '' };
        if (version !== (S.data.archivo || S.data.delivery) || !deliveryFresh()) return;
        S.data.grading = { rows, total, sourceAt: version.at, at: Date.now() };
        await updateExtract(S.data.id, { grading: S.data.grading });
        renderRubric();
        // Terminado: el botón lo dice un momento, donde Daniel lo pulsó.
        const n = notaDe(S.data.rubric, S.data.grading);
        if ($('#grade-go')) flash('#grade-go', `Listo · ${n.got} de ${n.max}`);
      },
      onError: (e) => failed('No se pudo calificar: ' + humanError(e))
    }
  );
}

export function wire() {
  for (const b of document.querySelectorAll('[data-lang]')) {
    b.addEventListener('click', async (e) => {
      // El de la cabecera del enunciado cambia el idioma, no pliega la sección.
      if (b.closest('summary')) e.preventDefault();
      const want = b.dataset.lang;
      if (want !== 'en' && !S.esUnits && !(await translateAll())) return;
      S.lang = want;
      for (const x of document.querySelectorAll('[data-lang]')) x.classList.toggle('on', x.dataset.lang === S.lang);
      render();
    });
  }
  // Copiar el texto, descargar .md e imprimir / PDF se quitaron el 30-11 (Daniel): solo los usaba
  // para traer la página aquí, y el JSON lo lleva todo. Exportar esta pagina entera (texto, Destacados, version corta, trabajo) como JSON, para
  // revisarla fuera.
  $('#json').addEventListener('click', () => {
    const name = (S.data.title || 'extracto').replace(/[^\w\u00C0-\u017F-]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
    const blob = new Blob([JSON.stringify({ app: 'BYU Companion', version: 1, at: new Date().toISOString(), extract: S.data }, null, 1)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
}
