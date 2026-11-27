// Archivos que Daniel adjunta a una tarea (su registro de gastos, un PDF del banco, sus
// notas): entran en Material como datos suyos, y los prompts los usan LITERALMENTE (los
// numeros, nombres y fechas tal cual), no como contexto de fondo. Se leen aqui, por tipo,
// y se guardan como texto con la tarea.

import { docxToMarkdown, zipEntry } from './docx.js';
import { pdfToText } from './pdf.js';

export const ACCEPT = '.pdf,.docx,.xlsx,.csv,.txt,.md,.json';
const MAX_CHARS = 60000;

// { title, text } o lanza con un mensaje humano.
export async function readAttachment(file) {
  const name = file.name || 'archivo';
  const ext = (name.split('.').pop() || '').toLowerCase();
  const buf = await file.arrayBuffer();
  let text = '';
  if (ext === 'pdf') text = await pdfToText(buf, 40);
  else if (ext === 'docx') text = await docxToMarkdown(buf);
  else if (ext === 'xlsx') text = await xlsxToMarkdown(buf);
  else if (ext === 'csv') text = csvToMarkdown(new TextDecoder().decode(buf));
  else if (['txt', 'md', 'json'].includes(ext)) text = new TextDecoder().decode(buf);
  else throw new Error(`No sé leer .${ext}. Vale PDF, Word (.docx), Excel (.xlsx), CSV, texto, Markdown o JSON.`);
  text = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw new Error('El archivo no tiene texto que leer (¿es una imagen escaneada?).');
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS) + '\n\n[… recortado: el archivo sigue]';
  return { title: name, text, size: buf.byteLength };
}

// ---------- Excel: cada hoja como tabla ----------

const xmlText = (s) => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref)?.[0] || 'A';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export async function xlsxToMarkdown(buf) {
  const wb = await zipEntry(buf, 'xl/workbook.xml');
  if (!wb) throw new Error('El archivo no parece un libro de Excel.');
  const names = [...wb.matchAll(/<sheet\s(?:[^>]*\s)?name="([^"]*)"[^>]*\sr:id="([^"]*)"/g)].map((m) => ({ name: xmlText(m[1]), rid: m[2] }));
  const rels = await zipEntry(buf, 'xl/_rels/workbook.xml.rels');
  const target = (rid) => { const m = new RegExp(`<Relationship\\s(?:[^>]*\\s)?Id="${rid}"[^>]*\\sTarget="([^"]*)"`).exec(rels || '') || new RegExp(`<Relationship\\s(?:[^>]*\\s)?Target="([^"]*)"[^>]*\\sId="${rid}"`).exec(rels || ''); return m ? m[1].replace(/^\/?xl\//, '').replace(/^\//, '') : ''; };
  const sst = await zipEntry(buf, 'xl/sharedStrings.xml');
  const strings = sst ? [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => xmlText([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))) : [];
  const out = [];
  for (const [k, sh] of names.entries()) {
    const path = target(sh.rid) || `worksheets/sheet${k + 1}.xml`;
    const xml = await zipEntry(buf, 'xl/' + path.replace(/^xl\//, ''));
    if (!xml) continue;
    const rows = [];
    for (const r of xml.matchAll(/<row\s[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of r[1].matchAll(/<c\s([^>]*)>([\s\S]*?)<\/c>|<c\s([^>]*)\/>/g)) {
        const attrs = c[1] || c[3] || '';
        const inner = c[2] || '';
        const ref = /(?:^|\s)r="([A-Z]+)\d+"/.exec(attrs)?.[1] || '';
        const type = /(?:^|\s)t="([^"]*)"/.exec(attrs)?.[1] || '';
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
        const f = /<f>([\s\S]*?)<\/f>/.exec(inner)?.[1];
        let val = '';
        if (type === 's') val = strings[+v] ?? '';
        else if (type === 'inlineStr') val = xmlText([...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''));
        else if (type === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
        else val = xmlText(v);
        if (!val && f) val = '=' + xmlText(f);
        cells[colIndex(ref)] = val;
      }
      if (cells.some((x) => String(x || '').trim())) rows.push(cells);
      if (rows.length >= 300) break;
    }
    if (!rows.length) continue;
    const width = Math.max(...rows.map((r) => r.length));
    const line = (r) => '| ' + Array.from({ length: width }, (_, i) => String(r[i] ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |';
    out.push(`## ${sh.name}\n\n${line(rows[0])}\n|${' --- |'.repeat(width)}\n${rows.slice(1).map(line).join('\n')}`);
  }
  if (!out.length) throw new Error('El libro no tiene celdas con contenido.');
  return out.join('\n\n');
}

// ---------- CSV: tabla ----------

export function csvToMarkdown(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ',' || ch === ';') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const clean = rows.filter((r) => r.some((x) => x.trim())).slice(0, 500);
  if (!clean.length) return '';
  const width = Math.max(...clean.map((r) => r.length));
  const line = (r) => '| ' + Array.from({ length: width }, (_, i) => String(r[i] ?? '').trim().replace(/\|/g, '\\|')).join(' | ') + ' |';
  return `${line(clean[0])}\n|${' --- |'.repeat(width)}\n${clean.slice(1).map(line).join('\n')}`;
}
