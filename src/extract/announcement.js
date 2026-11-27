import { briefRequest, relatedOfWeek, saveBrief, transcribeVideos, videosPending } from '../core/anuncio.js';
import { humanError } from '../core/errores.js';
import { parseJson } from '../core/prompts.js';
import { stream } from '../core/messaging.js';
import { getSettings } from '../core/settings.js';
import { wordsOf } from './shared.js';
import { wire } from './grading.js';
import { mountReadMark } from './reading.js';
import { $, S, escapeHtml, inline, render } from './shared.js';
import { autolink } from './task.js';
import { words } from './translate.js';
import { icon } from '../ui/icons.js';

// ---------- Anuncios: resumen, que pide y si vale la pena ver cada video ----------

// Los videos del anuncio no traen subtitulos: se transcriben una vez (o se reutilizan los
// subtitulos ya generados en el reproductor de Canvas) y quedan como texto debajo. La logica
// vive en core/anuncio.js (Que toca la usa en segundo plano); aqui solo se ve el avance.
export async function ensureVideoTranscripts() {
  if (!videosPending(S.data)) return;
  const box = $('#brief');
  box.hidden = false;
  const changed = await transcribeVideos(S.data, (i, n, v, t) => { box.innerHTML = `<h2>Destacados</h2><p class="wait">Video ${i + 1} de ${n}${v.title ? ` (${escapeHtml(v.title)})` : ''}: ${escapeHtml(t)}</p>`; });
  if (!changed) return;
  S.esUnits = null; S.parsed = null;
  render();
}

export async function renderAnnouncementBrief(force = false) {
  const box = $('#brief');
  box.hidden = false;
  const failed = (S.data.videos || []).filter((v) => v.failed);
  const head = `<h2>Destacados <button class="act" id="brief-redo">Rehacer</button></h2>${failed.length ? `<p class="wait">No se pudo transcribir: ${failed.map((v) => escapeHtml(v.title || 'video') + ' (' + escapeHtml(v.failed) + ')').join(', ')}. <button class="ghost" id="vid-retry">Reintentar</button></p>` : ''}`;
  const foot = `<p class="orig split"><span id="read-slot"></span><span><a class="btn" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">Ver en Canvas ${icon('external')}</a></span></p>`;
  const wire = () => {
    $('#brief-redo').addEventListener('click', () => renderAnnouncementBrief(true));
    $('#vid-retry')?.addEventListener('click', async () => { for (const v of S.data.videos) delete v.failed; await ensureVideoTranscripts(); renderAnnouncementBrief(true); });
    mountReadMark();
  };
  if (S.data.briefing && S.data.briefingKind !== 'announcement') force = true;
  if (S.data.briefing && !force) {
    box.innerHTML = head + announcementHtml(announcementParse(S.data.briefing)) + foot;
    wire();
    return;
  }
  box.innerHTML = head + '<p class="wait">Leyendo el anuncio y sus videos…</p>' + foot;
  wire();
  const settings = await getSettings();
  const related = await relatedOfWeek(S.data, (t) => { const w = box.querySelector('.wait'); if (w) w.textContent = `Leyendo el material de la semana en Canvas: ${t}…`; }).catch(() => []);
  const w = box.querySelector('.wait'); if (w) w.textContent = 'Comparando el anuncio y sus videos con el material de la semana…';
  let text = '';
  stream(
    briefRequest(S.data, related, settings),
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { box.querySelector('.wait').textContent = 'No se pudo resumir.'; return; } await saveBrief(S.data, text, related); renderAnnouncementBrief(); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo resumir: ' + humanError(e); }
    }
  );
}

