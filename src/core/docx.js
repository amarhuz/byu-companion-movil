// Texto de un archivo .docx sin librerías. Un .docx es un zip; el contenido está en
// word/document.xml. Se localiza esa entrada en el directorio central del zip, se
// descomprime con DecompressionStream (Chrome lo trae) y se leen los párrafos y tablas.
// Las plantillas de las tareas traen instrucciones que no aparecen en Canvas: por eso.

// Con `marks`, un parrafo con sangria de primera linea empieza por "→ ": el grader
// necesita verla (la rubrica de Conventions la pide) y el Markdown normal la pierde.
export async function docxToMarkdown(arrayBuffer, { marks = false } = {}) {
  const xml = await zipEntry(arrayBuffer, 'word/document.xml');
  if (!xml) throw new Error('El archivo no parece un documento de Word.');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!body) return '';
  // El numero y el nivel de cada elemento de lista no estan en el texto: viven en
  // word/numbering.xml y la sangria tambien en word/styles.xml. Las imagenes, en word/media.
  const [num, sty, rels] = await Promise.all(['word/numbering.xml', 'word/styles.xml', 'word/_rels/document.xml.rels'].map((n) => zipEntry(arrayBuffer, n).catch(() => null)));
  const ctx = { number: makeNumberer(parseNumberingXml(num)), styles: parseStylesXml(sty), media: imageRels(rels) };
  const blocks = [];
  for (const el of body.children) {
    if (el.localName === 'p') {
      const b = para(el, ctx);
      if (!b) continue;
      if (marks && !b.list && !/^#/.test(b.text) && indented(el)) b.text = '→ ' + b.text;
      blocks.push(b);
    } else if (el.localName === 'tbl') { const t = table(el); if (t) blocks.push({ text: t }); }
  }
  nestLists(blocks);
  // Los elementos de una misma lista van seguidos, sin linea en blanco entre medias.
  return blocks.map((b, i) => (b.list && blocks[i - 1]?.list ? '\u0000' : '') + b.text).join('\n\n').replace(/\n\n\u0000/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Version del lector: lo leido con una anterior se vuelve a leer del archivo (preparar.js,
// `upgradeDocx`). 2 (02-10): listas numeradas como en Word e imagenes en su sitio.
export const DOCX_V = 2;

// Las marcas de lista que pueden salir en el texto: "-", "3.", "1.2." y las de Word: "a.",
// "iii.", "a)", "(a)". Las usan la vista (mdToHtml) y el traductor (para no traducirlas).
export const LIST_MARK = /[-*]|\d+(?:\.\d+)*\.|[a-zA-Z]\.|(?=[ivx]{2,6}\.)x{0,3}(?:ix|iv|v?i{0,3})\.|(?=[IVX]{2,6}\.)X{0,3}(?:IX|IV|V?I{0,3})\.|\(?(?:\d{1,3}|[a-zA-Z]|[ivxIVX]{2,6})\)/;
const MARK_ONLY = new RegExp(`^(?:${LIST_MARK.source})$`);

// ---------- Listas de Word ----------
//
// Como numera Word (comprobado el 02-10 con la plantilla de "W05 Application Activity:
// Managing Finances" contra su vista previa; antes salia 1, 1, 1, 2, 2… y la Part 5 en 13-17,
// cuando la rubrica habla de las preguntas 15-17 y 18-19):
// - La cuenta va por lista abstracta: dos numId de la misma lista abstracta siguen la misma
//   cuenta, aunque uno cambie el formato de un nivel (un lvlOverride que pone "i." por "1.").
// - Cada nivel empieza en su w:start (la lista de la Part 2 empieza en 3) y vuelve a empezar
//   tras un elemento de un nivel superior ("3. … a. …", "4. … a. …").
// - Un startOverride vuelve a empezar la cuenta la primera vez que se usa ese numId.
// - La etiqueta es lvlText con %1…%9 en el formato de cada nivel ("%1." → "3.", "%2." → "a.").
// Sin DOM, para probarlo en Node.

const attrOf = (s, name) => (new RegExp(`\\bw:${name}="([^"]*)"`).exec(s) || [])[1];
const valOf = (s, tag) => (new RegExp(`<w:${tag}\\b[^>]*?\\bw:val="([^"]*)"`).exec(s) || [])[1];
const unxml = (s) => s.replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// Sangria en twips (1/1440"): solo lo que esta escrito, para que lo de encima mande.
function indFrom(get) {
  const out = {};
  for (const [k, names] of [['left', ['left', 'start']], ['hanging', ['hanging']], ['firstLine', ['firstLine']]]) {
    const v = names.map(get).find((x) => x != null && x !== '' && !isNaN(+x));
    if (v != null) out[k] = +v;
  }
  return out;
}
const indXml = (s) => { const m = /<w:ind\b([^>]*)>/.exec(s || ''); return m ? indFrom((k) => attrOf(m[1], k)) : {}; };

function lvlXml(s) {
  const l = {};
  const start = valOf(s, 'start'); if (start != null) l.start = +start;
  const fmt = valOf(s, 'numFmt'); if (fmt != null) l.fmt = fmt;
  const text = valOf(s, 'lvlText'); if (text != null) l.text = unxml(text);
  const ind = indXml(s); if (Object.keys(ind).length) l.ind = ind;
  return l;
}

/** word/numbering.xml → numId → { abs, levels: [{ start, fmt, text, ind }], restart: [niveles] }. */
export function parseNumberingXml(xml) {
  const src = String(xml || '');
  const abs = new Map();
  for (const m of src.matchAll(/<w:abstractNum\b([^>]*)>([\s\S]*?)<\/w:abstractNum>/g)) {
    const levels = [];
    for (const l of m[2].matchAll(/<w:lvl\b([^>]*)>([\s\S]*?)<\/w:lvl>/g)) levels[+(attrOf(l[1], 'ilvl') || 0)] = lvlXml(l[2]);
    abs.set(attrOf(m[1], 'abstractNumId'), levels);
  }
  const nums = new Map();
  for (const m of src.matchAll(/<w:num\b([^>]*)>([\s\S]*?)<\/w:num>/g)) {
    const a = valOf(m[2], 'abstractNumId');
    const levels = (abs.get(a) || []).map((l) => ({ ...l }));
    const restart = [];
    for (const o of m[2].matchAll(/<w:lvlOverride\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:lvlOverride>)/g)) {
      const i = +(attrOf(o[1], 'ilvl') || 0);
      const lv = /<w:lvl\b[^>]*>([\s\S]*?)<\/w:lvl>/.exec(o[2] || '');
      if (lv) levels[i] = { ...levels[i], ...lvlXml(lv[1]) };
      const so = valOf(o[2] || '', 'startOverride');
      if (so != null) { levels[i] = { ...levels[i], start: +so }; restart.push(i); }
    }
    nums.set(attrOf(m[1], 'numId'), { abs: a, levels, restart });
  }
  return nums;
}

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function fmtNum(n, fmt) {
  const up = /^upper/.test(fmt);
  if (/Letter$/.test(fmt) && n > 0) { const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1); return up ? s.toUpperCase() : s; }
  if (/Roman$/.test(fmt) && n > 0 && n < 4000) { let s = '', r = n; for (const [v, d] of ROMAN) while (r >= v) { s += d; r -= v; } return up ? s.toUpperCase() : s; }
  if (fmt === 'decimalZero') return String(n).padStart(2, '0');
  return String(n);
}

/** Lleva la cuenta en el orden del documento: (numId, nivel) → { label | bullet, ind }. */
export function makeNumberer(nums) {
  const counts = new Map(); // lista abstracta → contador de cada nivel
  const seen = new Set();
  return (numId, ilvl = 0) => {
    const def = nums.get(String(numId));
    if (!def) return null;
    const L = Math.min(8, Math.max(0, ilvl | 0));
    const key = def.abs ?? 'num' + numId;
    if (!counts.has(key)) counts.set(key, []);
    const c = counts.get(key);
    if (!seen.has(String(numId))) { seen.add(String(numId)); for (const i of def.restart) c.length = Math.min(c.length, i); }
    const lv = (i) => def.levels[i] || {};
    c[L] = c[L] == null ? lv(L).start ?? 1 : c[L] + 1;
    c.length = L + 1; // los niveles de debajo vuelven a empezar
    const fmt = lv(L).fmt || 'decimal';
    const ind = lv(L).ind || {};
    if (fmt === 'bullet') return { bullet: true, ind };
    if (fmt === 'none') return { label: '', ind };
    const label = (lv(L).text ?? `%${L + 1}.`).replace(/%([1-9])/g, (m, k) => fmtNum(c[k - 1] ?? lv(k - 1).start ?? 1, lv(k - 1).fmt || 'decimal')).trim();
    return { label, ind };
  };
}

/** word/styles.xml → los estilos de parrafo (sangria, numeracion, de quien heredan) y el de por defecto. */
export function parseStylesXml(xml) {
  const map = new Map();
  let def = '';
  for (const m of String(xml || '').matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)) {
    if (attrOf(m[1], 'type') !== 'paragraph') continue;
    const id = attrOf(m[1], 'styleId');
    if (attrOf(m[1], 'default') === '1') def = id;
    const pPr = (/<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(m[2]) || [])[1] || '';
    map.set(id, { basedOn: valOf(m[2], 'basedOn'), ind: indXml(pPr), numId: valOf(pPr, 'numId'), ilvl: valOf(pPr, 'ilvl') });
  }
  return { map, def };
}

