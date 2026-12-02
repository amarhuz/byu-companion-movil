import { humanError } from '../core/errores.js';
import { LIST_MARK } from '../core/docx.js';
import { mathToText } from '../core/mathtext.js';
import { cellsOf, currentMarkdown } from './translate.js';

// Estado y utilidades comunes de la vista de la extraccion. Cada vista (tarea, lectura,
// anuncio…) vive en su propio modulo y comparte esto.

export const $ = (s, root = document) => root.querySelector(s);

// Estado de la pagina abierta. Un solo objeto para que todos los modulos vean lo mismo.
export const S = {
  data: null,        // lo que extrajo la pagina
  lang: 'en',
  parsed: null,      // por seccion: las lineas partidas en prefijo + texto
  esUnits: null,     // por seccion: la traduccion de cada linea, alineada con parsed
  esTitle: '',
  working: false,
  readBtn: null,
  onMaterialsChanged: null, // quien pinta Destacados avisa aqui cuando el material cambia
  showPreview: false,
  todoStatus: null,  // lo que Que toca sabe de esta tarea
  hintsSeen: {}      // ayudas ya vistas: una ayuda se muestra hasta que la accion se uso una vez
};

// Una ayuda gris bajo un titulo se ensena hasta que Daniel usa esa parte una vez; luego
// sobra. `hint` la pinta si no se ha visto; `markHint` la da por vista (y la quita).
export function hint(key, text) {
  return S.hintsSeen?.[key] ? '' : `<p class="hint" data-hint="${key}">${text}</p>`;
}
export async function markHint(key) {
  if (S.hintsSeen?.[key]) return;
  S.hintsSeen = { ...(S.hintsSeen || {}), [key]: Date.now() };
  for (const el of document.querySelectorAll(`[data-hint="${key}"]`)) el.remove();
  try { const { hintsSeen = {} } = await chrome.storage.local.get('hintsSeen'); await chrome.storage.local.set({ hintsSeen: { ...hintsSeen, [key]: Date.now() } }); } catch { /* sin almacen */ }
}
export const openDone = new Set(); // partes hechas que Daniel tiene desplegadas

export const TASK_KINDS = new Set(['Tarea', 'Discusión', 'Cuestionario', 'Gathering']);
export const OUTLINE_KINDS = new Set(['Tarea', 'Discusión']);

// ---------- Markdown → HTML (solo para verlo e imprimirlo) ----------

