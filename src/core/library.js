// Biblioteca de extracciones: cada página que Daniel extrae se guarda para siempre en
// chrome.storage.local. Son unos pocos KB de texto cada una, así que caben cientos, y son
// la materia prima de la memoria del curso: instrucciones, consignas y rúbricas ya limpias.

const INDEX = 'library';
export const MAX_PAGES = 300;

const keyOf = (id) => 'extract:' + id;

// La misma pagina puede llegar con distinta direccion: .org o .edu del Resource Center,
// mayusculas, barra final, parametros. Para no duplicar se compara esta forma canonica.
export function sameUrl(u) {
  try {
    const x = new URL(u);
    return (x.host.replace(/\.(org|edu)$/, '') + x.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch { return String(u || '').toLowerCase(); }
}

// El markdown sin lo que cambia en cada extraccion (la hora de "Extraído"): asi una
// reextraccion sin cambios en Canvas no tira los Destacados ni la version corta.
export const stableText = (md) => String(md || '').replace(/^- \*\*Extraído:\*\*.*$/m, '').trim();

export function libraryEntry(data, id, at) {
  const pick = (label) => ((data.meta || []).find(([k]) => k === label) || [])[1] || '';
  return {
    id,
    title: data.title || 'Sin título',
    kind: data.kind || '',
    course: pick('Curso') || pick('Sitio') || data.course || '',
    due: pick('Entrega'),
    dueAt: data.due || '',          // ISO, para ordenar y agrupar
    week: weekOf(data.title),       // "W02 ..." → 2
    group: data.group || pick('Sección') || '', // secciones importadas (Resource Center)
    order: data.order ?? null,
    url: data.url || '',
    at
  };
}

export async function saveExtract(data) {
  const at = Date.now();
  // La misma pagina conserva su identificador al volver a extraerse: los enlaces guardados
  // y las pestanas abiertas siguen valiendo. Sus casillas y marcas tambien.
  const { [INDEX]: index0 = [] } = await chrome.storage.local.get(INDEX);
  const prev = index0.find((e) => sameUrl(e.url) === sameUrl(data.url || ''));
  const id = prev ? prev.id : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  if (prev) {
    // Todo lo trabajado sobre la pagina (esqueleto, partes, campos del entregable, material
    // elegido, calificacion, chat, simulacro, version corta…) se conserva: la reextraccion
    // solo refresca el contenido de Canvas. Antes se perdia todo menos las partes.
    const old = (await chrome.storage.local.get(keyOf(prev.id)))[keyOf(prev.id)] || {};
    // Lo derivado del contenido (Destacados, version corta, material) solo vale si el
    // contenido es el mismo; si cambio, se rehace (el material se vuelve a reunir: la pagina
    // puede enlazar otra cosa, o antes no enlazaba nada). Lo demas (trabajo, campos) se queda.
    const sameContent = stableText(old.markdown) === stableText(data.markdown);
    data = { ...old, ...(sameContent ? {} : { briefing: '', briefingKind: '', short: '', materialsV: 0 }), ...data };
  }
  const entry = libraryEntry(data, id, at);
  const { [INDEX]: index = [] } = await chrome.storage.local.get(INDEX);
  // "PC 101 W03 Lesson: …" pertenece al curso PC101, en su semana, aunque venga del
  // Resource Center: va con su curso, no en el bloque transversal.
  const inferred = inferCourse(entry.title, index);
  if (inferred && !/^PC\s?\d{3}/i.test(entry.course)) {
    entry.course = inferred; entry.group = ''; entry.order = null;
    data = { ...data, meta: [['Curso', inferred], ...(data.meta || []).filter(([k]) => k !== 'Curso' && k !== 'Sección')], group: '', order: null };
  }
  const same = (a, b) => sameUrl(a) === sameUrl(b);
  const all = [entry, ...index.filter((e) => !same(e.url, entry.url))];
  const keep = all.slice(0, MAX_PAGES);
  const drop = all.slice(MAX_PAGES).map((e) => keyOf(e.id));
  // Reextraer la misma página sustituye a la anterior: la memoria no debe llenarse de copias.
  for (const old of index) if (same(old.url, entry.url) && old.id !== id) drop.push(keyOf(old.id));
  await chrome.storage.local.set({ [INDEX]: keep, [keyOf(id)]: { ...data, id, at } });
  if (drop.length) await chrome.storage.local.remove(drop);
  return id;
}

export async function listExtracts() {
  const { library = [] } = await chrome.storage.local.get(INDEX);
  return library;
}
export async function mantenerIndice() {
  const { [INDEX]: index = [] } = await chrome.storage.local.get(INDEX);
  // Entradas de antes de que el indice guardara semana y fecha cruda: se completan una vez.
  const stale = index.filter((e) => e.week === undefined);
  if (stale.length) {
    const got = await chrome.storage.local.get(stale.map((e) => keyOf(e.id)));
    for (const e of stale) { e.week = weekOf(e.title); e.dueAt = got[keyOf(e.id)]?.due || ''; }
  }
  // Lo que vino de un sitio (curso = dominio) pero lleva codigo de curso, a su curso.
  let moved = false;
  for (const e of index) {
    const inferred = inferCourse(e.title, index);
    if (inferred && (/\./.test(e.course || '') || /^Resource Center/.test(e.course || '') || (e.course !== inferred && /^[A-Z]{2,4}\d{3}$/.test(e.course || '')))) {
      e.course = inferred; e.group = ''; e.week = weekOf(e.title); moved = true;
    }
  }
  // Duplicados por direccion equivalente: se queda el mas reciente.
  const seen = new Map();
  const dups = [];
  for (const e of [...index].sort((a, b) => b.at - a.at)) {
    const k = sameUrl(e.url);
    if (seen.has(k)) dups.push(e); else seen.set(k, e);
  }
  if (dups.length) {
    const ids = new Set(dups.map((e) => e.id));
    for (let i = index.length - 1; i >= 0; i--) if (ids.has(index[i].id)) index.splice(i, 1);
    await chrome.storage.local.remove(dups.map((e) => keyOf(e.id)));
  }
  if (stale.length || moved || dups.length) await chrome.storage.local.set({ [INDEX]: index });
  return index;
}

// Numero de semana del curso a partir del titulo ("W02 Quiz…", "PC 101 W03 Lesson…" → 2, 3).
export function weekOf(title) {
  const m = /^\s*(?:[A-Z]{2,4}\s?-?\d{3}\s*[-·:]?\s*)?W(?:eek)?\s?0*(\d{1,2})\b/i.exec(String(title || ''));
  return m ? +m[1] : null;
}

// Codigo de curso al principio del titulo ("PC 101 …", "PC-102 …" → "PC101"). Si ya hay un
// curso con ese codigo en la memoria, se usa su nombre completo; si no, el codigo a secas.
export function inferCourse(title, index = []) {
  const m = /^\s*([A-Z]{2,4})\s?-?(\d{3})\b/i.exec(String(title || ''));
  if (!m) return '';
  const code = (m[1] + m[2]).toUpperCase();
  const known = index.find((e) => (e.course || '').replace(/\s|-/g, '').toUpperCase().startsWith(code));
  return known ? known.course : code;
}

export async function getExtract(id) {
  const got = await chrome.storage.local.get(keyOf(id));
  return got[keyOf(id)] || null;
}

export async function removeExtract(id) {
  const { [INDEX]: index = [] } = await chrome.storage.local.get(INDEX);
  await chrome.storage.local.set({ [INDEX]: index.filter((e) => e.id !== id) });
  await chrome.storage.local.remove(keyOf(id));
}

// Cambios sobre una extraccion ya guardada (briefing, rubrica traducida, casillas marcadas).
// En cola por id: la vista lanza varios a la vez (briefing, material, preguntas) y dos
// lecturas seguidas de dos escrituras se pisaban entre si (se perdia lo del primero).
const updating = new Map();
export function esperarGuardado(id) { return updating.get(id); }
export function updateExtract(id, patch) {
  const run = (updating.get(id) || Promise.resolve()).then(async () => {
    const key = keyOf(id);
    const got = await chrome.storage.local.get(key);
    if (!got[key]) return null;
    // Sellos de tiempo: cuando cambio el material y cuando se hicieron los Destacados. Si el
    // material es mas nuevo que los Destacados, la vista avisa de que estan hechos con otro.
    // Quien guarda el material sin cambiar lo que dice (su traduccion, el Word releido) pasa
    // el sello que tenia.
    const stamp = {};
    if ('materials' in patch && !('materialsAt' in patch)) stamp.materialsAt = Date.now();
    if (patch.briefing) stamp.briefingAt = Date.now();
    const next = { ...got[key], ...patch, ...stamp };
    await chrome.storage.local.set({ [key]: next });
    return next;
  });
  const ultima = run.catch(() => {}).finally(() => { if (updating.get(id) === ultima) updating.delete(id); });
  updating.set(id, ultima);
  return run;
}
