// Subtítulos propios: baja solo el audio del video (pista DASH/HLS más ligera, ~0,5 MB/min
// a 64 kbps), lo manda al servicio de transcripción OpenAI-compatible con marcas de tiempo
// y devuelve cues. El servicio admite 25 MB por llamada: lo que pasa de ahí va por tandas
// de segmentos (fMP4 con el init delante; a partir de la segunda tanda, con el reloj puesto
// a cero: `core/mp4.js`) o, si no hay segmentos, se decodifica aquí y va como WAV de 16 kHz
// mono por trozos de 5 min. Cada tanda después de la primera solapa 30 s con la anterior y
// recibe como contexto la cola de lo ya transcrito (lo que el servicio espera en `prompt`):
// sin eso, la primera ventana de una tanda que arranca a mitad de frase se perdía y el
// transcriptor devolvía la pista del título como si la hubieran dicho (visto el 21-09 en
// un video de 27 min: 35 s sin texto y "BYU Pathway Worldwide…" a los 25:47). Si aun así
// una tanda vuelve corta por el principio o por el final, ese tramo se decodifica aquí y va
// otra vez en WAV. Corre en el offscreen document (fetch con permisos de host, AudioContext).

import { codedError } from './errors.js';
import { tidy } from '../core/cues.js';
import { decodeToWavChunks, base64ToBlob } from '../core/wav.js';
import { fetchHlsAudio, groupSegments } from '../core/hls.js';
import { rebaseBatch } from '../core/mp4.js';

const MAX_UPLOAD = 24 * 1024 * 1024;
const OVERLAP = 30;  // segundos de solape entre tandas: la primera ventana de la nueva tanda ya esta cubierta por la anterior
const HEAD_MIN = 8;  // segundos sin texto tras el corte de una tanda que disparan el segundo intento del principio
const TAIL_MIN = 45; // segundos sin transcribir al final de una tanda que disparan el segundo intento del final
const CONTEXT_CHARS = 180; // cola del texto ya transcrito que se le da al transcriptor como contexto de la tanda siguiente

