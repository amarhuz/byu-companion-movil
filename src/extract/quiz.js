import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { stream, askAi } from '../core/messaging.js';
import { parseJson } from '../core/prompts.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { quizBriefRequest } from '../core/preparar.js';
import { $, S, escapeHtml, inline, materialsChangedNotice, note, noteIfStale } from './shared.js';
import { attachFromBriefing, autolink, dueLine } from './task.js';
import { icon } from '../ui/icons.js';

// ---------- Cuestionarios: que evalua, la ficha, que repasar ----------

export async function renderQuizBrief(force = false) {
  const box = $('#brief');
  box.hidden = false;
  S.onMaterialsChanged = () => materialsChangedNotice(() => renderQuizBrief(true));
  const meta = (k) => ((S.data.meta || []).find(([x]) => x === k) || [])[1];
  const ficha = [['Preguntas', meta('Preguntas')], ['Puntos', meta('Puntos')], ['Intentos', meta('Intentos permitidos')], ['Tiempo', meta('Tiempo límite')]]
    .filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `<span><b>${k}:</b> ${escapeHtml(v)}</span>`).join('');
  const head = `<h2>Destacados <button class="act" id="brief-redo">Rehacer</button></h2>${dueLine()}${ficha ? `<p class="ficha">${ficha}</p>` : ''}`;
  // Ir al cuestionario: al final del simulacro cuando está encendido (primero se estudia y se
  // prueba); si no, aquí, como lo siguiente después de repasar.
  const foot = SIMULACRO ? '' : `<p class="orig">${irAlQuiz(true)}</p>`;
  if (S.data.briefing && S.data.briefingKind !== 'quiz') force = true; // hecho con otro molde
  if (S.data.briefing && !force) {
    box.innerHTML = head + quizBriefHtml(S.data.briefing) + foot;
    $('#brief-redo').addEventListener('click', () => renderQuizBrief(true));
    noteIfStale();
    attachFromBriefing().catch(() => {});
    return;
  }
  box.innerHTML = head + '<p class="wait">Leyendo el cuestionario y la lección de la semana…</p>';
  $('#brief-redo').addEventListener('click', () => renderQuizBrief(true));
  const settings = await getSettings();
  let text = '';
  stream(
    quizBriefRequest(S.data, settings),
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { box.querySelector('.wait').textContent = 'No se pudo preparar.'; return; } S.data.briefing = text; S.data.briefingKind = 'quiz'; await updateExtract(S.data.id, { briefing: text, briefingKind: 'quiz' }); renderQuizBrief(); attachFromBriefing().catch(() => {}); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo preparar: ' + humanError(e); }
    }
  );
}

export function quizBriefHtml(text) {
  const out = { evalua: '', repasa: [], consejo: '' };
  let mode = null;
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = /^\**\s*Evalúa\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.evalua = m[1]; mode = 'e'; continue; }
    if (/^\**\s*Repasa\s*:?\**\s*:?/i.test(line)) { mode = 'r'; continue; }
    if ((m = /^\**\s*Consejo\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.consejo = m[1]; mode = 'c'; continue; }
    if (/^[-•*]\s+/.test(line)) { out.repasa.push(line.replace(/^[-•*]\s+/, '')); continue; }
    if (mode === 'e') out.evalua += ' ' + line; else if (mode === 'c') out.consejo += ' ' + line;
  }
  if (!out.evalua && !out.repasa.length) return `<p>${escapeHtml(text)}</p>`;
  return `<dl>${out.evalua ? `<dt>Qué evalúa</dt><dd><p>${inline(out.evalua.trim())}</p></dd>` : ''}${out.repasa.length ? `<dt>Repasa</dt><dd><ul>${out.repasa.map((c) => `<li>${inline(c)}</li>`).join('')}</ul></dd>` : ''}${out.consejo ? `<dt>Consejo</dt><dd><p>${inline(out.consejo.trim())}</p></dd>` : ''}</dl>`;
}

// ---------- Simulacro: cinco preguntas propias para saber si ya se puede hacer el quiz ----------

