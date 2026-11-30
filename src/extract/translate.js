import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { ask } from '../core/messaging.js';
import { apuntarEs, cellsOf, claveEs, faltanEs, protect, recortarEs, restore, rowOf, textosDe, unitsOf, words } from '../core/traduccion.js';
import { S, note } from './shared.js';

// Las piezas puras viven en core/traduccion.js (las usa también la preparación de la semana).
export { cellsOf, protect, restore, rowOf, unitsOf, words };

// ---------- Traducción ----------

export async function translateAll() {
  if (S.working) return false;
  S.working = true;
  note('Traduciendo…');
  try {
    // Las mismas líneas que traduce de antemano la computadora (core/traduccion.js: textosDe).
    const { parsed, items, texts: withTitle } = textosDe(S.data);
    S.parsed = parsed;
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

// Con la memoria de la página: solo se traduce lo que falta, y lo traducido se guarda con ella
// (y llega al otro aparato). Antes cada "Español" volvía a traducir todo (en el teléfono, a la IA).
export async function batched(texts) {
  const mem = { ...(S.data?.esMem || {}) };
  const falta = faltanEs(mem, texts);
  const SIZE = 40;
  for (let i = 0; i < falta.length; i += SIZE) {
    if (falta.length > SIZE) note(`Traduciendo… ${Math.min(i + SIZE, falta.length)} de ${falta.length}`);
    const parte = falta.slice(i, i + SIZE);
    apuntarEs(mem, parte, await ask('translate-many', { texts: parte, from: 'en', target: 'es' }), { igual: !globalThis.BYU_MOVIL });
  }
  if (falta.length && S.data?.id) {
    S.data.esMem = recortarEs(mem);
    updateExtract(S.data.id, { esMem: S.data.esMem }).catch(() => {});
  }
  return texts.map((t) => mem[claveEs(t)] ?? t);
}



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