export async function transcribe({ mpd, mp4, src, wav, duration, name, hint, config, signal, onProgress }) {
  const { baseUrl, apiKey, transcribeModel } = config?.cloud || {};
  if (!apiKey) throw codedError('cloud-not-configured', 'Para generar subtítulos hace falta la API key de nube (Opciones → Nube).');
  const model = transcribeModel || 'whisper-1';

  const info = []; // que se mando y que volvio, para el registro de la pagina
  const api = { baseUrl, apiKey, model, hint, signal, onProgress, info };
  const finish = (cues) => ({ cues: tidy(cues), model, seconds: duration, info });
  const decodeAndSend = async (blob) => {
    onProgress?.('Extrayendo el audio…');
    const chunks = await decodeToWavChunks(await blob.arrayBuffer(), onProgress);
    return finish(await transcribeParts(chunks.map((c) => ({ blob: c.blob, filename: 'audio.wav', offset: c.offset })), api));
  };

  // Audio ya extraído por la página (cuando la extensión no puede bajar el archivo): trozos WAV en base64.
  if (Array.isArray(wav) && wav.length) {
    return finish(await transcribeParts(wav.map((w) => ({ blob: base64ToBlob(w.b64), filename: 'audio.wav', offset: w.offset })), api));
  }

  let audio = null;
  if (mpd) {
    try {
      onProgress?.('Descargando el audio…');
      audio = await fetchDashAudio(mpd, duration, signal, onProgress);
    } catch (err) {
      console.warn('[BYU Companion] audio DASH falló, se usa el MP4:', err?.message);
    }
  }
  if (!audio) {
    let url = mp4 || src;
    if (!url) throw new Error('Este video no expone un archivo que se pueda transcribir.');
    if (!audio && /\.m3u8(\?|$)/i.test(url)) {
      onProgress?.('Descargando el audio…');
      try {
        audio = await fetchHlsAudio(url, { signal, onProgress });
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        if (/Failed to fetch|NetworkError/i.test(err?.message || '')) throw codedError('fetch-failed', `La extensión no puede bajar el audio desde ${new URL(url).host}.`);
        throw err;
      }
    }
    // Canvas: la dirección es una redirección; su consulta "info" da los archivos reales.
    const canvas = !audio && /^(https:\/\/[^/]+)\/(media_attachments|media_objects)(?:_iframe)?\/([\w-]+)/.exec(url);
    if (canvas) {
      onProgress?.('Consultando el video en Canvas…');
      try {
        // Sin sesión, Canvas redirige al inicio de sesión de BYU (otro dominio): seguirlo solo
        // llenaba la consola de errores de CORS y acababa en "Failed to fetch" (visto el 23-09).
        const r = await fetch(`${canvas[1]}/${canvas[2]}/${canvas[3]}/info`, { signal, credentials: 'include', redirect: 'manual' });
        if (r.type === 'opaqueredirect') throw codedError('canvas-login', 'Canvas pide volver a iniciar sesión para bajar este video.');
        const info = await r.json();
        const sources = (info.media_sources || []).filter((m) => /^(video|audio)\//.test(m.content_type || '') && m.url);
        sources.sort((a, b) => (+a.bitrate || +a.size || 0) - (+b.bitrate || +b.size || 0));
        if (sources[0]) url = sources[0].url;
      } catch (err) {
        if (err?.code === 'canvas-login' || err?.name === 'AbortError') throw err;
        console.info('[BYU Companion] info de Canvas falló:', err?.message);
      }
    }
    if (!audio) audio = await fetchDirect(url, duration, signal, onProgress);
  }
  if (audio.needsDecode) return decodeAndSend(audio.blob);
  // Con segmentos (HLS/DASH): por tandas del tamaño que admite una llamada, cada una con
  // comprobación de que volvió entera. Sin segmentos y demasiado grande: decodificar aquí.
  if (audio.segments?.length) return finish(await transcribeGroups(audio.init, groupSegments(audio.init, audio.segments, MAX_UPLOAD, OVERLAP), api));
  if (audio.blob.size > MAX_UPLOAD) return decodeAndSend(audio.blob);
  onProgress?.(`Transcribiendo (${(audio.blob.size / 1e6).toFixed(1)} MB)…`);
  const part = await callApi({ ...api, blob: audio.blob, filename: audio.filename });
  info.push(`archivo de ${(audio.blob.size / 1e6).toFixed(1)} MB → ${part.length} trozos hasta ${Math.round(coveredUntil(part))} s`);
  return finish(part);
}

const coveredUntil = (part) => part.reduce((m, c) => Math.max(m, c.end || 0), 0);

// Tandas de segmentos fMP4 → cues en el tiempo del video. La primera tanda va tal cual; las
// demás con el reloj a cero (el transcriptor las ve como un archivo propio y devuelve tiempos
// desde 0, que aquí se desplazan), solapadas OVERLAP s con la anterior (`g.cut`: de esa tanda
// solo cuentan las palabras desde el corte) y con la cola del texto anterior como contexto.
// Si una tanda vuelve corta por el principio (más de HEAD_MIN s sin texto tras el corte) o por
// el final (más de TAIL_MIN s), ese tramo se decodifica aquí y se manda en WAV, que no
// depende de cómo lea el servicio un MP4 fragmentado.
async function transcribeGroups(init, groups, api) {
  const cues = [];
  const wrap = (segs) => { const b = rebaseBatch(init, segs.map((s) => s.buf)); return new Blob(init ? [b.init, ...b.segments] : b.segments, { type: 'audio/mp4' }); };
  // Segundos (dentro de la tanda) en que empieza el segmento que contiene `t`, y su indice.
  const segAt = (g, t) => { let acc = 0; let j = 0; while (j < g.segs.length - 1 && acc + g.segs[j].dur <= t) { acc += g.segs[j].dur; j++; } return { j, at: acc }; };
  // Un tramo de la tanda, decodificado aqui y transcrito en WAV con el mismo contexto. Solo
  // cuentan las palabras entre `cut` y `until` (segundos de la tanda): las de fuera ya estan.
  const viaWav = async (g, cut, until, prompt, label) => {
    const a = segAt(g, Math.max(0, cut - 2));
    const b = segAt(g, until + 2);
    const segs = g.segs.slice(a.j, b.j + 1);
    const wavChunks = await decodeToWavChunks(await wrap(segs).arrayBuffer(), api.onProgress);
    const parts = wavChunks.map((c) => ({ blob: c.blob, filename: 'audio.wav', offset: a.at + c.offset, cut: Math.max(0, cut - a.at - c.offset), until: until - a.at - c.offset }));
    return transcribeParts(parts, { ...api, info: null, hint: prompt, label });
  };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const label = groups.length > 1 ? `${i + 1}/${groups.length}` : '';
    const prompt = i === 0 ? api.hint : contextOf(cues);
    const blob = g.offset > 0 ? wrap(g.segs) : new Blob(init ? [init, ...g.segs.map((s) => s.buf)] : g.segs.map((s) => s.buf), { type: 'audio/mp4' });
    api.onProgress?.(`Transcribiendo${label ? ' ' + label : ''} (${(blob.size / 1e6).toFixed(1)} MB)…`);
    let part = await callApi({ ...api, blob, filename: 'audio.mp4', hint: prompt, cut: g.cut, label });
    const notes = [];
    const firstStart = part.length ? Math.min(...part.map((c) => c.start)) : g.dur;
    if (firstStart - g.cut > HEAD_MIN) {
      api.onProgress?.(`Transcribiendo${label ? ' ' + label : ''} · el principio otra vez…`);
      const head = await viaWav(g, g.cut, firstStart, prompt, label);
      part = head.concat(part);
      notes.push(`faltaban ${Math.round(firstStart - g.cut)} s al principio: ${head.length} trozos más en WAV`);
    }
    const covered = coveredUntil(part);
    if (g.dur - covered > TAIL_MIN) {
      api.onProgress?.(`Transcribiendo${label ? ' ' + label : ''} · el final otra vez…`);
      const tail = await viaWav(g, covered, g.dur + 1, contextOf(part), label);
      part = part.concat(tail);
      notes.push(`faltaban ${Math.round(g.dur - covered)} s al final: ${tail.length} trozos más en WAV`);
    }
    for (const c of part) cues.push({ start: c.start + g.offset, end: c.end + g.offset, text: c.text });
    api.info?.push(`tanda ${i + 1}/${groups.length}: ${(blob.size / 1e6).toFixed(1)} MB, ${Math.round(g.dur)} s desde ${Math.round(g.offset)} s (corte ${Math.round(g.cut)} s) → ${part.length} trozos hasta ${Math.round(coveredUntil(part))} s${notes.length ? ' · ' + notes.join(' · ') : ''}`);
  }
  return cues;
}

