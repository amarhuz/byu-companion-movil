// HTML → Markdown. Lo justo para que el contenido de una página se pueda leer, pegar en
// otra herramienta de IA o imprimir sin el ruido de la interfaz: títulos, párrafos, listas,
// enlaces, tablas, código y citas. No pretende ser reversible.
//
// Se recorre el DOM vivo (no una copia) para poder preguntar por el estilo calculado: las
// páginas de Canvas están llenas de plantillas y menús ocultos que en el HTML sí existen.

import { mathToText } from './mathtext.js';

// Lo que nunca es contenido: interfaz, scripts y la propia capa de la extensión.
const DROP = [
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed',
  'form', 'input', 'textarea', 'select', 'button', 'nav', 'dialog', 'audio', 'video',
  'byu-captions', 'byu-bubble', 'byu-toast',
  '[aria-hidden="true"]', '[hidden]', '[role="navigation"]', '[role="toolbar"]',
  '.screenreader-only', '.sr-only', '.visually-hidden', '.hidden',
  '#breadcrumbs', '#right-side', '#sequence_footer', '#module_sequence_footer',
  '.ic-Action-header', '.assignment-buttons', '.discussion-toolbar', '.pagination'
].join(',');

function skip(el, win) {
  try { if (el.matches(DROP)) return true; } catch { /* selector raro */ }
  try {
    const st = win.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden') return true;
  } catch { /* elemento fuera del documento */ }
  return false;
}

// La negrita y los enlaces suelen traer el espacio dentro (<strong>texto </strong>): si se
// recorta sin mas, las palabras se pegan. El espacio se saca fuera de las marcas.
function edges(raw) {
  return [/^\s/.test(raw) ? ' ' : '', /\s$/.test(raw) ? ' ' : ''];
}

function wrap(raw, mark) {
  const t = raw.trim();
  if (!t) return '';
  // Un titulo o un bloque dentro de <b> (pasa en el Resource Center: <b><h3>…</h3></b>) no
  // se envuelve: se deja como bloque.
  if (/\n/.test(t) || /^#{1,6}\s/.test(t)) return raw;
  const [lead, tail] = edges(raw);
  return `${lead}${mark}${t}${mark}${tail}`;
}

function absolute(url, base) {
  try { return new URL(url, base).href; } catch { return url; }
}

/** Contenido de un elemento como Markdown. */
export function htmlToMarkdown(root, base, { shift = 2 } = {}) {
  const doc = root.ownerDocument;
  const win = doc.defaultView || window;
  return tidy(render(root, { base: base || doc.location.href, win, depth: 0, shift }));
}

/** Un trozo de HTML suelto (por ejemplo el que devuelve la API de Canvas). */
export function fragmentToMarkdown(html, base, { shift = 2 } = {}) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  // Sin ventana propia no hay estilo calculado; el recorrido lo tolera.
  return tidy(render(doc.body, { base, win: doc.defaultView || { getComputedStyle: () => ({}) }, depth: 0, shift }));
}

