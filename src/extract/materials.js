import { attachPage, build, extractItem, fetchRcPage, googleDocText, kindOfUrl, linksOf, parseItemUrl } from '../core/canvas.js';
import { isHowTo, isLessonTitle, isWeekLesson } from '../core/materiales.js';
import { docxMedia } from '../core/docx.js';
import { needsDocx, needsMaterials, prepararMaterial, templateBytes, upgradeDocx } from '../core/preparar.js';
import { fetchPage } from '../core/crawl.js';
import { humanError } from '../core/errores.js';
import { listExtracts, sameUrl, saveExtract, updateExtract, weekOf } from '../core/library.js';
import { isFileUrl } from '../core/materiales.js';
import { $, S, TASK_KINDS, escapeHtml, mdToHtml, note, noteIfStale } from './shared.js';
import { attachFromBriefing, dedupeMaterials, normUrl } from './task.js';
import { joinUnits, translateBody } from './translate.js';
import { icon } from '../ui/icons.js';

// ---------- Material: lo que hay que tener delante ----------

export const KIND_ES = { plantilla: 'plantilla', ejemplo: 'ejemplo', archivo: 'archivo', adjunto: 'tu archivo', leccion: 'lectura', enlace: 'enlace' };

// ---------- Material: lo que hay que tener delante ----------

