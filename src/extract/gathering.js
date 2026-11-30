import { googleDocText } from '../core/canvas.js';
import { fetchPage } from '../core/crawl.js';
import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { stream } from '../core/messaging.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { agendaOf, gatheringBriefRequest, gatheringBriefStale, prepararAgenda } from '../core/preparar.js';
import { renderMaterials } from './materials.js';
import { $, S, escapeHtml, inline, materialsChangedNotice, note } from './shared.js';
import { autolink } from './task.js';
import { icon } from '../ui/icons.js';

// ---------- Gathering: tema, agenda, preparar, reportar asistencia ----------

// La agenda de la semana vive en el Resource Center: se lee para el briefing (la lectura en
// si esta en core/preparar.js; Que toca ya la deja hecha).
export async function readAgenda() {
  try {
    if (await prepararAgenda(S.data)) renderMaterials(false, 'Para el Gathering');
  } catch (err) { console.warn('[BYU Companion] agenda:', err?.message); }
}

export async function renderGatheringBrief(force = false) {
  S.onMaterialsChanged = () => materialsChangedNotice(() => renderGatheringBrief(true));
  const box = $('#brief');
  box.hidden = false;
  const due = ((S.data.meta || []).find(([k]) => k === 'Entrega') || [])[1];
  const agendaM = agendaMaterial();
  // Corta (30-11): "Asistencia: repórtala antes del mié 2 dic, 18:59" o "Asistencia reportada".
  const raw = S.data.due ? Date.parse(S.data.due) : NaN;
  const cuando = isNaN(raw) ? escapeHtml(due || '') : 'del ' + new Date(raw).toLocaleString('es', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const head = `<h2>Destacados <button class="act" id="brief-redo">Rehacer</button></h2>${due ? `<p class="due ${S.todoStatus?.done ? 'ok' : ''}">${S.todoStatus?.done ? 'Asistencia reportada' : `Asistencia: repórtala antes ${cuando}`}</p>` : ''}`;
  // Reportar es lo que hay que hacer (destacado mientras falte); la agenda y dirigir, al lado.
  const foot = `<p class="orig split"><span><a class="btn${S.todoStatus?.done ? '' : ' hot'}" href="${escapeHtml(S.data.url)}" target="_blank" rel="noreferrer">Reportar asistencia ${icon('external')}</a>${agendaM ? ` <a class="btn" href="${escapeHtml(agendaM.url)}" target="_blank" rel="noreferrer">Agenda ${icon('external')}</a>` : ''}</span><button class="ghost" id="lead-go">${S.data.leadBrief ? 'Ver la guía para dirigir' : 'Voy a dirigir la reunión'}</button></p>`;
  if (S.data.briefing && (S.data.briefingKind !== 'gathering' || gatheringBriefStale(S.data))) force = true;
  if (S.data.briefing && !force) {
    box.innerHTML = head + gatheringBriefHtml(S.data.briefing) + foot;
    $('#brief-redo').addEventListener('click', () => renderGatheringBrief(true));
    $('#lead-go')?.addEventListener('click', () => renderLeadBrief());
    if (S.data.leadBrief) renderLeadBrief();
    return;
  }
  box.innerHTML = head + '<p class="wait">Leyendo la agenda de la semana…</p>' + foot;
  $('#brief-redo').addEventListener('click', () => renderGatheringBrief(true));
  $('#lead-go')?.addEventListener('click', () => renderLeadBrief());
  const settings = await getSettings();
  let text = '';
  stream(
    gatheringBriefRequest(S.data, settings),
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { box.querySelector('.wait').textContent = 'No se pudo preparar.'; return; } const patch = { briefing: text, briefingKind: 'gathering', briefAgenda: !!agendaMaterial()?.text }; Object.assign(S.data, patch); await updateExtract(S.data.id, patch); renderGatheringBrief(); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo preparar: ' + humanError(e); }
    }
  );
}

export function gatheringBriefHtml(text) {
  const out = { tema: '', haremos: [], prepara: [], diriges: '' };
  let mode = null;
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    let m;
    if ((m = /^\**\s*Tema\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.tema = m[1]; mode = 't'; continue; }
    if (/^\**\s*Haremos\s*:?\**\s*:?/i.test(line)) { mode = 'h'; continue; }
    if (/^\**\s*Prepara\s*:?\**\s*:?/i.test(line)) { mode = 'p'; continue; }
    if ((m = /^\**\s*Si diriges\s*:?\**\s*:?\s*(.*)$/i.exec(line))) { out.diriges = m[1]; mode = 'd'; continue; }
    if (/^[-•*]\s+/.test(line)) { (mode === 'p' ? out.prepara : out.haremos).push(line.replace(/^[-•*]\s+/, '')); continue; }
    if (mode === 't') out.tema += ' ' + line; else if (mode === 'd') out.diriges += ' ' + line;
  }
  if (!out.tema && !out.haremos.length) return `<p>${escapeHtml(text)}</p>`;
  const ul = (a) => `<ul>${a.map((c) => `<li>${inline(c)}</li>`).join('')}</ul>`;
  const ol = (a) => `<ol>${a.map((c) => `<li>${inline(c)}</li>`).join('')}</ol>`;
  return `<dl>${out.tema ? `<dt>Tema</dt><dd><p>${inline(out.tema.trim())}</p></dd>` : ''}${out.haremos.length ? `<dt>Haremos</dt><dd>${ol(out.haremos)}</dd>` : ''}${out.prepara.length ? `<dt>Prepara</dt><dd>${ul(out.prepara)}</dd>` : ''}</dl>`;
}