// La cola del texto ya transcrito, como contexto para lo que sigue (lo que el servicio
// espera en `prompt`: "continúa este audio").
function contextOf(cues) {
  const text = cues.map((c) => c.text).join(' ').trim();
  return text.length > CONTEXT_CHARS ? text.slice(-CONTEXT_CHARS).replace(/^\S*\s/, '') : text;
}

// Varias partes [{ blob, filename, offset }] → cues con el tiempo de cada parte sumado.
// Cada parte es un archivo propio que empieza en cero (WAV, o fMP4 con el reloj a cero); la
// primera recibe la pista (api.hint) y las demás la cola del texto anterior como contexto.
async function transcribeParts(parts, api) {
  const cues = [];
  for (let i = 0; i < parts.length; i++) {
    const { blob, filename, offset, cut = 0, until = Infinity } = parts[i];
    const label = api.label || `${i + 1}/${parts.length}`;
    api.onProgress?.(`Transcribiendo ${label}…`);
    const part = await callApi({ ...api, blob, filename, hint: i === 0 ? api.hint : contextOf(cues), cut, until, label });
    for (const c of part) cues.push({ start: c.start + offset, end: c.end + offset, text: c.text });
    api.info?.push(`parte ${i + 1}/${parts.length}: ${(blob.size / 1e6).toFixed(1)} MB desde ${Math.round(offset)} s → ${part.length} trozos hasta ${Math.round(coveredUntil(part))} s`);
  }
  return cues;
}