export async function renderMaterials(force = false, title = 'Material', onRedo = null) {
  const box = $('#materials');
  box.hidden = false;
  // La tarjeta se pinta entera en cada cambio: lo que estaba desplegado sigue desplegado.
  const openKids = new Set([...box.querySelectorAll('details.kids[open]')].map((d) => d.dataset.url));
  const othersOpen = !!box.querySelector('details.others[open]');
  // Lo que quedo a medias por un tropiezo de red se vuelve a intentar en cada apertura.
  if (TASK_KINDS.has(S.data.kind) && (force || needsMaterials(S.data))) {
    box.innerHTML = `<h2>${title}</h2><p class="wait">Reuniendo el material (plantilla, lecciones, enlaces)…</p>`;
    try {
      await prepararMaterial(new URL(S.data.url).origin, S.data, true);
      if (force && S.data.briefing) attachFromBriefing().catch(() => {});
    } catch (err) {
      box.innerHTML = `<h2>${title}</h2><p class="wait">No se pudo reunir el material: ${escapeHtml(humanError(err))}</p>`;
      S.data.materials = S.data.materials || [];
      return;
    }
  }
  // Un Word leido con el lector anterior (numeros mal, sin imagenes) se vuelve a leer.
  if (needsDocx(S.data)) await upgradeDocx(S.data).catch(() => {});
  S.data.materials = dedupeMaterials(S.data.materials || []);
  // En un Gathering solo importan la agenda (la pagina, no el PDF) y la guia del programa.
  // Lo complementario (guias por si acaso, FAQ, la leccion que la tarea no cita) no se lee
  // ni entra en Destacados o preguntas: va abajo, en "Más material", a un clic.
  const all = S.data.kind === 'Gathering'
    ? S.data.materials.filter((m) => m.agenda || (/agenda|guide|gu[ií]a/i.test(m.title || '') && !/\.pdf$/i.test(m.title || '')))
    : S.data.materials;
  const list = all.filter((m) => !m.optional);
  const extra = all.filter((m) => m.optional);
  // Una pagina de preparacion ("Writing Prep") es un puente: sus enlaces son sus lecturas.
  // Se despliega como un indice; su propio texto no se lee (solo lo usa la IA).
  for (const m of list) {
    if (m.kind !== 'leccion' || m.children?.length || !m.text) continue;
    // Solo lecturas: un cuestionario o una tarea enlazados se hacen, no se estudian.
    const kids = linksOf(m.text).filter((l) => l.text.length >= 4 && l.text.length <= 120 && kindOfUrl(l.url) === 'Lectura' && normUrl(l.url) !== normUrl(m.url));
    const isPrep = /\bprep\b/i.test(m.title) || (kids.length >= 3 && m.text.length < 4000);
    if (isPrep && kids.length) { m.prep = true; m.children = dedupeMaterials(kids.map((k) => ({ title: k.text, url: k.url, label: kindOfUrl(k.url) }))); }
  }
  const saved = new Map((await listExtracts()).map((e) => [normUrl(e.url), e.id]));
  // La plantilla (o cualquier archivo) se ve aqui; las lecturas se guardan en la memoria con
  // su briefing y se leen alli o en el original. Los indices despliegan sus lecturas.
  const files = list.filter((m) => m.kind === 'plantilla' || m.kind === 'ejemplo' || m.kind === 'archivo' || m.kind === 'adjunto');
  // Cada pagina se ensena una sola vez. Si la preparacion "te manda a" una lectura, no se
  // repite suelta debajo; si un hijo apunta a un indice que ya esta arriba con sus lecturas,
  // sobra el hijo. Los datos no cambian (la IA sigue leyendo el texto), solo lo que se ve.
  const withKids = new Map(list.filter((m) => m.children?.length).map((m) => [normUrl(m.url), m]));
  const inKids = new Set(list.flatMap((m) => (m.children || []).map((c) => normUrl(c.url))));
  const chosen = new Set(list.filter((m) => m.choice).map((m) => normUrl(m.url)));
  for (const m of list) if (m.children?.length) m.children = m.children.filter((c) => !withKids.has(normUrl(c.url)) && !chosen.has(normUrl(c.url)));
  // Titulo mas cuidado: el de la entrada suelta ("Introduction to the Basic Paragraph") en
  // vez del texto del enlace ("learning strategy").
  const nice = new Map(list.map((m) => [normUrl(m.url), m.title]));
  for (const m of list) for (const c of m.children || []) if (nice.has(normUrl(c.url))) c.title = nice.get(normUrl(c.url));
  const reads = list.filter((m) => m.kind !== 'plantilla' && m.kind !== 'ejemplo' && m.kind !== 'archivo' && !(inKids.has(normUrl(m.url)) && !m.children?.length && !m.choice));
  // La lectura elegida, la primera.
  reads.sort((a, b) => (b.choice ? 1 : 0) - (a.choice ? 1 : 0));
  // Tocar una lectura la abre aquí, en español, con sus Destacados y su versión corta (30-11,
  // pulido): si aún no está guardada, se guarda al tocarla (antes, "+ Guardar" y luego "✓ En la
  // memoria" para abrirla; el título llevaba a la página en inglés). El original, en su menú •••.
  const nombre = m => {
    if (m.title && !/^https?:/.test(m.title) && !/^\S{45}/.test(m.title)) return escapeHtml(m.title);
    try {
      const u = new URL(m.url);
      const archivo = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '');
      return escapeHtml((archivo.length < 50 && !/^\d+$|^download$/.test(archivo) && archivo.replace(/[-_]/g, ' ')) || u.hostname);
    } catch { return 'Ver documento'; }
  };
  const leer = (m) => { const id = saved.get(normUrl(m.url)); return id ? `<a href="view.html?id=${encodeURIComponent(id)}&desde=${encodeURIComponent(S.data.id)}" target="_blank" rel="noreferrer">${nombre(m)}</a>` : `<a href="${escapeHtml(m.url).replace(/"/g, '&quot;')}" title="${escapeHtml(m.url).replace(/"/g, '&quot;')}" data-leer="${escapeHtml(m.url)}" data-title="${escapeHtml(m.title)}" target="_blank" rel="noreferrer">${nombre(m)}</a>`; };
  const fileRow = (m, i) => `<li>
    <div class="row"><span class="tag ${m.kind}">${KIND_ES[m.kind] || m.kind}</span>${m.kind === 'adjunto' ? `<b class="ttl">${escapeHtml(m.title)}</b>` : `<a href="${escapeHtml(m.download || m.url)}" target="_blank" rel="noreferrer">${nombre(m)}</a>`}${m.error ? '<span class="tag">no se pudo leer</span>' : ''}${m.text ? `<button data-show="${i}">Ver</button>` : ''}${m.kind === 'adjunto' ? `<button class="drop" data-remove="${escapeHtml(m.url)}" aria-label="Quitar el archivo">${icon('close')}</button>` : ''}</div>
    ${m.text ? `<div class="body" data-body="${i}" hidden></div>` : ''}</li>`;
  const labelOf = (m) => m.choice ? 'elegida' : m.prep ? 'preparación' : m.children?.length ? 'índice' : m.label ? m.label.toLowerCase() : (KIND_ES[m.kind] || m.kind);
  // Se puede guardar como lectura todo lo que tiene texto legible (tambien un documento de
  // Google, una transcripcion), no solo las paginas de Canvas o del Resource Center.
  const savable = (m) => { if (m.agenda || (m.text && m.kind === 'leccion')) return true; const k = m.label || kindOfUrl(m.url); return k !== 'enlace' && k !== 'Archivo'; };
  const where = (m) => (/resourcecenter\.byupathway/.test(m.url) ? '<span class="src">Resource Center</span>' : '');
  // Una x discreta para quitar lo que no tiene que ver (deja de usarse en Destacados,
  // simulacro y desarrollo). Las paginas del modulo vuelven a "Otras paginas".
  const dropBtn = (m) => `<button class="drop" data-drop="${escapeHtml(m.url)}" data-title="${escapeHtml(m.title || '')}" aria-label="Quitar del material">${icon('close')}</button>`;
  const readRow = (m) => `<li>
    <div class="row"><span class="tag ${m.kind} ${escapeHtml(labelOf(m))}">${escapeHtml(labelOf(m))}</span>${m.children?.length || !savable(m) ? `<a href="${escapeHtml(m.url).replace(/"/g, '&quot;')}" title="${escapeHtml(m.url).replace(/"/g, '&quot;')}" target="_blank" rel="noreferrer">${nombre(m)}</a>` : leer(m)}${where(m)}${dropBtn(m)}</div>
    ${m.children?.length ? `<details class="kids" data-url="${escapeHtml(normUrl(m.url))}" ${openKids.has(normUrl(m.url)) ? 'open' : ''}><summary>${m.prep ? 'Te manda a' : m.children.length + ' lecturas dentro'}</summary><ul>${m.children.map((c) => `<li><div class="row">${c.label ? `<span class="tag ${escapeHtml(c.label.toLowerCase())}">${escapeHtml(c.label.toLowerCase())}</span>` : ''}${leer(c)}${dropBtn(c)}</div></li>`).join('')}</ul></details>` : ''}</li>`;
  // El indice de "Ver" es el de la lista completa (S.data.materials), que es donde busca el visor.
  const items = [...files.map((m) => fileRow(m, S.data.materials.indexOf(m))), ...reads.map(readRow)].join('');
  // Más material: lo complementario de la tarea y las demas paginas del modulo, a un clic.
  const others = S.data.kind === 'Gathering' ? [] : (S.data.module?.pages || []).filter((p) => !p.attached && !extra.some((m) => normUrl(m.url) === normUrl(p.url)));
  // La etiqueta dice que es (cuestionario, lectura, archivo…) y, si aplica, por que esta aqui.
  const extraTag = (m) => {
    const k = (m.label || kindOfUrl(m.url) || '').toLowerCase();
    const type = k === 'enlace' ? (m.kind === 'archivo' ? 'archivo' : /resourcecenter\.byupathway/.test(m.url) ? 'lectura' : 'enlace') : k;
    if (isHowTo(m.url, m.title)) return 'guía';
    if (isWeekLesson(m.url) || isLessonTitle(m.title)) return 'lección de la semana';
    if (/\bpractice\b/i.test(m.title)) return type === 'cuestionario' ? 'práctica' : `${type} · práctica`;
    if (/\boptional\b/i.test(m.title)) return `${type} · opcional`;
    return type;
  };
  const extraRow = (m) => `<li><div class="row"><span class="tag">${extraTag(m)}</span><a href="${escapeHtml(m.url).replace(/"/g, '&quot;')}" title="${escapeHtml(m.url).replace(/"/g, '&quot;')}" target="_blank" rel="noreferrer">${nombre(m)}</a>${where(m)}<button data-include="${escapeHtml(m.url)}">Incluir</button></div></li>`;
  const otherRow = (p) => `<li><div class="row"><span class="tag">${escapeHtml(S.data.module.name)}</span><a href="${escapeHtml(p.url)}" target="_blank" rel="noreferrer">${escapeHtml(p.title)}</a><button data-attach="${escapeHtml(p.slug)}">Incluir</button></div></li>`;
  const nExtra = extra.length + others.length;
  const week = nExtra ? `<details class="week others" ${othersOpen ? 'open' : ''}><summary>Más material (${nExtra})</summary><ul>${[...extra.map(extraRow), ...others.map(otherRow)].join('')}</ul></details>` : '';
  const redo = TASK_KINDS.has(S.data.kind) || onRedo ? '<button class="act" id="mat-redo">Rehacer</button>' : '';
  // Si algo no se pudo leer (modulo, una pagina), se dice y se ofrece reintentar: no es lo
  // mismo "no enlaza nada" que "no se pudo leer".
  const partial = S.data.materialsPartial ? `<p class="wait partial">No se pudo leer todo el material (${escapeHtml((S.data.materialsErrors || []).map((e) => e.split(':')[0]).join(', '))}). <button class="ghost" id="mat-retry">Reintentar</button></p>` : '';
  // Sin nada que mostrar, la tarjeta no aparece (un recuadro que dice que no hay nada sobra).
  if (!items && !partial && !week) { box.hidden = true; box.innerHTML = ''; return; }
  box.innerHTML = `<h2>${title} ${redo}</h2>${partial}${items ? `<ul>${items}</ul>` : ''}${week}`;
  noteIfStale();
  const again = () => (onRedo ? onRedo() : renderMaterials(true));
  $('#mat-redo')?.addEventListener('click', again);
  $('#mat-retry')?.addEventListener('click', again);
  for (const b of box.querySelectorAll('[data-show]')) {
    b.addEventListener('click', async () => {
      const i = +b.dataset.show;
      const body = box.querySelector(`[data-body="${i}"]`);
      body.hidden = !body.hidden;
      b.textContent = body.hidden ? 'Ver' : 'Ocultar';
      if (!body.hidden && !body.innerHTML) await showMaterial(i, body);
    });
  }
  // Una lectura sin guardar: se guarda al tocarla y se abre. Si el navegador no deja abrir la
  // pestaña (tardó), queda lista: otro toque la abre.
  for (const a of box.querySelectorAll('[data-leer]')) {
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      if (a.classList.contains('busy')) return;
      a.classList.add('busy');
      const row = a.closest('.row');
      row?.insertAdjacentHTML('beforeend', '<span class="tag preparando">Preparando…</span>');
      try {
        const id = await saveReading(a.dataset.leer, a.dataset.title);
        window.open(`view.html?id=${encodeURIComponent(id)}&desde=${encodeURIComponent(S.data.id)}`, '_blank');
        renderMaterials(false, title, onRedo);
      } catch (err) {
        // El aviso, en la propia fila (arriba de la página no se ve).
        a.classList.remove('busy');
        const t = row?.querySelector('.preparando');
        if (t) { t.textContent = 'No se pudo abrir: ' + humanError(err); t.classList.add('mal'); setTimeout(() => t.remove(), 6000); }
        else note('No se pudo abrir: ' + humanError(err));
      }
    });
  }
  // Un adjunto se quita del todo (es suyo; no hay "por si acaso").
  for (const b of box.querySelectorAll('[data-remove]')) {
    b.addEventListener('click', async () => {
      S.data.materials = (S.data.materials || []).filter((m) => m.url !== b.dataset.remove);
      await updateExtract(S.data.id, { materials: S.data.materials });
      S.onMaterialsChanged?.();
      renderMaterials(false, title, onRedo);
    });
  }
  for (const b of box.querySelectorAll('[data-drop]')) {
    b.addEventListener('click', async () => {
      // Quitar no borra: pasa a "Más material" (sin texto: deja de contar para la IA). Vale
      // para una entrada y para una lectura dentro de un indice ("Te manda a").
      const u = normUrl(b.dataset.drop);
      const kids = new Set();
      let ctitle = b.dataset.title || '';
      for (const m of S.data.materials || []) if (normUrl(m.url) === u) { for (const c of m.children || []) kids.add(normUrl(c.url)); m.optional = true; m.text = ''; delete m.children; delete m.prep; }
      for (const m of S.data.materials || []) if (kids.has(normUrl(m.url))) { m.optional = true; m.text = ''; }
      // Fuera de cualquier indice; si solo vivia ahi, queda como entrada complementaria.
      let inList = (S.data.materials || []).some((m) => normUrl(m.url) === u);
      for (const m of S.data.materials || []) if (m.children?.length) { const c = m.children.find((x) => normUrl(x.url) === u); if (c) { ctitle = ctitle || c.title; m.children = m.children.filter((x) => x !== c); } }
      if (!inList) S.data.materials.push({ kind: 'enlace', label: kindOfUrl(b.dataset.drop), title: ctitle || b.dataset.drop, url: b.dataset.drop, text: '', optional: true });
      const pg = (S.data.module?.pages || []).find((p) => normUrl(p.url) === u);
      if (pg) pg.attached = false;
      await updateExtract(S.data.id, { materials: S.data.materials, module: S.data.module || null });
      S.onMaterialsChanged?.();
      renderMaterials(false, title, onRedo);
    });
  }
  // Incluir algo complementario: se lee (pagina de Canvas o del Resource Center) y pasa a
  // ser material principal; un enlace externo solo cambia de sitio.
  for (const b of box.querySelectorAll('[data-include]')) {
    b.addEventListener('click', async () => {
      b.disabled = true; b.textContent = 'Incluyendo…';
      try {
        const u = normUrl(b.dataset.include);
        const m = (S.data.materials || []).find((x) => normUrl(x.url) === u);
        if (!m) return;
        const ref = parseItemUrl(m.url);
        if (ref && ref.kind === 'pages') {
          const got = await attachPage(ref.origin, ref.courseId, ref.id, m.url);
          S.data.materials = S.data.materials.filter((x) => x !== m);
          for (const g of got) S.data.materials.push(g);
        } else if (/^https?:\/\/[^/]*byupathway\.(org|edu)\//.test(m.url) && !isHowTo(m.url, m.title)) {
          const page = await fetchRcPage(m.url, m.title);
          Object.assign(m, { kind: 'leccion', title: page.title, text: page.text.slice(0, 24000), optional: false });
        } else m.optional = false;
        S.data.materials = dedupeMaterials(S.data.materials);
        await updateExtract(S.data.id, { materials: S.data.materials });
        S.onMaterialsChanged?.();
        renderMaterials(false, title, onRedo);
      } catch (err) { b.disabled = false; b.textContent = 'Incluir'; note('No se pudo incluir: ' + humanError(err)); }
    });
  }
  for (const b of box.querySelectorAll('[data-attach]')) {
    b.addEventListener('click', async () => {
      b.disabled = true; b.textContent = 'Incluyendo…';
      try {
        const origin = new URL(S.data.url).origin;
        const pg = S.data.module.pages.find((p) => p.slug === b.dataset.attach);
        const got = await attachPage(origin, S.data.courseId, pg.slug, pg.url);
        const have = new Set((S.data.materials || []).map((m) => normUrl(m.url)));
        for (const m of got) if (!have.has(normUrl(m.url))) S.data.materials.push(m);
        pg.attached = true;
        await updateExtract(S.data.id, { materials: S.data.materials, module: S.data.module });
        S.onMaterialsChanged?.();
        renderMaterials(false, title, onRedo);
      } catch (err) { b.disabled = false; b.textContent = 'Incluir'; note('No se pudo incluir: ' + humanError(err)); }
    });
  }
}