// Lo que un estilo hereda de los suyos: la sangria (manda lo mas cercano) y la numeracion.
function styleOf(styles, id) {
  const out = { ind: {} };
  for (let k = 0, s = styles.map.get(id); s && k < 12; k++, s = styles.map.get(s.basedOn)) {
    out.ind = { ...s.ind, ...out.ind };
    if (out.numId == null && s.numId != null) { out.numId = s.numId; out.ilvl = s.ilvl; }
  }
  return out;
}

/**
 * El nivel de cada elemento, por su sangria a la vista dentro de su tramo de lista: la menor
 * es el nivel 0, la siguiente el 1… Una plantilla mezcla listas sueltas ("a. Reason 1" es otra
 * lista, de nivel 0, pero va debajo de "1."), asi que el nivel de Word no basta.
 * Los bloques de lista traen { text, list: { mark, x } }; salen con la marca y la sangria en el texto.
 */
export function nestLists(blocks) {
  for (let i = 0; i < blocks.length;) {
    if (!blocks[i].list) { i++; continue; }
    let j = i;
    while (j < blocks.length && blocks[j].list) j++;
    const run = blocks.slice(i, j);
    // Posiciones a menos de 1/8" (180 twips) cuentan como la misma.
    const steps = [];
    for (const x of [...new Set(run.map((b) => b.list.x))].sort((a, b) => a - b)) if (!steps.length || x - steps[steps.length - 1] > 180) steps.push(x);
    for (const b of run) b.text = '  '.repeat(Math.max(0, steps.filter((s) => s <= b.list.x).length - 1)) + b.list.mark + ' ' + b.text;
    i = j;
  }
  return blocks;
}