export function announcementParse(text) {
  const out = { resumen: '', claves: [], pide: '', videos: [] };
  // Respuesta en JSON (nube): directa. Si no, el formato de texto.
  const j = parseJson(text);
  if (j && (j.resumen || j.claves || j.videos)) {
    out.resumen = autolink(String(j.resumen || ''));
    out.claves = (j.claves || []).map((c) => autolink(String(c)));
    out.pide = String(j.pide || '');
    out.videos = (j.videos || []).map((v, k) => ({ n: +v.n || k + 1, tipo: String(v.tipo || '').toLowerCase(), verdict: String(v.veredicto || v.verdict || '').toUpperCase(), why: String(v.nuevo || ''), repite: String(v.repite || '') }));
    return out;
  }
  let mode = null;
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = /^\**\s*Resumen\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.resumen = m[1]; mode = 'resumen'; continue; }
    if (/^\**\s*Claves\s*:?\**\s*:?/i.test(line)) { mode = 'claves'; continue; }
    if ((m = /^\**\s*Pide\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.pide = m[1]; mode = 'pide'; continue; }
    if ((m = /^\**\s*Video\s*(\d+)\s*:?\**\s*:?\s*(.*)$/i.exec(line))) {
      const rest = m[2];
      // Tipo y veredicto pueden venir en cualquier orden y con adornos: se buscan en la
      // cabecera de la linea (antes de "Repite:"/"Nuevo:").
      const headPart = rest.split(/(?:^|[^a-z])(?:Repite|Nuevo)\s*:/i)[0];
      const tipo = (/(repaso de la semana|demostración de una tarea|reglas del curso|historia o motivación|explicación de un concepto|otro)/i.exec(headPart)?.[1] || '').toLowerCase();
      const verdict = (/(?:^|[^a-z])(NO HACE FALTA|OPCIONAL|VER)(?![a-z])/i.exec(headPart)?.[1] || '').toUpperCase();
      const why = rest;
      const rep = /Repite\s*:\**\s*(.*?)\s*(?:[·—–-]\s*)?\**Nuevo\s*:/i.exec(why);
      const nuevo = /Nuevo\s*:\**\s*(.*)$/i.exec(why);
      out.videos.push({ n: +m[1], tipo, verdict, why: nuevo ? nuevo[1] : why, repite: rep ? rep[1] : '' });
      mode = 'video';
      continue;
    }
    if (/^[-•*]\s+/.test(line) && mode === 'claves') { out.claves.push(line.replace(/^[-•*]\s+/, '')); continue; }
    if (mode === 'resumen') out.resumen += ' ' + line;
    else if (mode === 'pide') out.pide += ' ' + line;
    else if (mode === 'video' && out.videos.length) out.videos[out.videos.length - 1].why += ' ' + line;
  }
  return out;
}

export const VERDICT = { 'VER': ['ver', '▶ Vale la pena verlo'], 'OPCIONAL': ['opcional', '◐ Opcional'], 'NO HACE FALTA': ['no', '⏭ No hace falta verlo'] };

export function announcementHtml(out) {
  const vids = out.videos.map((v) => {
    const src = (S.data.videos || [])[v.n - 1];
    const [cls, label] = VERDICT[v.verdict] || ['', v.verdict];
    const tidy = (t) => String(t || '').trim().replace(/[\s·—–-]+$/g, '').replace(/\.$/, '').trim();
    const nuevo = tidy(v.why);
    const nada = /^nada\b/i.test(nuevo);
    // Cada video con su espacio: veredicto y titulo; lo que anade; lo que repite, en gris.
    return `<div class="video">
      <div class="vhead"><span class="verdict ${cls}">${escapeHtml(label)}</span><strong>${escapeHtml(src?.title || 'Video ' + v.n)}</strong>${v.tipo ? `<span class="vtipo">${escapeHtml(v.tipo)}</span>` : ''}</div>
      ${nuevo && !nada ? `<p class="vnew">${inline(nuevo)}.</p>` : ''}
      ${v.repite ? `<p class="repite">Repite: ${inline(tidy(v.repite))}.</p>` : ''}
    </div>`;
  });
  const pide = out.pide && !/^\s*nada\.?\s*$/i.test(out.pide);
  // Con que se compararon los videos, solo al pasar el raton por "Videos".
  const basis = S.data.briefRelated?.length ? `Comparado con: ${S.data.briefRelated.join(' · ')}` : 'Sin material de esa semana: comparado solo con el texto del anuncio.';
  return `<dl>${out.resumen ? `<dt>Resumen</dt><dd><p>${inline(out.resumen.trim())}</p></dd>` : ''}${out.claves.length ? `<dt>Claves</dt><dd><ul>${out.claves.map((c) => `<li>${inline(c)}</li>`).join('')}</ul></dd>` : ''}${pide ? `<dt>Pide</dt><dd><p>${inline(out.pide.trim())}</p></dd>` : ''}${vids.length ? `<dt title="${escapeHtml(basis)}">Videos</dt><dd><div class="videos">${vids.join('')}</div></dd>` : ''}</dl>`;
}