// La agenda de la semana (pagina del Resource Center) y la guia del programa (Google Doc).
export const agendaMaterial = () => agendaOf(S.data);
export const guideMaterial = () => (S.data.materials || []).find((m) => /guide|gu[ií]a/i.test(m.title || '') && /docs\.google\.com|byupathway/.test(m.url || ''));

// Guia para dirigir, a peticion: agenda + guia del programa (Google Doc publicado, que se
// puede bajar como pagina; pide permiso para ese dominio la primera vez).
export async function renderLeadBrief(force = false) {
  let box = $('#lead');
  if (!box) { box = document.createElement('section'); box.id = 'lead'; box.className = 'card lead'; $('#brief').after(box); }
  box.hidden = false;
  const head = '<h2>Para dirigir la reunión <button class="act" id="lead-redo">Rehacer</button></h2>';
  if (S.data.leadBrief && !force) {
    box.innerHTML = head + leadBriefHtml(S.data.leadBrief);
    $('#lead-redo').addEventListener('click', () => renderLeadBrief(true));
    return;
  }
  box.innerHTML = head + '<p class="wait">Leyendo la guía del programa y la agenda…</p>';
  $('#lead-redo').addEventListener('click', () => renderLeadBrief(true));
  let guide = '';
  const g = guideMaterial();
  if (g) {
    try {
      // La guia es un documento de Google publicado: se lee por su version legible.
      if (!g.text) { const page = await fetchPage(googleDocText(g.url) || g.url, g.title); g.text = page.text; await updateExtract(S.data.id, { materials: S.data.materials }); }
      guide = g.text;
    } catch (err) { note('No pude leer la guía del programa (' + humanError(err) + '); la guía para dirigir sale solo de la agenda.'); }
  }
  const settings = await getSettings();
  let text = '';
  stream(
    { kind: 'lead-brief', input: { title: S.data.title, agenda: agendaMaterial()?.text || S.data.markdown, guide }, provider: heavyProvider(settings) },
    {
      onChunk: (t) => { text += t; },
      onDone: async (r) => { text = (r?.text ?? text).trim(); if (!text) { box.querySelector('.wait').textContent = 'No se pudo preparar.'; return; } S.data.leadBrief = text; await updateExtract(S.data.id, { leadBrief: text }); renderLeadBrief(); $('#lead-go') && ($('#lead-go').textContent = 'Ver la guía para dirigir'); },
      onError: (e) => { box.querySelector('.wait').textContent = 'No se pudo preparar: ' + humanError(e); }
    }
  );
}

export function leadBriefHtml(text) {
  const out = { antes: [], durante: [], frases: [], despues: [] };
  let mode = null;
  for (const raw of autolink(text).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^\**\s*Antes\s*:?/i.test(line)) { mode = 'antes'; continue; }
    if (/^\**\s*Durante\s*:?/i.test(line)) { mode = 'durante'; continue; }
    if (/^\**\s*Frases\s*:?/i.test(line)) { mode = 'frases'; continue; }
    if (/^\**\s*Despu[eé]s\s*:?/i.test(line)) { mode = 'despues'; continue; }
    if (/^[-•*]\s+/.test(line) && mode) out[mode].push(line.replace(/^[-•*]\s+/, ''));
  }
  if (!out.durante.length && !out.antes.length) return `<pre style="white-space:pre-wrap">${escapeHtml(text)}</pre>`;
  const ul = (a) => `<ul>${a.map((c) => `<li>${inline(c)}</li>`).join('')}</ul>`;
  const ol = (a) => `<ol>${a.map((c) => `<li>${inline(c)}</li>`).join('')}</ol>`;
  return `<dl>${out.antes.length ? `<dt>Antes</dt><dd>${ul(out.antes)}</dd>` : ''}${out.durante.length ? `<dt>Durante</dt><dd>${ol(out.durante)}</dd>` : ''}${out.frases.length ? `<dt>Frases útiles</dt><dd>${ul(out.frases)}</dd>` : ''}${out.despues.length ? `<dt>Después</dt><dd>${ul(out.despues)}</dd>` : ''}</dl>`;
}
