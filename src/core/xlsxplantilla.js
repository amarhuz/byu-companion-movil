// Plantillas de Excel (25-11, W03 Value of a Degree y W05 Break-Even Analysis de PC 102): la tarea
// da un libro con su estructura y sus comprobaciones ("✓": C, A, CR, N) y pide rellenarlo. Antes la
// extension lo construia desde cero y salia vacio (0 de 29). Aqui, sin librerias y sin tocar lo
// demas del archivo:
// - se lee el libro: celdas, estilos (las celdas sin bloquear de una hoja protegida son las que
//   rellena el estudiante), listas desplegables, combinaciones, nombres definidos y graficos;
// - se calcula como Excel (un evaluador para las funciones que usan estas plantillas): el modelo ve
//   lo que veria Daniel (los sueldos de Cindy salen al escribir el nombre) y las comprobaciones de
//   la propia plantilla se miran antes de darle el archivo, sin modelo;
// - se escribe: textos, numeros y formulas (con su valor), formato de moneda o porcentaje y
//   graficos de dispersion, lineas o columnas.

import { inflate, zipEntries, zipWrite } from './docx.js';

export const PLANTILLA_XLSX_V = 1;
const enc = new TextEncoder();
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const unxml = (s) => String(s ?? '').replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(+d)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : undefined; };

// ---------- Referencias ----------
export const colNum = (letters) => { let n = 0; for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
export const colName = (n) => { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
export const parseRef = (ref) => { const m = /^\$?([A-Z]{1,3})\$?(\d+)$/i.exec(String(ref).trim()); return m ? { col: colNum(m[1].toUpperCase()), row: +m[2] } : null; };
export const refOf = (col, row) => colName(col) + row;
export function rangeCells(range) {
  const [a, b] = String(range).replace(/\$/g, '').toUpperCase().split(':');
  const p = parseRef(a), q = parseRef(b || a);
  if (!p || !q) return [];
  const out = [];
  for (let r = Math.min(p.row, q.row); r <= Math.max(p.row, q.row); r++) for (let c = Math.min(p.col, q.col); c <= Math.max(p.col, q.col); c++) out.push(refOf(c, r));
  return out;
}
const inRange = (ref, range) => rangeCells(range).includes(ref);

// Una formula compartida (<f t="shared" si="0"/>) es la de su celda maestra movida: las referencias
// sin $ se desplazan como al copiarla.
export function shiftFormula(f, dRow, dCol) {
  return String(f).replace(/("[^"]*")|('[^']*'!|[A-Za-z_][\w.]*!)?(\$?)([A-Z]{1,3})(\$?)(\d+)(?![A-Za-z0-9_(])/g, (m, str, sheet, d1, col, d2, row, off, all) => {
    if (str) return str;
    // Un nombre de funcion o definido ("LOG10", "ATAN2") no es una referencia: va seguido de "(" o es parte de una palabra.
    const prev = all[off - 1];
    if (prev && /[\w.]/.test(prev) && !sheet) return m;
    const c = d1 ? col : colName(colNum(col) + dCol);
    const r = d2 ? row : String(+row + dRow);
    return (sheet || '') + d1 + c + d2 + r;
  });
}

// ---------- Leer el libro ----------
export async function leerXlsx(buf) {
  const entries = await zipEntries(buf);
  const texts = new Map();
  const texto = async (name) => { if (texts.has(name)) return texts.get(name); const e = entries.find((x) => x.name === name); const t = e ? await inflate(e) : ''; texts.set(name, t); return t; };
  const wbXml = await texto('xl/workbook.xml');
  const relsXml = await texto('xl/_rels/workbook.xml.rels');
  const rels = new Map([...relsXml.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const path = (target, base = 'xl/') => { const t = String(target || ''); if (t.startsWith('/')) return t.slice(1); const parts = (base + t).split('/'); const out = []; for (const p of parts) { if (p === '..') out.pop(); else if (p !== '.') out.push(p); } return out.join('/'); };
  const sst = [...(await texto('xl/sharedStrings.xml')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unxml(t[1])).join(''));
  const stylesXml = await texto('xl/styles.xml');
  const xfsBlock = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml)?.[1] || '';
  const xfs = [...xfsBlock.matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map((m) => ({ raw: m[0], numFmtId: +(attr(m[0], 'numFmtId') || 0), locked: !/<protection\b[^>]*locked="0"/.test(m[0]) }));
  const numFmts = new Map([...stylesXml.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [+attr(m[0], 'numFmtId'), attr(m[0], 'formatCode')]));
  const nombres = new Map([...wbXml.matchAll(/<definedName\b([^>]*)>([\s\S]*?)<\/definedName>/g)].filter((m) => !/localSheetId=/.test(m[1])).map((m) => [attr(m[0], 'name').toUpperCase(), unxml(m[2])]));
  const hojas = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const nombre = attr(m[0], 'name');
    const file = path(rels.get(attr(m[0], 'r:id')));
    const xml = await texto(file);
    const celdas = new Map();
    const maestras = new Map();
    for (const c of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const [, ref, attrs, inner = ''] = c;
      const t = attr(attrs, 't'); const s = +(attr(attrs, 's') || 0);
      const fm = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
      let f = fm ? unxml(fm[2] || '') : null;
      if (fm && attr(fm[1], 't') === 'shared') {
        const si = attr(fm[1], 'si');
        if (f) maestras.set(si, { ref, f });
        else if (maestras.has(si)) { const ma = maestras.get(si); const p = parseRef(ma.ref), q = parseRef(ref); f = shiftFormula(ma.f, q.row - p.row, q.col - p.col); }
      }
      const vRaw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let v = null;
      if (t === 's') v = sst[+vRaw] ?? '';
      else if (t === 'inlineStr') v = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => unxml(x[1])).join('');
      else if (t === 'str') v = vRaw != null ? unxml(vRaw) : '';
      else if (t === 'b') v = vRaw === '1';
      else if (t === 'e') v = { err: unxml(vRaw || '#N/A') };
      else if (vRaw != null && vRaw !== '') v = +vRaw;
      celdas.set(ref, { ref, s, f: f || null, v });
    }
    const protegida = /<sheetProtection\b[^>]*\bsheet="1"/.test(xml);
    const unir = [...xml.matchAll(/<mergeCell ref="([^"]+)"/g)].map((x) => x[1]);
    const ocultas = [];
    for (const col of xml.matchAll(/<col\b[^>]*>/g)) if (attr(col[0], 'hidden') === '1' || +attr(col[0], 'width') === 0) for (let n = +attr(col[0], 'min'); n <= +attr(col[0], 'max'); n++) ocultas.push(colName(n));
    const listas = [];
    for (const dv of xml.matchAll(/<dataValidation\b([^>]*)>([\s\S]*?)<\/dataValidation>/g)) if (attr(dv[1], 'type') === 'list') listas.push({ sqref: attr(dv[1], 'sqref'), formula: unxml(/<formula1>([\s\S]*?)<\/formula1>/.exec(dv[2])?.[1] || '') });
    for (const dv of xml.matchAll(/<x14:dataValidation\b([^>]*)>([\s\S]*?)<\/x14:dataValidation>/g)) if (attr(dv[1], 'type') === 'list') listas.push({ sqref: /<xm:sqref>([\s\S]*?)<\/xm:sqref>/.exec(dv[2])?.[1] || '', formula: unxml(/<xm:f>([\s\S]*?)<\/xm:f>/.exec(dv[2])?.[1] || '') });
    // Las comprobaciones: celdas con formato condicional que compara con "C" (la clave de la plantilla).
    const comprobaciones = [...xml.matchAll(/<conditionalFormatting sqref="([^"]+)">([\s\S]*?)<\/conditionalFormatting>/g)].filter((x) => /<formula>&quot;C&quot;<\/formula>|<formula>"C"<\/formula>/.test(x[2])).flatMap((x) => x[1].split(/\s+/));
    const relsFile = file.replace(/([^/]+)$/, '_rels/$1.rels');
    const sheetRels = await texto(relsFile);
    const drawingRel = /<drawing r:id="([^"]+)"/.exec(xml)?.[1];
    const drawingFile = drawingRel ? path(attr([...sheetRels.matchAll(/<Relationship\b[^>]*>/g)].find((r) => attr(r[0], 'Id') === drawingRel)?.[0] || '', 'Target'), file.replace(/[^/]+$/, '')) : '';
    const graficos = drawingFile ? (await texto(drawingFile)).match(/<c:chart\b/g)?.length || 0 : 0;
    hojas.push({ nombre, file, xml, celdas, protegida, unir, ocultas: [...new Set(ocultas)], listas, comprobaciones, visible: !/state="(hidden|veryHidden)"/.test(m[0]), relsFile, drawingFile, graficos });
  }
  return { entries, hojas, xfs, numFmts, nombres, sst, stylesXml, wbXml, texto };
}

