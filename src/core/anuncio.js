// Anuncios de la instructora: sus videos transcritos, el material de su semana y los
// Destacados (resumen, qué pide, si vale la pena ver cada video). Sin DOM: lo usan la vista
// (al abrir un anuncio que aún no lo tiene) y Qué toca, que prepara en segundo plano los
// anuncios sin ver para que abrirlos sea instantáneo (Daniel lo esperaba así, 2026-09-22).

import { extractItem, parseItemUrl, weekMaterial } from './canvas.js';
import { getExtract, listExtracts, saveExtract, sameUrl, updateExtract, weekOf } from './library.js';
import { ask, askAi, stream } from './messaging.js';
import { getSettings, heavyProvider } from './settings.js';

// Transcribe los videos del anuncio que aún no tienen texto (reutiliza los subtítulos ya
// generados con la misma clave, así que un video nunca se paga dos veces) y los añade al
// texto del anuncio. `onProgress(i, n, video, texto)`. Devuelve true si cambió algo; en ese
// caso los Destacados anteriores ya no valen (no conocían los videos) y se vacían.
// Lo que falló al bajar el video (sesión de Canvas caducada, red) se vuelve a intentar al abrir
// el anuncio: no cuesta nada hasta que el archivo baja, y antes quedaba marcado para siempre.
// En segundo plano no (Qué toca rehace los Destacados si faltan, y eso sí cuesta).
export const retry = (f) => /no puede bajar|Failed to fetch|iniciar sesión/i.test(f || '');
export const videosPending = (data) => (data.videos || []).some((v) => !v.text && (!v.failed || retry(v.failed)));

export async function transcribeVideos(data, onProgress = () => {}) {
  const pending = (data.videos || []).filter((v) => !v.text && (!v.failed || retry(v.failed)));
  if (!pending.length) return false;
  const origin = (() => { try { return new URL(data.url).origin; } catch { return ''; } })();
  let changed = false;
  for (let i = 0; i < pending.length; i++) {
    const v = pending[i];
    const label = (t) => onProgress(i, pending.length, v, t);
    label('buscando subtítulos…');
    let cues = null;
    try { cues = (await ask('get-captions', { key: v.key }))?.cues || null; } catch { /* sin guardados */ }
    if (!cues) {
      try {
        cues = await new Promise((resolve, reject) => stream(
          { type: 'transcribe', src: `${origin}/media_attachments_iframe/${v.id}`, name: v.title, hint: `${v.title || ''}. BYU-Pathway Worldwide, PathwayConnect, ${data.course || ''}.` },
          { onProgress: label, onDone: (r) => resolve(r.cues || []), onError: (e) => reject(Object.assign(new Error(e?.message || 'error'), { code: e?.code })) }
        ));
        // Guardados con la misma clave que usa el reproductor: en Canvas saldrán como CC.
        if (cues.length) ask('save-captions', { key: v.key, data: { v: 2, cues, name: v.title } }).catch(() => {});
      } catch (err) {
        v.failed = err.message || 'no se pudo transcribir';
        // Sin sesión de Canvas no es un fallo del video: se reintenta la próxima vez, sin ruido.
        if (err.code === 'canvas-login' || retry(v.failed)) console.info('[BYU Companion] video del anuncio, se reintentará:', v.failed);
        else console.warn('[BYU Companion] transcribir video del anuncio:', v.failed);
        continue;
      }
    }
    v.text = cues.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
    if (!v.text) { v.failed = 'sin voz reconocible'; continue; }
    delete v.failed;
    changed = true;
    const section = { title: `Video: ${v.title || 'video ' + (i + 1)}`, body: v.text };
    data.sections = [...(data.sections || []), section];
    data.markdown = String(data.markdown || '').trimEnd() + `\n\n---\n\n## ${section.title}\n\n${v.text}\n`;
  }
  // Solo si algún video trajo texto: un reintento que vuelve a fallar no borra los Destacados
  // (se habrían rehecho, pagando la nube, en cada preparación).
  if (!changed) { await updateExtract(data.id, { videos: data.videos }); return false; }
  data.briefing = ''; data.briefingKind = '';
  await updateExtract(data.id, { videos: data.videos, sections: data.sections, markdown: data.markdown, briefing: '', briefingKind: '' });
  return true;
}

