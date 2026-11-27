// Armado de subtítulos por frases. Lo usan la transcripción (offscreen) y la capa de
// subtítulos (content script), que re-arma también los guardados con versiones anteriores.
//
// Unidad de TRADUCCIÓN: la frase (mejor contexto). Unidad de PANTALLA: el trozo original
// del transcriptor (corto, natural). Cada frase guarda sus trozos: { start, end, text, es }.

const MAX_CHARS = 140;
const MAX_SECONDS = 10;
const MAX_PART = 64;

/** segmentos [{start,end,text}] → frases [{start,end,text,parts:[{start,end,text}]}] */
export function tidy(segments) {
  const pieces = [];
  const push = (p) => {
    const text = String(p.text || '').trim();
    if (!text) return;
    if (text.length <= MAX_PART || p.end - p.start < 1.6) { pieces.push({ start: p.start, end: p.end, text, es: p.es }); return; }
    const cut = bestCut(text);
    const a = text.slice(0, cut).trim();
    const b = text.slice(cut).trim();
    if (!a || !b) { pieces.push({ start: p.start, end: p.end, text, es: p.es }); return; }
    const split = p.start + (p.end - p.start) * (a.length / text.length);
    push({ start: p.start, end: split, text: a }); // recursivo: sigue partiendo si aún es largo
    push({ start: split, end: p.end, text: b });
  };
  for (const s of segments || []) {
    for (const p of s.parts && s.parts.length ? s.parts : [s]) push(p);
  }
  const sentences = [];
  let cur = null;
  for (const p of pieces) {
    if (!cur) { cur = { start: p.start, end: p.end, text: p.text, parts: [p] }; continue; }
    const joined = cur.text + ' ' + p.text;
    const endsSentence = /[.!?]["')]?$/.test(cur.text);
    if (!endsSentence && joined.length <= MAX_CHARS && p.end - cur.start <= MAX_SECONDS && p.start - cur.end < 1.5) {
      cur.text = joined;
      cur.end = p.end;
      cur.parts.push(p);
    } else {
      sentences.push(cur);
      cur = { start: p.start, end: p.end, text: p.text, parts: [p] };
    }
  }
  if (cur) sentences.push(cur);
  return sentences;
}

// Índice de corte: la puntuación más cercana al centro; si no hay, el espacio más cercano.
export function bestCut(text) {
  const mid = text.length / 2;
  let best = -1;
  let bestDist = Infinity;
  const re = /[,;:.!?]\s/g;
  let m;
  while ((m = re.exec(text))) {
    const d = Math.abs(m.index + 1 - mid);
    if (d < bestDist && d < text.length * 0.3) { bestDist = d; best = m.index + 1; }
  }
  if (best > 0) return best;
  const spaces = [...text.matchAll(/\s/g)].map((x) => x.index);
  return spaces.reduce((acc, i) => (Math.abs(i - mid) < Math.abs(acc - mid) ? i : acc), spaces[0] || mid);
}

/** Reparte una traducción entre N trozos a proporción de la longitud del inglés, cortando en espacios. */
export function proportionalSplit(es, parts) {
  const n = parts.length;
  if (n <= 1) return [es];
  const total = parts.reduce((a, p) => a + p.text.length, 0) || 1;
  const words = es.split(/\s+/).filter(Boolean);
  const out = [];
  let i = 0;
  for (let k = 0; k < n; k++) {
    const want = k === n - 1 ? words.length - i : Math.max(1, Math.round((parts[k].text.length / total) * words.length));
    out.push(words.slice(i, i + want).join(' '));
    i += want;
  }
  return out;
}

/** Prompt para que la nube traduzca cada frase y la reparta en los mismos trozos que el inglés. */
export function alignPrompt(items) {
  const lines = [
    'Translate each English sentence into natural Spanish and split the translation into EXACTLY the same number of parts as the English parts, so part k in Spanish covers what part k says in English (keep the order of ideas).',
    'These are subtitles from a BYU-Pathway university lesson. Keep names as they are.',
    'Answer ONLY in this format, one block per sentence, nothing else:',
    '#<sentence number>',
    '1: <Spanish part 1>',
    '2: <Spanish part 2>',
    ''
  ];
  items.forEach((it, i) => {
    lines.push(`#${i + 1} (${it.parts.length} parts)`);
    it.parts.forEach((p, k) => lines.push(`${k + 1}: ${p.text}`));
    lines.push('');
  });
  return lines.join('\n');
}

/** Parsea la respuesta de alignPrompt. → array (por frase) de arrays de trozos en español, o null donde falló. */
export function parseAlign(text, items) {
  const blocks = String(text || '').split(/^\s*#\s*(\d+)[^\n]*$/m);
  const map = new Map();
  for (let i = 1; i < blocks.length; i += 2) map.set(+blocks[i], blocks[i + 1] || '');
  return items.map((it, i) => {
    const body = map.get(i + 1);
    if (!body) return null;
    const parts = [...body.matchAll(/^\s*(\d+)\s*:\s*(.+)$/gm)].map((m) => m[2].trim()).filter(Boolean);
    return parts.length === it.parts.length ? parts : null;
  });
}