// Imagenes del documento: id de la relacion → ruta dentro del zip ("word/media/image1.png").
function imageRels(xml) {
  const map = new Map();
  for (const m of String(xml || '').matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const a = (k) => (new RegExp(`\\b${k}="([^"]*)"`).exec(m[1]) || [])[1] || '';
    if (!/\/image$/.test(a('Type')) || a('TargetMode') === 'External') continue;
    const parts = [];
    for (const seg of (a('Target').startsWith('/') ? a('Target').slice(1) : 'word/' + a('Target')).split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
    map.set(a('Id'), parts.join('/'));
  }
  return map;
}

// Una imagen va en el texto como ![descripcion](docx:word/media/image1.png): el texto sube a
// la nube con la ficha y entra en lo que lee el modelo, asi que la imagen no va dentro; la
// vista la saca del archivo al ver la plantilla (`docxMedia`).
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const IMG_EXT = /\.(png|jpe?g|gif|bmp|webp|svg)$/i;
function imagesOf(p, media) {
  const out = [];
  for (const el of p.getElementsByTagNameNS('*', '*')) {
    const id = el.localName === 'blip' ? el.getAttributeNS(R_NS, 'embed') || el.getAttribute('r:embed') : el.localName === 'imagedata' ? el.getAttributeNS(R_NS, 'id') || el.getAttribute('r:id') : '';
    const path = id && media.get(id);
    if (!path || !IMG_EXT.test(path) || out.some((x) => x.path === path)) continue;
    let box = el;
    while (box && box.localName !== 'inline' && box.localName !== 'anchor') box = box.parentNode;
    const pr = box && [...box.children].find((c) => c.localName === 'docPr');
    out.push({ path, alt: String(pr?.getAttribute('descr') || pr?.getAttribute('title') || '').replace(/[[\]()\s]+/g, ' ').trim().slice(0, 160) });
  }
  return out.map((x) => `![${x.alt}](docx:${encodeURI(x.path)})`);
}

const IMG_TYPE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
/** Los archivos de imagen pedidos del .docx: [{ path, bytes, type }]. */
export async function docxMedia(buffer, paths) {
  const want = new Set(paths);
  const out = [];
  for (const e of await zipEntries(buffer)) {
    if (!want.has(e.name)) continue;
    let bytes = null;
    if (e.method === 0) bytes = e.data.slice();
    else if (e.method === 8) {
      const ds = new DecompressionStream('deflate-raw');
      const w = ds.writable.getWriter();
      w.write(e.data); w.close();
      bytes = new Uint8Array(await new Response(ds.readable).arrayBuffer());
    }
    if (bytes) out.push({ path: e.name, bytes, type: IMG_TYPE[e.name.split('.').pop().toLowerCase()] || 'application/octet-stream' });
  }
  return out;
}

function indented(p) {
  const ind = p.getElementsByTagNameNS('*', 'pPr')[0]?.getElementsByTagNameNS('*', 'ind')[0];
  if (ind && (+ind.getAttribute('w:firstLine') > 0)) return true;
  // Un tabulador al principio del texto tambien es sangria.
  const first = p.getElementsByTagNameNS('*', 'r')[0];
  return !!first && first.firstElementChild?.localName === 'tab';
}

function textOf(p) {
  let s = '';
  for (const n of p.getElementsByTagNameNS('*', '*')) {
    if (n.localName === 't') s += n.textContent;
    else if (n.localName === 'tab') s += '\t';
    else if (n.localName === 'br') s += '\n';
  }
  return s.replace(/[ \t]+/g, ' ').trim();
}

function para(p, ctx) {
  const t = textOf(p);
  const pPr = [...p.children].find((c) => c.localName === 'pPr');
  const prop = (name) => (pPr ? [...pPr.children].find((c) => c.localName === name) : null);
  const val = (el, name) => (el ? [...el.children].find((c) => c.localName === name)?.getAttribute('w:val') : undefined);
  const style = prop('pStyle')?.getAttribute('w:val') || ctx.styles.def || '';
  const st = styleOf(ctx.styles, style);
  // El numero, del parrafo o de su estilo ("List Number"). Word cuenta tambien los elementos
  // vacios: la cuenta avanza aunque no haya texto.
  const numPr = prop('numPr');
  const numId = numPr ? val(numPr, 'numId') : st.numId;
  const ilvl = +((numPr && val(numPr, 'ilvl')) ?? st.ilvl ?? 0) || 0;
  const n = numId && numId !== '0' ? ctx.number(numId, ilvl) : null;
  const text = [t, ...imagesOf(p, ctx.media)].filter(Boolean).join(' ');
  if (!text) return null;
  if (/^Title/i.test(style)) return { text: `# ${text}` };
  const h = /^Heading(\d)/i.exec(style);
  if (h) return { text: `${'#'.repeat(Math.min(6, +h[1] + 1))} ${n?.label ? n.label + ' ' : ''}${text}` };
  if (n && t && (n.bullet || n.label)) {
    // Donde empieza a la vista (la marca): manda la sangria del parrafo, luego la de la lista
    // y luego la del estilo. Sin ninguna, la de Word por nivel.
    const ind = { ...st.ind, ...n.ind, ...indFrom((k) => prop('ind')?.getAttribute('w:' + k)) };
    const x = Object.keys(ind).length ? (ind.left || 0) - (ind.hanging || 0) + (ind.firstLine || 0) : ilvl * 720 + 360;
    // Una etiqueta que no es marca de lista ("Step 1:") va delante del texto, en una viñeta.
    if (n.bullet || MARK_ONLY.test(n.label)) return { text, list: { mark: n.bullet ? '-' : n.label, x } };
    return { text: `${n.label} ${text}`, list: { mark: '-', x } };
  }
  // Un parrafo corto entero en negrita hace de titulo en muchas plantillas.
  const runs = [...p.getElementsByTagNameNS('*', 'r')].filter((r) => (r.textContent || '').trim());
  const allBold = runs.length && runs.every((r) => r.getElementsByTagNameNS('*', 'b').length);
  if (allBold && t.length <= 60 && !/[.!?]$/.test(t)) return { text: `### ${text}` };
  return { text };
}

function table(tbl) {
  const rows = [];
  for (const tr of tbl.getElementsByTagNameNS('*', 'tr')) {
    const cells = [];
    for (const tc of [...tr.children].filter((c) => c.localName === 'tc')) {
      cells.push([...tc.getElementsByTagNameNS('*', 'p')].map(textOf).filter(Boolean).join(' ').replace(/\|/g, '\\|'));
      // Una celda combinada (gridSpan) ocupa varias columnas: se rellenan para que las
      // filas de abajo queden alineadas ("Sunday" sobre "Activities | Time").
      const span = +(tc.getElementsByTagNameNS('*', 'gridSpan')[0]?.getAttribute('w:val') || 1);
      for (let k = 1; k < span; k++) cells.push('');
    }
    if (cells.some(Boolean)) rows.push(cells);
  }
  if (!rows.length) return '';
  const w = Math.max(...rows.map((r) => r.length));
  const fill = (r) => { const c = r.slice(); while (c.length < w) c.push(''); return c; };
  return [`| ${fill(rows[0]).join(' | ')} |`, `|${' --- |'.repeat(w)}`, ...rows.slice(1).map((r) => `| ${fill(r).join(' | ')} |`)].join('\n');
}

// ---------- Llenar la plantilla ----------

// ---------- Campos de la plantilla ----------
//
// Una plantilla no son parrafos: son campos. Huecos dentro de una frase ("Your goal: Click
// or tap here…"), parrafos enteros de respuesta, y tablas con filas vacias que rellenar.
// `docxFields` los enumera (con su etiqueta, para que el modelo sepa que va en cada uno) y
// `docxFillFields` los rellena en el mismo orden. Un hueco se reconoce por el texto
// ("Click or tap here", "enter text", "[…]", "___") o por ir en azul, que es como las
// plantillas de BYU marcan lo que hay que sustituir.

const PLACEHOLDER = /click (here|or tap)|tap or click|\b(enter|type|write) text\b|\b(enter|type|write)(?: (?:your|the|a|an))?(?: \w+){0,2} here\b|\byour (answer|response|text) here\b|^\s*\[[^\]]*\]\s*$|^\s*_{3,}\s*$|\bhere to (write|enter|type)\b/i;
// Lo que suena a hueco pero tambien es como se escribe una instruccion ("enter the start and
// end dates", "Enter the amount you plan to spend…": en W05 Managing Finances, 02-10, salian
// como huecos, el modelo preguntaba por ellos y la respuesta iba encima de la instruccion).
// Solo cuenta si es corto y va solo o detras de una etiqueta ("Name: Enter your name").
const MAYBE_PLACEHOLDER = /\b(enter|type|write) (your|a|an|the)\b/i;
// Version del detector: las preguntas hechas con uno anterior se revisan (preparar.js).
// 3 (02-10): las casillas "___Yes / ___No" de una pregunta son un campo de eleccion.
// 4 (03-10): solo si alguna opcion es si/no (una lista "___ I read…" no lo es); tambien
// "___Yes" en un solo fragmento, "Pregunta? ___ Yes ___ No" en una linea y lo que va dentro
// de un control de contenido (w:sdt) del cuerpo.
// 5 (04-11, W01 de PC 102): la raya detras del rotulo ("Yes _____"), un hueco partido en
// fragmentos ("Enter " + "your response here") y la zona para pegar ("Paste the Job Posting Below").
// 6 (07-11, W02 de PC 102): la plantilla de muestra (un résumé de ejemplo) se reemplaza linea a linea.
export const FIELDS_V = 6;
const BLUE = /^(0070C0|4F81BD|1F497D|0563C1|2E74B5|5B9BD5|0000FF)$/i;

function runsOf(p) { return [...p.getElementsByTagNameNS('*', 'r')].filter((r) => r.parentNode === p || r.parentNode.localName === 'hyperlink' || r.parentNode.localName === 'sdtContent'); }
function runText(r) { return [...r.getElementsByTagNameNS('*', 't')].map((t) => t.textContent).join(''); }
function runColor(r) { return r.getElementsByTagNameNS('*', 'rPr')[0]?.getElementsByTagNameNS('*', 'color')[0]?.getAttribute('w:val') || ''; }
/** ¿Es hueco el fragmento k de un parrafo? `runs`: [{ text, color }] en orden. */
export function placeholderRun(runs, k) {
  const { text, color } = runs[k];
  if (!text.trim()) return false;
  if (BLUE.test(color || '') || PLACEHOLDER.test(text)) return true;
  // Una pregunta ("Did you enter your expenses?") no es un hueco aunque diga "enter your"
  // (se mira el parrafo entero: Word la parte en fragmentos).
  if (!MAYBE_PLACEHOLDER.test(text) || text.trim().length > 60 || /\?\s*$/.test(runs.map((r) => r.text).join(''))) return false;
  const before = runs.slice(0, k).map((r) => r.text).join('').trim();
  return !before || /[:?]$/.test(before);
}
// Un parrafo que entero es un hueco, aunque Word lo parta en fragmentos: "Enter " + "your response
// here" dejaba "Enter" delante de la respuesta (04-11, W01 de PC 102).
const HUECO_ENTERO = /^\s*(click|tap|enter|type|write)\b[^:?]{0,60}\bhere\b[^:?]{0,40}$/i;
export const parrafoHueco = (text) => HUECO_ENTERO.test(text) && PLACEHOLDER.test(text);
const placeholdersOf = (runs) => {
  const info = runs.map((r) => ({ text: runText(r), color: runColor(r) }));
  if (parrafoHueco(info.map((i) => i.text).join(''))) return runs.filter((r, k) => info[k].text);
  return runs.filter((r, k) => placeholderRun(info, k));
};