// Una lectura a la memoria: pagina de Canvas por la API; pagina publica bajada y limpiada.
// Queda en el mismo curso que la tarea desde la que se guarda.
// Un enlace del texto de la página (el enunciado, Destacados, la versión corta) que lleva a una página
// del curso o a una lección del Resource Center se abre aquí, en español, como en Material (02-12,
// Daniel: en el teléfono salía al navegador). Si aún no está guardada, se guarda al tocarlo. Lo demás
// (archivos, páginas de fuera) sigue abriéndose fuera.
export const abreDentro = (url, actual = '') => {
  const u = String(url || '');
  if (isFileUrl(u) || /\/files\//.test(u)) return false;
  const ref = parseItemUrl(u);
  if (actual && sameUrl(ref ? ref.url : u) === sameUrl(actual)) return false; // esta misma: a Canvas
  return !!parseItemUrl(u) || /^https?:\/\/resourcecenter\.byupathway\.(edu|org)\//.test(u);
};
export async function abrirDentro(url, title = '') {
  const ref = parseItemUrl(url);
  const destino = ref ? ref.url : url;
  const ya = (await listExtracts()).find((e) => sameUrl(e.url) === sameUrl(destino) || sameUrl(e.url) === sameUrl(url));
  const id = ya?.id || await saveReading(destino, title);
  const w = window.open(`view.html?id=${encodeURIComponent(id)}${S.data?.id ? '&desde=' + encodeURIComponent(S.data.id) : ''}`, '_blank');
  if (!w) note('Lista: tócala otra vez para abrirla.'); // el navegador no dejó abrir la pestaña (tardó)
}

export async function saveReading(url, title) {
  const ref = parseItemUrl(url);
  let rec;
  if (ref) rec = await extractItem(ref);
  else {
    // Un documento de Google se lee por su version publicada/exportada; la lectura guarda
    // la direccion original.
    const page = await fetchPage(googleDocText(url) || url, title);
    rec = build({ url, title: title || page.title, kind: 'Lectura', meta: [['Sitio', new URL(url).hostname]], sections: [{ title: 'Contenido', body: page.text }] });
  }
  const course = ((S.data.meta || []).find(([k]) => k === 'Curso') || [])[1];
  if (course && !(rec.meta || []).some(([k]) => k === 'Curso')) rec.meta = [['Curso', course], ...rec.meta];
  // Hereda la semana de la tarea para caer en su mismo separador de la memoria.
  const wk = weekOf(S.data.title);
  if (wk && !weekOf(rec.title)) rec.title = `W${String(wk).padStart(2, '0')} · ${rec.title}`;
  return saveExtract(rec);
}

// El texto de un material se lee en español por defecto (traduccion local, guardada), con
// el ingles y el bilingue a un clic.
// Las imagenes de un Word no se guardan con su texto (la ficha sube entera a la nube con cada
// cambio): se sacan del archivo al ver el material, una vez por pestaña.
const DOCX_IMG = /\]\(docx:([^)\s]+)\)/g;
const mediaCache = new Map(); // descarga → Promise<Map(ruta en el zip → blob:)>
function mediaOf(m) {
  if (!mediaCache.has(m.download)) {
    const paths = [...new Set([...m.text.matchAll(DOCX_IMG)].map((x) => decodeURI(x[1])))];
    const got = templateBytes(m).then((buf) => docxMedia(buf, paths)).then((files) => new Map(files.map((f) => [f.path, URL.createObjectURL(new Blob([f.bytes], { type: f.type }))])));
    got.catch(() => mediaCache.delete(m.download));
    mediaCache.set(m.download, got);
  }
  return mediaCache.get(m.download);
}