// Descarga directa: un archivo de audio/video (se manda tal cual) o, si lo que responde es
// un manifiesto (Canvas: DASH; otros: HLS), la pista de audio de ese manifiesto.
async function fetchDirect(url, duration, signal, onProgress) {
  onProgress?.('Descargando el video…');
  let res;
  try {
    res = await fetch(url, { signal, credentials: 'include' });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // Sin permiso de host ni CORS: solo la página puede bajarlo. El content script lo intentará.
    throw codedError('fetch-failed', `La extensión no puede bajar el archivo desde ${new URL(url).host}.`);
  }
  if (!res.ok) throw new Error(`El video respondió ${res.status}.`);
  const ctype = res.headers.get('content-type') || '';
  if (/text\/html|application\/json/i.test(ctype)) {
    throw new Error(`Lo que expone el reproductor no es un archivo de video (${ctype.split(';')[0]}).`);
  }
  const blob = await readWithProgress(res, onProgress, signal);
  const kind = await sniff(blob);
  console.info('[BYU Companion] archivo del video:', { url: url.slice(0, 120), ctype, size: blob.size, kind });
  if (kind) return { blob, filename: 'video.' + kind };
  if (blob.size < 2e6) {
    const head = await blob.slice(0, 4000).text().catch(() => '');
    if (/<MPD[\s>]/.test(head)) {
      onProgress?.('Descargando el audio…');
      return fetchDashAudio(res.url || url, duration, signal, onProgress, await blob.text());
    }
    if (/^#EXTM3U/.test(head.trim())) {
      onProgress?.('Descargando el audio…');
      return fetchHlsAudio(res.url || url, { signal, onProgress, text: await blob.text() });
    }
  }
  const head = await blob.slice(0, 200).text().catch(() => '');
  throw new Error(`El archivo bajado no parece audio ni video (tipo ${ctype.split(';')[0] || '?'}, ${(blob.size / 1e6).toFixed(1)} MB, empieza por "${head.replace(/\s+/g, ' ').slice(0, 40)}").`);
}

// ---------- DASH: solo la pista de audio más ligera ----------
// Soporta SegmentTemplate ($Number$ / $Time$ con SegmentTimeline), SegmentList y archivo
// único (SegmentBase / BaseURL). Brightcove usa la primera forma; Canvas, otra.

