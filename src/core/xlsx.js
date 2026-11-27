// Un libro de Excel desde cero, a partir de una descripción por celdas. No parte de
// plantilla (a diferencia del Word): el archivo se escribe entero, sin librerías, con lo
// que las tareas piden de verdad: texto, números, fórmulas, negrita, colores de fondo y
// letra, alineación, bordes, anchos de columna, celdas combinadas, tablas con estilo y
// formato condicional.
//
// La descripción (la da el modelo desde los pasos de la tarea):
// { hojas: [{ nombre, anchos: { A: 28 }, celdas: [{ ref: 'A1', texto | numero | formula,
//   negrita, fondo: 'D9E1F2', letra: 'FFFFFF', centro | derecha, borde }], unir: ['A1:G1'],
//   tablas: [{ rango: 'A10:C30', columnas: ['…'], estilo: 'TableStyleMedium2' }],
//   condicional: [{ rango: 'E4:F4', menorQue: 0 }] }] }

import { zipCreate } from './docx.js';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NSR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function colIndex(letters) { let n = 0; for (const ch of String(letters).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
export function colLetters(n) { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
export function splitRef(ref) { const m = /^([A-Z]+)(\d+)$/i.exec(String(ref).trim()); return m ? { col: colIndex(m[1]), row: +m[2] } : null; }
export function splitRange(range) { const [a, b] = String(range).toUpperCase().split(':'); const p = splitRef(a), q = splitRef(b || a); return p && q ? { c1: Math.min(p.col, q.col), r1: Math.min(p.row, q.row), c2: Math.max(p.col, q.col), r2: Math.max(p.row, q.row) } : null; }

const hex = (c) => { const h = String(c || '').replace(/^#/, '').toUpperCase(); return /^[0-9A-F]{6}$/.test(h) ? 'FF' + h : ''; };

// Una celda con algo (contenido o formato); las vacías del todo no cuentan.
const hasSomething = (c) => c.texto !== undefined && c.texto !== null && String(c.texto) !== '' || Number.isFinite(+c.numero) && c.numero !== null && c.numero !== undefined && c.numero !== '' || String(c.formula || '').trim() || c.negrita || c.fondo || c.letra || c.centro || c.derecha || c.borde;
// Un texto que llegó como fórmula entre comillas (="Income Amount") es texto.
function cleanCell(c) {
  const out = { ...c, ref: String(c.ref || '').toUpperCase().trim() };
  const m = /^\s*=?\s*"([^"]*)"\s*$/.exec(String(out.formula || ''));
  if (m) { out.texto = m[1]; delete out.formula; }
  return out;
}

// Deja la descripción limpia: referencias en mayúscula, colores válidos, hojas con nombre.
export function normalizeSpec(spec) {
  const hojas = (spec?.hojas || []).map((h, i) => ({
    nombre: String(h.nombre || `Sheet${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || `Sheet${i + 1}`,
    anchos: Object.fromEntries(Object.entries(h.anchos || {}).map(([k, v]) => [String(k).toUpperCase(), Math.min(80, Math.max(4, +v || 10))]).filter(([k]) => /^[A-Z]+$/.test(k))),
    celdas: (h.celdas || []).map(cleanCell).filter((c) => splitRef(c.ref) && hasSomething(c)),
    unir: (h.unir || []).map((r) => String(r).toUpperCase().trim()).filter((r) => splitRange(r) && r.includes(':')),
    tablas: (h.tablas || []).map((t) => ({ rango: String(t.rango || '').toUpperCase().trim(), columnas: (t.columnas || []).map(String), estilo: /^TableStyle(Light|Medium|Dark)\d+$/.test(t.estilo || '') ? t.estilo : 'TableStyleMedium2' })).filter((t) => splitRange(t.rango) && t.rango.includes(':')),
    condicional: (h.condicional || []).map((c) => ({ rango: String(c.rango || '').toUpperCase().trim(), menorQue: +c.menorQue || 0 })).filter((c) => splitRange(c.rango))
  }));
  // Las cabeceras de una tabla son lo que dicen sus celdas (lo dictado manda sobre lo que
  // el modelo puso en `columnas`); si la celda no existe, se crea con el nombre.
  for (const h of hojas) {
    for (const t of h.tablas) {
      const r = splitRange(t.rango);
      for (let k = 0; k < r.c2 - r.c1 + 1; k++) {
        const ref = colLetters(r.c1 + k) + r.r1;
        let c = h.celdas.find((x) => x.ref === ref);
        if (c && c.texto !== undefined && String(c.texto) !== '') { t.columnas[k] = String(c.texto); continue; }
        t.columnas[k] = t.columnas[k] || `Column${k + 1}`;
        if (c) c.texto = t.columnas[k]; else h.celdas.push({ ref, texto: t.columnas[k] });
      }
      // Nombres repetidos rompen la tabla en Excel.
      const seen = new Set();
      t.columnas = t.columnas.map((n) => { let v = n; let i = 2; while (seen.has(v.toLowerCase())) v = `${n} ${i++}`; seen.add(v.toLowerCase()); return v; });
    }
  }
  // En una combinacion Excel solo muestra la primera celda: si el contenido esta en otra
  // (los pasos dicen "type in E8, then merge D8:E8"), se mueve a la primera.
  for (const h of hojas) {
    for (const u of h.unir) {
      const r = splitRange(u);
      const first = colLetters(r.c1) + r.r1;
      const content = (c) => c.texto !== undefined && c.texto !== '' || c.formula || (c.numero !== undefined && c.numero !== null && c.numero !== '');
      let head = h.celdas.find((c) => c.ref === first);
      if (head && content(head)) continue;
      const donor = h.celdas.find((c) => c.ref !== first && content(c) && (() => { const p = splitRef(c.ref); return p.col >= r.c1 && p.col <= r.c2 && p.row >= r.r1 && p.row <= r.r2; })());
      if (!donor) continue;
      if (!head) { head = { ref: first }; h.celdas.push(head); }
      for (const k of ['texto', 'formula', 'numero', 'negrita', 'derecha', 'centro']) if (donor[k] !== undefined && head[k] === undefined) head[k] = donor[k];
      delete donor.texto; delete donor.formula; delete donor.numero;
    }
  }
  // Anchos: nunca por debajo de lo que ocupa el texto mas largo de la columna (la negrita
  // ocupa mas), con margen; la celda de una combinacion no cuenta (se reparte). Lo que
  // el modelo puso de mas se respeta.
  for (const h of hojas) {
    const merged = new Set();
    for (const u of h.unir) { const r = splitRange(u); if (r.c2 > r.c1) for (let y = r.r1; y <= r.r2; y++) merged.add(colLetters(r.c1) + y); }
    const need = {};
    for (const c of h.celdas) {
      if (merged.has(c.ref) || c.texto === undefined || c.texto === null) continue;
      const col = colLetters(splitRef(c.ref).col);
      const w = Math.ceil(String(c.texto).length * (c.negrita ? 1.15 : 1) + 2);
      need[col] = Math.max(need[col] || 0, w);
    }
    for (const [col, w] of Object.entries(need)) if (w > (h.anchos[col] || 8.43)) h.anchos[col] = Math.min(80, w);
  }
  return { hojas };
}

// ---------- estilos ----------

// Cada combinación distinta de formato es un xf; las fuentes, rellenos y bordes se
// comparten. Todo se numera al vuelo.
function makeStyles() {
  const fonts = ['<font><sz val="11"/><name val="Calibri"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const index = new Map();
  const idx = (list, xml) => { let i = list.indexOf(xml); if (i < 0) { list.push(xml); i = list.length - 1; } return i; };
  const of = (c) => {
    if (!c.negrita && !hex(c.letra) && !hex(c.fondo) && !c.centro && !c.derecha && !c.borde) return 0;
    const key = JSON.stringify([!!c.negrita, hex(c.letra), hex(c.fondo), !!c.centro, !!c.derecha, !!c.borde]);
    if (index.has(key)) return index.get(key);
    const fontId = idx(fonts, `<font>${c.negrita ? '<b/>' : ''}<sz val="11"/>${hex(c.letra) ? `<color rgb="${hex(c.letra)}"/>` : ''}<name val="Calibri"/></font>`);
    const fillId = hex(c.fondo) ? idx(fills, `<fill><patternFill patternType="solid"><fgColor rgb="${hex(c.fondo)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const borderId = c.borde ? idx(borders, '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>') : 0;
    const align = c.centro ? '<alignment horizontal="center" vertical="center"/>' : c.derecha ? '<alignment horizontal="right"/>' : '';
    const xml = `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${fontId ? ' applyFont="1"' : ''}${fillId ? ' applyFill="1"' : ''}${borderId ? ' applyBorder="1"' : ''}${align ? ' applyAlignment="1"' : ''}>${align}</xf>`;
    const id = idx(xfs, xml);
    index.set(key, id);
    return id;
  };
  const xml = () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${NS}"><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="1"><dxf><font><color rgb="FF9C0006"/></font><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill></dxf></dxfs><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
  return { of, xml };
}

// ---------- hoja ----------

function sheetXml(h, styles, tableIds) {
  // Celdas por fila; las cabeceras de las tablas se escriben si el modelo no las puso.
  // (Las cabeceras de las tablas ya estan en las celdas: normalizeSpec las sincroniza.)
  const cells = new Map();
  for (const c of h.celdas) cells.set(c.ref, { ...(cells.get(c.ref) || {}), ...c });
  const rows = new Map();
  let maxCol = 1, maxRow = 1;
  for (const c of cells.values()) {
    const p = splitRef(c.ref);
    maxCol = Math.max(maxCol, p.col); maxRow = Math.max(maxRow, p.row);
    if (!rows.has(p.row)) rows.set(p.row, []);
    rows.get(p.row).push({ ...c, col: p.col });
  }
  const cellXml = (c) => {
    const s = styles.of(c);
    const attrS = s ? ` s="${s}"` : '';
    if (c.formula !== undefined && c.formula !== null && String(c.formula).trim()) return `<c r="${c.ref}"${attrS}><f>${esc(String(c.formula).replace(/^=/, ''))}</f></c>`;
    if (c.numero !== undefined && c.numero !== null && Number.isFinite(+c.numero)) return `<c r="${c.ref}"${attrS}><v>${+c.numero}</v></c>`;
    if (c.texto !== undefined && c.texto !== null && String(c.texto) !== '') return `<c r="${c.ref}"${attrS} t="inlineStr"><is><t xml:space="preserve">${esc(c.texto)}</t></is></c>`;
    return `<c r="${c.ref}"${attrS}/>`;
  };
  const sheetData = [...rows.keys()].sort((a, b) => a - b).map((n) => `<row r="${n}">${rows.get(n).sort((a, b) => a.col - b.col).map(cellXml).join('')}</row>`).join('');
  const cols = Object.entries(h.anchos).sort((a, b) => colIndex(a[0]) - colIndex(b[0])).map(([k, w]) => `<col min="${colIndex(k)}" max="${colIndex(k)}" width="${w}" customWidth="1"/>`).join('');
  const merges = h.unir.length ? `<mergeCells count="${h.unir.length}">${h.unir.map((r) => `<mergeCell ref="${r}"/>`).join('')}</mergeCells>` : '';
  const cond = h.condicional.map((c, i) => `<conditionalFormatting sqref="${c.rango}"><cfRule type="cellIs" dxfId="0" priority="${i + 1}" operator="lessThan"><formula>${c.menorQue}</formula></cfRule></conditionalFormatting>`).join('');
  const tables = tableIds.length ? `<tableParts count="${tableIds.length}">${tableIds.map((id) => `<tablePart r:id="rId${id}"/>`).join('')}</tableParts>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="${NS}" xmlns:r="${NSR}"><dimension ref="A1:${colLetters(maxCol)}${maxRow}"/><sheetViews><sheetView workbookViewId="0"${h === undefined ? '' : ''}/></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${sheetData}</sheetData>${merges}${cond}${tables}</worksheet>`;
}

function tableXml(t, id) {
  const r = splitRange(t.rango);
  const n = r.c2 - r.c1 + 1;
  const cols = Array.from({ length: n }, (_, k) => `<tableColumn id="${k + 1}" name="${esc(t.columnas[k] || `Column${k + 1}`)}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<table xmlns="${NS}" id="${id}" name="Table${id}" displayName="Table${id}" ref="${t.rango}" totalsRowShown="0"><autoFilter ref="${t.rango}"/><tableColumns count="${n}">${cols}</tableColumns><tableStyleInfo name="${t.estilo}" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/></table>`;
}

// ---------- el archivo ----------

// Devuelve los bytes del .xlsx.
export async function buildXlsx(rawSpec) {
  const spec = normalizeSpec(rawSpec);
  if (!spec.hojas.length) throw new Error('La descripción no trae hojas.');
  const styles = makeStyles();
  const files = {};
  const overrides = [];
  let tableId = 0;
  spec.hojas.forEach((h, i) => {
    const n = i + 1;
    const ids = [];
    const rels = [];
    for (const t of h.tablas) {
      tableId++;
      ids.push(ids.length + 1);
      files[`xl/tables/table${tableId}.xml`] = tableXml(t, tableId);
      rels.push(`<Relationship Id="rId${ids.length}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${tableId}.xml"/>`);
      overrides.push(`<Override PartName="/xl/tables/table${tableId}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`);
    }
    files[`xl/worksheets/sheet${n}.xml`] = sheetXml(h, styles, ids);
    if (rels.length) files[`xl/worksheets/_rels/sheet${n}.xml.rels`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`;
    overrides.push(`<Override PartName="/xl/worksheets/sheet${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
  });
  files['xl/styles.xml'] = styles.xml();
  files['xl/workbook.xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="${NS}" xmlns:r="${NSR}"><sheets>${spec.hojas.map((h, i) => `<sheet name="${esc(h.nombre)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${spec.hojas.map((h, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${spec.hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  files['_rels/.rels'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  files['[Content_Types].xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${overrides.join('')}</Types>`;
  // El orden importa para algunos lectores: [Content_Types] primero.
  const ordered = { '[Content_Types].xml': files['[Content_Types].xml'], '_rels/.rels': files['_rels/.rels'], ...files };
  return zipCreate(ordered);
}

// ---------- vista previa ----------

// La hoja como cuadrícula HTML, con lo que se vería en Excel: valores, fórmulas (con
// su "="), negrita, colores, combinaciones. Para revisar antes de descargar.
export function sheetHtml(rawSheet) {
  const h = normalizeSpec({ hojas: [rawSheet] }).hojas[0];
  const cells = new Map();
  for (const c of h.celdas) cells.set(c.ref, c);
  for (const t of h.tablas) {
    const r = splitRange(t.rango);
    for (let k = 0; k < r.c2 - r.c1 + 1; k++) { const ref = colLetters(r.c1 + k) + r.r1; if (!cells.has(ref) || cells.get(ref).texto === undefined) cells.set(ref, { ...(cells.get(ref) || {}), ref, texto: t.columnas[k] || `Column${k + 1}`, negrita: true }); }
  }
  let maxCol = 1, maxRow = 1;
  for (const c of cells.values()) { const p = splitRef(c.ref); maxCol = Math.max(maxCol, p.col); maxRow = Math.max(maxRow, p.row); }
  for (const t of h.tablas) { const r = splitRange(t.rango); maxCol = Math.max(maxCol, r.c2); maxRow = Math.max(maxRow, Math.min(r.r2, r.r1 + 3)); }
  const merged = new Map(); const skip = new Set();
  for (const m of h.unir) { const r = splitRange(m); merged.set(colLetters(r.c1) + r.r1, { cs: r.c2 - r.c1 + 1, rs: r.r2 - r.r1 + 1 }); for (let x = r.c1; x <= r.c2; x++) for (let y = r.r1; y <= r.r2; y++) if (x !== r.c1 || y !== r.r1) skip.add(colLetters(x) + y); }
  const inTable = (col, row) => h.tablas.some((t) => { const r = splitRange(t.rango); return col >= r.c1 && col <= r.c2 && row >= r.r1 && row <= r.r2; });
  const head = `<tr><th></th>${Array.from({ length: maxCol }, (_, k) => `<th>${colLetters(k + 1)}</th>`).join('')}</tr>`;
  const body = [];
  for (let y = 1; y <= maxRow; y++) {
    const tds = [`<th>${y}</th>`];
    for (let x = 1; x <= maxCol; x++) {
      const ref = colLetters(x) + y;
      if (skip.has(ref)) continue;
      const c = cells.get(ref) || {};
      const m = merged.get(ref);
      const val = c.formula ? '=' + String(c.formula).replace(/^=/, '') : c.texto !== undefined ? c.texto : c.numero !== undefined ? c.numero : '';
      const style = [c.fondo && hex(c.fondo) ? `background:#${hex(c.fondo).slice(2)}` : '', c.letra && hex(c.letra) ? `color:#${hex(c.letra).slice(2)}` : '', c.negrita ? 'font-weight:600' : '', c.centro ? 'text-align:center' : c.derecha ? 'text-align:right' : '', c.borde ? 'border:1px solid #333' : ''].filter(Boolean).join(';');
      tds.push(`<td${m ? ` colspan="${m.cs}" rowspan="${m.rs}"` : ''}${style ? ` style="${style}"` : ''}${inTable(x, y) ? ' class="tbl"' : ''}${c.formula ? ' title="fórmula"' : ''}>${esc(val)}</td>`);
    }
    body.push(`<tr>${tds.join('')}</tr>`);
  }
  return `<table class="sheet"><thead>${head}</thead><tbody>${body.join('')}</tbody></table>`;
}

// La hoja en texto, para que el grader la lea: una línea por celda con su formato.
export function sheetText(rawSheet) {
  const h = normalizeSpec({ hojas: [rawSheet] }).hojas[0];
  const lines = h.celdas.map((c) => {
    const val = c.formula ? '=' + String(c.formula).replace(/^=/, '') : c.texto !== undefined ? `"${c.texto}"` : c.numero !== undefined ? c.numero : '(empty)';
    const fmt = [c.negrita ? 'bold' : '', c.fondo ? `fill #${String(c.fondo).replace('#', '')}` : '', c.letra ? `font #${String(c.letra).replace('#', '')}` : '', c.centro ? 'centered' : c.derecha ? 'right-aligned' : '', c.borde ? 'all borders' : ''].filter(Boolean).join(', ');
    return `${c.ref}: ${val}${fmt ? ` [${fmt}]` : ''}`;
  });
  if (Object.keys(h.anchos).length) lines.push(`Column widths: ${Object.entries(h.anchos).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  if (h.unir.length) lines.push(`Merged: ${h.unir.join(', ')}`);
  for (const t of h.tablas) lines.push(`Table ${t.rango} (${t.estilo}) headers: ${t.columnas.join(' | ')}`);
  for (const c of h.condicional) lines.push(`Conditional formatting ${c.rango}: red if < ${c.menorQue}`);
  return lines.join('\n');
}

// ---------- comprobación contra los pasos ----------

// Las celdas que los pasos nombran ("In cell E3, type…", "Select cells A4 to E4", "cells
// G5, G6, H5, H6"). Los rangos cortos se expanden; los largos (una tabla) solo por sus
// extremos. Sirve para ver qué se dejó el modelo.
export function cellsInSteps(steps) {
  const text = String(steps || '').replace(/\*\*/g, '');
  const out = new Set();
  const add = (ref) => { const p = splitRef(ref); if (p && p.col <= 26 && p.row <= 500) out.add(colLetters(p.col) + p.row); };
  for (const m of text.matchAll(/(?<!from\s)\bcells?\s+([A-Z]{1,2}\d{1,3})(?:\s*(?:to|-|–|:)\s*([A-Z]{1,2}\d{1,3}))?((?:\s*,\s*(?:and\s+)?[A-Z]{1,2}\d{1,3})*)(?:\s*,?\s*and\s+([A-Z]{1,2}\d{1,3}))?/gi)) {
    const [, a, b, list, last] = m;
    if (b) {
      const r = splitRange(`${a}:${b}`);
      const n = (r.c2 - r.c1 + 1) * (r.r2 - r.r1 + 1);
      if (n <= 12) { for (let x = r.c1; x <= r.c2; x++) for (let y = r.r1; y <= r.r2; y++) add(colLetters(x) + y); } else { add(a); add(b); }
    } else add(a);
    for (const x of (list || '').matchAll(/[A-Z]{1,2}\d{1,3}/gi)) add(x[0]);
    if (last) add(last);
  }
  return [...out];
}

// Las fórmulas que los pasos dictan por celda ("In cell B8, add a SUM function by typing:
// =SUM(B11:B30)", "In cell E4, type =B8-F8").
export function formulasInSteps(steps) {
  const text = String(steps || '').replace(/\*\*/g, '');
  const out = {};
  for (const m of text.matchAll(/\bcell\s+([A-Z]{1,2}\d{1,3})\b[^\n=]{0,80}?(?:typing|type|enter)\s*:?\s*=\s*([A-Z]+\([^)\n]*\)|[A-Z]{1,2}\d{1,3}\s*[-+*/]\s*[A-Z]{1,2}\d{1,3})/gi)) out[m[1].toUpperCase()] = m[2].replace(/\s+/g, '').toUpperCase();
  return out;
}

// Qué celdas nombradas en los pasos no aparecen en ninguna hoja (ni dentro de una tabla
// o combinación), y qué celdas con fórmula dictada llegaron sin ella ("B8 (fórmula)").
// Las hojas se miran juntas: los pasos no dicen en cuál va cada una.
export function missingCells(spec, steps) {
  const { hojas } = normalizeSpec(spec);
  const inside = (ref, range) => { const p = splitRef(ref), r = splitRange(range); return p.col >= r.c1 && p.col <= r.c2 && p.row >= r.r1 && p.row <= r.r2; };
  const cellsOf = (ref) => hojas.flatMap((h) => h.celdas.filter((c) => c.ref === ref));
  const named = cellsInSteps(steps);
  const missing = named.filter((ref) => !cellsOf(ref).length && !hojas.some((h) => h.tablas.some((t) => inside(ref, t.rango)) || h.unir.some((u) => inside(ref, u))));
  const noFormula = Object.keys(formulasInSteps(steps)).filter((ref) => cellsOf(ref).length && !cellsOf(ref).some((c) => String(c.formula || '').trim())).map((ref) => `${ref} (fórmula)`);
  return [...missing, ...noFormula];
}

// ---------- los pasos, por pestaña ----------

// Los pasos van en orden: lo de cada hoja empieza en "Rename the tab: <nombre>". Se
// devuelve la introducción (antes de la primera pestaña) y el tramo de cada hoja. Si una
// pestaña no se encuentra, su tramo son los pasos enteros.
export function splitSteps(steps, names = []) {
  // La rubrica del final nombra celdas de todas las hojas: fuera.
  const text = String(steps || '').split(/\n#{1,6}\s*Rubric\b/i)[0];
  const marks = names.map((n) => { const re = new RegExp('rename the tab:?\\s*\\**\\s*' + String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); const m = re.exec(text); return { name: n, at: m ? m.index : -1 }; });
  const found = marks.filter((m) => m.at >= 0).sort((a, b) => a.at - b.at);
  const intro = found.length ? text.slice(0, found[0].at) : '';
  const segments = {};
  for (const [i, m] of found.entries()) {
    // El tramo arranca en el principio del paso que contiene la marca (la linea numerada anterior).
    const start = Math.max(0, text.lastIndexOf('\n', m.at));
    const numbered = text.slice(0, m.at).search(/\n\d{1,2}\.\s[^\n]*$/);
    segments[m.name] = text.slice(numbered >= 0 ? numbered : start, found[i + 1] ? found[i + 1].at : undefined);
  }
  for (const n of names) if (!segments[n]) segments[n] = text;
  return { intro, segments };
}

// Lo que los pasos dictan literalmente por celda: "In cell **E3**, type **Budgeted**",
// "typing: **=SUM(B11:B30)**", "replace it with: **Source of Income**". Solo lo que va en
// negrita (lo literal); "type your name and…" no lo es.
export function dictatedInSteps(steps) {
  const out = {};
  const text = String(steps || '');
  for (const m of text.matchAll(/\bcell\s+\**([A-Z]{1,2})\**(\d{1,3})\**[^\n]{0,60}?(?:typing|type|replace it with)\s*:?\s*\*\*\s*([^*\n]+?)\s*\*\*/gi)) {
    const ref = (m[1] + m[2]).toUpperCase();
    const val = m[3].replace(/\.$/, '').trim();
    if (!val) continue;
    if (val.startsWith('=')) out[ref] = { formula: val.slice(1).replace(/\s+/g, '') };
    else out[ref] = { texto: val };
  }
  return out;
}

// Escribe lo dictado en la hoja, encima de lo que dijera el modelo (crea la celda si falta,
// conserva su formato). Lo dictado no se le confia al modelo.
export function applyDictated(sheet, dict) {
  const celdas = (sheet.celdas || []).map(cleanCell);
  for (const [ref, v] of Object.entries(dict)) {
    let c = celdas.find((x) => x.ref === ref);
    if (!c) { c = { ref }; celdas.push(c); }
    delete c.texto; delete c.formula; delete c.numero;
    Object.assign(c, v);
  }
  return { ...sheet, celdas };
}

// Faltas por hoja: celdas y fórmulas que su tramo de pasos nombra y la hoja no tiene.
export function missingBySheet(spec, steps, names) {
  const { intro, segments } = splitSteps(steps, names);
  const out = {};
  for (const h of normalizeSpec(spec).hojas) {
    const seg = segments[h.nombre] || steps;
    const one = { hojas: [h] };
    out[h.nombre] = missingCells(one, seg);
  }
  return out;
}