// La zona para pegar: un rotulo sin hueco y sin nada debajo ("Paste the Job Posting Below"). El
// texto no lo escribe el modelo: lo pega Daniel y va tal cual, debajo del rotulo.
const PEGAR = /\bpaste\b.*\b(below|here)\b/i;
export const rotuloPegar = (text) => PEGAR.test(text) && text.length <= 120 && !/\?\s*$/.test(text);
// Debajo no hay nada, o un parrafo vacio antes de seguir.
function zonaLibre(items, i) {
  const sig = items.slice(i + 1).find((x) => x.localName === 'p' || x.localName === 'tbl');
  return !sig || (sig.localName === 'p' && !textOf(sig));
}

// Casillas: "___Yes" y "___No" (en parrafos seguidos o en una misma linea) bajo una
// pregunta. Cada raya (3+ guiones bajos) lleva detras un rotulo corto; la raya y el rotulo
// pueden ir en el mismo fragmento ("___Yes", "___ Yes ___ No"). `parts`: [{ text }] del
// parrafo en orden. Con `pregunta`, delante puede ir la pregunta ("Did you…? ___ Yes ___ No").
// Devuelve { antes, opciones: [{ k, g, label }] } (k: fragmento; g: que raya dentro de el) o null.
// La raya tambien puede ir detras del rotulo ("Yes _____", tambien "Yes ___ No ___" en una linea):
// solo si el rotulo es de si/no, porque "Reason: ___" es un hueco.
function rayaDetras(segs, marks, pregunta) {
  if (segs.slice(marks[marks.length - 1] + 1).some((x) => x.t.trim())) return null;
  let antes = ''; let desde = 0;
  const opciones = [];
  for (const [n, i] of marks.entries()) {
    let label = segs.slice(desde, i).map((x) => x.t).join('').replace(/\s+/g, ' ').trim();
    if (n === 0 && pregunta) { const m = /^(.*\?)\s*(.*)$/.exec(label); if (m) { antes = m[1]; label = m[2]; } }
    label = label.replace(/^[a-z0-9]{1,2}[.)]\s+/i, '');
    if (!SINO.test(label) || label.length > 40 || /:$/.test(label)) return null;
    opciones.push({ k: segs[i].k, g: segs[i].g, label });
    desde = i + 1;
  }
  return { antes, opciones };
}
export function choiceParts(parts, { pregunta = false } = {}) {
  const segs = [];
  parts.forEach((p, k) => { let g = 0; for (const t of String(p.text).split(/(_{3,})/)) { if (!t) continue; const mark = /^_{3,}$/.test(t); segs.push({ k, g: mark ? g++ : -1, t, mark }); } });
  const marks = segs.map((x, i) => (x.mark ? i : -1)).filter((i) => i >= 0);
  if (!marks.length) return null;
  const antes = segs.slice(0, marks[0]).map((x) => x.t).join('').replace(/\s+/g, ' ').trim();
  if (antes && !(pregunta && /\?$/.test(antes))) return rayaDetras(segs, marks, pregunta);
  const opciones = marks.map((i, n) => ({ k: segs[i].k, g: segs[i].g, label: segs.slice(i + 1, n + 1 < marks.length ? marks[n + 1] : segs.length).map((x) => x.t).join('').replace(/\s+/g, ' ').trim() }));
  return opciones.every((o) => o.label && o.label.length <= 40) ? { antes, opciones } : null;
}

// Una eleccion de verdad tiene alguna opcion de si/no; si no, son huecos o una lista.
const SINO = /^(yes|no|true|false|agree|disagree|i didn.?t need|not applicable|n\/a)\b/i;
// O una pregunta con opciones cortas que son rotulos ("Which method…? ___ App ___ Spreadsheet"),
// no trozos de frase ("How many hours…? ___ hours to my first goal").
const ROTULO = (o) => /^[\p{Lu}\d]/u.test(o) && o.split(/\s+/).length <= 4;

/** El rotulo de `options` que corresponde a `v` ("Sí" → "Yes", "no hizo falta" → "I didn't need to"), o -1. */
export function pickOption(options, v) {
  const norm = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const o = options.map(norm);
  const w = norm(v).replace(/^x /, '');
  if (!w) return -1;
  const exact = o.indexOf(w);
  if (exact >= 0) return exact;
  const una = (re) => o.findIndex((x) => re.test(x));
  if (/^((no )+(me |te |nos )?(hizo|hacia|hara) falta|no (era|fue|es) necesari|(no )+(lo |la )?necesit|no tuve que|didnt need|did not need|not needed|i didnt need)/.test(w)) { const k = una(/need/); if (k >= 0) return k; }
  if (/^(si|yes|x|true|hecho|lo hice|verdadero|cierto|de acuerdo)$/.test(w)) { const k = una(/^(yes|true|agree)\b/); if (k >= 0) return k; if (options.length === 1) return 0; } // "Yes, I did"; una casilla sola se marca
  if (/^(no|false|falso)$/.test(w)) { const k = una(/^(no|false|disagree)\b/); if (k >= 0) return k; }
  if (w.length < 2) return -1; // "n" no es "No" ni "Not yet"
  return o.findIndex((x) => x.startsWith(w) || (x.length >= 2 && w.startsWith(x + ' ')));
}