export async function showMaterial(i, body) {
  const m = S.data.materials[i];
  // Texto en espanol o en ingles, igual para todo material (plantilla, ejemplo, PDF); el
  // original se abre desde el titulo.
  body.innerHTML = '<div class="mini"><button data-ml="es" class="on">Español</button><button data-ml="en">Inglés</button></div><div class="mdbody"><p class="wait">Traduciendo…</p></div>';
  const out = body.querySelector('.mdbody');
  let mode = '', imgs = null;
  const paint = (next) => {
    mode = next;
    for (const x of body.querySelectorAll('[data-ml]')) x.classList.toggle('on', x.dataset.ml === mode);
    const md = mode === 'en' ? m.text : (m.textEs || m.text);
    out.innerHTML = mdToHtml(imgs ? md.replace(DOCX_IMG, (x, p) => (imgs.has(decodeURI(p)) ? `](${imgs.get(decodeURI(p))})` : x)) : md);
  };
  for (const x of body.querySelectorAll('[data-ml]')) x.addEventListener('click', () => paint(x.dataset.ml));
  if (m.download && /\]\(docx:/.test(m.text)) mediaOf(m).then((got) => { imgs = got; if (mode) paint(mode); }).catch(() => {});
  if (!m.textEs) {
    try {
      const { units, es } = await translateBody(m.text);
      m.textEs = joinUnits(units, es, 'es');
      await updateExtract(S.data.id, { materials: S.data.materials, materialsAt: S.data.materialsAt });
    } catch (err) {
      note('No se pudo traducir el material: ' + humanError(err));
      paint('en');
      return;
    }
  }
  paint('es');
}
