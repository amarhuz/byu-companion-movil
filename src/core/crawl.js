// Traer a la memoria una seccion entera de un sitio publico (el Resource Center):
// la pagina-indice da los grupos y sus lecciones; cada leccion se baja y se limpia igual
// que con Extraer. Solo paginas del mismo sitio y del mismo tramo de direccion, con tope.

import { htmlToMarkdown, pickMain } from './html-to-md.js';
import { build } from './canvas.js';
import { sameUrl } from './library.js';

const MAX_PAGES = 150;
const PARALLEL = 4;

export async function fetchPage(url, title) {
  if (/\.(docx?|xlsx?|pptx?|pdf|zip|csv)(\?|#|$)/i.test(url)) throw new Error('es un archivo, no una página');
  const r = await fetch(url, { credentials: 'omit' });
  if (!r.ok) throw new Error(`respondió ${r.status}`);
  if (!/html/i.test(r.headers.get('content-type') || 'text/html')) throw new Error('no es una página');
  const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
  const text = htmlToMarkdown(pickMain(doc), url);
  const h1 = doc.querySelector('h1');
  return { kind: 'leccion', title: (h1?.textContent || title || doc.title || url).replace(/\s+/g, ' ').trim(), url, text: text.slice(0, 24000), doc };
}

// Los grupos de una pagina-indice: acordeones con titulo y enlaces (el Resource Center),
// o encabezados seguidos de enlaces (cualquier otro sitio).
export function sectionGroups(doc, baseUrl) {
  const base = new URL(baseUrl);
  const prefix = base.pathname.replace(/\/+$/, '') + '/';
  // El Resource Center se sirve en .edu y enlaza a .org: mismo sitio.
  const site = (h) => h.replace(/\.(org|edu)$/, '');
  // Dentro de un acordeon del indice vale cualquier pagina del sitio (Skills enlaza
  // lecciones fuera de /skills/); en el recorrido generico, solo el mismo tramo.
  const inside = (href, strict) => { try { const u = new URL(href, base); const ok = site(u.host) === site(base.host) && u.pathname !== base.pathname && u.pathname !== '/' && (!strict || u.pathname.startsWith(prefix)); return ok ? u.href.split('#')[0] : null; } catch { return null; } };
  const groups = [];
  const seen = new Set();
  const push = (name, a, strict) => {
    const url = inside(a.getAttribute('href'), strict);
    const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
    if (!url || seen.has(url) || !title) return;
    seen.add(url);
    let g = groups.find((x) => x.name === name);
    if (!g) { g = { name, links: [] }; groups.push(g); }
    g.links.push({ title, url });
  };
  const main = doc.querySelector('main') || doc.body;
  for (const box of main.querySelectorAll('.PromoDropdown, .accordion, details')) {
    const name = (box.querySelector('.PromoDropdown-title, summary, h2, h3, h4')?.textContent || '').replace(/\s+/g, ' ').trim() || 'General';
    for (const a of box.querySelectorAll('a[href]')) push(name, a, false);
  }
  if (!groups.length) {
    let name = 'General';
    for (const el of main.querySelectorAll('h2, h3, h4, a[href]')) {
      if (el.tagName !== 'A') { name = (el.textContent || '').replace(/\s+/g, ' ').trim() || name; continue; }
      push(name, el, true);
    }
  }
  return groups;
}

// Importa la seccion: devuelve registros listos para saveExtract. onProgress(hecho, total, titulo).
export async function crawlSection(url, { onProgress, existing = new Map(), refresh = false } = {}) {
  const hub = await fetchPage(url);
  const groups = sectionGroups(hub.doc, url);
  const course = `Resource Center · ${hub.title}`;
  const jobs = [];
  groups.forEach((g, gi) => g.links.forEach((l, li) => jobs.push({ group: g.name, order: gi * 1000 + li, ...l })));
  // Lo que ya esta en su sitio se salta; lo que estaba guardado suelto (curso = dominio) se
  // vuelve a traer para que caiga en su bloque y su grupo.
  const byKey = new Map([...existing.values()].map((e) => [sameUrl(e.url), e]));
  const placed = (j) => { const e = byKey.get(sameUrl(j.url)); return e && (e.course === course || /^[A-Z]{2,4}\d{3}/.test(e.course || '')) && e.group !== undefined; };
  const todo = jobs.filter((j) => refresh || !placed(j)).slice(0, MAX_PAGES);
  const out = [];
  let done = 0;
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const j = todo[i++];
      try {
        const page = await fetchPage(j.url, j.title);
        out.push(build({
          url: j.url, title: page.title, kind: 'Lectura',
          meta: [['Curso', course], ['Sección', j.group], ['Sitio', new URL(j.url).hostname]],
          sections: [{ title: 'Contenido', body: page.text }],
          group: j.group, order: j.order
        }));
      } catch (err) {
        console.warn('[BYU Companion] no se pudo importar', j.url, err?.message);
      }
      done++;
      onProgress?.(done, todo.length, j.title);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  out.sort((a, b) => a.order - b.order);
  return { course, groups: groups.map((g) => g.name), records: out, skipped: jobs.length - todo.length };
}