async function fetchDashAudio(mpdUrl, duration, signal, onProgress, xmlText) {
  const xml = xmlText ?? (await (await fetch(mpdUrl, { signal, credentials: 'include' })).text());
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const sets = [...doc.querySelectorAll('AdaptationSet')];
  const audioSet = sets.find((a) => /^audio/.test(a.getAttribute('mimeType') || a.getAttribute('contentType') || '') || a.querySelector('Representation[mimeType^="audio"]'))
    || sets.find((a) => /mp4a|opus|aac/i.test(a.getAttribute('codecs') || '') || a.querySelector('Representation[codecs*="mp4a"]'));
  if (!audioSet) throw new Error('sin pista de audio en el manifiesto');
  const reps = [...audioSet.querySelectorAll('Representation')].sort((a, b) => (+a.getAttribute('bandwidth') || 0) - (+b.getAttribute('bandwidth') || 0));
  const rep = reps[0];
  if (!rep) throw new Error('sin representaciones de audio');
  const repId = rep.getAttribute('id') || '';
  const bw = rep.getAttribute('bandwidth') || '';

  // BaseURL en cadena: MPD → Period → AdaptationSet → Representation
  let base = mpdUrl;
  for (const el of [doc.documentElement, audioSet.parentElement, audioSet, rep]) {
    const b = el && [...el.children].find((c) => c.localName === 'BaseURL');
    if (b) base = new URL(b.textContent.trim(), base).href;
  }
  const fill = (tpl, n, t) => String(tpl)
    .replace(/\$RepresentationID\$/g, repId)
    .replace(/\$Bandwidth\$/g, bw)
    .replace(/\$Time\$/g, String(t ?? 0))
    .replace(/\$Number(%0(\d+)d)?\$/g, (m, _p, w) => (w ? String(n).padStart(+w, '0') : String(n)));
  const total = duration || isoDuration(doc.documentElement.getAttribute('mediaPresentationDuration')) || isoDuration(audioSet.parentElement?.getAttribute('duration'));
  const getBlob = async (url, label) => {
    const r = await fetch(url, { signal, credentials: 'include' });
    if (!r.ok) throw new Error(`${label} → ${r.status}`);
    return r.arrayBuffer();
  };

  const st = rep.querySelector('SegmentTemplate') || [...audioSet.children].find((c) => c.localName === 'SegmentTemplate');
  const sl = rep.querySelector('SegmentList') || [...audioSet.children].find((c) => c.localName === 'SegmentList');
  let init = null;
  const segments = []; // { buf, dur } — dur en segundos (0 si no se sabe)

  if (st && st.getAttribute('media')) {
    const timescale = +st.getAttribute('timescale') || 1;
    const startNumber = +(st.getAttribute('startNumber') ?? 1);
    if (st.getAttribute('initialization')) init = await getBlob(new URL(fill(st.getAttribute('initialization'), startNumber, 0), base).href, 'init');
    const timeline = st.querySelector('SegmentTimeline');
    const items = []; // { n, t, dur }
    if (timeline) {
      let n = startNumber;
      let t = 0;
      for (const S of timeline.querySelectorAll('S')) {
        if (S.hasAttribute('t')) t = +S.getAttribute('t');
        const d = +S.getAttribute('d');
        let r = +(S.getAttribute('r') || 0);
        if (r < 0) r = Math.max(0, Math.ceil(((total * timescale) - t) / d) - 1);
        for (let k = 0; k <= r; k++) { items.push({ n, t, dur: d / timescale }); n++; t += d; }
      }
    } else {
      const segDur = (+st.getAttribute('duration') || 0) / timescale;
      if (!segDur || !total) throw new Error('duración de segmento desconocida');
      const count = Math.ceil(total / segDur);
      for (let i = 0; i < count; i++) items.push({ n: startNumber + i, t: Math.round(i * segDur * timescale), dur: segDur });
    }
    for (let i = 0; i < items.length; i++) {
      const url = new URL(fill(st.getAttribute('media'), items[i].n, items[i].t), base).href;
      try {
        segments.push({ buf: await getBlob(url, `segmento ${i}`), dur: items[i].dur });
      } catch (err) {
        if (i >= items.length - 2 && /404/.test(err.message)) break;
        throw err;
      }
      if (i % 5 === 0) onProgress?.(`Descargando el audio… ${Math.round(((i + 1) / items.length) * 100)} %`);
    }
  } else if (sl) {
    const ini = sl.querySelector('Initialization');
    if (ini && ini.getAttribute('sourceURL')) init = await getBlob(new URL(ini.getAttribute('sourceURL'), base).href, 'init');
    const segDur = (+sl.getAttribute('duration') || 0) / (+sl.getAttribute('timescale') || 1);
    const urls = [...sl.querySelectorAll('SegmentURL')].map((u) => u.getAttribute('media')).filter(Boolean);
    for (let i = 0; i < urls.length; i++) {
      segments.push({ buf: await getBlob(new URL(urls[i], base).href, `segmento ${i}`), dur: segDur });
      if (i % 5 === 0) onProgress?.(`Descargando el audio… ${Math.round(((i + 1) / urls.length) * 100)} %`);
    }
  } else {
    // Archivo único (SegmentBase o solo BaseURL): se baja entero, es la pista de audio.
    segments.push({ buf: await getBlob(base, 'archivo de audio'), dur: 0 });
  }
  if (!segments.length) throw new Error('el manifiesto no dio segmentos');
  const parts = init ? [init, ...segments.map((x) => x.buf)] : segments.map((x) => x.buf);
  const known = segments.length > 1 && segments.every((x) => x.dur > 0);
  return { blob: new Blob(parts, { type: 'audio/mp4' }), filename: 'audio.mp4', init, segments: known ? segments : null };
}

// Lee la respuesta a trozos informando del avance: una descarga larga en silencio dejaba
// morir al service worker (y con él la conexión) a los 30 s. Si no llega nada en 90 s, aborta.
async function readWithProgress(res, onProgress, signal) {
  const total = +res.headers.get('content-length') || 0;
  const reader = res.body.getReader();
  const parts = [];
  let received = 0;
  let lastReport = 0;
  let lastData = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - lastData > 90000) { try { reader.cancel('sin datos en 90 s'); } catch {} }
  }, 5000);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.byteLength;
      lastData = Date.now();
      if (Date.now() - lastReport > 2000) {
        lastReport = Date.now();
        onProgress?.(`Descargando el video… ${(received / 1e6).toFixed(1)}${total ? ' / ' + (total / 1e6).toFixed(1) : ''} MB`);
      }
    }
  } finally {
    clearInterval(watchdog);
  }
  if (!received) throw new Error('la descarga del video no entregó datos (¿sin permiso o conexión cortada?).');
  return new Blob(parts, { type: res.headers.get('content-type') || 'application/octet-stream' });
}

