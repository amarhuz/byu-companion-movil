import * as tLocal from '../providers/translator-local.js';
import * as detector from '../providers/detector-local.js';
import * as aiLocal from '../providers/ai-local.js';
import { getSettings, saveSettings, heavyProvider } from '../core/settings.js';
import { backupBlob, previewBackup, readBackup } from '../core/backup.js';
import { verificarCodigo } from '../core/conexion.js';
import { ask, askAi } from '../core/messaging.js';
import { siteLabel, permissionFor, sitePattern, pagePattern } from '../core/sitios.js';

// Opciones: cada control guarda al cambiar (sin botones "Guardar"); la seccion muestra un
// "Guardado" discreto un momento. Arriba lo que se usa (Estado, Ayuda de idioma); lo que se
// configura una vez (perfil, servicios y claves, copia, modelos) va plegado en
// Configuracion, que solo lee el almacen (tiempo por tarea) al abrirse.
// Estado dice lo que funciona de verdad: la nube se comprueba con una consulta minima.

const $ = (sel) => document.querySelector(sel);
const STATUS_LABEL = { available: 'Listo', downloadable: 'Por descargar', downloading: 'Descargando…', unavailable: 'No disponible' };

let settings = null;

// ---------- guardado automatico ----------

// "Guardado" (o el error) junto al titulo de la seccion donde se cambio algo.
const savedTimers = new Map();
function flashSaved(sectionId, text = 'Guardado', bad = false) {
  const chip = $(`#${sectionId} .saved`);
  if (!chip) return;
  chip.textContent = text;
  chip.classList.toggle('bad', bad);
  chip.hidden = false;
  clearTimeout(savedTimers.get(sectionId));
  savedTimers.set(sectionId, setTimeout(() => { chip.hidden = true; }, bad ? 6000 : 1800));
}

// Un control → un parche de ajustes. `after` corre tras guardar (permisos, avisos).
function bind(sel, sectionId, patch, { after } = {}) {
  const el = $(sel);
  if (!el) return;
  el.addEventListener('change', async () => {
    const value = el.type === 'checkbox' ? el.checked : el.value.trim();
    try {
      await saveSettings(patch(value));
      settings = await getSettings();
      flashSaved(sectionId);
      await after?.(value);
      paintEstado();
    } catch (err) { flashSaved(sectionId, 'No se pudo guardar: ' + (err?.message || err), true); }
  });
}

// El permiso de host para una URL nueva se pide aqui (hay gesto del usuario).
async function grantOrigin(url) {
  let origin;
  try { origin = new URL(url).origin; } catch { return; }
  try { await chrome.permissions.request({ origins: [origin + '/*'] }); } catch { /* denegado o innecesario */ }
}

function loadForm() {
  const s = settings;
  $('#student-name').value = s.studentName || '';
  $('#cloud-baseUrl').value = s.cloud.baseUrl;
  $('#cloud-model').value = s.cloud.model;
  $('#cloud-apiKey').value = s.cloud.apiKey;
  $('#cloud-transcribe').value = s.cloud.transcribeModel || 'whisper-1';
  $('#enabled').checked = s.enabled !== false;
  for (const box of document.querySelectorAll('[data-module]')) box.checked = !!s.modules?.[box.dataset.module];
  $('#bg-check').checked = s.backgroundCheck !== false;
  for (const b of document.querySelectorAll('[data-actividad]')) b.checked = s.actividad?.[b.dataset.actividad] !== false;
  $('#dispositivo').textContent = (globalThis.BYU_MOVIL ? 'Este teléfono' : 'Este Mac') + (s.supabase?.token ? ' · vinculado' : ' · sin vincular');
  chrome.storage.local.get('ultimaLista').then(({ ultimaLista: m }) => {
    $('#rendimiento').textContent = m ? `Última apertura · ${m.ms} ms hasta la primera tarea · ${m.cursos} cursos · ${m.filas} filas. Solo en este dispositivo.` : 'Sin mediciones de Tareas todavía.';
  });
  $('#sb-url').value = s.supabase?.url || '';
  $('#sb-key').value = s.supabase?.key || '';
}