// Se guarda en el extracto (`mock`: { at, preguntas, respuestas }) para que al volver siga ahi.
// En espanol: lo que se comprueba es lo aprendido, no el ingles. El ingles (el idioma del
// quiz real) queda a un clic.
// Apagado el 30-11 (Daniel): los quizzes tienen intentos ilimitados y no lo usaba. El código queda
// tal cual; para volver a encenderlo, true.
export const SIMULACRO = false;
let mockLang = 'es';
// El paso final: hacer el quiz en Canvas. Destacado cuando el simulacro ya está comprobado.
const irAlQuiz = (principal = false) => `<a class="btn${principal ? ' primary' : ''}" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">Ir al cuestionario en Canvas ${icon('external')}</a>`;
export function renderMock() {
  const box = $('#mock');
  if (!box) return;
  if (!SIMULACRO) { box.hidden = true; return; }
  box.hidden = false;
  const m = S.data.mock;
  const lang = m ? `<span class="segmented mocklang"><button data-mlang="es" class="${mockLang === 'es' ? 'on' : ''}">Español</button><button data-mlang="en" class="${mockLang === 'en' ? 'on' : ''}">Inglés</button></span>` : '';
  const head = `<h2>Simulacro ${m ? '<button class="act" id="mock-redo">Otro</button>' : ''}${lang}</h2>`;
  const t = (o) => (mockLang === 'es' ? (o.es || o.en) : o.en);
  if (!m) {
    box.innerHTML = head + `<p class="hint">Cinco preguntas como las del quiz, para ver si ya estás listo.</p><p class="btns"><button class="primary" id="mock-go">Hacer el simulacro</button>${irAlQuiz()}</p>`;
    $('#mock-go').addEventListener('click', () => makeMock());
    return;
  }
  const answers = m.respuestas || {};
  const checked = m.checked;
  const q = m.preguntas.map((p, i) => {
    const a = answers[i];
    const opts = p.opciones.map((o, k) => {
      const cls = checked ? (k === p.correcta ? 'ok' : a === k ? 'bad' : '') : '';
      return `<label class="${cls}"><input type="radio" name="q${i}" value="${k}" ${a === k ? 'checked' : ''} ${checked ? 'disabled' : ''}/> <span>${escapeHtml(t(o))}</span></label>`;
    }).join('');
    const why = checked ? `<p class="why ${a === p.correcta ? 'ok' : 'bad'}">${a === p.correcta ? 'Bien.' : 'No.'} ${inline(p.porque || '')}</p>` : '';
    return `<div class="q"><p class="qt"><b>${i + 1}.</b> ${escapeHtml(t(p))}</p><div class="opts">${opts}</div>${why}</div>`;
  }).join('');
  let verdict = '';
  if (checked) {
    const right = m.preguntas.filter((p, i) => answers[i] === p.correcta).length;
    verdict = `<p class="verdict ${right >= 4 ? 'ok' : 'bad'}"><b>${right} de ${m.preguntas.length}.</b> ${right >= 4 ? 'Listo para el quiz.' : right === 3 ? 'Casi: repasa lo que fallaste y ve.' : 'Conviene repasar la lección antes.'}</p>`;
  }
  box.innerHTML = head + q + (checked ? verdict + `<p class="btns">${irAlQuiz(true)}</p>` : `<p class="btns"><button class="primary" id="mock-check">Comprobar</button>${irAlQuiz()}</p>`);
  $('#mock-redo')?.addEventListener('click', () => makeMock());
  for (const b of box.querySelectorAll('[data-mlang]')) b.addEventListener('click', () => { mockLang = b.dataset.mlang; renderMock(); });
  for (const r of box.querySelectorAll('input[type=radio]')) r.addEventListener('change', () => { m.respuestas = m.respuestas || {}; m.respuestas[Number(r.name.slice(1))] = Number(r.value); updateExtract(S.data.id, { mock: m }); });
  $('#mock-check')?.addEventListener('click', async () => {
    const n = Object.keys(m.respuestas || {}).length;
    if (n < m.preguntas.length) { note(`Faltan ${m.preguntas.length - n} por responder.`); return; }
    m.checked = true;
    await updateExtract(S.data.id, { mock: m });
    renderMock();
  });
}

async function makeMock() {
  const box = $('#mock');
  const seed = (S.data.mock?.seed || 0) + 1;
  box.innerHTML = '<h2>Simulacro</h2><p class="wait">Preparando cinco preguntas de la lección…</p>';
  const settings = await getSettings();
  try {
    const materials = (S.data.materials || []).filter((m) => m.text).map((m) => ({ title: m.title, text: m.text }));
    if (!materials.length) { box.innerHTML = '<h2>Simulacro</h2><p class="hint">Primero hace falta la lección: ábrela desde "Para estudiar" y vuelve a intentarlo.</p>'; return; }
    const r = await askAi({ kind: 'quiz-mock', input: { title: S.data.title, markdown: S.data.markdown, materials, seed }, provider: heavyProvider(settings) });
    const j = parseJson(r?.text || '');
    const preguntas = (j?.preguntas || []).filter((p) => p && p.en && Array.isArray(p.opciones) && p.opciones.length >= 2).slice(0, 5)
      .map((p) => ({ en: String(p.en), es: String(p.es || ''), opciones: p.opciones.map((o) => ({ en: String(o?.en ?? o), es: String(o?.es ?? '') })), correcta: Math.max(0, Math.min(p.opciones.length - 1, Number(p.correcta) || 0)), porque: String(p.porque || '') }));
    if (!preguntas.length) throw new Error('El modelo no devolvió preguntas.');
    S.data.mock = { at: Date.now(), seed, preguntas, respuestas: {}, checked: false };
    await updateExtract(S.data.id, { mock: S.data.mock });
    renderMock();
  } catch (err) {
    box.innerHTML = '<h2>Simulacro</h2><p class="hint">No se pudo preparar: ' + escapeHtml(humanError(err)) + '</p><p class="btns"><button class="primary" id="mock-go">Intentar de nuevo</button></p>';
    $('#mock-go').addEventListener('click', () => makeMock());
  }
}
