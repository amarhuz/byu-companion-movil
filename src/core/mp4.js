// Trozos de MP4 fragmentado (CMAF: el init de la lista HLS/DASH + segmentos). Cuando un
// video largo se transcribe por tandas, cada tanda a partir de la segunda empieza a mitad
// del video: sus fragmentos llevan el reloj original (tfdt, sidx) y el init puede declarar
// la duracion del video entero. Un decodificador puede leer eso como "empieza en 0 y tiene
// 25 minutos de silencio delante" o como "dura lo que el video entero" (y cobrarlo). Aqui
// se reajusta la tanda para que su linea de tiempo empiece en cero y no declare duracion.
// Solo se tocan numeros en su sitio: ningun tamano cambia, ningun desplazamiento se mueve.

const ascii = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

// Cajas de un tramo [start, end): { type, start, hdr, end }. mdat y demas se saltan por tamano.
function* boxes(v, start, end) {
  let off = start;
  while (off + 8 <= end) {
    let size = v.getUint32(off);
    const type = ascii(v, off + 4);
    let hdr = 8;
    if (size === 1) { size = Number(v.getBigUint64(off + 8)); hdr = 16; }
    else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) break;
    yield { type, start: off, hdr, end: off + size };
    off += size;
  }
}
const child = (v, box, type) => { for (const b of boxes(v, box.start + box.hdr, box.end)) if (b.type === type) return b; return null; };
const children = (v, box, type) => [...boxes(v, box.start + box.hdr, box.end)].filter((b) => b.type === type);

// Campo de 32 o 64 bits segun la version de la caja (fullbox: version en el primer byte).
function read(v, at, wide) { return wide ? Number(v.getBigUint64(at)) : v.getUint32(at); }
function write(v, at, wide, n) { if (wide) v.setBigUint64(at, BigInt(Math.max(0, n))); else v.setUint32(at, Math.max(0, n)); }

/** Segmentos [ArrayBuffer] → copias con tfdt y sidx contados desde el primer fragmento de cada pista. */
export function rebaseSegments(segments) {
  const out = segments.map((b) => b.slice(0));
  const base = new Map(); // track_ID → primer baseMediaDecodeTime visto
  const traf = (v, moof) => children(v, moof, 'traf').map((t) => {
    const tfhd = child(v, t, 'tfhd');
    const tfdt = child(v, t, 'tfdt');
    if (!tfhd || !tfdt) return null;
    const wide = v.getUint8(tfdt.start + tfdt.hdr) === 1;
    return { track: v.getUint32(tfhd.start + tfhd.hdr + 4), at: tfdt.start + tfdt.hdr + 4, wide };
  }).filter(Boolean);
  for (const buf of out) {
    const v = new DataView(buf);
    for (const box of boxes(v, 0, buf.byteLength)) {
      if (box.type !== 'moof') continue;
      for (const t of traf(v, box)) if (!base.has(t.track)) base.set(t.track, read(v, t.at, t.wide));
    }
  }
  for (const buf of out) {
    const v = new DataView(buf);
    for (const box of boxes(v, 0, buf.byteLength)) {
      if (box.type === 'moof') {
        for (const t of traf(v, box)) write(v, t.at, t.wide, read(v, t.at, t.wide) - (base.get(t.track) || 0));
      } else if (box.type === 'sidx') {
        const wide = v.getUint8(box.start + box.hdr) === 1;
        const ref = v.getUint32(box.start + box.hdr + 4);
        const at = box.start + box.hdr + 12; // earliest_presentation_time
        if (base.has(ref)) write(v, at, wide, read(v, at, wide) - base.get(ref));
      }
    }
  }
  return out;
}

/** Init (ftyp + moov) → copia con las duraciones (mvhd, tkhd, mdhd, mehd) a cero: lo que dura lo dicen los fragmentos. */
export function stripDurations(init) {
  const buf = init.slice(0);
  const v = new DataView(buf);
  const zero = (box, v0, v1) => { if (!box) return; const wide = v.getUint8(box.start + box.hdr) === 1; write(v, box.start + box.hdr + (wide ? v1 : v0), wide, 0); };
  for (const moov of boxes(v, 0, buf.byteLength)) {
    if (moov.type !== 'moov') continue;
    zero(child(v, moov, 'mvhd'), 16, 24);
    for (const trak of children(v, moov, 'trak')) {
      zero(child(v, trak, 'tkhd'), 20, 28);
      const mdia = child(v, trak, 'mdia');
      if (mdia) zero(child(v, mdia, 'mdhd'), 16, 24);
    }
    const mvex = child(v, moov, 'mvex');
    if (mvex) zero(child(v, mvex, 'mehd'), 4, 4);
  }
  return buf;
}

/** Una tanda que empieza a mitad del video, lista para decodificar como si fuera un archivo propio. */
export function rebaseBatch(init, segments) {
  return { init: init ? stripDurations(init) : null, segments: rebaseSegments(segments) };
}