function wireForm() {
  bind('#student-name', 'perfil', (v) => ({ studentName: v }));
  bind('#cloud-baseUrl', 'servicios', (v) => ({ cloud: { baseUrl: v.replace(/\/+$/, '') } }), { after: async (v) => { await grantOrigin(v); checkCloud(); } });
  bind('#cloud-model', 'servicios', (v) => ({ cloud: { model: v } }), { after: checkCloud });
  bind('#cloud-apiKey', 'servicios', (v) => ({ cloud: { apiKey: v } }), { after: checkCloud });
  $('#cloud-show').addEventListener('click', () => { const i = $('#cloud-apiKey'); i.type = i.type === 'password' ? 'text' : 'password'; $('#cloud-show').textContent = i.type === 'password' ? 'Mostrar' : 'Ocultar'; });
  bind('#enabled', 'idioma', (v) => ({ enabled: v }));
  for (const box of document.querySelectorAll('[data-module]')) bind(`[data-module="${box.dataset.module}"]`, 'idioma', (v) => ({ modules: { [box.dataset.module]: v } }));
  for (const b of document.querySelectorAll('[data-actividad]')) bind('#' + b.id, 'actividad', v => ({ actividad: { [b.dataset.actividad]: v } }));
  bind('#bg-check', 'actividad', (v) => ({ backgroundCheck: v }), { after: (v) => ask('background-check', { on: v }).catch(() => {}) });
  bind('#cloud-transcribe', 'servicios', (v) => ({ cloud: { transcribeModel: v || 'whisper-1' } }));
  bind('#sb-url', 'servicios', (v) => ({ supabase: { url: v.replace(/\/+$/, '') } }), { after: async (v) => { await grantOrigin(v); paintSb(); } });
  bind('#sb-key', 'servicios', (v) => ({ supabase: { key: v } }), { after: paintSb });
}

// ---------- Estado ----------

const setSt = (k, ok, text) => { const d = $(`[data-st="${k}"]`); d.className = 'dot ' + (ok ? 'ok' : 'off'); $(`#st-${k}`).textContent = text; };