// ---------- Plantilla de muestra ----------
// 07-11 (W02 Résumé de PC 102): la plantilla no tiene huecos; es un résumé de ejemplo ("Name",
// "myemail@domain.com", "Summary goes here…", "Title Jan. 20XX - Present") con instrucciones en
// viñetas, y todo se reemplaza. El detector solo vio "[Insert Headline Here]": el plan pregunto el
// correo y el Word salio con el ejemplo intacto. Con varias marcas de muestra y casi sin huecos,
// cada linea de muestra es un campo: los titulos de seccion se quedan; una linea "titulo<tab>fechas"
// son dos campos; un grupo de viñetas, uno (una viñeta por linea). Un campo vacio se quita del Word.
const MUESTRA = /goes here|\b20XX\b|\bname of (?:the )?(?:company|school|organi[sz]ation|credential|employer|institution|business)|\(if used\)|@(?:domain|example|email)\.com|\(\d{3}\)\s?\d{3}-\d{4}|\[insert\b|\byour name\b|lorem ipsum|\bcity, (?:state|country)\b/i;
export const esMuestra = (textos, huecos) => huecos <= 2 && textos.filter((t) => MUESTRA.test(t)).length >= 3;
const NOMBRE_MUESTRA = /^(name|title|your name|full name|company name)$/i;
function runSize(r) { return +(r.getElementsByTagNameNS('*', 'rPr')[0]?.getElementsByTagNameNS('*', 'sz')[0]?.getAttribute('w:val') || 0); }
// El texto con sus tabuladores (textOf los vuelve espacios).
function textoTab(p) { let s = ''; for (const r of runsOf(p)) for (const n of r.children) { if (n.localName === 't') s += n.textContent; else if (n.localName === 'tab') s += '\t'; } return s; }
const pPrOf = (p) => [...p.children].find((c) => c.localName === 'pPr') || null;
const esLista = (p) => { const pr = pPrOf(p); return !!pr && (!!pr.getElementsByTagNameNS('*', 'numPr').length || /list/i.test(pr.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') || '')); };
const conSeccion = (p) => !!pPrOf(p)?.getElementsByTagNameNS('*', 'sectPr').length;
/** ¿Es un titulo de seccion de la muestra ("Skills", "Experience")? `base`: el tamaño de letra mas comun. */
export function esRotuloMuestra(text, { primero = false, estilo = '', size = 0, base = 0 } = {}) {
  const t = String(text).trim();
  if (primero || !t || t.split(/\s+/).length > 4 || /\d|[[\]()@|:]/.test(t) || MUESTRA.test(t) || NOMBRE_MUESTRA.test(t)) return false;
  return /^(heading|t[ií]tulo|titre)/i.test(estilo) || (base > 0 && size >= base * 1.3);
}
function moldeFields(items) {
  const ps = items.filter((el) => el.localName === 'p');
  const cuenta = {};
  for (const p of ps) for (const r of runsOf(p)) { const s = runSize(r); if (s && runText(r).trim()) cuenta[s] = (cuenta[s] || 0) + 1; }
  const base = +(Object.entries(cuenta).sort((a, b) => b[1] - a[1])[0]?.[0] || 0);
  const out = [];
  let seccion = 'Encabezado'; let grupo = null; let primero = true;
  for (const p of ps) {
    const t = textoTab(p).replace(/\s+$/, '').replace(/^\s+/, '');
    if (!t.trim()) { grupo = null; continue; }
    const size = Math.max(0, ...runsOf(p).filter((r) => runText(r).trim()).map(runSize));
    const estilo = pPrOf(p)?.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') || '';
    if (esRotuloMuestra(t, { primero, estilo, size, base })) { seccion = t.trim(); grupo = null; primero = false; continue; }
    primero = false;
    const corto = (s) => s.replace(/\s+/g, ' ').trim();
    if (esLista(p)) {
      if (grupo) { grupo.nodes.push(p); grupo.hint += '\n' + corto(t); continue; }
      grupo = { type: 'block', molde: 'lista', label: `${seccion} · viñetas`, hint: corto(t), node: p, nodes: [p] };
      out.push(grupo);
      continue;
    }
    grupo = null;
    const partes = t.split(/\t+/).map(corto).filter(Boolean);
    if (partes.length === 2) {
      out.push({ type: 'inline', molde: 'izq', label: `${seccion} · ${partes[0].slice(0, 50)}`, hint: partes[0], node: p });
      out.push({ type: 'inline', molde: 'der', label: `${seccion} · ${partes[1].slice(0, 50)}`, hint: partes[1], node: p });
      continue;
    }
    const s = corto(t);
    out.push({ type: s.length > 90 ? 'block' : 'inline', molde: 'linea', label: `${seccion} · ${s.slice(0, 50)}${s.length > 50 ? '…' : ''}`, hint: s, node: p });
  }
  out.forEach((f, k) => { f.id = 'c' + (k + 1); });
  return out;
}

// Rellena los campos de una plantilla de muestra conservando el formato de cada linea (el del
// primer fragmento con texto; el correo, con el suyo de enlace).
function llenarMolde(doc, W, body, fields, values) {
  const rPrDe = (r) => r?.getElementsByTagNameNS('*', 'rPr')[0] || null;
  const run = (de, text) => {
    const r = doc.createElementNS(W, 'w:r');
    const pr = rPrDe(de); if (pr) r.appendChild(pr.cloneNode(true));
    if (text === '\t') r.appendChild(doc.createElementNS(W, 'w:tab'));
    else { const t = doc.createElementNS(W, 'w:t'); t.setAttribute('xml:space', 'preserve'); t.textContent = text; r.appendChild(t); }
    return r;
  };
  const vaciar = (p) => { for (const c of [...p.children]) if (['r', 'hyperlink', 'proofErr', 'smartTag', 'fldSimple', 'ins'].includes(c.localName)) c.remove(); };
  const conTexto = (p) => runsOf(p).filter((r) => runText(r).trim());
  const quitados = [];
  const quitar = (p) => { if (!p.parentNode) return; if (conSeccion(p)) { vaciar(p); return; } quitados.push(p.previousElementSibling); p.remove(); };
  const escribir = (p, v, rs = conTexto(p)) => {
    const enlace = rs.find((r) => r.parentNode.localName === 'hyperlink');
    const fuera = rs.filter((r) => r.parentNode.localName !== 'hyperlink');
    const llano = fuera[fuera.length - 1] || rs[0];
    const m = enlace && /[^\s|,;]+@[^\s|,;]+\.\w+|https?:\/\/[^\s|]+/.exec(v);
    const base = rs[0]?.parentNode?.localName === 'hyperlink' ? llano : rs[0]; // antes de vaciar: luego no tiene padre
    vaciar(p);
    if (m) {
      // El correo (o el enlace) con su estilo de enlace; lo demas, con el de la linea.
      if (v.slice(0, m.index)) p.appendChild(run(llano, v.slice(0, m.index)));
      p.appendChild(run(enlace, m[0]));
      if (v.slice(m.index + m[0].length)) p.appendChild(run(llano, v.slice(m.index + m[0].length)));
    } else p.appendChild(run(base, v));
  };
  // Las fechas van contra el margen derecho: un tabulador derecho en el ancho del texto.
  const sect = [...body.children].find((c) => c.localName === 'sectPr');
  const num = (el, a) => +(el?.getAttribute('w:' + a) || 0);
  const ancho = (num(sect?.getElementsByTagNameNS('*', 'pgSz')[0], 'w') || 12240) - (num(sect?.getElementsByTagNameNS('*', 'pgMar')[0], 'left') || 1440) - (num(sect?.getElementsByTagNameNS('*', 'pgMar')[0], 'right') || 1440);
  const DESPUES_TABS = new Set(['suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange']);
  const tabDerecho = (p) => {
    let pr = pPrOf(p);
    if (!pr) { pr = doc.createElementNS(W, 'w:pPr'); p.insertBefore(pr, p.firstChild); }
    for (const t of [...pr.children].filter((c) => c.localName === 'tabs')) t.remove();
    const tabs = doc.createElementNS(W, 'w:tabs'); const tab = doc.createElementNS(W, 'w:tab');
    tab.setAttribute('w:val', 'right'); tab.setAttribute('w:pos', String(ancho > 0 ? ancho : 9360)); tabs.appendChild(tab);
    pr.insertBefore(tabs, [...pr.children].find((c) => DESPUES_TABS.has(c.localName)) || null);
  };
  const val = (f) => String(values[f.id] ?? '').trim();
  const hechos = new Set();
  for (const f of fields) {
    if (!f.molde || hechos.has(f)) continue;
    if (f.molde === 'izq' || f.molde === 'der') {
      const par = fields.filter((x) => x.node === f.node && (x.molde === 'izq' || x.molde === 'der'));
      par.forEach((x) => hechos.add(x));
      const izq = val(par.find((x) => x.molde === 'izq') || {}); const der = val(par.find((x) => x.molde === 'der') || {});
      if (!izq && !der) { quitar(f.node); continue; }
      const rs = conTexto(f.node);
      vaciar(f.node);
      if (izq) f.node.appendChild(run(rs[0], izq.replace(/\s*\n\s*/g, ' ')));
      if (der) { f.node.appendChild(run(rs[0], '\t')); f.node.appendChild(run(rs[rs.length - 1], der.replace(/\s*\n\s*/g, ' '))); tabDerecho(f.node); }
      continue;
    }
    hechos.add(f);
    if (f.molde === 'lista') {
      const lineas = val(f).split('\n').map((l) => l.replace(/^\s*(?:[-*•·]|\d+[.)])\s+/, '').trim()).filter(Boolean);
      const modelo = f.nodes[0];
      const rs = conTexto(modelo);
      for (const l of lineas) {
        const np = modelo.cloneNode(true);
        for (const s of [...np.getElementsByTagNameNS('*', 'sectPr')]) s.remove();
        escribir(np, l, conTexto(np).length ? conTexto(np) : rs);
        modelo.parentNode.insertBefore(np, modelo);
      }
      for (const p of f.nodes) quitar(p);
      continue;
    }
    const v = val(f);
    if (!v) { quitar(f.node); continue; }
    escribir(f.node, v.replace(/\s*\n\s*/g, ' '));
  }
  // Un bloque quitado entero dejaba dos lineas en blanco seguidas: sobra la de delante.
  const vacio = (p) => p?.localName === 'p' && !textOf(p) && !conSeccion(p) && !p.getElementsByTagNameNS('*', 'drawing').length;
  for (const prev of quitados) if (prev?.parentNode && vacio(prev) && vacio(prev.nextElementSibling)) prev.remove();
}

// Recorre el cuerpo y devuelve los campos con referencias a sus nodos (uso interno) y
// una version plana para el modelo.
function scanFields(doc) {
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  const fields = [];
  let lastText = '';
  let n = 0;
  const id = () => 'c' + (++n);
  let choiceOpen = false; // el ultimo campo es una eleccion y no ha habido texto despues
  // Lo que va dentro de un control de contenido del cuerpo (w:sdt) se recorre como el resto.
  const items = [];
  const walk = (parent) => { for (const c of parent.children) { if (c.localName === 'sdt') { const content = [...c.children].find((x) => x.localName === 'sdtContent'); if (content) walk(content); } else items.push(c); } };
  walk(body);
  for (const [i, el] of items.entries()) {
    if (el.localName === 'p') {
      const runs = runsOf(el);
      const ph = placeholdersOf(runs);
      const full = textOf(el);
      let generic = null;
      if (ph.length) {
        const before = runs.slice(0, runs.indexOf(ph[0])).map(runText).join('').replace(/\s+/g, ' ').trim();
        const after = runs.slice(runs.indexOf(ph[ph.length - 1]) + 1).map(runText).join('').replace(/\s+/g, ' ').trim();
        // Una raya al principio con texto detras ("___ hours to my first goal") tambien es un
        // hueco dentro de una frase, no un parrafo.
        const raya = !before && /^\s*_{3,}\s*$/.test(runText(ph[0])) && /\p{L}/u.test(after);
        const inline = !!before || raya;
        // La etiqueta lleva la frase entera con el hueco marcado ("Each week, I dedicate ___
        // hours to my first goal"): el modelo sabe asi que va y en que forma.
        const label = raya ? `${lastText ? lastText.replace(/\s+$/, '') + ' ' : ''}___ ${after}` : inline ? (after ? `${before} ___ ${after}` : before.replace(/[:\s]+$/, '')) : lastText;
        generic = { type: inline ? 'inline' : 'block', label, hint: ph.map(runText).join(' ').trim(), node: el, runs: ph };
      }
      const ch = choiceParts(runs.map((r) => ({ text: runText(r) })), { pregunta: true });
      if (ch) {
        const prev = fields[fields.length - 1];
        const add = { options: ch.opciones.map((o) => o.label), marks: ch.opciones.map((o) => runs[o.k]), grupos: ch.opciones.map((o) => o.g), generic: generic ? [generic] : [] };
        if (!ch.antes && choiceOpen && prev?.type === 'choice' && prev.label === lastText) { prev.options.push(...add.options); prev.marks.push(...add.marks); prev.grupos.push(...add.grupos); prev.generic.push(...add.generic); }
        else fields.push({ id: id(), type: 'choice', label: ch.antes || lastText, hint: '___', node: el, ...add });
        // Con la pregunta en la misma linea ("1. Did you finish? ___Yes"), el "___No" de debajo se le suma.
        if (ch.antes) lastText = ch.antes;
        choiceOpen = true;
        continue;
      }
      if (!generic) {
        if (full) {
          lastText = full; choiceOpen = false;
          if (rotuloPegar(full) && zonaLibre(items, i)) fields.push({ id: id(), type: 'pegar', label: full, hint: '', node: el });
        }
        continue;
      }
      choiceOpen = false;
      fields.push({ id: id(), ...generic });
      continue;
    }
    if (el.localName === 'tbl') {
      const rows = [...el.getElementsByTagNameNS('*', 'tr')].filter((tr) => tr.parentNode === el);
      const cellsOf = (tr) => [...tr.children].filter((c) => c.localName === 'tc');
      const rowText = (tr) => cellsOf(tr).map((tc) => [...tc.getElementsByTagNameNS('*', 'p')].map(textOf).filter(Boolean).join(' '));
      const header = rows.filter((tr) => rowText(tr).some(Boolean));
      const empty = rows.filter((tr) => !rowText(tr).some(Boolean));
      if (!empty.length) {
        // Tabla sin filas vacias: puede tener huecos dentro de celdas.
        for (const tr of rows) for (const tc of cellsOf(tr)) for (const p of tc.getElementsByTagNameNS('*', 'p')) {
          const runs = runsOf(p); const ph = placeholdersOf(runs);
          if (!ph.length) continue;
          const before = runs.slice(0, runs.indexOf(ph[0])).map(runText).join('').trim();
          const rowLabel = rowText(tr).filter(Boolean)[0] || '';
          fields.push({ id: id(), type: before ? 'inline' : 'block', label: (before || rowLabel || lastText).replace(/[:\s]+$/, ''), hint: ph.map(runText).join(' ').trim(), node: p, runs: ph });
        }
        continue;
      }
      const cols = cellsOf(empty[0]).length;
      const colNames = header.length ? rowText(header[header.length - 1]).slice(0, cols) : [];
      const groups = header.length > 1 ? rowText(header[0]).filter(Boolean) : [];
      fields.push({ id: id(), type: 'table', label: lastText, cols, colNames, groups, rows: empty.length, node: el, header: header[header.length - 1] || null, empty });
      choiceOpen = false;
      continue;
    }
  }
  // Una eleccion necesita dos opciones o mas y alguna de si/no. Si no, cada raya vuelve a ser
  // su hueco ("___ hours to my first goal", o una lista "___ I read the lesson"); una raya
  // pegada a su texto en el mismo fragmento no era hueco y no se cuenta. Ids en orden.
  // Una lista ("Check each item: ___ I read the lesson / ___ I watched the video") no es una
  // eleccion: cada linea es su propia casilla, que se marca o no. Las rayas en una frase
  // ("___ hours to my first goal") son huecos.
  const cada = (f) => f.options.map((o, i) => ({ type: 'choice', label: f.label, hint: '___', node: f.node, options: [o], marks: [f.marks[i]], grupos: [f.grupos[i]], generic: [] }));
  const out = fields.flatMap((f) => (f.type !== 'choice' || (f.options.length >= 2 && (f.options.some((o) => SINO.test(o)) || (/\?\s*$/.test(f.label) && f.options.every(ROTULO)))) ? [f]
    : f.options.every((o) => /^[\p{Lu}\d]/u.test(o)) && !/\?\s*$/.test(f.label) ? cada(f) : f.generic.map((g) => ({ ...g }))));
  out.forEach((f, k) => { f.id = 'c' + (k + 1); });
  // Una plantilla de muestra (un résumé de ejemplo): se reemplaza linea a linea.
  if (esMuestra(items.filter((el) => el.localName === 'p').map(textOf).filter(Boolean), out.length)) return moldeFields(items);
  return out;
}

/** Los valores (por id de `known`) pasados a los ids de `fields`, casando tipo, etiqueta y texto del hueco. */
export function matchFields(fields, known, values) {
  const out = {};
  const used = new Set();
  for (const k of known) {
    if (values[k.id] == null) continue;
    const f = fields.find((x) => !used.has(x) && x.type === k.type && x.label === k.label && (x.hint || '') === (k.hint || ''));
    if (f) { used.add(f); out[f.id] = values[k.id]; }
  }
  return out;
}

export async function docxFields(arrayBuffer) {
  const xml = await zipEntry(arrayBuffer, 'word/document.xml');
  if (!xml) throw new Error('El archivo no parece un documento de Word.');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return scanFields(doc).map(({ id, type, label, hint, cols, colNames, groups, rows, options, molde }) => ({ id, type, label, hint, cols, colNames, groups, rows, options, ...(molde ? { molde } : {}) }));
}

// values: { [id]: string } para huecos y parrafos; { [id]: string[][] } para tablas.
// `known`: los campos con los que se generaron los valores. Si el detector cambio despues (02-10:
// dos instrucciones de W05 dejaron de contar como hueco), los numeros ya no casan: se casan por
// tipo, etiqueta y texto del hueco.
export async function docxFillFields(arrayBuffer, values, known = null) {
  const entries = await zipEntries(arrayBuffer);
  const docEntry = entries.find((e) => e.name === 'word/document.xml');
  if (!docEntry) throw new Error('El archivo no parece un documento de Word.');
  const doc = new DOMParser().parseFromString(await inflate(docEntry), 'application/xml');
  const W = doc.getElementsByTagNameNS('*', 'body')[0].namespaceURI;
  const fields = scanFields(doc);
  if (known?.length) values = matchFields(fields, known, values);
  if (fields.some((f) => f.molde)) llenarMolde(doc, W, doc.getElementsByTagNameNS('*', 'body')[0], fields, values);
  const setRunText = (r, text) => {
    const ts = [...r.getElementsByTagNameNS('*', 't')];
    for (const t of ts.slice(1)) t.remove();
    let t = ts[0];
    if (!t) { t = doc.createElementNS(W, 'w:t'); r.appendChild(t); }
    t.setAttribute('xml:space', 'preserve');
    t.textContent = text;
    // El color del hueco se conserva: en las plantillas de BYU la respuesta va en ese
    // mismo azul (asi lo entrega el ejemplo del instructor).
  };
  const oneLine = (s) => String(s).replace(/\s*\n+\s*/g, ' ').trim();
  // Dentro de un párrafo, un salto simple es un salto de línea de Word: la despedida y el nombre
  // de un correo, una dirección. Antes se volvía un espacio y el W06 Email quedó con "Sincerely,
  // Daniel Alejandro Molina Lopez" en una sola línea (30-11). Los párrafos siguen separados por
  // una línea en blanco.
  const setRunLines = (r, text) => {
    const lineas = String(text).split('\n').map((l) => l.trim());
    setRunText(r, lineas[0]);
    for (const br of [...r.getElementsByTagNameNS('*', 'br')]) br.remove();
    for (const l of lineas.slice(1)) {
      r.appendChild(doc.createElementNS(W, 'w:br'));
      const t = doc.createElementNS(W, 'w:t'); t.setAttribute('xml:space', 'preserve'); t.textContent = l;
      r.appendChild(t);
    }
  };
  for (const f of fields) {
    const v = values[f.id];
    if (f.molde || v == null || v === '') continue;
    if (f.type === 'choice') {
      // Se marca la raya de la opcion elegida, como lo haria el a mano: "_X_Yes". Solo cambia
      // esa raya (la g-esima de su fragmento); el resto del fragmento queda igual.
      const k = pickOption(f.options, v);
      if (k >= 0) { let n = -1; setRunText(f.marks[k], runText(f.marks[k]).replace(/_{3,}/g, (m) => (++n === (f.grupos?.[k] || 0) ? '_X_' : m))); }
      continue;
    }
    if (f.type === 'inline') {
      setRunText(f.runs[0], oneLine(v));
      for (const r of f.runs.slice(1)) r.remove();
      continue;
    }
    if (f.type === 'pegar') {
      // Tal cual, debajo del rotulo: un parrafo por linea, con el estilo normal del documento.
      let anchor = f.node;
      for (const linea of String(v).replace(/\n\s*\n\s*\n+/g, '\n\n').split('\n')) {
        const p = doc.createElementNS(W, 'w:p');
        if (linea.trim()) {
          const r = doc.createElementNS(W, 'w:r');
          const t = doc.createElementNS(W, 'w:t'); t.setAttribute('xml:space', 'preserve'); t.textContent = linea.trim();
          r.appendChild(t); p.appendChild(r);
        }
        anchor.parentNode.insertBefore(p, anchor.nextSibling);
        anchor = p;
      }
      continue;
    }
    if (f.type === 'block') {
      const blocks = String(v).split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
      if (!blocks.length) continue;
      setRunLines(f.runs[0], blocks[0]);
      for (const r of f.runs.slice(1)) r.remove();
      let anchor = f.node;
      for (const b of blocks.slice(1)) {
        // Entre parrafos, una linea en blanco: es como la plantilla separa los suyos.
        const gap = f.node.cloneNode(true);
        for (const r of runsOf(gap)) r.remove();
        anchor.parentNode.insertBefore(gap, anchor.nextSibling);
        anchor = gap;
        const np = f.node.cloneNode(true);
        // Solo el run de respuesta, para no repetir etiquetas.
        for (const r of runsOf(np)) if (r !== runsOf(np)[runsOf(np).length - 1]) r.remove();
        setRunLines(runsOf(np)[0], b);
        anchor.parentNode.insertBefore(np, anchor.nextSibling);
        anchor = np;
      }
      continue;
    }
    if (f.type === 'table' && Array.isArray(v)) {
      const rows = [...f.empty];
      while (rows.length < v.length) { const c = rows[rows.length - 1].cloneNode(true); f.node.appendChild(c); rows.push(c); }
      // Letra de la fila de cabecera, sin negrita: asi las celdas encajan con la plantilla.
      const hdrRun = f.header && [...f.header.getElementsByTagNameNS('*', 'r')].find((r) => runText(r).trim());
      const hdrPr = hdrRun?.getElementsByTagNameNS('*', 'rPr')[0]?.cloneNode(true) || null;
      if (hdrPr) for (const b of [...hdrPr.getElementsByTagNameNS('*', 'b'), ...hdrPr.getElementsByTagNameNS('*', 'bCs')]) b.remove();
      v.forEach((cells, i) => {
        const tcs = [...rows[i].children].filter((c) => c.localName === 'tc');
        cells.forEach((text, j) => {
          const tc = tcs[j];
          if (!tc || text == null || text === '') return;
          let p = tc.getElementsByTagNameNS('*', 'p')[0];
          if (!p) { p = doc.createElementNS(W, 'w:p'); tc.appendChild(p); }
          for (const r of [...p.getElementsByTagNameNS('*', 'r')]) r.remove();
          const r = doc.createElementNS(W, 'w:r');
          if (hdrPr) r.appendChild(hdrPr.cloneNode(true));
          const t = doc.createElementNS(W, 'w:t'); t.setAttribute('xml:space', 'preserve'); t.textContent = oneLine(text);
          r.appendChild(t); p.appendChild(r);
        });
      });
    }
  }
  let out = new XMLSerializer().serializeToString(doc);
  if (!/^<\?xml/.test(out)) out = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + out;
  return zipWrite(entries, 'word/document.xml', new TextEncoder().encode(out));
}

export async function zipEntries(buffer) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('No es un archivo zip.');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = [];
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const time = dv.getUint16(p + 12, true), date = dv.getUint16(p + 14, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    const ln = dv.getUint16(local + 26, true), le = dv.getUint16(local + 28, true);
    const start = local + 30 + ln + le;
    out.push({ name, method, time, date, crc, csize, usize, data: u8.subarray(start, start + csize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export async function inflate(e) {
  if (e.method === 0) return new TextDecoder().decode(e.data);
  const ds = new DecompressionStream('deflate-raw');
  const w = ds.writable.getWriter();
  w.write(e.data); w.close();
  return new Response(ds.readable).text();
}

async function deflate(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const w = cs.writable.getWriter();
  w.write(bytes); w.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) { CRC_TABLE = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c; } }
  let crc = -1;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

// Un ensayo sin plantilla (25-09): el Word con el formato que piden las tareas de escritura del
// curso ("Six Areas of Formatting", W04 Writing Prep): encabezado de cuatro lineas a la
// izquierda, titulo centrado sin negrita, parrafos alineados a la izquierda con sangria de
// primera linea de media pulgada, Times New Roman 12, doble espacio y margenes de una pulgada.
// Antes, sin plantilla, solo se copiaba el texto y el formato quedaba por hacer (15 puntos de
// "Conventions" en el Basic Essay).
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export async function docxEssay({ header = [], title = '', paragraphs = [] } = {}) {
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const font = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US"/>';
  // El formato va tambien en cada parrafo, no solo en los estilos: hay lectores (Pages, vistas
  // previas) que ignoran los valores por defecto del documento.
  const spacing = '<w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"/>';
  const para = (t, extra = '') => `<w:p><w:pPr>${spacing}${extra}<w:rPr>${font}</w:rPr></w:pPr><w:r><w:rPr>${font}</w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
  const body = [
    ...header.filter(Boolean).map((l) => para(l)),
    title ? para(title, '<w:jc w:val="center"/>') : '',
    ...paragraphs.filter(Boolean).map((t) => para(t, '<w:ind w:firstLine="720"/><w:jc w:val="left"/>'))
  ].join('');
  const rels = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const offDoc = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zipCreate({
    '[Content_Types].xml': `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    '_rels/.rels': `${XML_HEAD}<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${offDoc}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `${XML_HEAD}<Relationships xmlns="${rels}"><Relationship Id="rId1" Type="${offDoc}/styles" Target="styles.xml"/></Relationships>`,
    'word/styles.xml': `${XML_HEAD}<w:styles xmlns:w="${W_NS}"><w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`,
    'word/document.xml': `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`
  });
}

// El formato de un .docx leido del propio archivo, sin modelo (25-09): el calificador solo ve el
// texto y quitaba los puntos de formato por "falta de evidencia" de letra, interlineado y
// margenes aunque el Word los tuviera. Solo se dice lo que se encuentra en el archivo.
export async function docxFormat(bytes) {
  const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const doc = (await zipEntry(buf, 'word/document.xml')) || '';
  const all = ((await zipEntry(buf, 'word/styles.xml')) || '') + doc;
  const attr = (tag, name) => (new RegExp(`w:${name}="([^"]+)"`).exec(tag) || [])[1];
  const uniq = (xs) => [...new Set(xs.filter((x) => x != null && x !== ''))];
  const fonts = uniq([...all.matchAll(/<w:rFonts\b[^>]*>/g)].map((m) => attr(m[0], 'ascii')));
  const sizes = uniq([...all.matchAll(/<w:sz w:val="(\d+)"/g)].map((m) => +m[1] / 2));
  const spacing = uniq([...all.matchAll(/<w:spacing\b[^>]*>/g)].map((m) => {
    const line = +attr(m[0], 'line'); const rule = attr(m[0], 'lineRule') || 'auto';
    return line && rule === 'auto' ? line / 240 : null;
  }));
  const mar = /<w:pgMar\b[^>]*>/.exec(doc)?.[0] || '';
  const inch = (n) => (n ? String(+(+attr(mar, n) / 1440).toFixed(2)).replace('.', ',') + '"' : null);
  const paras = [...doc.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((m) => ({ text: [...m[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''), center: /<w:jc w:val="center"\/>/.test(m[0]), indent: +(/w:firstLine="(\d+)"/.exec(m[0]) || [])[1] > 0 })).filter((p) => p.text.trim());
  const centered = paras.filter((p) => p.center).map((p) => `«${p.text.trim().slice(0, 60)}»`);
  const out = [];
  if (fonts.length) out.push(`letra ${fonts.join(', ')}${sizes.length ? ' ' + sizes.join(', ') + ' pt' : ''}`);
  if (spacing.length) out.push(`interlineado ${spacing.map((x) => (x === 2 ? 'doble (2,0)' : x === 1 ? 'sencillo (1,0)' : String(x).replace('.', ','))).join(', ')}`);
  if (mar) out.push(`márgenes ${['top', 'bottom', 'left', 'right'].map(inch).join(' / ')} (arriba / abajo / izquierda / derecha)`);
  if (centered.length) out.push(`centrado: ${centered.join(', ')}`);
  const flat = paras.filter((p) => !p.indent).map((p) => `«${p.text.trim().slice(0, 30)}»`);
  out.push(`sangría de primera línea en ${paras.filter((p) => p.indent).length} párrafos${flat.length ? `; sin sangría: ${flat.slice(0, 8).join(', ')}${flat.length > 8 ? '…' : ''}` : ''}`);
  return out.join(' · ');
}

// Un zip desde cero: { nombre: bytes | texto }. Sirve para el .xlsx, que no parte de una
// plantilla.
export async function zipCreate(files) {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map(([name, v]) => ({ name, time: 0, date: 0x21, raw: typeof v === 'string' ? enc.encode(v) : v }));
  return zipWrite(entries);
}

// Vuelve a armar el zip: las entradas intactas se copian tal cual (ya comprimidas); la
// sustituida (o las que traen `raw`) se comprimen de nuevo.
export async function zipWrite(entries, replaceName = '', newBytes = null) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const push = (u8) => { parts.push(u8); offset += u8.length; };
  const header = (size, fill) => { const b = new Uint8Array(size); fill(new DataView(b.buffer)); return b; };
  for (const e of entries) {
    let { method, crc, csize, usize, data } = e;
    const fresh = e.raw || (e.name === replaceName ? newBytes : null);
    if (fresh) { method = 8; usize = fresh.length; crc = crc32(fresh); data = await deflate(fresh); csize = data.length; }
    const name = enc.encode(e.name);
    const local = offset;
    push(header(30, (dv) => { dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0, true); dv.setUint16(8, method, true); dv.setUint16(10, e.time, true); dv.setUint16(12, e.date, true); dv.setUint32(14, crc, true); dv.setUint32(18, csize, true); dv.setUint32(22, usize, true); dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true); }));
    push(name); push(data);
    central.push(header(46, (dv) => { dv.setUint32(0, 0x02014b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 20, true); dv.setUint16(8, 0, true); dv.setUint16(10, method, true); dv.setUint16(12, e.time, true); dv.setUint16(14, e.date, true); dv.setUint32(16, crc, true); dv.setUint32(20, csize, true); dv.setUint32(24, usize, true); dv.setUint16(28, name.length, true); dv.setUint16(30, 0, true); dv.setUint16(32, 0, true); dv.setUint16(34, 0, true); dv.setUint16(36, 0, true); dv.setUint32(38, 0, true); dv.setUint32(42, local, true); }), name);
  }
  const cdStart = offset;
  for (const c of central) push(c);
  const cdSize = offset - cdStart;
  push(header(22, (dv) => { dv.setUint32(0, 0x06054b50, true); dv.setUint16(4, 0, true); dv.setUint16(6, 0, true); dv.setUint16(8, entries.length, true); dv.setUint16(10, entries.length, true); dv.setUint32(12, cdSize, true); dv.setUint32(16, cdStart, true); dv.setUint16(20, 0, true); }));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export async function zipEntry(buffer, wanted) {
  const dv = new DataView(buffer);
  const u8 = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 70000); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) return null;
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    if (name === wanted) {
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const local = dv.getUint32(p + 42, true);
      const ln = dv.getUint16(local + 26, true);
      const le = dv.getUint16(local + 28, true);
      const start = local + 30 + ln + le;
      const data = u8.subarray(start, start + csize);
      if (method === 0) return dec.decode(data);
      if (method !== 8) throw new Error('Compresión de zip no soportada: ' + method);
      const ds = new DecompressionStream('deflate-raw');
      const w = ds.writable.getWriter();
      w.write(data); w.close();
      return new Response(ds.readable).text();
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}
