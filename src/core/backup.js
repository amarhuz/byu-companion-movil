// Solo páginas de Guardado. El archivo nunca representa directamente storage.local.
import { libraryEntry, MAX_PAGES, sameUrl } from './library.js';

const MAX_BYTES = 32 * 1024 * 1024;
const PAGE_BYTES = 6 * 1024 * 1024;
const fields = new Set(('id at url title kind course courseId canvasKind canvasId group order meta due points sections markdown extractV ' +
  'tramite opcional showFull lessons lessonUrl module videos transcript materials materialsAt materialsV materialsPartial ' +
  'briefing briefingAt briefingKind briefRelated short leadBrief rubric rubricEs preguntas respuestas juego campos delivery ' +
  'grading fixLog archivo encargo').split(' '));
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string';
const validId = (v) => text(v) && /^[a-z0-9_-]{1,96}$/i.test(v);
const invalid = () => { throw new Error('El archivo contiene datos no compatibles.'); };
const sensitive = /^(?:settings|supabase|cloud|quizCourses|cloudSync|authorization|cookie|headers|password|secret|api[-_]?key|key|.*token|verifier|signature|signedUrl|connection|conexion)$/i;
const unsafeKey = /^(?:__proto__|constructor|prototype)$/;
const signed = /([?&#]|&amp;)(?:verifier|[^&\s=]*token|api[_-]?key|key|sig|signature|x-amz-[\w-]+|x-goog-[\w-]+|policy|key-pair-id|jwt|auth|code)=([^&\s"'<>\\)]+)/gi;

function clean(value, strict, depth = 0) {
  if (depth > 32) invalid();
  if (text(value)) {
    // Los enlaces de Canvas aparecen también dentro de Markdown y de las respuestas.
    return value.replace(signed, '$1').replace(/(https?:\/\/)[^/\s<>]+@/gi, '$1');
  }
  if (Array.isArray(value)) return value.map((v) => clean(v, strict, depth + 1));
  if (!record(value)) {
    if (value != null && typeof value !== 'boolean' && !Number.isFinite(value)) invalid();
    return value;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (unsafeKey.test(k)) invalid();
    if ((!depth && !fields.has(k)) || sensitive.test(k)) {
      if (strict) invalid();
      continue;
    }
    if (typeof v === 'string') {
      if (/^(?:url|href|download|lessonUrl|src|link)$/i.test(k) && v && !/^https?:\/\//i.test(v)) invalid();
      if (/^(?:id|type|courseId|canvasId)$/i.test(k) && /['"<>\x00-\x1f]/.test(v)) invalid();
    }
    out[k] = clean(v, strict, depth + 1);
  }
  return out;
}

function academicPage(raw, strict) {
  if (!record(raw)) invalid();
  const p = clean(raw, strict);
  if (!validId(p.id) || !text(p.title) || !p.title.trim() || !text(p.url) || !p.url ||
      !text(p.kind) || !text(p.markdown) || !Number.isFinite(p.at) || p.at <= 0) invalid();
  let url;
  try { url = new URL(p.url); } catch { invalid(); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) invalid();
  for (const key of ['course', 'group', 'due', 'briefing', 'briefingKind', 'short']) {
    if (p[key] != null && !text(p[key])) invalid();
  }
  for (const key of ['sections', 'meta', 'materials', 'lessons', 'videos', 'rubric']) {
    if (p[key] != null && !Array.isArray(p[key])) invalid();
  }
  if (p.meta?.some((r) => !Array.isArray(r) || !text(r[0]) || typeof r[1] === 'object')) invalid();
  if (p.sections?.some((s) => !text(s?.body) || !text(s?.title))) invalid();
  for (const key of ['preguntas', 'respuestas', 'juego', 'campos', 'delivery', 'grading', 'archivo', 'encargo']) {
    if (p[key] != null && !record(p[key])) invalid();
  }
  if (p.campos && (!Array.isArray(p.campos.fields) || !record(p.campos.es) ||
      p.campos.fields.some((f) => !validId(f?.id) || !validId(f.type)))) invalid();
  for (const contents of [p.campos?.es, p.campos?.en, p.campos?.enSrc]) {
    if (contents == null) continue;
    if (!record(contents) || !record(contents.campos) || !record(contents.tablas)) invalid();
    if (Object.values(contents.campos).some((v) => !text(v))) invalid();
    for (const table of Object.values(contents.tablas)) {
      if (!Array.isArray(table) || table.some((row) => !Array.isArray(row) || row.some((v) => !text(v)))) invalid();
    }
  }
  if (p.preguntas?.lista && (!Array.isArray(p.preguntas.lista) || p.preguntas.lista.some((q) => !record(q)))) invalid();
  if (p.materials?.some((m) => !record(m))) invalid();
  if (p.rubric?.some((r) => !record(r) || (r.niveles != null && !Array.isArray(r.niveles)))) invalid();
  if (p.grading && !Array.isArray(p.grading.rows)) invalid();
  if (p.delivery && (!text(p.delivery.doc) || !text(p.delivery.name) || /[\\/]/.test(p.delivery.name))) invalid();
  if (new Blob([JSON.stringify(p)]).size > PAGE_BYTES) throw new Error('Una página supera los 6 MB.');
  return p;
}

function pagesOf(rows, strict) {
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_PAGES) invalid();
  const ids = new Set(), urls = new Set();
  return rows.map((row) => {
    const p = academicPage(row, strict);
    const key = sameUrl(p.url);
    if (ids.has(p.id) || urls.has(key)) throw new Error('La copia contiene páginas duplicadas.');
    ids.add(p.id);
    urls.add(key);
    return p;
  });
}

export function backupBlob(rows) {
  const pages = pagesOf(rows, false);
  const file = new Blob([JSON.stringify({ app: 'byu-companion', version: 2, at: new Date().toISOString(), pages })], { type: 'application/json' });
  if (file.size > MAX_BYTES) throw new Error('La copia supera los 32 MB. Elige un curso.');
  return file;
}

export async function readBackup(file) {
  if (!file.size || file.size > MAX_BYTES) throw new Error('El archivo debe tener contenido y pesar hasta 32 MB.');
  let doc;
  try { doc = JSON.parse(await file.text()); } catch { throw new Error('El archivo no es JSON válido.'); }
  if (!record(doc)) invalid();
  if (doc.app === 'byu-companion' && doc.version === 2) {
    if (Object.keys(doc).some((k) => !['app', 'version', 'at', 'pages'].includes(k)) || !Number.isFinite(Date.parse(doc.at))) invalid();
    return pagesOf(doc.pages, true);
  }
  // Formatos anteriores: nunca restaurar preferencias, cachés, permisos o el índice del archivo.
  if (doc.app === 'BYU Companion' && doc.version === 1) return pagesOf([doc.extract], false);
  if (doc.app === 'byu-companion' && doc.version === 1 && record(doc.data)) {
    return pagesOf(Object.entries(doc.data).filter(([k]) => k.startsWith('extract:')).map(([k, p]) => {
      if (k !== 'extract:' + p?.id) invalid();
      return p;
    }), false);
  }
  throw new Error('Usa una copia de BYU Companion de versión 1 o 2.');
}

// Una vista previa no modifica la biblioteca. Se mantiene el id local al reemplazar
// la misma página y se cancela si cambió el destino durante la confirmación.
export async function previewBackup(pages) {
  const store = chrome.storage.local;
  const { library = [] } = await store.get('library');
  const rows = pages.map((page) => {
    const old = library.find((e) => sameUrl(e.url) === sameUrl(page.url));
    const id = old?.id || page.id;
    if (library.some((e) => e.id === id && e !== old)) invalid();
    return { page, id, exists: !!old };
  });
  if (new Set(rows.map((r) => r.id)).size !== rows.length) invalid();
  const keys = rows.map((r) => 'extract:' + r.id);
  const before = await store.get(keys);
  if (rows.some((r) => !r.exists && before['extract:' + r.id])) invalid();
  const conflicts = rows.filter((r) => r.exists).map((r) => r.page.title);
  const added = rows.length - conflicts.length;
  if (library.length + added > MAX_PAGES) throw new Error('Se superan las 300 páginas de Guardado. Importa una copia más pequeña.');
  return {
    conflicts, added,
    async apply(replace = false) {
      const selected = rows.filter((r) => !r.exists || replace);
      if (!selected.length) return 0;
      const next = library.slice();
      const put = {};
      for (const { page, id, exists } of selected) {
        const item = { ...page, id, at: exists ? Date.now() : page.at };
        const entry = libraryEntry(item, id, item.at);
        if (exists) next[next.findIndex((e) => e.id === id)] = entry;
        else next.push(entry);
        put['extract:' + id] = item;
      }
      const now = await store.get(['library', ...keys]);
      if (JSON.stringify(library) !== JSON.stringify(now.library || []) ||
          keys.some((k) => JSON.stringify(now[k]) !== JSON.stringify(before[k]))) {
        throw new Error('Guardado cambió. Vuelve a abrir la copia para revisar las diferencias.');
      }
      await store.set({ ...put, library: next });
      return selected.length;
    }
  };
}