// Solo sistemas: lo que funciona y lo que falta. El nombre no es un sistema (va en Perfil).
async function paintEstado() {
  const s = settings || await getSettings();
  setSt('canvas', !!s.canvasOrigin, s.canvasOrigin ? s.canvasOrigin.replace(/^https?:\/\//, '') : 'abre una página de tu curso una vez');
  setSt('cloud', cloudState ? cloudState.ok : !!s.cloud?.apiKey, cloudState ? cloudState.text : (s.cloud?.apiKey ? s.cloud.model : 'falta la API key (Configuración)'));
  paintSbEstado();
}

// La nube se comprueba de verdad (una consulta minima, sin razonar) al abrir y al cambiar
// URL, modelo o key: "configurada" no es lo mismo que "responde". El resultado se queda
// (cloudState) para que los repintados de Estado no lo borren.
let cloudCheck = 0;
let cloudState = null; // { ok, text } de la ultima comprobacion; null = sin comprobar
async function checkCloud() {
  const s = settings || await getSettings();
  const id = ++cloudCheck;
  if (!s.cloud?.apiKey) { cloudState = null; paintEstado(); return; }
  const model = s.cloud.model || 'modelo sin nombre';
  cloudState = { ok: true, text: `${model} · comprobando…` };
  setSt('cloud', true, cloudState.text);
  const t0 = performance.now();
  try {
    await askAi({ kind: 'free', input: { text: 'Reply with the single word OK.' }, provider: 'cloud' });
    if (id !== cloudCheck) return;
    cloudState = { ok: true, text: `${model} · responde en ${(Math.round((performance.now() - t0) / 100) / 10).toLocaleString('es')} s` };
  } catch (err) {
    if (id !== cloudCheck) return;
    cloudState = { ok: false, text: `${model} · no responde: ${String(err?.message || err).slice(0, 120)}` };
  }
  setSt('cloud', cloudState.ok, cloudState.text);
}

// Acepta milisegundos o una fecha en texto (la memoria guarda "last" como fecha ISO: antes salía
// "hace NaN días").
function ago(ts) {
  const t = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(t)) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'hace un momento';
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  return `hace ${d} día${d === 1 ? '' : 's'}`;
}

async function paintSbEstado() {
  try {
    const st = await ask('cloud-status');
    const text = !st.configured ? 'sin configurar (Configuración)'
      : !st.token ? 'configurada · el token se registra en la primera sincronización'
      : st.failedAt ? `la última subida falló ${ago(st.failedAt)}${st.error ? ` (${st.error})` : ''} · ${st.pending} cambios pendientes`
      : (st.last ? `consultada ${ago(st.last)}` : 'aún no sincronizada') + (st.pending ? ` · ${st.pending} cambios pendientes` : '');
    setSt('sb', st.configured && st.token && !st.failedAt, text);
  } catch { setSt('sb', false, 'no responde'); }
}

async function paintLocal() {
  try {
    const st = await refreshStatus();
    const ready = Object.values(st).every((v) => v === 'available');
    const d = $('[data-st="local"]'); d.className = 'dot ' + (ready ? 'ok' : 'off');
    $('#st-local').textContent = ready ? 'traductor, detector y Gemini Nano listos' : 'faltan descargas (Avanzado → Modelos locales)';
  } catch { $('[data-st="local"]').className = 'dot off'; $('#st-local').textContent = 'no disponibles en este equipo'; }
}

// ---------- Modelos locales ----------

async function refreshStatus() {
  const s = {
    translator: await tLocal.availability('en', 'es'),
    translatorBack: await tLocal.availability('es', 'en'),
    detector: await detector.availability(),
    model: await aiLocal.availability()
  };
  for (const [k, v] of Object.entries(s)) {
    const el = $(`[data-status="${k}"]`);
    el.textContent = STATUS_LABEL[v] || v;
    el.className = 'badge ' + v;
  }
  const allReady = Object.values(s).every((v) => v === 'available');
  $('#btn-download').disabled = allReady;
  if (allReady) setMsg('#download-msg', 'Todo listo.', 'ok');
  return s;
}

function monitorFor(key) {
  const bar = $(`[data-progress="${key}"]`);
  return (m) => {
    bar.hidden = false;
    m.addEventListener('downloadprogress', (e) => { bar.value = e.total ? e.loaded / e.total : e.loaded; });
  };
}

async function downloadAll() {
  const btn = $('#btn-download');
  btn.disabled = true;
  setMsg('#download-msg', 'Descargando… no cierres esta pestaña.');
  const steps = [
    ['translator', () => tLocal.download('en', 'es', { monitor: monitorFor('translator') })],
    ['translatorBack', () => tLocal.download('es', 'en', { monitor: monitorFor('translatorBack') })],
    ['detector', () => detector.get({ monitor: monitorFor('detector') })],
    ['model', () => aiLocal.download({ monitor: monitorFor('model') })]
  ];
  const errors = [];
  for (const [key, run] of steps) {
    try { await run(); $(`[data-progress="${key}"]`).value = 1; }
    catch (err) { errors.push(`${key}: ${err.message}`); }
    await refreshStatus();
  }
  btn.disabled = false;
  if (errors.length) setMsg('#download-msg', 'Algo falló → ' + errors.join(' · '), 'bad');
  else setMsg('#download-msg', 'Modelos listos.', 'ok');
  paintLocal();
}

// Permiso local por sección. El nombre puede repetirse en el periodo siguiente.
async function paintQuizCourses() {
  if (globalThis.BYU_MOVIL) return;
  const box = $('#quiz-courses');
  const { courseGradeCache, quizCourses = {} } = await chrome.storage.local.get(['courseGradeCache', 'quizCourses']);
  const courses = new Map();
  const origin = settings.canvasOrigin;
  if (courseGradeCache?.origin === origin && /^https:\/\/[a-z0-9.-]+\.instructure\.com$/i.test(origin)) {
    for (const g of courseGradeCache.items || []) {
      if (/^\d+$/.test(g.courseId)) courses.set(origin + '/courses/' + g.courseId, g.course);
    }
  }
  for (const [key, entry] of Object.entries(quizCourses)) {
    if (entry?.allowed && !courses.has(key)) courses.set(key, entry.name);
  }
  box.replaceChildren();
  if (!courses.size) box.textContent = 'Abre Tareas y pulsa Actualizar para ver tus cursos.';
  for (const [key, name] of courses) {
    const label = document.createElement('label');
    label.className = 'setting';
    const text = document.createElement('span');
    text.className = 'lab';
    text.textContent = name;
    const detail = document.createElement('small');
    detail.textContent = key.replace('https://', '');
    text.append(detail);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = quizCourses[key]?.allowed === true;
    input.addEventListener('change', async () => {
      const allow = input.checked;
      if (allow && !confirm(`¿Tu instructor autorizó la revisión con IA en ${name}?\n\nAl abrir un cuestionario con varios intentos se enviarán los enunciados de cálculo a la nube. Tus respuestas se quedan aquí.`)) {
        input.checked = false;
        return;
      }
      input.disabled = true;
      try {
        const { quizCourses: current = {} } = await chrome.storage.local.get('quizCourses');
        if (allow) current[key] = { allowed: true, name, at: Date.now() };
        else delete current[key];
        await chrome.storage.local.set({ quizCourses: current });
        flashSaved('quiz-settings', allow ? 'Activada' : 'Desactivada');
      } catch {
        input.checked = !allow;
        flashSaved('quiz-settings', 'No se pudo guardar', true);
      } finally { input.disabled = false; }
    });
    label.append(text, input);
    box.append(label);
  }
}

// ---------- Copia de seguridad ----------

let pendingImport = null;

async function exportMemory() {
  const btn = $('#btn-export');
  const selection = $('#backup-course').value;
  if (!selection) return;
  btn.disabled = true;
  try {
    const { library = [] } = await chrome.storage.local.get('library');
    const selected = library.filter((e) => selection === '*' || 'course:' + (e.course || '') === selection);
    if (!selected.length) throw new Error('No hay páginas para este curso.');
    const keys = selected.map((e) => 'extract:' + e.id);
    const data = await chrome.storage.local.get(keys);
    const blob = backupBlob(keys.map((k) => data[k]));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `byu-paginas-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    setMsg('#memoria-msg', `Copia preparada · ${keys.length} páginas.`, 'ok');
  } catch (err) { setMsg('#memoria-msg', err.message, 'bad'); }
  finally { btn.disabled = !$('#backup-course').value; }
}

function closeImport() {
  pendingImport = null;
  $('#backup-review').hidden = true;
  $('#backup-conflicts').replaceChildren();
  $('#backup-replace').checked = false;
}

function updateImport() {
  const replace = $('#backup-replace').checked;
  const count = pendingImport.added + (replace ? pendingImport.conflicts.length : 0);
  $('#backup-confirm').disabled = !count;
  $('#backup-confirm').textContent = replace ? 'Importar y reemplazar' : 'Importar nuevas';
}

async function importMemory() {
  const file = $('#import-file').files[0];
  if (!file) return;
  closeImport();
  $('#btn-import').disabled = true;
  setMsg('#memoria-msg', 'Comprobando la copia…');
  try {
    const pages = await readBackup(file);
    pendingImport = await previewBackup(pages);
    const { conflicts, added } = pendingImport;
    $('#backup-summary').textContent = `Páginas nuevas · ${added}. Ya guardadas · ${conflicts.length}.`;
    $('#backup-collisions').hidden = !conflicts.length;
    for (const title of conflicts) {
      const li = document.createElement('li');
      li.textContent = title;
      $('#backup-conflicts').append(li);
    }
    updateImport();
    $('#backup-review').hidden = false;
    setMsg('#memoria-msg', '');
    $('#backup-summary').focus();
  } catch (err) { setMsg('#memoria-msg', err.message, 'bad'); }
  finally { $('#btn-import').disabled = false; $('#import-file').value = ''; }
}

async function confirmImport() {
  if (!pendingImport) return;
  const plan = pendingImport;
  const replace = $('#backup-replace').checked;
  closeImport();
  $('#btn-import').disabled = true;
  try {
    const count = await plan.apply(replace);
    setMsg('#memoria-msg', `Páginas importadas · ${count}. Abre Guardado para revisarlas.`, 'ok');
    await paintMemoria();
  } catch (err) { setMsg('#memoria-msg', err.message, 'bad'); }
  finally { $('#btn-import').disabled = false; }
}

async function paintMemoria() {
  const { library = [], annCache } = await chrome.storage.local.get(['library', 'annCache']);
  const select = $('#backup-course');
  const courses = new Map();
  for (const e of library) courses.set(e.course || '', (courses.get(e.course || '') || 0) + 1);
  const option = (label, value) => Object.assign(document.createElement('option'), { textContent: label, value });
  select.replaceChildren(option(library.length ? 'Elige un curso' : 'Sin páginas guardadas', ''));
  for (const [name, count] of courses) select.add(option(`${name || 'Sin curso'} · ${count}`, 'course:' + name));
  if (library.length) select.add(option(`Todas las páginas · ${library.length}`, '*'));
  $('#btn-export').disabled = true;
  if (annCache?.at) $('#bg-last').textContent = 'Última revisión: ' + new Date(annCache.at).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' });
}

// Un video cuyo servidor no deja descargar: el permiso de host se pide aqui (hay clic).
async function paintPendingHost() {
  try {
    const { pendingHosts = {} } = await chrome.storage.session.get('pendingHosts');
    const [tabId, pattern0] = Object.entries(pendingHosts)[0] || [];
    if (!pattern0) return;
    const pattern = pattern0.endsWith('/*') ? pattern0 : pattern0 + '/*';
    $('#grant-host').textContent = pattern.replace(/^https:\/\//, '').replace(/\/\*$/, '');
    $('#pending-host').hidden = false;
    $('#btn-grant').addEventListener('click', async () => {
      let ok = false;
      try { ok = await chrome.permissions.request({ origins: [pattern] }); } catch (err) { flashSaved('idioma', err.message, true); }
      if (ok) { await ask('host-granted', { tabId: +tabId }); $('#pending-host').hidden = true; }
    });
  } catch { /* sin sesion */ }
}

// ---------- Dónde trabaja: los sitios añadidos desde el botón derecho ----------

async function paintSitios() {
  const { sites = [] } = await chrome.storage.local.get('sites');
  const ul = $('#site-list');
  ul.innerHTML = '';
  for (const site of sites) {
    const li = document.createElement('li');
    li.innerHTML = '<b></b><span class="hint"></span><button type="button" class="ghost">Quitar</button>';
    li.querySelector('b').textContent = siteLabel(site.pattern);
    li.querySelector('.hint').textContent = site.page ? 'solo esa página' : '';
    li.querySelector('button').addEventListener('click', async () => {
      const { sites: now = [] } = await chrome.storage.local.get('sites');
      await chrome.storage.local.set({ sites: now.filter((x) => x.pattern !== site.pattern) });
      flashSaved('sitios', 'Quitado');
      paintSitios();
    });
    ul.append(li);
  }
  $('#site-hint').hidden = sites.length > 0; // la ayuda, hasta el primer sitio añadido
  // Si el menú no pudo pedir el permiso, se pide aquí con un clic.
  const { pendingSite } = await chrome.storage.session.get('pendingSite').catch(() => ({}));
  $('#site-pending').hidden = !pendingSite;
  if (!pendingSite) return;
  $('#site-pending-name').textContent = siteLabel(pendingSite.page ? pagePattern(pendingSite.url) : sitePattern(pendingSite.url));
  $('#btn-site-pending').onclick = async () => {
    let ok = false;
    try { ok = await chrome.permissions.request({ origins: [permissionFor(pendingSite.url, pendingSite.page)] }); } catch (err) { flashSaved('sitios', err.message, true); }
    if (!ok) return;
    await ask('site-add', pendingSite);
    flashSaved('sitios', 'Añadido');
    paintSitios();
  };
}

// ---------- Supabase ----------

async function paintSb() {
  try {
    const st = await ask('cloud-status');
    $('#sb-status').textContent = !st.configured ? 'Sin configurar.' : `${st.token ? 'Token registrado' : 'Sin token todavía'} · ${st.last ? 'última sincronización ' + new Date(st.last).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' }) : 'aún no se ha sincronizado'} · ${st.pending} cambios pendientes` +
      (st.cambio ? ` · Último cambio recibido ${ago(st.cambio)}` : '') +
      (st.subida ? ` · Subida confirmada ${ago(st.subida)}` : '') +
      (st.buscar ? ` · ${st.buscar} por indexar para búsqueda` : '');
  } catch { $('#sb-status').textContent = ''; }
}
function wireSb() {
  $('#btn-sync').addEventListener('click', async () => {
    setMsg('#sb-msg', 'Sincronizando…');
    try {
      const st = await ask('cloud-status').catch(() => ({}));
      const r = await ask('cloud-sync', { all: !st.last, reintentar: true });
      setMsg('#sb-msg', r.configured ? `Listo: ${r.up} subidas, ${r.down} bajadas.` : 'Sin configurar.', 'ok');
    } catch (err) { setMsg('#sb-msg', 'No se pudo: ' + (err?.message || err), 'bad'); }
    paintSb(); paintSbEstado();
  });
}

// El codigo para conectar la app del telefono (docs/14-movil.md): el codigo de acceso de la
// memoria y los ajustes que el telefono necesita, nunca las claves. No se muestra: se copia.
function wireMovil() {
  $('#pair-mac').hidden = !!(globalThis.BYU_MOVIL || settings.supabase?.token);
  $('#pair-connect').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const field = $('#pair-code');
    btn.disabled = true;
    try {
      const service = (await getSettings()).supabase;
      if (service.token) throw new Error('Este Mac ya está conectado.');
      const { token } = await verificarCodigo(field.value, service);
      const current = (await getSettings()).supabase;
      if (current.token || current.url !== service.url) throw new Error('Cambió la conexión. Abre Opciones de nuevo.');
      await saveSettings({ supabase: { token } });
      $('#pair-mac').hidden = true;
      setMsg('#sb-msg', 'Mac conectado. Pulsa Sincronizar ahora.', 'ok');
      paintSb();
    } catch { setMsg('#pair-msg', 'No se pudo vincular. Comprueba la conexión y el código.', 'bad'); }
    finally { field.value = ''; btn.disabled = false; }
  });
  $('#btn-movil').addEventListener('click', async () => {
    const s = await getSettings();
    if (!s.supabase?.token) { setMsg('#movil-msg', 'Primero sincroniza la Memoria en la nube (Configuración).', 'bad'); return; }
    const a = { studentName: s.studentName, gatheringDay: s.gatheringDay, canvasOrigin: s.canvasOrigin, cloud: { model: s.cloud?.model } };
    const code = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify({ t: s.supabase.token, a }))));
    try { await navigator.clipboard.writeText(code); setMsg('#movil-msg', 'Copiado. Pégalo solo en el dispositivo que vas a conectar.', 'ok'); }
    catch (err) { setMsg('#movil-msg', 'No se pudo copiar: ' + (err?.message || err), 'bad'); }
  });
}