// Firma de los primeros bytes → extensión que entiende el transcriptor, o null.
async function sniff(blob) {
  const b = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const ascii = String.fromCharCode(...b);
  if (ascii.slice(4, 8) === 'ftyp') return 'mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WAVE') return 'wav';
  if (ascii.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  if (ascii.startsWith('OggS')) return 'ogg';
  if (ascii.startsWith('fLaC')) return 'flac';
  return null;
}

function isoDuration(s) {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?/.exec(s || '');
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

// ---------- API ----------

async function callApi({ baseUrl, apiKey, model, blob, filename, hint, cut = 0, until = Infinity, signal, onProgress, label = '' }) {
  const t0 = Date.now();
  const beat = setInterval(() => onProgress?.(`Transcribiendo${label ? ' ' + label : ''} · ${Math.round((Date.now() - t0) / 1000)} s`), 8000);
  try {
    return await callApiOnce({ baseUrl, apiKey, model, blob, filename, hint, cut, until, signal });
  } finally {
    clearInterval(beat);
  }
}

// Un trozo hecho solo de palabras de la pista o del contexto no es audio: es el
// transcriptor rellenando una ventana que no entendió (alucinación conocida de Whisper:
// "BYU Pathway Worldwide PathwayConnect PC 101 Life Skills BYU" en un video de otra cosa).
// Cuenta como eco si tiene 4+ palabras, todas menos una están en la pista, y al menos dos
// de ellas son palabras largas (6+ letras): las cortas comunes no bastan.
const wordsOf = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter(Boolean);
export function echoesPrompt(text, prompt) {
  const words = wordsOf(text);
  if (words.length < 4 || !prompt) return false;
  const set = new Set(wordsOf(prompt));
  const hits = words.filter((w) => set.has(w));
  return hits.length >= words.length - 1 && hits.filter((w) => w.length >= 6).length >= 2;
}

// Solo cuentan las palabras entre `cut` y `until` (segundos del archivo): lo de antes ya lo
// cubrió la tanda anterior (solape) y lo de después ya está; así no se duplica ni se corta
// una frase a mitad.
async function callApiOnce({ baseUrl, apiKey, model, blob, filename, hint, cut = 0, until = Infinity, signal }) {
  const form = new FormData();
  form.append('file', blob, filename);
  form.append('model', model);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  form.append('timestamp_granularities[]', 'word');
  form.append('language', 'en');
  if (hint) form.append('prompt', String(hint).slice(0, 800));
  const res = await fetch(baseUrl.replace(/\/+$/, '') + '/audio/transcriptions', {
    method: 'POST', signal, headers: { Authorization: 'Bearer ' + apiKey.trim() }, body: form
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw codedError('cloud-http', `La transcripción respondió ${res.status}: ${body.slice(0, 300)}`);
  }
  const json = await res.json();
  const keep = (list) => list.filter((c) => !echoesPrompt(c.text, hint));
  const inRange = (t) => t >= cut && t < until;
  const words = (json.words || []).filter((w) => w && w.word && inRange(+w.start || 0));
  if (words.length > 5) return keep(partsFromWords(words));
  const segs = (json.segments || []).filter((s) => inRange(+s.start || 0) || (cut > 0 && (+s.end || 0) > cut && (+s.start || 0) < cut && until === Infinity));
  if (!segs.length && json.text && !cut && until === Infinity) return keep([{ start: 0, end: 0, text: json.text }]);
  return keep(segs.map((s) => ({ start: +s.start || 0, end: +s.end || 0, text: String(s.text || '').trim() })).filter((s) => s.text));
}

// Trozos cortos a partir de los tiempos por palabra: se cierra el trozo en puntuación
// (si ya tiene un mínimo de texto) o al alcanzar el largo máximo.
const PART_MIN = 22;
const PART_MAX = 64;
function partsFromWords(words) {
  const out = [];
  let cur = null;
  for (const w of words) {
    const text = String(w.word).trim();
    if (!text) continue;
    if (!cur) { cur = { start: +w.start || 0, end: +w.end || 0, text }; continue; }
    const next = cur.text + ' ' + text;
    if (next.length > PART_MAX) { out.push(cur); cur = { start: +w.start || 0, end: +w.end || 0, text }; continue; }
    cur.text = next;
    cur.end = +w.end || cur.end;
    if (/[,;:.!?]["')]?$/.test(text) && cur.text.length >= PART_MIN) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
