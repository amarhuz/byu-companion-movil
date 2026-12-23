import { ask } from '../core/messaging.js';
// Memoria: todo lo extraído, una tarjeta por curso (plegable; los cursos en marcha
// abiertos, los pasados cerrados), separadores por semana del curso, y búsqueda.

import { mantenerIndice, listExtracts, removeExtract, saveExtract } from '../core/library.js';
import { humanError } from '../core/errores.js';
import { crawlSection } from '../core/crawl.js';
import { icon } from '../ui/icons.js';

const $ = (s) => document.querySelector(s);
const DAY = 864e5;
const KIND_LABEL = { 'Página': 'Lectura' }; // nombres viejos → nombre actual

let items = [];
let query = '';
let matriculados = new Set();

init().catch((err) => note(err?.message || String(err)));

async function init() {
  const { matriculaCache } = await chrome.storage.local.get('matriculaCache');
  matriculados = new Set((matriculaCache?.cursos || []).map(c => String(c.id)));
  items = await mantenerIndice();
  $('#q').addEventListener('input', () => { query = fold($('#q').value.trim()); render(); });
  // Buscar por significado: la nube vectoriza la pregunta y Supabase devuelve lo mas parecido.
  $('#q-sem').addEventListener('click', semanticSearch);
  // Solo el botón explícito comparte la consulta con la nube.
  render();
  seed().catch((err) => console.warn('[BYU Companion] Resource Center:', humanError(err)));
}

// ---------- El Resource Center entra solo, una vez ----------
//
// Las secciones transversales (Writing, Skills) se traen enteras la primera vez que se abre
// la Memoria: lecciones agrupadas como en el sitio, y las de "PC 101 W03 …" a su curso.
// No hay boton: son casos fijos, decididos aqui.

const SEED = [
  'https://resourcecenter.byupathway.edu/writing',
  'https://resourcecenter.byupathway.edu/skills'
];

const SEED_VERSION = 3; // sube cuando cambie como se colocan o se leen las lecciones

async function seed() {
  const { rcSeeded = {} } = await chrome.storage.local.get('rcSeeded');
  const pending = SEED.filter((u) => rcSeeded[u] !== SEED_VERSION);
  if (!pending.length) return;
  for (const url of pending) {
    const existing = new Map(items.map((e) => [e.url, e]));
    const res = await crawlSection(url, { existing, refresh: true, onProgress: (d, t, title) => note(`Trayendo el Resource Center · ${url.split('/').pop()}: ${d} de ${t} — ${title}`) });
    for (const rec of res.records) await saveExtract(rec);
    rcSeeded[url] = SEED_VERSION;
    await chrome.storage.local.set({ rcSeeded });
    items = await listExtracts();
    render();
  }
  note('');
}

