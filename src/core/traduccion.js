// El texto completo en español (el botón Inglés/Español del texto original), común a la vista
// (extract/translate.js) y a la preparación de la semana (preparar.js). Sin DOM.
//
// La memoria de traducciones va con la página (`esMem`: clave del texto → traducción) y viaja
// con ella por la nube: lo que se tradujo una vez (en la computadora, con el traductor local y
// gratis; o en el teléfono, con la nube) sirve en los dos aparatos y no se vuelve a pagar
// (28-11). La computadora deja traducido de antemano el texto de lo pendiente de la semana.

import { LIST_MARK } from './docx.js';

// Los enlaces no se traducen: se apartan y se vuelven a poner por orden. Si al volver no
// cuadran (el traductor movió los corchetes), se deja el texto sin enlace antes que roto.
export function protect(text) {
  const urls = [];
  const stripped = String(text).replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (m, bang, label) => {
    urls.push(m.slice(m.lastIndexOf('(') + 1, -1));
    return `${bang}[${label}]`;
  });
  return { stripped, urls };
}

export function restore(text, urls) {
  if (!urls.length) return text;
  let i = 0;
  const out = text.replace(/(!?)\[([^\]]*)\]/g, (m, bang, label) => (i < urls.length ? `${bang}[${label}](${urls[i++]})` : m));
  return i === urls.length ? out : text;
}

export const words = (t) => /[A-Za-z]{2,}/.test(String(t || ''));

// Parte el cuerpo en líneas con su prefijo de Markdown aparte, para traducir solo el texto.
// Las marcas de lista ("3.", y las de Word: "a.", "iii.") van en el prefijo: no se traducen.
const PREFIX = new RegExp(`^(\\s*(?:#{1,6}\\s+|(?:${LIST_MARK.source})\\s+|>\\s?)?)([\\s\\S]*)$`);
export function unitsOf(body) {
  const units = [];
  let fence = false;
  for (const line of String(body || '').split('\n')) {
    if (/^```/.test(line)) { fence = !fence; units.push({ raw: line }); continue; }
    if (fence || !line.trim() || /^\s*-{3,}\s*$/.test(line) || /^\s*\|[\s:|-]+\|\s*$/.test(line)) { units.push({ raw: line }); continue; }
    if (/^\s*\|/.test(line)) { units.push({ table: cellsOf(line) }); continue; }
    // Una imagen sola en su linea (la de una plantilla de Word) no tiene nada que traducir.
    if (/^\s*!\[[^\]]*\]\([^)\s]+\)\s*$/.test(line)) { units.push({ raw: line }); continue; }
    const m = PREFIX.exec(line);
    units.push({ prefix: m[1], text: m[2] });
  }
  return units;
}

export const cellsOf = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
export const rowOf = (cells) => `| ${cells.join(' | ')} |`;

// Lo que se traduce del texto de una página: cada línea (o celda) con palabras de cada sección,
// menos la sección que trae su traducción oficial (el discurso del devocional), y el título.
export function textosDe(data) {
  const parsed = (data.sections || []).map((s) => unitsOf(s.body));
  const items = [];
  parsed.forEach((units, si) => units.forEach((u, ui) => {
    if (data.sections[si]?.es) return;
    if (u.text != null && words(u.text)) items.push({ si, ui, ...protect(u.text) });
    else if (u.table) u.table.forEach((c, ci) => { if (words(c)) items.push({ si, ui, ci, ...protect(c) }); });
  }));
  const texts = items.map((x) => x.stripped);
  if (words(data.title)) texts.push(data.title);
  return { parsed, items, texts };
}

// ---------- La memoria de traducciones de la página ----------

export const claveEs = (t) => { const s = String(t); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return `${s.length}:${h}`; };
export const faltanEs = (mem, texts) => [...new Set(texts.filter((t) => mem?.[claveEs(t)] == null))];
// Lo que vuelve vacío es un fallo y no se recuerda. Lo que vuelve igual depende de quién tradujo:
// el traductor de la computadora devuelve igual un nombre o una cifra (y en un fallo, vacío), así
// que se recuerda (`igual`) y el teléfono no vuelve a pedirlo; en el teléfono, igual es su fallo.
export function apuntarEs(mem, texts, out, { igual = false } = {}) {
  texts.forEach((t, k) => { if (typeof out?.[k] === 'string' && out[k].trim() && (igual || out[k] !== t)) mem[claveEs(t)] = out[k]; });
  return mem;
}
// Con tope: una página con muchos materiales traducidos no crece sin límite (se van los más viejos).
export function recortarEs(mem, max = 400000) {
  const e = Object.entries(mem);
  let size = JSON.stringify(mem).length;
  while (size > max && e.length) { const [k, v] = e.shift(); size -= k.length + String(v).length + 6; }
  return Object.fromEntries(e);
}