// ---------- Calcular ----------
// Tokens y arbol de una formula; se evalua con el libro (y los cambios que se van a escribir).
const ERR = (e) => ({ err: e });
const isErr = (v) => v && typeof v === 'object' && 'err' in v;
function tokenizar(src) {
  const s = String(src); const out = []; let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"') { let j = i + 1, str = ''; for (;;) { if (j >= s.length) break; if (s[j] === '"') { if (s[j + 1] === '"') { str += '"'; j += 2; continue; } break; } str += s[j++]; } out.push({ t: 'str', v: str }); i = j + 1; continue; }
    if (ch === '#') { const m = /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/.exec(s.slice(i)); if (m) { out.push({ t: 'err', v: m[0] }); i += m[0].length; continue; } }
    const ref = /^((?:'(?:[^']|'')+'|[A-Za-z_][\w.]*)!)?(\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)(?![A-Za-z0-9_(])/.exec(s.slice(i));
    if (ref && !/^[A-Za-z_][\w.]*\(/.test(s.slice(i, i + ref[0].length + 1))) {
      const sheet = ref[1] ? ref[1].slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : null;
      out.push({ t: 'ref', sheet, range: ref[2].replace(/\$/g, ''), raw: ref[0] }); i += ref[0].length; continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(s.slice(i));
    if (num) { out.push({ t: 'num', v: +num[0] }); i += num[0].length; continue; }
    const name = /^[A-Za-z_][\w.]*/.exec(s.slice(i));
    if (name) { const after = s.slice(i + name[0].length); if (after.startsWith('(')) out.push({ t: 'fn', v: name[0].replace(/^_xlfn\.|^_xlws\./i, '').toUpperCase() }); else if (/^(TRUE|FALSE)$/i.test(name[0])) out.push({ t: 'bool', v: /^TRUE$/i.test(name[0]) }); else out.push({ t: 'name', v: name[0] }); i += name[0].length; continue; }
    const op = /^(<>|<=|>=|[-+*/^&=<>%(),:])/.exec(s.slice(i));
    if (op) { out.push({ t: 'op', v: op[0] }); i += op[0].length; continue; }
    throw new Error('Formula no reconocida: ' + s);
  }
  return out;
}
function analizar(src) {
  const tk = tokenizar(src); let p = 0;
  const peek = () => tk[p]; const take = () => tk[p++];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const expr = () => comparacion();
  const comparacion = () => { let l = concatenar(); while (peek()?.t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) { const op = take().v; l = { k: 'bin', op, l, r: concatenar() }; } return l; };
  const concatenar = () => { let l = suma(); while (isOp('&')) { take(); l = { k: 'bin', op: '&', l, r: suma() }; } return l; };
  const suma = () => { let l = producto(); while (isOp('+') || isOp('-')) { const op = take().v; l = { k: 'bin', op, l, r: producto() }; } return l; };
  const producto = () => { let l = potencia(); while (isOp('*') || isOp('/')) { const op = take().v; l = { k: 'bin', op, l, r: potencia() }; } return l; };
  const potencia = () => { let l = unario(); while (isOp('^')) { take(); l = { k: 'bin', op: '^', l, r: unario() }; } return l; };
  const unario = () => { if (isOp('-')) { take(); return { k: 'neg', x: unario() }; } if (isOp('+')) { take(); return unario(); } let x = primario(); while (isOp('%')) { take(); x = { k: 'pct', x }; } return x; };
  const primario = () => {
    const t = take();
    if (!t) throw new Error('Formula incompleta');
    if (t.t === 'num') return { k: 'val', v: t.v };
    if (t.t === 'str') return { k: 'val', v: t.v };
    if (t.t === 'bool') return { k: 'val', v: t.v };
    if (t.t === 'err') return { k: 'val', v: ERR(t.v) };
    if (t.t === 'ref') return { k: 'ref', sheet: t.sheet, range: t.range };
    if (t.t === 'name') return { k: 'name', v: t.v };
    if (t.t === 'fn') {
      take(); // "("
      const args = [];
      if (!isOp(')')) for (;;) { args.push(isOp(',') || isOp(')') ? { k: 'val', v: null } : expr()); if (isOp(',')) { take(); continue; } break; }
      if (!isOp(')')) throw new Error('Falta ")"');
      take();
      return { k: 'fn', fn: t.v, args };
    }
    if (t.t === 'op' && t.v === '(') { const x = expr(); if (!isOp(')')) throw new Error('Falta ")"'); take(); return x; }
    throw new Error('Formula no reconocida');
  };
  const ast = expr();
  if (p < tk.length) throw new Error('Sobra texto en la formula');
  return ast;
}

const n15 = (x) => +(+x).toPrecision(15);
function aTexto(v) { if (v == null) return ''; if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'; if (typeof v === 'number') return String(n15(v)); return String(v); }
function aNumero(v) {
  if (v == null || v === '') return 0; if (typeof v === 'boolean') return v ? 1 : 0; if (typeof v === 'number') return v;
  const s = String(v).trim().replace(/[$,]/g, ''); const pct = /%$/.test(s); const n = +s.replace(/%$/, '');
  if (s === '' || Number.isNaN(n)) throw ERR('#VALUE!'); return pct ? n / 100 : n;
}
function comparar(a, b) {
  if (a == null && typeof b === 'string') a = ''; if (b == null && typeof a === 'string') b = '';
  if (a == null) a = typeof b === 'boolean' ? false : 0; if (b == null) b = typeof a === 'boolean' ? false : 0;
  const rank = (x) => (typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : 0; }
  return a < b ? -1 : a > b ? 1 : 0;
}
// TEXT con los formatos de estas plantillas: "$###,##0", "0.00", "0%", "#,##0.00".
export function formatoTexto(v, fmt) {
  const n = aNumero(v); const f = String(fmt);
  const pct = /%/.test(f); const dec = (/\.([0#]+)/.exec(f)?.[1] || '').length; const miles = /[#0],[#0]/.test(f);
  const x = pct ? n * 100 : n;
  let s = Math.abs(x).toFixed(dec);
  if (miles) { const [e, d] = s.split('.'); s = e.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d ? '.' + d : ''); }
  const pre = (/^[^#0.,%]*/.exec(f)?.[0] || '').replace(/"/g, '').replace(/\\/g, '');
  return (x < 0 ? '-' : '') + pre + s + (pct ? '%' : '');
}

/** El libro como algo que se calcula: `cambios` [{ hoja, ref, texto | numero | formula }] se aplican encima. */
export function calculadora(libro, cambios = []) {
  const hojas = new Map(libro.hojas.map((h) => [h.nombre.toLowerCase(), new Map(h.celdas)]));
  for (const c of cambios) {
    const m = hojas.get(String(c.hoja || libro.hojas.find((h) => h.visible)?.nombre).toLowerCase()); if (!m) continue;
    const prev = m.get(c.ref) || { ref: c.ref, s: 0 };
    m.set(c.ref, { ...prev, f: c.formula != null ? String(c.formula).replace(/^=/, '') : null, v: c.formula != null ? null : c.numero != null ? +c.numero : c.texto != null && String(c.texto) !== '' ? String(c.texto) : null });
  }
  const cache = new Map(); const enCurso = new Set(); const arboles = new Map(); const desconocidas = new Set();
  const nombreHoja = (sheet, actual) => (sheet ? sheet.toLowerCase() : actual);
  const celda = (hoja, ref) => hojas.get(hoja)?.get(ref);
  const valor = (hoja, ref) => {
    const key = hoja + '!' + ref;
    if (cache.has(key)) return cache.get(key);
    const c = celda(hoja, ref);
    if (!c) return null;
    if (!c.f) return c.v ?? null;
    if (enCurso.has(key)) return ERR('#REF!');
    enCurso.add(key);
    let v;
    try { let ast = arboles.get(c.f); if (!ast) { ast = analizar(c.f); arboles.set(c.f, ast); } v = escalar(ev(ast, hoja)); }
    catch (e) { v = isErr(e) ? e : ERR('#NAME?'); if (!isErr(e)) desconocidas.add(String(e?.message || e)); }
    enCurso.delete(key);
    cache.set(key, v);
    return v;
  };
  const rango = (hoja, range) => { const [a, b] = range.split(':'); const p = parseRef(a), q = parseRef(b || a); const filas = []; for (let r = p.row; r <= q.row; r++) { const f = []; for (let k = p.col; k <= q.col; k++) f.push(valor(hoja, refOf(k, r))); filas.push(f); } return { rango: filas }; };
  const escalar = (v) => (v && v.rango ? v.rango[0]?.[0] ?? null : v);
  const planos = (args, hoja) => args.flatMap((a) => { const v = ev(a, hoja); return v && v.rango ? v.rango.flat() : [v]; });
  const ev = (n, hoja) => {
    switch (n.k) {
      case 'val': return n.v;
      case 'ref': { const h = nombreHoja(n.sheet, hoja); if (!hojas.has(h)) throw ERR('#REF!'); return n.range.includes(':') ? rango(h, n.range) : valor(h, n.range); }
      case 'name': { const def = libro.nombres.get(n.v.toUpperCase()); if (def == null) { desconocidas.add('nombre ' + n.v); throw ERR('#NAME?'); } let ast = arboles.get('=' + def); if (!ast) { ast = analizar(def); arboles.set('=' + def, ast); } return ev(ast, hoja); }
      case 'neg': return -aNumero(chk(escalar(ev(n.x, hoja))));
      case 'pct': return aNumero(chk(escalar(ev(n.x, hoja)))) / 100;
      case 'bin': {
        const l = chk(escalar(ev(n.l, hoja))), r = chk(escalar(ev(n.r, hoja)));
        switch (n.op) {
          case '+': return aNumero(l) + aNumero(r);
          case '-': return aNumero(l) - aNumero(r);
          case '*': return aNumero(l) * aNumero(r);
          case '/': { const d = aNumero(r); if (d === 0) throw ERR('#DIV/0!'); return aNumero(l) / d; }
          case '^': return aNumero(l) ** aNumero(r);
          case '&': return aTexto(l) + aTexto(r);
          case '=': return comparar(l, r) === 0;
          case '<>': return comparar(l, r) !== 0;
          case '<': return comparar(l, r) < 0;
          case '>': return comparar(l, r) > 0;
          case '<=': return comparar(l, r) <= 0;
          case '>=': return comparar(l, r) >= 0;
        }
        break;
      }
      case 'fn': return funcion(n, hoja);
    }
    throw ERR('#VALUE!');
  };
  const chk = (v) => { if (isErr(v)) throw v; return v; };
  const arg = (n, i, hoja) => (n.args[i] ? chk(escalar(ev(n.args[i], hoja))) : null);
  const funcion = (n, hoja) => {
    const a = (i) => arg(n, i, hoja);
    switch (n.fn) {
      case 'IF': {
        const c = a(0);
        if (typeof c === 'string') throw ERR('#VALUE!');
        const rama = aNumero(c) ? n.args[1] : n.args[2];
        return rama ? escalar(ev(rama, hoja)) : !!aNumero(c);
      }
      case 'IFERROR': { try { const v = escalar(ev(n.args[0], hoja)); if (isErr(v)) return a(1); return v; } catch (e) { if (isErr(e)) return a(1); throw e; } }
      case 'ISERROR': { try { return isErr(escalar(ev(n.args[0], hoja))); } catch (e) { if (isErr(e)) return true; throw e; } }
      case 'ISBLANK': {
        let x = n.args[0];
        // Un nombre definido que es una celda ("Name" → 'Student Template'!$D$2) se mira como la celda.
        if (x?.k === 'name') { const def = libro.nombres.get(x.v.toUpperCase()); try { const d = def != null ? analizar(def) : null; if (d?.k === 'ref') x = d; } catch { /* no es una celda */ } }
        if (x?.k === 'ref') { const c = celda(nombreHoja(x.sheet, hoja), x.range); return !c || (!c.f && (c.v == null || c.v === '')); }
        return escalar(ev(x, hoja)) == null;
      }
      case 'ISNUMBER': { try { return typeof escalar(ev(n.args[0], hoja)) === 'number'; } catch { return false; } }
      case 'ISTEXT': { try { return typeof escalar(ev(n.args[0], hoja)) === 'string'; } catch { return false; } }
      case 'AND': return planos(n.args, hoja).map(chk).filter((v) => v != null && v !== '').every((v) => !!aNumero(v));
      case 'OR': return planos(n.args, hoja).map(chk).filter((v) => v != null && v !== '').some((v) => !!aNumero(v));
      case 'NOT': return !aNumero(a(0));
      case 'UPPER': return aTexto(a(0)).toUpperCase();
      case 'LOWER': return aTexto(a(0)).toLowerCase();
      case 'TRIM': return aTexto(a(0)).trim().replace(/\s+/g, ' ');
      case 'LEN': return aTexto(a(0)).length;
      case 'MID': return aTexto(a(0)).substr(Math.max(0, aNumero(a(1)) - 1), aNumero(a(2)));
      case 'LEFT': return aTexto(a(0)).slice(0, n.args[1] ? aNumero(a(1)) : 1);
      case 'RIGHT': { const t = aTexto(a(0)); const k = n.args[1] ? aNumero(a(1)) : 1; return k ? t.slice(-k) : ''; }
      case 'FIND': case 'SEARCH': { const que = aTexto(a(0)), en = aTexto(a(1)); const desde = n.args[2] ? aNumero(a(2)) - 1 : 0; const k = n.fn === 'FIND' ? en.indexOf(que, desde) : en.toLowerCase().indexOf(que.toLowerCase(), desde); if (k < 0) throw ERR('#VALUE!'); return k + 1; }
      case 'CONCAT': case 'CONCATENATE': return planos(n.args, hoja).map(chk).map(aTexto).join('');
      case 'CHAR': case 'UNICHAR': return String.fromCodePoint(aNumero(a(0)));
      case 'CODE': case 'UNICODE': { const t = aTexto(a(0)); if (!t) throw ERR('#VALUE!'); return t.codePointAt(0); }
      case 'EXACT': return aTexto(a(0)) === aTexto(a(1));
      case 'SUBSTITUTE': return aTexto(a(0)).split(aTexto(a(1))).join(aTexto(a(2)));
      case 'PROPER': return aTexto(a(0)).toLowerCase().replace(/(^|[^a-z])([a-z])/g, (m, p, c) => p + c.toUpperCase());
      case 'REPT': return aTexto(a(0)).repeat(Math.max(0, aNumero(a(1))));
      case 'IFNA': { try { const v = escalar(ev(n.args[0], hoja)); return isErr(v) && v.err === '#N/A' ? a(1) : v; } catch (e) { if (isErr(e) && e.err === '#N/A') return a(1); throw e; } }
      case 'ISNA': { try { const v = escalar(ev(n.args[0], hoja)); return isErr(v) && v.err === '#N/A'; } catch (e) { if (isErr(e)) return e.err === '#N/A'; throw e; } }
      case 'NA': throw ERR('#N/A');
      case 'MOD': { const d = aNumero(a(1)); if (!d) throw ERR('#DIV/0!'); const x = aNumero(a(0)); return x - d * Math.floor(x / d); }
      case 'POWER': return aNumero(a(0)) ** aNumero(a(1));
      case 'SQRT': { const x = aNumero(a(0)); if (x < 0) throw ERR('#NUM!'); return Math.sqrt(x); }
      case 'SIGN': return Math.sign(aNumero(a(0)));
      case 'TRUNC': { const k = 10 ** (n.args[1] ? aNumero(a(1)) : 0); return Math.trunc(n15(aNumero(a(0)) * k)) / k; }
      case 'CEILING': { const s = n.args[1] ? aNumero(a(1)) : 1; return s ? Math.ceil(n15(aNumero(a(0)) / s)) * s : 0; }
      case 'FLOOR': { const s = n.args[1] ? aNumero(a(1)) : 1; return s ? Math.floor(n15(aNumero(a(0)) / s)) * s : 0; }
      case 'VALUE': return aNumero(a(0));
      case 'TEXT': return formatoTexto(a(0), aTexto(a(1)));
      case 'ROUND': { const k = 10 ** aNumero(a(1)); const x = n15(aNumero(a(0)) * k); return (Math.sign(x) * Math.round(Math.abs(x))) / k; }
      case 'ROUNDUP': { const k = 10 ** aNumero(a(1)); const x = aNumero(a(0)) * k; return (x < 0 ? -Math.ceil(n15(-x)) : Math.ceil(n15(x))) / k; }
      case 'ROUNDDOWN': { const k = 10 ** aNumero(a(1)); return Math.trunc(n15(aNumero(a(0)) * k)) / k; }
      case 'INT': return Math.floor(aNumero(a(0)));
      case 'ABS': return Math.abs(aNumero(a(0)));
      case 'SUM': return planos(n.args, hoja).map(chk).filter((v) => typeof v === 'number').reduce((x, y) => x + y, 0);
      case 'PRODUCT': return planos(n.args, hoja).map(chk).filter((v) => typeof v === 'number').reduce((x, y) => x * y, 1);
      case 'AVERAGE': { const xs = planos(n.args, hoja).map(chk).filter((v) => typeof v === 'number'); if (!xs.length) throw ERR('#DIV/0!'); return xs.reduce((x, y) => x + y, 0) / xs.length; }
      case 'MIN': { const xs = planos(n.args, hoja).map(chk).filter((v) => typeof v === 'number'); return xs.length ? Math.min(...xs) : 0; }
      case 'MAX': { const xs = planos(n.args, hoja).map(chk).filter((v) => typeof v === 'number'); return xs.length ? Math.max(...xs) : 0; }
      case 'COUNT': return planos(n.args, hoja).filter((v) => typeof v === 'number').length;
      case 'COUNTA': return planos(n.args, hoja).filter((v) => v != null && v !== '').length;
      case 'VLOOKUP': case 'HLOOKUP': {
        const que = a(0); const t = ev(n.args[1], hoja); if (!t?.rango) throw ERR('#REF!');
        const filas = n.fn === 'VLOOKUP' ? t.rango : t.rango[0].map((_, k) => t.rango.map((f) => f[k]));
        const col = aNumero(a(2)); const exacta = n.args[3] ? !aNumero(a(3)) : false;
        let hit = -1;
        if (exacta) hit = filas.findIndex((f) => f[0] != null && comparar(f[0], que) === 0);
        else for (let i = 0; i < filas.length; i++) { if (filas[i][0] == null) continue; if (comparar(filas[i][0], que) <= 0) hit = i; else break; }
        if (hit < 0) throw ERR('#N/A');
        if (col < 1 || col > filas[hit].length) throw ERR('#REF!');
        return filas[hit][col - 1];
      }
      case 'INDEX': { const t = ev(n.args[0], hoja); if (!t?.rango) return t; const r = aNumero(a(1)) || 1; const c = n.args[2] ? aNumero(a(2)) || 1 : 1; const v = t.rango[r - 1]?.[c - 1]; if (v === undefined) throw ERR('#REF!'); return v; }
      case 'MATCH': { const que = a(0); const t = ev(n.args[1], hoja); const xs = t.rango.flat(); const tipo = n.args[2] ? aNumero(a(2)) : 1; let k = -1; if (tipo === 0) k = xs.findIndex((x) => x != null && comparar(x, que) === 0); else for (let i = 0; i < xs.length; i++) { if (xs[i] == null) continue; if (comparar(xs[i], que) <= 0) k = i; else break; } if (k < 0) throw ERR('#N/A'); return k + 1; }
      case 'FORMULATEXT': { const x = n.args[0]; if (x?.k !== 'ref') throw ERR('#N/A'); const c = celda(nombreHoja(x.sheet, hoja), x.range.split(':')[0]); if (!c?.f) throw ERR('#N/A'); return '=' + c.f; }
    }
    desconocidas.add('función ' + n.fn);
    throw ERR('#NAME?');
  };
  return {
    valor: (hoja, ref) => valor(String(hoja).toLowerCase(), String(ref).replace(/\$/g, '').toUpperCase()),
    formula: (hoja, ref) => celda(String(hoja).toLowerCase(), ref)?.f || null,
    desconocidas
  };
}

// ---------- Lo que ve el modelo ----------
const mostrar = (v) => (v == null ? '' : isErr(v) ? v.err : typeof v === 'number' ? String(n15(v)) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v));
// Los formatos de numero que cambian lo que se lee (moneda, porcentaje): el modelo ve los dos.
const FORMATO_INTERNO = { 5: '"$"#,##0', 6: '"$"#,##0', 7: '"$"#,##0.00', 8: '"$"#,##0.00', 9: '0%', 10: '0.00%', 42: '"$"#,##0', 44: '"$"#,##0.00' };
function seVe(libro, s, v) {
  if (typeof v !== 'number') return '';
  const id = libro.xfs[s]?.numFmtId || 0;
  const code = FORMATO_INTERNO[id] || libro.numFmts.get(id) || '';
  if (!/[$%]/.test(code)) return '';
  const limpio = code.split(';')[0].replace(/_\(|_\)|\*\s?|\?/g, '').replace(/\[[^\]]*\]/g, '').trim();
  try { return formatoTexto(v, limpio); } catch { return ''; }
}
/** Opciones de cada lista desplegable de una hoja: { AA4: ['…', '…'] }. */
export function opcionesDe(libro, hoja, calc) {
  const out = {};
  for (const l of hoja.listas) {
    let ops = [];
    const f = l.formula.trim();
    if (/^".*"$/.test(f)) ops = f.slice(1, -1).split(',').map((x) => x.trim());
    else {
      const m = /^(?:'?((?:[^'!]|'')+)'?!)?(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/.exec(f);
      if (m) { const h = m[1] ? m[1].replace(/''/g, "'") : hoja.nombre; ops = rangeCells(m[2]).map((r) => mostrar(calc.valor(h, r))); }
    }
    ops = [...new Set(ops.filter((x) => x !== ''))];
    for (const part of String(l.sqref).split(/\s+/)) for (const ref of rangeCells(part)) out[ref] = ops;
  }
  return out;
}
/** Las celdas que rellena el estudiante: sin bloquear en una hoja protegida (las combinadas, solo la primera). */
export function celdasDeEntrada(libro, hoja) {
  if (!hoja.protegida) return [];
  const tapadas = new Set(hoja.unir.flatMap((r) => rangeCells(r).slice(1)));
  return [...hoja.celdas.values()].filter((c) => libro.xfs[c.s] && !libro.xfs[c.s].locked && !tapadas.has(c.ref) && !hoja.ocultas.includes(c.ref.replace(/\d+$/, ''))).map((c) => c.ref);
}
const orden = (a, b) => { const p = parseRef(a), q = parseRef(b); return p.row - q.row || p.col - q.col; };
/** Cada hoja visible como texto, fila a fila, con lo que veria Daniel en Excel. */
export function vistaPlantilla(libro, cambios = []) {
  const calc = calculadora(libro, cambios);
  const hechos = new Map(cambios.map((c) => [`${String(c.hoja).toLowerCase()}!${c.ref}`, c]));
  const out = [];
  for (const h of libro.hojas.filter((x) => x.visible)) {
    const entrada = new Set(celdasDeEntrada(libro, h));
    const ops = opcionesDe(libro, h, calc);
    const checks = new Set(h.comprobaciones.flatMap(rangeCells));
    const refs = new Set([...h.celdas.keys(), ...cambios.filter((c) => String(c.hoja).toLowerCase() === h.nombre.toLowerCase()).map((c) => c.ref)]);
    const lineas = [];
    for (const ref of [...refs].sort(orden)) {
      if (h.ocultas.includes(ref.replace(/\d+$/, ''))) continue;
      const v = calc.valor(h.nombre, ref); const f = calc.formula(h.nombre, ref);
      const marca = [];
      const hecho = hechos.get(`${h.nombre.toLowerCase()}!${ref}`);
      if (entrada.has(ref) || ops[ref]) marca.push(hecho ? 'FILLED' : 'TO FILL');
      if (ops[ref]) marca.push(`dropdown: ${ops[ref].map((o) => `"${o}"`).join(' | ')}`);
      if (checks.has(ref) && f) marca.push('CHECK of the template (C = correct, A = check answer, CR = check cell references, N = not correct)');
      const merged = h.unir.find((r) => r.startsWith(ref + ':'));
      if (merged) marca.push('merged ' + merged);
      const texto = mostrar(v).replace(/\r?\n/g, ' ');
      if (!texto && !marca.length) continue;
      const sId = (hecho?.formato ? null : h.celdas.get(ref)?.s) ?? 0;
      const visto = hecho?.formato ? formatoVisto(hecho.formato, v) : seVe(libro, sId, v);
      const dato = !texto ? '(empty)' : typeof v === 'number' ? texto + (visto && visto !== texto ? ` (shows ${visto})` : '') : JSON.stringify(texto.slice(0, 300));
      lineas.push(`${ref}: ${f ? `=${f} → ` : ''}${dato}${marca.length ? '  [' + marca.join('; ') + ']' : ''}`);
    }
    out.push(`=== SHEET "${h.nombre}"${h.protegida ? ' (protected: only the cells marked TO FILL can be edited)' : ''}${h.ocultas.length ? ` · hidden columns: ${h.ocultas.join(', ')}` : ''}${h.graficos ? ` · charts already in it: ${h.graficos}` : ' · no chart yet'} ===`, ...lineas);
  }
  return { texto: out.join('\n'), calc };
}
/** El libro como se ve, fila a fila ("Annual Net Profit | $2,837"): para el historial (27-11). */
export function filasXlsx(libro, max = 3000) {
  const calc = calculadora(libro);
  const out = [];
  for (const h of libro.hojas.filter((x) => x.visible)) {
    const filas = new Map();
    for (const ref of [...h.celdas.keys()].sort(orden)) {
      if (h.ocultas.includes(ref.replace(/\d+$/, ''))) continue;
      const v = calc.valor(h.nombre, ref);
      if (v == null || v === '' || isErr(v)) continue;
      const texto = typeof v === 'number' ? seVe(libro, h.celdas.get(ref)?.s ?? 0, v) || String(n15(v)) : mostrar(v).replace(/\s+/g, ' ').trim();
      if (!texto) continue;
      const fila = parseRef(ref).row;
      filas.set(fila, [...(filas.get(fila) || []), texto.slice(0, 200)]);
    }
    out.push(`[${h.nombre}]`, ...[...filas.values()].map((xs) => xs.join(' | ')));
  }
  return out.join('\n').slice(0, max);
}

/** Las comprobaciones de la plantilla despues de rellenar: { total, bien, mal: [{ hoja, ref, valor }] }. */
export function comprobar(libro, cambios = []) {
  const calc = calculadora(libro, cambios);
  const mal = []; let total = 0;
  for (const h of libro.hojas.filter((x) => x.visible)) for (const ref of h.comprobaciones.flatMap(rangeCells)) {
    const v = mostrar(calc.valor(h.nombre, ref));
    if (!/^(C|A|CR|N)$/.test(v)) continue;
    total++;
    if (v !== 'C') mal.push({ hoja: h.nombre, ref, valor: v });
  }
  const posibles = libro.hojas.filter((x) => x.visible).reduce((n, h) => n + h.comprobaciones.flatMap(rangeCells).filter((r) => h.celdas.get(r)?.f).length, 0);
  return { total, bien: total - mal.length, mal, posibles, desconocidas: [...calc.desconocidas] };
}

// Lo que el modelo devolvio, revisado: solo celdas que se pueden editar; en una lista, una de sus opciones.
export function celdasValidas(libro, celdas = []) {
  const visibles = libro.hojas.filter((h) => h.visible);
  const calc = calculadora(libro);
  const out = new Map();
  for (const c of Array.isArray(celdas) ? celdas : []) {
    const h = visibles.find((x) => x.nombre.toLowerCase() === String(c?.hoja || visibles[0]?.nombre || '').toLowerCase()) || visibles[0];
    const ref = String(c?.ref || '').replace(/\$/g, '').toUpperCase();
    if (!h || !/^[A-Z]{1,3}\d+$/.test(ref)) continue;
    if (h.protegida && !celdasDeEntrada(libro, h).includes(ref) && !opcionesDe(libro, h, calc)[ref]) continue;
    const cell = { hoja: h.nombre, ref };
    if (c.formula != null && String(c.formula).trim()) cell.formula = String(c.formula).trim().replace(/^=/, '');
    else if (c.numero != null && c.numero !== '' && Number.isFinite(+c.numero)) cell.numero = +c.numero;
    else if (c.texto != null) cell.texto = String(c.texto);
    else continue;
    const ops = opcionesDe(libro, h, calc)[ref];
    if (ops?.length && cell.texto != null) { const k = ops.findIndex((o) => o.toLowerCase().trim() === cell.texto.toLowerCase().trim()); if (k < 0) continue; cell.texto = ops[k]; }
    if (['moneda', 'moneda0', 'porcentaje', 'entero', 'decimal2'].includes(c.formato)) cell.formato = c.formato;
    out.set(h.nombre + '!' + ref, cell);
  }
  return [...out.values()];
}
export const graficosValidos = (libro, gs = []) => (Array.isArray(gs) ? gs : []).filter((g) => g && Array.isArray(g.series) && g.series.length && g.series.every((s) => /^\$?[A-Z]+\$?\d+:\$?[A-Z]+\$?\d+$/.test(String(s.y || '')))).map((g) => ({ ...g, hoja: (libro.hojas.find((h) => h.visible && h.nombre.toLowerCase() === String(g.hoja || '').toLowerCase()) || libro.hojas.find((h) => h.visible)).nombre, tipo: ['dispersion', 'lineas', 'columnas'].includes(g.tipo) ? g.tipo : 'dispersion' })).slice(0, 2);

// ---------- Escribir ----------
const FORMATOS = { moneda: '"$"#,##0.00', moneda0: '"$"#,##0', porcentaje: '0%', entero: '#,##0', decimal2: '0.00' };
function formatoVisto(formato, v) { if (typeof v !== 'number') return ''; try { return formatoTexto(v, FORMATOS[formato] || formato); } catch { return ''; } }
function ponerCelda(xml, ref, inner, { t = null, s = null } = {}) {
  const m = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`).exec(xml);
  const estilo = s != null ? ` s="${s}"` : m && attr(m[1], 's') != null ? ` s="${attr(m[1], 's')}"` : '';
  const nueva = `<c r="${ref}"${estilo}${t ? ` t="${t}"` : ''}>${inner}</c>`;
  if (m) return xml.slice(0, m.index) + nueva + xml.slice(m.index + m[0].length);
  // Sin la celda: va en su fila, en orden de columna; sin la fila, una fila nueva en su sitio.
  const { row, col } = parseRef(ref);
  const fila = new RegExp(`<row r="${row}"([^>]*?)(?:/>|>([\\s\\S]*?)</row>)`).exec(xml);
  if (fila) {
    const cuerpo = fila[2] || '';
    const celdas = [...cuerpo.matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)];
    const despues = celdas.find((c) => colNum(c[1]) > col);
    const nuevo = despues ? cuerpo.slice(0, despues.index) + nueva + cuerpo.slice(despues.index) : cuerpo + nueva;
    return xml.slice(0, fila.index) + `<row r="${row}"${fila[1]}>${nuevo}</row>` + xml.slice(fila.index + fila[0].length);
  }
  const filas = [...xml.matchAll(/<row r="(\d+)"/g)];
  const sig = filas.find((f) => +f[1] > row);
  const nuevaFila = `<row r="${row}">${nueva}</row>`;
  if (sig) return xml.slice(0, sig.index) + nuevaFila + xml.slice(sig.index);
  if (/<sheetData\/>/.test(xml)) return xml.replace('<sheetData/>', () => `<sheetData>${nuevaFila}</sheetData>`);
  return xml.replace('</sheetData>', () => nuevaFila + '</sheetData>');
}

// Un grafico de la hoja: dispersion (lineas suaves con puntos), lineas o columnas.
function chartXml(g, hoja, calc) {
  const q = (h) => `'${String(h).replace(/'/g, "''")}'`;
  const abs = (r) => String(r).replace(/\$/g, '').split(':').map((x) => { const p = parseRef(x); return `$${colName(p.col)}$${p.row}`; }).join(':');
  const titulo = (t, rot = false, sz = 1000) => (t ? `<c:title><c:tx><c:rich><a:bodyPr${rot ? ' rot="-5400000" vert="horz"' : ''}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="1"/></a:pPr><a:r><a:rPr lang="en-US" sz="${sz}" b="1"/><a:t>${esc(t)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : '');
  const valores = (r) => rangeCells(r).map((ref) => calc.valor(hoja, ref));
  const numCache = (r) => { const vs = valores(r); return `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${vs.length}"/>${vs.map((v, i) => (typeof v === 'number' ? `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>` : '')).join('')}</c:numCache>`; };
  const strCache = (r) => { const vs = valores(r); return `<c:strCache><c:ptCount val="${vs.length}"/>${vs.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(mostrar(v))}</c:v></c:pt>`).join('')}</c:strCache>`; };
  const colores = ['4472C4', 'ED7D31', 'A5A5A5', 'FFC000', '5B9BD5', '70AD47'];
  const tipo = g.tipo === 'columnas' ? 'bar' : g.tipo === 'lineas' ? 'line' : 'scatter';
  const series = (g.series || []).map((s, i) => {
    const nombre = parseRef(String(s.nombre || '').replace(/\$/g, '')) ? `<c:tx><c:strRef><c:f>${q(hoja)}!${abs(s.nombre)}</c:f>${strCache(s.nombre)}</c:strRef></c:tx>` : s.nombre ? `<c:tx><c:v>${esc(s.nombre)}</c:v></c:tx>` : '';
    const color = colores[i % colores.length];
    const sp = tipo === 'bar' ? `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>` : `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr>`;
    const marcador = tipo === 'bar' ? '' : `<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr></c:marker>`;
    const x = g.x ? (tipo === 'scatter' ? `<c:xVal><c:numRef><c:f>${q(hoja)}!${abs(g.x)}</c:f>${numCache(g.x)}</c:numRef></c:xVal>` : `<c:cat><c:numRef><c:f>${q(hoja)}!${abs(g.x)}</c:f>${numCache(g.x)}</c:numRef></c:cat>`) : '';
    const y = tipo === 'scatter' ? `<c:yVal><c:numRef><c:f>${q(hoja)}!${abs(s.y)}</c:f>${numCache(s.y)}</c:numRef></c:yVal><c:smooth val="1"/>` : `<c:val><c:numRef><c:f>${q(hoja)}!${abs(s.y)}</c:f>${numCache(s.y)}</c:numRef></c:val>${tipo === 'line' ? '<c:smooth val="0"/>' : ''}`;
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${nombre}${sp}${marcador}${tipo === 'bar' ? '<c:invertIfNegative val="0"/>' : ''}${x}${y}</c:ser>`;
  }).join('');
  const fmtY = g.formatoY ? FORMATOS[g.formatoY] || g.formatoY : 'General';
  const eje = (tag, id, cruza, pos, t, fmt, rot, rejilla, extra = '') => `<c:${tag}><c:axId val="${id}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${pos}"/>${rejilla ? '<c:majorGridlines/>' : ''}${titulo(t, rot)}<c:numFmt formatCode="${esc(fmt).replace(/"/g, '&quot;')}" sourceLinked="0"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${cruza}"/><c:crosses val="autoZero"/>${extra}</c:${tag}>`;
  const ejeX = tipo === 'scatter' ? eje('valAx', 510001, 510002, 'b', g.ejeX, 'General', false, false, '<c:crossBetween val="midCat"/>') : eje('catAx', 510001, 510002, 'b', g.ejeX, 'General', false, false, '<c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/>');
  const ejeY = eje('valAx', 510002, 510001, 'l', g.ejeY, fmtY, true, true, `<c:crossBetween val="${tipo === 'bar' ? 'between' : 'midCat'}"/>`);
  const cuerpo = tipo === 'scatter' ? `<c:scatterChart><c:scatterStyle val="smoothMarker"/><c:varyColors val="0"/>${series}<c:axId val="510001"/><c:axId val="510002"/></c:scatterChart>`
    : tipo === 'line' ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/><c:axId val="510001"/><c:axId val="510002"/></c:lineChart>`
    : `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}<c:gapWidth val="150"/><c:axId val="510001"/><c:axId val="510002"/></c:barChart>`;
  return `${XML_HEAD}<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart>${titulo(g.titulo, false, 1200)}<c:autoTitleDeleted val="${g.titulo ? 0 : 1}"/><c:plotArea><c:layout/>${cuerpo}${ejeX}${ejeY}</c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`;
}
function anclaXml(ancla, n, rid) {
  const [a, b] = String(ancla).replace(/\$/g, '').split(':'); const p = parseRef(a), q = parseRef(b || a);
  return `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${p.col - 1}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${p.row - 1}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${q.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${q.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${1000 + n}" name="Chart ${n}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`;
}

/**
 * La plantilla rellenada: bytes del .xlsx. `cambios`: [{ hoja, ref, texto | numero | formula, formato }];
 * `graficos`: [{ hoja, tipo: dispersion | lineas | columnas, titulo, ejeX, ejeY, formatoY, x: 'H6:H10',
 * series: [{ nombre: 'J5' | texto, y: 'J6:J10' }], ancla: 'T4:V12' }].
 */
export async function rellenarXlsx(buf, cambios = [], graficos = []) {
  const libro = await leerXlsx(buf);
  const calc = calculadora(libro, cambios);
  const nuevos = new Map(); // nombre -> texto (o bytes)
  const tipos = [];
  let estilos = libro.stylesXml;
  // Un estilo nuevo por (estilo de la celda, formato): copia del de la celda con otro formato de numero.
  const idFormato = new Map();
  const conFormato = new Map();
  const estiloCon = (s, formato) => {
    const code = FORMATOS[formato] || formato;
    const key = s + '|' + code;
    if (conFormato.has(key)) return conFormato.get(key);
    let id = [...libro.numFmts.entries()].find(([, c]) => c === code)?.[0] ?? idFormato.get(code);
    if (id == null) {
      id = Math.max(163, ...libro.numFmts.keys(), ...idFormato.values()) + 1;
      idFormato.set(code, id);
      const tag = `<numFmt numFmtId="${id}" formatCode="${esc(code).replace(/"/g, '&quot;')}"/>`;
      if (/<numFmts\b[^>]*>/.test(estilos)) estilos = estilos.replace(/<numFmts count="(\d+)">/, (m, n) => `<numFmts count="${+n + 1}">`).replace('</numFmts>', () => tag + '</numFmts>');
      else estilos = estilos.replace(/(<styleSheet\b[^>]*>)/, (m, a) => `${a}<numFmts count="1">${tag}</numFmts>`);
    }
    const base = libro.xfs[s]?.raw || '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
    const xf = /numFmtId="\d+"/.test(base) ? base.replace(/numFmtId="\d+"/, `numFmtId="${id}"`) : base.replace('<xf ', `<xf numFmtId="${id}" `);
    const xf2 = /applyNumberFormat=/.test(xf) ? xf.replace(/applyNumberFormat="\d"/, 'applyNumberFormat="1"') : xf.replace('<xf ', '<xf applyNumberFormat="1" ');
    const m = /<cellXfs count="(\d+)">/.exec(estilos);
    const nuevo = +m[1];
    estilos = estilos.replace(m[0], () => `<cellXfs count="${nuevo + 1}">`).replace('</cellXfs>', () => xf2 + '</cellXfs>');
    conFormato.set(key, nuevo);
    return nuevo;
  };
  for (const h of libro.hojas) {
    const mios = cambios.filter((c) => String(c.hoja || '').toLowerCase() === h.nombre.toLowerCase());
    const susGraficos = graficos.filter((g) => String(g.hoja || '').toLowerCase() === h.nombre.toLowerCase());
    if (!mios.length && !susGraficos.length) continue;
    let xml = h.xml;
    for (const c of mios) {
      const actual = h.celdas.get(c.ref);
      const s = c.formato ? estiloCon(actual?.s || 0, c.formato) : null;
      if (c.formula != null) {
        const v = calc.valor(h.nombre, c.ref);
        const cache = typeof v === 'number' ? `<v>${v}</v>` : typeof v === 'boolean' ? `<v>${v ? 1 : 0}</v>` : v != null && !isErr(v) ? `<v>${esc(v)}</v>` : '';
        const t = typeof v === 'string' ? 'str' : typeof v === 'boolean' ? 'b' : null;
        xml = ponerCelda(xml, c.ref, `<f>${esc(String(c.formula).replace(/^=/, ''))}</f>${cache}`, { t, s });
      } else if (c.numero != null && c.numero !== '') xml = ponerCelda(xml, c.ref, `<v>${+c.numero}</v>`, { s });
      else if (!String(c.texto ?? '')) xml = ponerCelda(xml, c.ref, '', { s }); // vaciar: la celda queda sin contenido
      else xml = ponerCelda(xml, c.ref, `<is><t xml:space="preserve">${esc(c.texto)}</t></is>`, { t: 'inlineStr', s });
    }
    if (susGraficos.length) {
      let relsXml = (await libro.texto(h.relsFile)) || `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
      let drawingFile = h.drawingFile;
      let drawingXml;
      if (drawingFile) drawingXml = await libro.texto(drawingFile);
      else {
        let k = 1; while (libro.entries.some((e) => e.name === `xl/drawings/drawing${k}.xml`) || nuevos.has(`xl/drawings/drawing${k}.xml`)) k++;
        drawingFile = `xl/drawings/drawing${k}.xml`;
        drawingXml = `${XML_HEAD}<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"></xdr:wsDr>`;
        relsXml = relsXml.replace('</Relationships>', `<Relationship Id="rIdDibujoBYU" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${k}.xml"/></Relationships>`);
        // El dibujo va antes de legacyDrawing/tableParts/extLst (el orden del esquema).
        const antes = /<(legacyDrawing|legacyDrawingHF|drawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/.exec(xml);
        xml = antes ? xml.slice(0, antes.index) + '<drawing r:id="rIdDibujoBYU"/>' + xml.slice(antes.index) : xml.replace('</worksheet>', '<drawing r:id="rIdDibujoBYU"/></worksheet>');
        if (!/xmlns:r=/.test(xml.slice(0, 600))) xml = xml.replace('<worksheet ', '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ');
        nuevos.set(h.relsFile, relsXml);
        tipos.push(`<Override PartName="/${drawingFile}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      }
      const drawingRels = drawingFile.replace(/([^/]+)$/, '_rels/$1.rels');
      let dRels = (await libro.texto(drawingRels)) || `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
      for (const [i, g] of susGraficos.entries()) {
        let k = 1; while (libro.entries.some((e) => e.name === `xl/charts/chart${k}.xml`) || nuevos.has(`xl/charts/chart${k}.xml`)) k++;
        const chartFile = `xl/charts/chart${k}.xml`;
        nuevos.set(chartFile, chartXml(g, h.nombre, calc));
        tipos.push(`<Override PartName="/${chartFile}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
        const rid = `rIdGraficoBYU${i + 1}`;
        dRels = dRels.replace('</Relationships>', `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${k}.xml"/></Relationships>`);
        drawingXml = drawingXml.replace('</xdr:wsDr>', () => anclaXml(g.ancla || 'H2:N16', 10 + i, rid) + '</xdr:wsDr>');
      }
      nuevos.set(drawingFile, drawingXml);
      nuevos.set(drawingRels, dRels);
    }
    nuevos.set(h.file, xml);
  }
  if (estilos !== libro.stylesXml) nuevos.set('xl/styles.xml', estilos);
  // Excel recalcula al abrir; la cadena de calculo vieja se quita (Excel la rehace) para que no
  // apunte a celdas que cambiaron.
  let wb = libro.wbXml;
  wb = /<calcPr\b/.test(wb) ? wb.replace(/<calcPr\b([^>]*?)(\/?)>/, (m, a, cierre) => `<calcPr${a.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${cierre}>`) : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  nuevos.set('xl/workbook.xml', wb);
  const sinCadena = (t) => t.replace(/<Relationship\b[^>]*calcChain[^>]*\/>/g, '');
  nuevos.set('xl/_rels/workbook.xml.rels', sinCadena(await libro.texto('xl/_rels/workbook.xml.rels')));
  let ct = await libro.texto('[Content_Types].xml');
  ct = ct.replace(/<Override PartName="\/xl\/calcChain\.xml"[^>]*\/>/, '');
  const faltan = tipos.filter((t) => !ct.includes(/PartName="([^"]+)"/.exec(t)[1])).join('');
  ct = ct.replace('</Types>', () => faltan + '</Types>');
  nuevos.set('[Content_Types].xml', ct);
  const entries = libro.entries.filter((e) => e.name !== 'xl/calcChain.xml').map((e) => (nuevos.has(e.name) ? { ...e, raw: enc.encode(nuevos.get(e.name)) } : e));
  for (const [name, v] of nuevos) if (!entries.some((e) => e.name === name)) entries.push({ name, time: 0, date: 0x21, raw: enc.encode(v) });
  return zipWrite(entries);
}