function render() {
  $('#count').textContent = items.length ? `${items.length} guardadas` : '';
  // Por título (y curso y tipo), sin acentos ni mayúsculas, con todas las palabras en cualquier orden.
  const words = query.split(/\s+/).filter(Boolean);
  const list = query ? items.filter((e) => { const t = fold(e.title + ' ' + e.course + ' ' + (e.kind || '') + (e.week ? ` semana ${e.week} W${String(e.week).padStart(2,'0')}` : '')); return words.every((w) => t.includes(w)); }) : items;
  if (!list.length) { $('#out').innerHTML = `<p class="empty">${items.length ? 'Nada coincide con la búsqueda.' : 'Todavía no hay nada guardado. Se guarda solo lo que abres desde Tareas; cualquier otra página, con el menú del botón derecho → Guardar esta página.'}</p>`; return; }
  const byCourse = new Map();
  for (const it of list) { const c = it.course || 'Otras páginas'; if (!byCourse.has(c)) byCourse.set(c, []); byCourse.get(c).push(it); }
  const now = Date.now();
  const fmt = (ms) => new Date(ms).toLocaleDateString('es', { day: 'numeric', month: 'short' });
  const sortKey = (e) => (e.dueAt ? Date.parse(e.dueAt) : Infinity);
  // Curso "en marcha": alguna entrega a menos de 45 dias de hoy. Lo demas (cursos futuros
  // traidos del Resource Center, cursos pasados) queda plegado.
  const active = l => l.some(e => {
    const curso = /\/courses\/(\d+)\//.exec(e.url || '')?.[1];
    if (curso && matriculados.size) return matriculados.has(curso);
    return e.dueAt && Math.abs(Date.parse(e.dueAt) - now) < 45 * DAY;
  });
  const row = (e, weekDue) => {
    const due = e.dueAt ? Date.parse(e.dueAt) : weekDue;
    const kind = KIND_LABEL[e.kind] || e.kind || '';
    return `<li><a href="../extract/view.html?id=${encodeURIComponent(e.id)}" target="_blank" rel="noreferrer">${esc(e.title)}</a><span class="tag ${esc(kind)}">${esc(kind)}</span><span class="day" title="${esc(e.due || '')}">${due ? fmt(due) : ''}</span><button class="del" data-del="${esc(e.id)}" title="Quitar de la memoria">${icon('close')}</button></li>`;
  };
  // Lo que Daniel abrio o cerro a mano se respeta al volver a pintar (por ejemplo al borrar).
  const openNow = new Map([...document.querySelectorAll('details.course')].map((d) => [d.dataset.course, d.open]));
  const cards = [...byCourse].map(([course, l]) => ({ course, l, active: active(l), year: [...new Set(l.map((e) => new Date(e.dueAt || e.at).getFullYear()))].sort().join(' – ') }));
  cards.sort((a, b) => (b.active - a.active) || b.year.localeCompare(a.year) || a.course.localeCompare(b.course));
  $('#out').innerHTML = cards.map(({ course, l, active: on, year }) => {
    const imported = l.some((e) => e.group);
    let body;
    if (imported) {
      // Secciones importadas: sus grupos, en el orden del sitio.
      const groups = new Map();
      for (const e of l) { const g = e.group || 'General'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
      const first = (gs) => Math.min(...gs.map((e) => e.order ?? 1e9));
      body = [...groups].sort((a, b) => first(a[1]) - first(b[1])).map(([g, gs]) => {
        gs.sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || a.title.localeCompare(b.title));
        return `<h4>${esc(g)}</h4><ul>${gs.map((e) => row(e, null)).join('')}</ul>`;
      }).join('');
    } else {
      const weeks = new Map();
      for (const e of l) { const w = e.week ?? 0; if (!weeks.has(w)) weeks.set(w, []); weeks.get(w).push(e); }
      body = [...weeks].sort((a, b) => a[0] - b[0]).map(([w, ws]) => {
        ws.sort((a, b) => sortKey(a) - sortKey(b) || a.title.localeCompare(b.title));
        const dues = ws.map((e) => Date.parse(e.dueAt)).filter((n) => !isNaN(n));
        const weekDue = dues.length ? Math.max(...dues) : null;
        return `<h4>${w ? 'Semana ' + w : 'Sin semana'}${weekRange(weekDue)}</h4><ul>${ws.map((e) => row(e, weekDue)).join('')}</ul>`;
      }).join('');
    }
    const open = !!query || (openNow.has(course) ? openNow.get(course) : ((on && !imported) || !!query));
    return `<details class="course" data-course="${esc(course)}" ${open ? 'open' : ''}><summary>${esc(course)}<span class="n">· ${l.length}</span>${imported ? '<span class="rc">para todos los cursos</span>' : on ? '' : `<span class="old">${l.some((e) => e.dueAt) ? 'pasado' : 'próximo'}</span>`}<span class="year">${imported ? '' : year}</span></summary><div class="body">${body}</div></details>`;
  }).join('');
  for (const b of $('#out').querySelectorAll('[data-del]')) {
    b.addEventListener('click', async (e) => { e.preventDefault(); await removeExtract(b.dataset.del); items = await listExtracts(); render(); });
  }
}

// "· 6 – 12 sep": la semana del curso que termina con esa entrega (domingo a sábado).
function weekRange(dueMs) {
  if (!dueMs) return '';
  const d = new Date(dueMs); d.setHours(0, 0, 0, 0);
  const sun = new Date(d); sun.setDate(d.getDate() - d.getDay());
  const sat = new Date(sun); sat.setDate(sun.getDate() + 6);
  const f = (x, m) => x.toLocaleDateString('es', m ? { day: 'numeric', month: 'short' } : { day: 'numeric' });
  return ` <small>· ${f(sun, sun.getMonth() !== sat.getMonth())} – ${f(sat, true)}</small>`;
}

const fold = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function note(t) { const el = $('#msg'); el.textContent = t || ''; el.hidden = !t; }

async function semanticSearch() {
  const q = $('#q').value.trim();
  if (!q) return;
  const out = $('#out');
  out.innerHTML = '<p class="empty">Buscando por significado…</p>';
  try {
    const hits = await ask('cloud-search', { query: q, k: 10 });
    if ($('#q').value.trim() !== q) return;
    if (!hits.length) { out.innerHTML = '<p class="empty">Nada parecido en la memoria.</p>'; return; }
    out.innerHTML = `<h2>Por significado: “${esc(q)}”</h2><ul class="sem">` + hits.map((h) => `<li><a href="../extract/view.html?id=${encodeURIComponent(h.key.replace(/^extract:/, ''))}" target="_blank" rel="noreferrer">${esc(h.title || h.key)}</a><span class="tag ${esc(h.kind)}">${esc(h.kind)}</span><span class="src">${esc(h.course)}</span></li>`).join('') + '</ul><p class="empty"><button class="ghost" id="q-back">Volver a la lista</button></p>';
    $('#q-back').addEventListener('click', () => { query = ''; $('#q').value = ''; render(); });
  } catch (err) {
    out.innerHTML = `<p class="empty">${esc(humanError(err))}</p>`;
  }
}
