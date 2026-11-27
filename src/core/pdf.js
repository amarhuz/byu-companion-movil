// Texto de un PDF (el ejemplo de un ensayo, una agenda) con pdf.js de Mozilla (Apache 2.0),
// vendido en src/vendor/pdfjs sin build: la libreria se carga a demanda desde la propia
// extension, y su worker tambien. Solo sirve en paginas de la extension (vista, Que toca,
// Opciones); en el service worker no hay DOM ni Worker con modulos.

let lib = null;
async function pdfjs() {
  if (lib) return lib;
  lib = await import(chrome.runtime.getURL('src/vendor/pdfjs/pdf.min.mjs'));
  lib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('src/vendor/pdfjs/pdf.worker.min.mjs');
  return lib;
}

// Las lineas de un parrafo, unidas: una palabra partida con guion al final de linea se recompone.
const join = (lines) => lines.reduce((acc, l) => (acc.endsWith('-') && /^[a-z]/.test(l) ? acc.slice(0, -1) + l : acc ? acc + ' ' + l : l), '');

// Texto por paginas, con parrafos: los trozos de una misma linea se juntan; un salto
// vertical mayor que el habitual, una sangria o una linea corta (encabezado, titulo) abren
// parrafo. `maxPages` acota el coste (un ejemplo son 1-3 paginas; una agenda, 2).
export async function pdfToText(buf, maxPages = 30) {
  const { getDocument } = await pdfjs();
  // pdf.js se lleva el buffer al worker (lo deja "detached"): se le da una copia, por si
  // los bytes siguen haciendo falta (la plantilla, la descarga).
  const doc = await getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  const pages = [];
  const n = Math.min(doc.numPages, maxPages);
  for (let i = 1; i <= n; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    // 1) Lineas: trozos con la misma altura, en orden.
    const lines = [];
    let cur = null;
    for (const it of tc.items) {
      if (typeof it.str !== 'string') continue;
      const y = Math.round(it.transform?.[5] ?? 0);
      const x = it.transform?.[4] ?? 0;
      if (!cur || Math.abs(y - cur.y) > 2) { cur = { y, x, parts: [] }; lines.push(cur); }
      cur.parts.push(it.str);
      if (it.hasEOL) cur = null;
    }
    const rows = lines.map((l) => ({ ...l, text: l.parts.join('').replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
    if (!rows.length) { pages.push(''); continue; }
    // 2) Parrafos: el salto habitual entre lineas es la moda de los saltos; uno mayor
    // (x1,6), una sangria respecto al margen o una linea corta abren parrafo.
    const gaps = rows.slice(1).map((r, k) => Math.abs(rows[k].y - r.y)).filter((g) => g > 0);
    const mode = gaps.length ? [...gaps].sort((a, b) => gaps.filter((g) => g === b).length - gaps.filter((g) => g === a).length)[0] : 0;
    const left = Math.min(...rows.map((r) => r.x));
    const widest = Math.max(...rows.map((r) => r.text.length));
    const paras = [];
    let para = [];
    rows.forEach((r, k) => {
      const gap = k ? Math.abs(rows[k - 1].y - r.y) : 0;
      const indented = r.x - left > 12;
      const short = r.text.length < widest * 0.55;
      const prevShort = k && rows[k - 1].text.length < widest * 0.55;
      // Abre parrafo: salto mayor, sangria, o dos lineas cortas seguidas (encabezado, titulo).
      // La ultima linea de un parrafo es corta y NO abre nada: lo que sigue ya viene con
      // sangria o con salto.
      if (para.length && (gap > mode * 1.6 || indented || (short && prevShort))) { paras.push(join(para)); para = []; }
      para.push(r.text);
    });
    if (para.length) paras.push(join(para));
    pages.push(paras.join('\n\n'));
  }
  try { await doc.destroy(); } catch { /* ya cerrado */ }
  return pages.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}
