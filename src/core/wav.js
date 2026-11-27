// Audio → WAV 16 kHz mono por trozos. Lo usan el offscreen document (archivos que puede
// bajar la extensión) y el content script (archivos que solo la página puede bajar).

export const CHUNK_SECONDS = 5 * 60;

/** Decodifica un archivo de audio/video y devuelve trozos WAV: [{ offset, blob }]. */
export async function decodeToWavChunks(arrayBuffer, onProgress, chunkSeconds = CHUNK_SECONDS) {
  // Se decodifica ya a 16 kHz (lo que se manda): a la tasa del equipo, una hora de audio
  // estéreo ocupaba más de 1 GB de memoria en este Mac; así, un tercio.
  const ctx = new AudioContext({ sampleRate: 16000 });
  let decoded;
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer);
  } finally {
    await ctx.close().catch(() => {});
  }
  const chunks = [];
  const total = decoded.duration;
  for (let offset = 0; offset < total; offset += chunkSeconds) {
    const len = Math.min(chunkSeconds, total - offset);
    const frames = Math.ceil(len * 16000);
    const off = new OfflineAudioContext(1, frames, 16000);
    const srcNode = off.createBufferSource();
    srcNode.buffer = decoded;
    srcNode.connect(off.destination);
    srcNode.start(0, offset, len);
    const out = await off.startRendering();
    chunks.push({ offset, blob: wavBlob(out.getChannelData(0), 16000) });
    onProgress?.(`Extrayendo el audio… ${Math.round(((offset + len) / total) * 100)} %`);
  }
  return chunks;
}

export function wavBlob(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++, o += 2) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

/** Blob → base64 (para pasar audio por mensajes de la extensión, que solo llevan texto). */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64ToBlob(b64, type = 'audio/wav') {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}