// El material de la semana del anuncio (lección, tareas, cuestionarios), para saber si un
// video añade algo o repite lo que ya está escrito. El anuncio llega el domingo, antes de
// que Daniel haya abierto nada: si la memoria aún no tiene la semana, se trae el módulo de
// Canvas una vez y se guarda; las siguientes, se lee de ahí.
export async function relatedOfWeek(data, onProgress) {
  const week = weekOf(data.title);
  if (!week) return [];
  const norm = (c) => String(c || '').replace(/\s|-/g, '').toUpperCase().slice(0, 5);
  if (!data.weekLoaded && data.courseId) {
    try {
      // Si Qué toca ya preparó la semana (o Daniel abrió sus páginas), la memoria ya tiene
      // el material: no se vuelve a extraer todo el módulo (10 elementos, decenas de
      // llamadas). Solo si falta.
      const have = (await listExtracts()).filter((e) => e.kind !== 'Anuncio' && e.week === week && norm(e.course) === norm(data.course)).length;
      if (have < 3) {
        const origin = new URL(data.url).origin;
        const got = await weekMaterial(origin, data.courseId, week, { onProgress });
        for (const item of got) await saveExtract(item);
      }
      data.weekLoaded = true;
      await updateExtract(data.id, { weekLoaded: true });
    } catch (err) { console.warn('[BYU Companion] material de la semana:', err?.message); }
  }
  // Primero lo que nombran el anuncio o sus videos ("W2 App Act - Basic Paragraph" →
  // la tarea Basic Paragraph), luego tareas, luego lecciones.
  const STOP = new Set(['week', 'lesson', 'quiz', 'activity', 'application', 'pc101', 'pc102', 'pc103', 'app', 'act', 'overview']);
  const wordsOf = (t) => String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));
  const words = new Set([data.title, ...(data.videos || []).map((v) => v.title)].flatMap(wordsOf));
  const weight = { 'Tarea': 3, 'Discusión': 3, 'Cuestionario': 1, 'Lectura': 2 };
  const seenTitle = new Set();
  const cands = (await listExtracts())
    .filter((e) => e.kind !== 'Anuncio' && e.week === week && norm(e.course) === norm(data.course) && e.id !== data.id)
    // La lección está dos veces (Canvas y Resource Center): con una basta.
    .filter((e) => { const k = String(e.title).replace(/^PC\s?\d{3}\s*/i, '').toLowerCase().trim(); if (seenTitle.has(k)) return false; seenTitle.add(k); return true; })
    // Las páginas "Instructions - …" son donde están los pasos de la tarea: van con ella.
    .map((e) => ({ e, score: (weight[e.kind] || 0) + (/^instructions\b/i.test(e.title) ? 3 : 0) + 2 * wordsOf(e.title).filter((w) => words.has(w)).length }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);
  const out = [];
  for (const { e } of cands) {
    const full = await getExtract(e.id);
    if (full?.markdown) out.push({ kind: e.kind, title: e.title, text: full.markdown });
  }
  return out;
}

// La consulta de los Destacados del anuncio (la misma al abrir y en segundo plano).
export function briefRequest(data, related, settings) {
  const body = (data.sections || []).find((x) => x.title === 'Anuncio')?.body || '';
  const provider = heavyProvider(settings);
  return { kind: 'announcement-brief', input: { title: data.title, markdown: body, videos: (data.videos || []).map((v) => ({ title: v.title, text: v.text || '' })), related, json: provider === 'cloud' }, provider };
}

export async function saveBrief(data, text, related) {
  data.briefing = text; data.briefingKind = 'announcement'; data.briefRelated = related.map((x) => x.title);
  await updateExtract(data.id, { briefing: text, briefingKind: 'announcement', briefRelated: data.briefRelated });
}

// Un anuncio sin ver, listo para abrirlo: extracto, videos transcritos y Destacados. Si ya
// los tiene, no hace nada (ni cuesta nada). Devuelve true si preparó algo.
export async function prepararAnuncio(url) {
  const ref = parseItemUrl(url);
  if (!ref) return false;
  const known = (await listExtracts()).find((e) => sameUrl(e.url) === sameUrl(url) || sameUrl(e.url) === sameUrl(ref.url));
  let data = known ? await getExtract(known.id).catch(() => null) : null;
  if (data?.briefing && data.briefingKind === 'announcement' && !(data.videos || []).some((v) => !v.text && !v.failed)) return false;
  if (!data) data = await getExtract(await saveExtract(await extractItem(ref)));
  if (!data || data.kind !== 'Anuncio') return false;
  await transcribeVideos(data);
  const related = await relatedOfWeek(data).catch(() => []);
  const r = await askAi(briefRequest(data, related, await getSettings()));
  const text = String(r?.text || '').trim();
  if (text) await saveBrief(data, text, related);
  return !!text;
}
