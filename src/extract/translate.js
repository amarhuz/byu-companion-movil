import { LIST_MARK } from '../core/docx.js';
import { humanError } from '../core/errores.js';
import { ask } from '../core/messaging.js';
import { S, note } from './shared.js';

// ---------- Traducción ----------

export async function translateAll() {
  if (S.working) return false;
  S.working = true;
  note('Traduciendo…');
  try {
    S.parsed = S.data.sections.map((s) => unitsOf(s.body));
    const items = [];
    S.parsed.forEach((units, si) => units.forEach((u, ui) => {
      // Una sección con su traducción oficial (el discurso del devocional) no se traduce.
      if (S.data.sections[si]?.es) return;
      if (u.text != null && words(u.text)) items.push({ si, ui, ...protect(u.text) });
      else if (u.table) u.table.forEach((c, ci) => { if (words(c)) items.push({ si, ui, ci, ...protect(c) }); });
    }));
    const texts = items.map((x) => x.stripped);
    const withTitle = words(S.data.title) ? [...texts, S.data.title] : texts;
    const out = await batched(withTitle);
    S.esTitle = words(S.data.title) ? (out[out.length - 1] || S.data.title) : S.data.title;
    S.esUnits = S.parsed.map((units) => units.map((u) => (u.table ? u.table.slice() : null)));
    items.forEach((it, k) => {
      const t = restore(out[k] || '', it.urls);
      if (it.ci != null) S.esUnits[it.si][it.ui][it.ci] = t;
      else S.esUnits[it.si][it.ui] = t;
    });
    note('');
    return true;
  } catch (err) {
    S.esUnits = null;
    note('No se pudo traducir: ' + humanError(err) + ' · El inglés sigue disponible.');
    return false;
  } finally {
    S.working = false;
  }
}

// Traduce un cuerpo Markdown por lineas (prefijos y enlaces intactos) y lo vuelve a armar.
export async function translateBody(body) {
  const units = unitsOf(body);
  const items = [];
  units.forEach((u, ui) => {
    if (u.text != null && words(u.text)) items.push({ ui, ...protect(u.text) });
    else if (u.table) u.table.forEach((c, ci) => { if (words(c)) items.push({ ui, ci, ...protect(c) }); });
  });
  const out = await batched(items.map((x) => x.stripped));
  const es = units.map((u) => (u.table ? u.table.slice() : null));
  items.forEach((it, k) => {
    const t = restore(out[k] || '', it.urls);
    if (it.ci != null) es[it.ui][it.ci] = t; else es[it.ui] = t;
  });
  return { units, es };
}

export function joinUnits(units, es, mode) {
  const out = [];
  units.forEach((u, ui) => {
    if (u.raw != null) { out.push(u.raw); return; }
    if (u.table) {
      if (mode === 'bi') { out.push(rowOf(u.table)); const tr = es[ui]; if (tr && tr.join('|') !== u.table.join('|')) out.push(rowOf(tr)); }
      else out.push(rowOf(es[ui] || u.table));
      return;
    }
    const t = es[ui];
    if (mode === 'bi') { out.push(u.prefix + u.text); if (t && t.trim() && t.trim() !== u.text.trim()) out.push('> ' + t.trim()); }
    else out.push(u.prefix + (t ? t : u.text));
  });
  return out.join('\n');
}

export async function batched(texts) {
  const out = [];
  const SIZE = 40;
  for (let i = 0; i < texts.length; i += SIZE) {
    if (texts.length > SIZE) note(`Traduciendo… ${Math.min(i + SIZE, texts.length)} de ${texts.length}`);
    out.push(...await ask('translate-many', { texts: texts.slice(i, i + SIZE), from: 'en', target: 'es' }));
  }
  return out;
}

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

// ---------- Armado del texto según el idioma ----------

export function currentMarkdown() {
  if (S.lang === 'en' || !S.esUnits) return S.data.markdown;
  const lines = [`# ${S.lang === 'es' ? S.esTitle : S.data.title}`];
  if (S.lang === 'bi' && S.esTitle && S.esTitle !== S.data.title) lines.push('', `> ${S.esTitle}`);
  lines.push('');
  for (const [k, v] of S.data.meta || []) lines.push(`- **${k}:** ${v}`);
  S.data.sections.forEach((s, si) => {
    lines.push('', '---', '', `## ${s.title}`, '', S.lang === 'es' ? bodyEs(si) : bodyBi(si));
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function bodyEs(si) {
  if (S.data.sections[si]?.es) return S.data.sections[si].es;
  return S.parsed[si].map((u, ui) => {
    if (u.raw != null) return u.raw;
    if (u.table) return rowOf(S.esUnits[si][ui] || u.table);
    const t = S.esUnits[si][ui];
    return u.prefix + (t ? t : u.text);
  }).join('\n');
}

export function bodyBi(si) {
  const out = [];
  S.parsed[si].forEach((u, ui) => {
    if (u.raw != null) { out.push(u.raw); return; }
    if (u.table) {
      out.push(rowOf(u.table));
      const tr = S.esUnits[si][ui];
      if (tr && tr.join('|') !== u.table.join('|')) out.push(rowOf(tr));
      return;
    }
    out.push(u.prefix + u.text);
    const t = S.esUnits[si][ui];
    if (t && t.trim() && t.trim() !== u.text.trim()) out.push('> ' + t.trim());
  });
  return out.join('\n');
}