// ---------- util ----------

function setMsg(sel, text, kind = '') {
  const el = $(sel);
  if (!el) return;
  el.textContent = text;
  el.className = 'msg ' + kind;
}

// ---------- arranque ----------

async function init() {
  settings = await getSettings();
  // "Usar la nube por defecto" dejo de ser un ajuste: con key en la nube, lo pesado va a la nube.
  if (settings.cloudFirst === false) { await saveSettings({ cloudFirst: true }); settings = await getSettings(); }
  loadForm();
  wireForm();
  wireSb();
  wireMovil();
  $('#btn-download').addEventListener('click', downloadAll);
  $('#backup-course').addEventListener('change', () => { $('#btn-export').disabled = !$('#backup-course').value; });
  $('#backup-cancel').addEventListener('click', closeImport);
  $('#backup-replace').addEventListener('change', updateImport);
  $('#backup-confirm').addEventListener('click', confirmImport);
  $('#btn-export').addEventListener('click', exportMemory);
  $('#btn-import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', importMemory);
  paintEstado();
  checkCloud();
  paintLocal();
  paintMemoria();
  paintPendingHost();
  paintSitios();
  paintQuizCourses();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.courseGradeCache || changes.quizCourses)) paintQuizCourses();
  });
  // Lo de Configuracion que cuesta (leer el almacen) solo cuando se abre.
  let configLoaded = false;
  $('#config').addEventListener('toggle', async () => {
    if (!$('#config').open || configLoaded) return;
    configLoaded = true;
    paintSb();
  });
}

init().catch((err) => console.error('[BYU Companion] opciones:', err));