// Lo que se lee, sin la ficha de datos del principio (curso, tipo, entrega, puntos, enlace,
// extraído: lo útil ya lo dicen Destacados y la barra; 30-11). Dentro de "Enunciado original"
// tampoco el título, que está arriba. Copiar y descargar siguen llevándolo todo.
export function render() {
  let md = currentMarkdown().replace(/^(#[^\n]*\n)\s*(?:- \*\*[^*\n]+:\*\*[^\n]*\n)+\s*(?:---\s*\n)?/, '$1\n');
  if (!$('#docfold')?.hidden) md = md.replace(/^#[^\n]*\n+/, '');
  $('#out').innerHTML = mdToHtml(md);
}

// Un elemento de lista: sangria, marca ("-", "3.", "a.", "iii."…) y texto.
const LIST_LINE = new RegExp(`^(\\s*)(${LIST_MARK.source})\\s+(.*)$`);

export function mdToHtml(md) {
  const out = [];
  // Lo guardado antes puede traer formulas en LaTeX: a texto normal al pintar.
  const lines = mathToText(md).split('\n');
  let para = [];
  // Listas anidadas por sangria: una pila de niveles [{tag, indent, items}].
  let stack = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  // Una lista con marcas de Word ("a.", "iii.", "(a)") se pinta con sus marcas tal cual; una
  // de numeros, contando desde el primero.
  const renderItems = (lvl) => {
    const own = lvl.tag === 'ol' && lvl.items.some((it) => !/^\d+\.$/.test(it.mark));
    return `<${lvl.tag}${lvl.tag === 'ol' && !own && lvl.start > 1 ? ` start="${lvl.start}"` : ''}>` + lvl.items.map((it) => `<li${own ? ` style="list-style-type:'${it.mark} '"` : ''}>${inline(it.text)}${it.tr ? `<span class="tr">${inline(it.tr)}</span>` : ''}${it.sub ? it.sub : ''}</li>`).join('') + `</${lvl.tag}>`;
  };
  const closeTo = (indent) => {
    while (stack.length && (indent == null || stack[stack.length - 1].indent > indent)) {
      const lvl = stack.pop();
      const html = renderItems(lvl);
      if (stack.length) { const parent = stack[stack.length - 1]; parent.items[parent.items.length - 1].sub = (parent.items[parent.items.length - 1].sub || '') + html; }
      else out.push(html);
    }
  };
  const flush = () => { flushPara(); closeTo(null); };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) {
      flush();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      out.push(`<pre><code>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    if (/^\s*-{3,}\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flush(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*\|/.test(line) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
      flush();
      const head = cellsOf(line);
      const body = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i])) body.push(cellsOf(lines[i++]));
      i--;
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>`
        + `<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      // Si viene justo detrás de una viñeta, es su traducción: va dentro de la viñeta.
      const top = stack[stack.length - 1];
      if (top && top.items.length && !top.items[top.items.length - 1].tr) { top.items[top.items.length - 1].tr = q[1]; continue; }
      flush();
      out.push(`<blockquote>${inline(q[1])}</blockquote>`);
      continue;
    }
    const li = LIST_LINE.exec(line);
    if (li) {
      flushPara();
      const indent = li[1].length;
      const tag = /^[-*]$/.test(li[2]) ? 'ul' : 'ol';
      closeTo(indent);
      const top = stack[stack.length - 1];
      if (!top || top.indent < indent) stack.push({ tag, indent, start: parseInt(li[2], 10) || 1, items: [] });
      else if (top.tag !== tag) { closeTo(indent - 1); stack.push({ tag, indent, start: parseInt(li[2], 10) || 1, items: [] }); }
      stack[stack.length - 1].items.push({ text: li[3], tr: null, mark: li[2] });
      continue;
    }
    closeTo(null);
    para.push(line);
  }
  flush();
  return out.join('\n');
}

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const safeUrl = (u) => (/^(https?:|mailto:)/i.test(u) ? String(u).replace(/"/g, '%22') : '');
// Una imagen tambien puede venir de dentro de un Word (blob:, la saca la vista del archivo);
// la que aun no se ha sacado ("docx:…") no se pinta.
const safeImg = (u) => (/^blob:/i.test(u) ? String(u).replace(/"/g, '%22') : safeUrl(u));

export function inline(s) {
  let t = escapeHtml(s);
  t = t.replace(/`([^`]+)`/g, (m, c) => `<code>${c}</code>`);
  t = t.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, url) => {
    const u = safeImg(url);
    return u ? `<img alt="${alt.replace(/"/g, '&quot;')}" src="${u}" loading="lazy">` : '';
  });
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    const u = safeUrl(url);
    return u ? `<a href="${u}" target="_blank" rel="noreferrer">${label}</a>` : label;
  });
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  return t;
}

// ---------- Menudencias ----------

export function slug(t) {
  return String(t || 'extraccion').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'extraccion';
}

// Una sola linea de progreso al preparar una tarea ("Preparando: material ✓ · Destacados ·
// preguntas"), en vez de tres cosas girando a la vez. Se quita sola al terminar.
const prepState = new Map();
export function prep(step, state) {
  const el = $('#prep');
  if (!el) return;
  if (state === null) prepState.delete(step); else prepState.set(step, state);
  const order = ['material', 'Destacados', 'preguntas'];
  const parts = order.filter((k) => prepState.has(k)).map((k) => { const st = prepState.get(k); return st === 'done' ? `${k} ✓` : st === 'now' ? `<b>${k}…</b>` : k; });
  const busy = [...prepState.values()].some((v) => v === 'now' || v === 'wait');
  el.hidden = !busy;
  el.innerHTML = busy ? 'Preparando: ' + parts.join(' · ') : '';
}

// Confirmacion en el sitio del boton, en vez del dialogo gris del navegador: el boton se
// convierte en "¿Seguro? Sí · No" y vuelve a ser el boton si dice que no.
// Solo una confirmacion abierta a la vez: abrir otra (o cerrar el menu donde vive) cancela la anterior.
let openConfirm = null;
export function confirmInline(btn, text) {
  return new Promise((resolve) => {
    // Pulsado desde el menú ••• de la página en nombre de otro botón (view.js): se pregunta allí.
    btn = btn?.desde || btn;
    if (!btn) { resolve(false); return; }
    if (openConfirm) openConfirm();
    const box = document.createElement('span');
    box.className = 'confirm';
    box.innerHTML = `<span>${escapeHtml(text)}</span><button class="primary tiny">Sí</button><button class="tiny">No</button>`;
    const menu = btn.closest('details.menu'); // antes de sacarlo de la página
    btn.replaceWith(box);
    const onToggle = () => { if (!menu.open) done(false); };
    const done = (v) => { box.replaceWith(btn); menu?.removeEventListener('toggle', onToggle); openConfirm = null; if (v && menu) menu.open = false; resolve(v); };
    openConfirm = () => done(false);
    menu?.addEventListener('toggle', onToggle);
    box.children[1].addEventListener('click', () => done(true));
    box.children[2].addEventListener('click', () => done(false));
    box.children[2].focus();
  });
}

// Cuando el material cambia (x o Incluir), Destacados avisa ahi mismo con su boton, en vez
// de obligar a subir a buscar Rehacer. Cada molde (tarea, lectura, cuestionario, Gathering)
// registra en S.onMaterialsChanged una llamada a esto con su propio rehacer.
export function materialsChangedNotice(redo, text = 'El material cambió: estos Destacados se hicieron con el anterior.') {
  const box = $('#brief');
  if (!box || box.hidden || $('#mat-changed') || !S.data.briefing) return;
  const p = document.createElement('p');
  p.className = 'wait'; p.id = 'mat-changed';
  p.innerHTML = `${escapeHtml(text)} <button class="primary tiny" id="mat-changed-go">Rehacer con el nuevo</button>`;
  (box.querySelector('h2') || box).after(p);
  $('#mat-changed-go').addEventListener('click', () => { p.remove(); redo(); });
}

// Destacados hechos con un material anterior (se rehizo el material, se quito o incluyo algo).
export function briefingStale() {
  return !!(S.data?.briefing && S.data.briefingAt && (S.data.materialsAt || 0) > S.data.briefingAt);
}
export function noteIfStale() { if (briefingStale()) S.onMaterialsChanged?.(); }

export function note(text) {
  const el = $('#msg');
  el.textContent = text || '';
  el.hidden = !text;
}

export function flash(sel, text) {
  const b = $(sel);
  const old = b.textContent;
  b.textContent = text;
  setTimeout(() => { b.textContent = old; }, 1400);
}

export function fail(err) {
  note(humanError(err));
  $('#out').innerHTML = '';
}

// Palabras con contenido de un texto (sin vacias), para comparar titulos y textos.
export const STOPW = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'here', 'your', 'this', 'that', 'one', 'complete', 'enter', 'write', 'from', 'above', 'into', 'la', 'el', 'de', 'y']);
export const wordsOf = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9áéíóúñ ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOPW.has(w));

// Progreso en el propio boton: se bloquea, dice que esta pasando y gira. `idle` lo devuelve.
export function busy(btn, label) {
  if (!btn) return;
  if (!btn.dataset.idle) btn.dataset.idle = btn.textContent;
  btn.disabled = true;
  btn.classList.add('busy');
  btn.textContent = label;
}
export function idle(btn) {
  if (!btn) return;
  btn.disabled = false;
  btn.classList.remove('busy');
  if (btn.dataset.idle) { btn.textContent = btn.dataset.idle; delete btn.dataset.idle; }
}

// El título de un anuncio o un mensaje, en español (02-12, Daniel): arriba en la barra y, en el
// teléfono (donde la barra lo corta), entero al principio de la página. El original queda en el texto.
export async function tituloEnPantalla(en) {
  const { tituloEs, traducirTitulos } = await import('../core/titulos.js');
  let es = await tituloEs(en);
  if (!es) { await traducirTitulos([en]).catch(() => 0); es = await tituloEs(en); }
  const t = es || en;
  if (es) { $('#doc-title').textContent = es; document.title = es; }
  const h = $('#titulo-largo');
  if (h && t) { h.textContent = t; h.hidden = false; }
}