/** Texto plano de un trozo de HTML (rúbricas, descripciones cortas). */
export function fragmentToText(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

function render(node, ctx) {
  if (node.nodeType === 3) return node.nodeValue.replace(/\s+/g, ' ');
  if (node.nodeType !== 1) return '';
  const el = node;
  if (skip(el, ctx.win)) return '';
  const tag = el.tagName;
  const kids = (c) => [...el.childNodes].map((n) => render(n, c || ctx)).join('');

  switch (tag) {
    case 'BR': return '\n';
    case 'HR': return '\n\n---\n\n';
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6': {
      const t = kids().trim();
      const level = Math.min(6, +tag[1] + (ctx.shift || 0));
      return t ? `\n\n${'#'.repeat(level)} ${t}\n\n` : '';
    }
    case 'P': case 'DIV': case 'SECTION': case 'ARTICLE': case 'HEADER': case 'FOOTER':
    case 'MAIN': case 'ASIDE': case 'FIGURE': case 'FIGCAPTION': case 'ADDRESS': {
      const t = kids();
      return t.trim() ? `\n\n${t.trim()}\n\n` : '';
    }
    case 'BLOCKQUOTE': {
      const t = kids().trim();
      return t ? `\n\n${t.split('\n').map((l) => '> ' + l).join('\n')}\n\n` : '';
    }
    case 'PRE': {
      const t = (el.textContent || '').replace(/\s+$/, '');
      return t ? `\n\n\`\`\`\n${t}\n\`\`\`\n\n` : '';
    }
    case 'CODE': case 'KBD': case 'SAMP': {
      if (el.closest('pre')) return el.textContent || '';
      const t = (el.textContent || '').trim();
      return t ? '`' + t + '`' : '';
    }
    case 'STRONG': case 'B': return wrap(kids(), '**');
    case 'EM': case 'I': return wrap(kids(), '*');
    case 'A': {
      const raw = kids();
      const t = raw.trim();
      const href = el.getAttribute('href');
      if (!t) return '';
      const [lead, tail] = edges(raw);
      if (!href || /^(javascript|#)/i.test(href) || /\n/.test(t)) return lead + t + tail;
      return `${lead}[${t}](${absolute(href, ctx.base)})${tail}`;
    }
    case 'IMG': {
      const src = el.getAttribute('src');
      if (!src || /^data:/i.test(src)) return ''; // incrustadas en data: son iconos, nunca contenido
      // Iconos y adornos (el lapicito de "Writing Prompt"): en la pagina miden 40 px por
      // CSS, pero el archivo es grande. Fuera si son pequenos, vectoriales o decorativos.
      const w = parseInt(el.getAttribute('width'), 10) || 0;
      const h = parseInt(el.getAttribute('height'), 10) || 0;
      let shown = 0;
      try { shown = ctx.win.getComputedStyle ? (el.getBoundingClientRect?.().width || 0) : 0; } catch {}
      const alt = (el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      if ((w && w <= 80) || (h && h <= 80) || (shown && shown <= 80) || /\.svg(\?|$)/i.test(src) || /icon|bullet|spacer|pixel/i.test(src + ' ' + el.className) || el.getAttribute('role') === 'presentation') return '';
      return `![${alt}](${absolute(src, ctx.base)})`;
    }
    case 'UL': case 'OL': return renderList(el, ctx);
    case 'LI': return kids(); // normalmente lo cubre renderList
    case 'TABLE': return renderTable(el, ctx);
    case 'DT': { const t = kids().trim(); return t ? `\n\n**${t}**\n` : ''; }
    case 'DD': { const t = kids().trim(); return t ? `${t}\n` : ''; }
    default: return kids();
  }
}

function renderList(el, ctx) {
  const ordered = el.tagName === 'OL';
  const start = ordered ? (parseInt(el.getAttribute('start'), 10) || 1) : 1;
  const pad = '  '.repeat(ctx.depth);
  const sub = { ...ctx, depth: ctx.depth + 1 };
  const items = [];
  let n = 0;
  for (const li of el.children) {
    if (skip(li, ctx.win)) continue;
    // Canvas mete listas dentro de listas sin <li> ("ol > ol > li", W05 Break-Even Analysis, 25-11):
    // se perdian los pasos enteros y el enlace a la plantilla. Una lista suelta al principio es la
    // lista misma; detras de un elemento, es su sublista.
    if (li.tagName === 'OL' || li.tagName === 'UL') {
      const inner = renderList(li, items.length ? sub : ctx).replace(/^\n+|\n+$/g, '');
      if (inner) items.push(inner);
      continue;
    }
    if (li.tagName !== 'LI') { const t = render(li, sub).replace(/\n{2,}/g, '\n').trim(); if (t) items.push(pad + '  ' + t.split('\n').join('\n' + pad + '  ')); continue; }
    const body = [...li.childNodes].map((x) => render(x, sub)).join('').replace(/\n{2,}/g, '\n').trim();
    if (!body) continue;
    const marker = ordered ? `${start + n++}. ` : '- ';
    const lines = body.split('\n');
    const rest = lines.slice(1).map((l) => (/^\s/.test(l) ? l : pad + '  ' + l));
    items.push([pad + marker + lines[0], ...rest].join('\n'));
  }
  return items.length ? `\n\n${items.join('\n')}\n\n` : '';
}

function renderTable(el, ctx) {
  const cell = (c) => [...c.childNodes].map((n) => render(n, ctx)).join('')
    .replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();
  const rows = [];
  for (const tr of el.querySelectorAll('tr')) {
    if (skip(tr, ctx.win)) continue;
    const cells = [...tr.children].filter((c) => c.tagName === 'TH' || c.tagName === 'TD').map(cell);
    if (cells.some((t) => t)) rows.push(cells);
  }
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const fill = (r) => { const c = r.slice(); while (c.length < width) c.push(''); return c; };
  const lines = [
    `| ${fill(rows[0]).join(' | ')} |`,
    `|${' --- |'.repeat(width)}`,
    ...rows.slice(1).map((r) => `| ${fill(r).join(' | ')} |`)
  ];
  return `\n\n${lines.join('\n')}\n\n`;
}

// Google Docs envuelve cada enlace en su redireccionador: se deja la direccion real.
const unwrapGoogle = (s) => s.replace(/https:\/\/www\.google\.com\/url\?q=([^&)\s]+)[^)\s]*/g, (m, real) => { try { return decodeURIComponent(real); } catch { return real; } });

function tidy(s) {
  // Las formulas en LaTeX (MathJax del Resource Center) se dejan en texto normal.
  return mathToText(unwrapGoogle(s))
    .split('\n').map((l) => l.replace(/\s+$/, '')).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * El bloque que de verdad es el contenido de la página, sin menús ni barras laterales.
 * Primero los sitios conocidos; si no, el candidato con más texto.
 */
export function pickMain(doc = document) {
  const known = [
    '#assignment_show', '.assignment .description', '#discussion_topic',
    '.discussion-section .message', '.show-content.user_content', '#wiki_page_show',
    '#quiz_show', '.quiz-header', 'main', '[role="main"]', 'article', '#content', '#main'
  ];
  for (const sel of known) {
    const el = doc.querySelector(sel);
    if (el && (el.textContent || '').trim().length > 200) return el;
  }
  // Nada conocido: el bloque con más texto entre los candidatos razonables.
  let best = doc.body;
  let score = 0;
  for (const el of doc.querySelectorAll('main, article, section, div')) {
    const t = (el.textContent || '').trim().length;
    // Penaliza los contenedores gigantes que solo envuelven a otros.
    if (t > score && el.querySelectorAll('p, li, h2, h3').length >= 2) { best = el; score = t; }
  }
  return best;
}
