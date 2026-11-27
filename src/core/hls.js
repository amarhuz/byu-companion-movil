// Descarga de audio desde listas HLS y desempaquetado de MPEG-TS. Lo usan el offscreen
// document y, cuando solo la página puede bajar el archivo, el content script.
//
// - Lista maestra → pista de solo audio si existe; si no, la variante más ligera.
// - Segmentos fMP4 (EXT-X-MAP): se concatenan y el transcriptor los lee tal cual.
// - Segmentos .ts: se desempaquetan aquí (PAT → PMT → PID de audio → PES → flujo AAC/ADTS
//   o MPEG audio), que el navegador sí decodifica con decodeAudioData.

export async function fetchHlsAudio(url, { signal, onProgress, credentials = 'include', text } = {}) {
  const get = async (u, asText) => {
    const r = await fetch(u, { signal, credentials });
    if (!r.ok) throw new Error(`HLS: ${u.slice(0, 80)} → ${r.status}`);
    return asText ? r.text() : r.arrayBuffer();
  };
  let playlist = text ?? (await get(url, true));
  let plUrl = url;
  if (/#EXT-X-STREAM-INF/.test(playlist)) {
    const audioMedia = [...playlist.matchAll(/#EXT-X-MEDIA:([^\n]*TYPE=AUDIO[^\n]*)/g)].map((m) => (m[1].match(/URI="([^"]+)"/) || [])[1]).filter(Boolean)[0];
    let next = audioMedia;
    if (!next) {
      const variants = [...playlist.matchAll(/#EXT-X-STREAM-INF:([^\n]*)\n([^\n#]+)/g)].map((m) => ({ bw: +((m[1].match(/AVERAGE-BANDWIDTH=(\d+)/) || m[1].match(/BANDWIDTH=(\d+)/) || [])[1] || 0), uri: m[2].trim() }));
      variants.sort((a, b) => a.bw - b.bw);
      next = variants[0]?.uri;
    }
    if (!next) throw new Error('lista HLS sin variantes');
    plUrl = new URL(next, url).href;
    playlist = await get(plUrl, true);
  }
  const { init, segs, durs } = parsePlaylist(playlist);
  if (!segs.length) throw new Error('lista HLS sin segmentos');
  const isTs = !init && /\.ts(\?|$)/i.test(segs[0]);
  const initBuf = init ? await get(new URL(init, plUrl).href) : null;
  const parts = [];
  for (let i = 0; i < segs.length; i++) {
    parts.push(await get(new URL(segs[i], plUrl).href));
    if (i % 5 === 0) onProgress?.(`Descargando el audio… ${Math.round(((i + 1) / segs.length) * 100)} %`);
  }
  if (isTs) {
    onProgress?.('Desempaquetando el audio…');
    const { data, codec } = tsToAudio(parts);
    return { blob: new Blob([data], { type: codec === 'aac' ? 'audio/aac' : 'audio/mpeg' }), filename: codec === 'aac' ? 'audio.aac' : 'audio.mp3', container: codec, needsDecode: true };
  }
  // fMP4: ademas del archivo entero, los segmentos con su duracion, para poder mandarlos
  // por tandas cuando el total pasa del limite del transcriptor (25 MB).
  const segments = durs.every((d) => d > 0) ? parts.map((buf, i) => ({ buf, dur: durs[i] })) : null;
  return { blob: new Blob(initBuf ? [initBuf, ...parts] : parts, { type: 'audio/mp4' }), filename: 'audio.mp4', container: 'mp4', needsDecode: false, init: initBuf, segments };
}

// ---------- Subtítulos que ya trae el video ----------
// Muchas listas HLS llevan sus subtítulos (Mux, por ejemplo: inglés profesional y
// otros idiomas). Algunos reproductores (mux-player con hls.js) solo los cargan cuando
// se muestran en pantalla, así que la pista "oculta" que pedía la extensión llegaba vacía y
// Daniel pagaba whisper por algo que el video ya tenía (22-09). Se leen directamente.

/** La dirección de la pista de subtítulos de `lang` en una lista maestra, o ''. */
export function subtitleRendition(master, lang = 'en') {
  const rows = [...String(master || '').matchAll(/^#EXT-X-MEDIA:(.*TYPE=SUBTITLES.*)$/gm)].map((m) => m[1]);
  const attr = (row, k) => (new RegExp(k + '="([^"]*)"').exec(row) || [])[1] || '';
  const pick = rows.find((r) => attr(r, 'LANGUAGE').toLowerCase().startsWith(lang)) || rows.find((r) => new RegExp(lang === 'en' ? 'english' : lang, 'i').test(attr(r, 'NAME')));
  return pick ? attr(pick, 'URI') : '';
}

const vttTime = (t) => { const p = t.split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };

/** Texto WebVTT (uno o varios segmentos seguidos) → cues [{ start, end, text }], sin repetidos. */
export function parseVtt(text, seen = new Set()) {
  const out = [];
  for (const block of String(text || '').replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const m = /((?:\d+:)?\d{1,2}:\d{2}\.\d{3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}\.\d{3})/.exec(lines[i]);
    if (!m) continue;
    const cue = { start: vttTime(m[1]), end: vttTime(m[2]), text: lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() };
    if (!cue.text) continue;
    // Una frase que cruza el corte entre dos segmentos viene en los dos.
    const key = cue.start.toFixed(2) + '|' + cue.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cue);
  }
  return out;
}

/** Los subtítulos en inglés que trae una lista HLS → cues, o null si no trae. */
export async function hlsSubtitles(url, { signal, credentials = 'include' } = {}) {
  const get = async (u) => { const r = await fetch(u, { signal, credentials }); if (!r.ok) throw new Error(`HLS subtítulos: ${r.status}`); return r.text(); };
  const master = await get(url);
  const uri = subtitleRendition(master, 'en');
  if (!uri) return null;
  const plUrl = new URL(uri, url).href;
  const { segs } = parsePlaylist(await get(plUrl));
  const texts = [];
  for (let i = 0; i < segs.length; i += 8) texts.push(...await Promise.all(segs.slice(i, i + 8).map((s) => get(new URL(s, plUrl).href))));
  const seen = new Set();
  const cues = texts.flatMap((t) => parseVtt(t, seen)).sort((a, b) => a.start - b.start);
  return cues.length ? cues : null;
}

/** Lista de medios HLS → { init, segs, durs }: mapa de inicializacion, URIs y duracion (s) de cada segmento (#EXTINF). */
export function parsePlaylist(text) {
  const init = (String(text).match(/#EXT-X-MAP:URI="([^"]+)"/) || [])[1] || null;
  const segs = [];
  const durs = [];
  let dur = 0;
  for (const raw of String(text).split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#EXTINF:')) dur = parseFloat(l.slice(8)) || 0;
    else if (!l.startsWith('#')) { segs.push(l); durs.push(dur); dur = 0; }
  }
  return { init, segs, durs };
}

/**
 * Segmentos [{ buf, dur }] → tandas que caben en `max` bytes contando el init delante de
 * cada una: [{ segs, size, offset, dur, cut }] (segundos del video). Cada tanda después de
 * la primera empieza `overlap` s antes del corte con los últimos segmentos de la anterior:
 * `cut` es el segundo (dentro de la tanda) desde el que cuentan sus palabras.
 */
export function groupSegments(init, segments, max, overlap = 0) {
  const initSize = init?.byteLength || 0;
  const groups = [];
  let cur = null;
  let offset = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    if (!cur || cur.size + s.buf.byteLength > max) {
      cur = { segs: [], size: initSize, offset, dur: 0, cut: 0 };
      if (groups.length && overlap > 0) {
        // Solape: los últimos segmentos de la tanda anterior, mientras quepan.
        const prev = groups[groups.length - 1];
        const back = [];
        let dur = 0;
        let size = 0;
        for (let k = prev.segs.length - 1; k >= 0 && dur < overlap; k--) {
          if (cur.size + size + prev.segs[k].buf.byteLength + s.buf.byteLength > max) break;
          back.unshift(prev.segs[k]);
          dur += prev.segs[k].dur;
          size += prev.segs[k].buf.byteLength;
        }
        cur.segs.push(...back);
        cur.size += size;
        cur.dur = dur;
        cur.cut = dur;
        cur.offset = offset - dur;
      }
      groups.push(cur);
    }
    cur.segs.push(s);
    cur.size += s.buf.byteLength;
    cur.dur += s.dur;
    offset += s.dur;
  }
  return groups;
}

/** Segmentos MPEG-TS (ArrayBuffer[]) → { data: Uint8Array (ADTS AAC o MPEG audio), codec: 'aac' | 'mp3' } */
export function tsToAudio(buffers) {
  let pmtPid = -1;
  let audioPid = -1;
  let codec = null;
  const out = [];
  let total = 0;
  let pesBuf = null; // trozos del PES en curso

  const flushPes = () => {
    if (!pesBuf) return;
    const pes = concat(pesBuf);
    pesBuf = null;
    // Cabecera PES: 00 00 01 stream_id len(2) flags(2) header_len(1) [header] datos
    if (pes.length < 9 || pes[0] !== 0 || pes[1] !== 0 || pes[2] !== 1) return;
    const headerLen = pes[8];
    const es = pes.subarray(9 + headerLen);
    if (es.length) { out.push(es); total += es.length; }
  };

  for (const buf of buffers) {
    const b = new Uint8Array(buf);
    for (let off = 0; off + 188 <= b.length; off += 188) {
      if (b[off] !== 0x47) { const next = b.indexOf(0x47, off + 1); if (next < 0) break; off = next - 188; continue; }
      const pusi = (b[off + 1] & 0x40) !== 0;
      const pid = ((b[off + 1] & 0x1f) << 8) | b[off + 2];
      const afc = (b[off + 3] >> 4) & 3;
      let p = off + 4;
      if (afc & 2) p += 1 + b[off + 4]; // campo de adaptación
      if (!(afc & 1) || p >= off + 188) continue; // sin carga útil
      const payload = b.subarray(p, off + 188);

      if (pid === 0 && pmtPid < 0) {
        // PAT: pointer_field, luego tabla; entradas de 4 bytes tras 8 de cabecera, hasta el CRC.
        const t = payload.subarray(payload[0] + 1);
        const sectionLen = ((t[1] & 0x0f) << 8) | t[2];
        for (let i = 8; i + 4 <= 3 + sectionLen - 4; i += 4) {
          const program = (t[i] << 8) | t[i + 1];
          const pidX = ((t[i + 2] & 0x1f) << 8) | t[i + 3];
          if (program !== 0) { pmtPid = pidX; break; }
        }
      } else if (pid === pmtPid && audioPid < 0) {
        const t = payload.subarray(payload[0] + 1);
        const sectionLen = ((t[1] & 0x0f) << 8) | t[2];
        const infoLen = ((t[10] & 0x0f) << 8) | t[11];
        let i = 12 + infoLen;
        const end = 3 + sectionLen - 4;
        while (i + 5 <= end) {
          const type = t[i];
          const esPid = ((t[i + 1] & 0x1f) << 8) | t[i + 2];
          const esLen = ((t[i + 3] & 0x0f) << 8) | t[i + 4];
          if (type === 0x0f) { audioPid = esPid; codec = 'aac'; break; }
          if (type === 0x03 || type === 0x04) { audioPid = esPid; codec = 'mp3'; break; }
          i += 5 + esLen;
        }
        if (audioPid < 0) throw new Error('el flujo TS no trae audio AAC ni MP3 reconocible');
      } else if (pid === audioPid) {
        if (pusi) { flushPes(); pesBuf = []; }
        if (pesBuf) pesBuf.push(payload);
      }
    }
  }
  flushPes();
  if (!out.length) throw new Error('no se encontró audio en los segmentos TS');
  const data = new Uint8Array(total);
  let o = 0;
  for (const chunk of out) { data.set(chunk, o); o += chunk.length; }
  return { data, codec };
}

function concat(chunks) {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
