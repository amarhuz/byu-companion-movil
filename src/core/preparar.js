// Preparar una tarea: material, Destacados (briefing), lecciones que el briefing manda
// estudiar y preguntas de Responder. Sin DOM: lo usan la vista de la tarea (cuando algo
// no esta preparado) y Que toca, que prepara en segundo plano lo de la semana tras leer
// Canvas para que abrir una tarea sea instantaneo (docs/09 P3; Daniel lo pidio).
//
// Cada paso es idempotente: si el extracto ya lo tiene, no se rehace.

import { EXTRACT_V, MAX_TEXT, api, attachPage, extractItem, fileBytes, gatherMaterials, kindOfUrl, linksOf, parseItemUrl } from './canvas.js';
import { fetchPage } from './crawl.js';
import { DOCX_V, FIELDS_V, docxFields, docxToMarkdown } from './docx.js';
import { PLANTILLA_XLSX_V, leerXlsx, vistaPlantilla } from './xlsxplantilla.js';
import { htmlToMarkdown } from './html-to-md.js';
import { pdfToText } from './pdf.js';
import { getExtract, listExtracts, saveExtract, sameUrl, updateExtract } from './library.js';
import { historialDe, respuestasDe } from './historial.js';
import { JUEGO_V, componer, conocidosDe, sinCubrir, validarPlan, valoresIniciales } from './juego.js';
import { ask, askAi, askAiOnce } from './messaging.js';
import { apuntarEs, faltanEs, recortarEs, textosDe } from './traduccion.js';
import { imageUrls, parseJson, restoreImages, shortSource } from './prompts.js';
import { getSettings, heavyProvider } from './settings.js';
import { attachmentsOf, cleanTitle, esXlsx, plantillaXlsxDe, coveredUrls, dedupeMaterials, isBoilerplate, isFileUrl, isHowTo, isInstructionsTitle, isLessonTitle, isWeekLesson, lessonMaterials, linkRoles, linksWithContext, normUrl, plantillaDe } from './materiales.js';

export { dedupeMaterials, lessonMaterials, normUrl };

// Version de la recoleccion de material: al cambiar las reglas, lo guardado con las
// anteriores se vuelve a reunir solo (sin llamadas al modelo, solo Canvas).
// 3 (06-10): la leccion de la semana entra tambien si la tarea la cita sin nombre ("this week's
// lesson material", "course reading"). 4 (13-10): y si dice "use the lesson" o la tarea trata
// del tema de la leccion (W06 Informative Essay ↔ "W06 Lesson: Perseverance").
export const MATERIALS_V = 5; // 5 (25-11): el Excel enlazado es plantilla y se lee
export const TASK_KINDS = new Set(['Tarea', 'Discusión', 'Cuestionario', 'Gathering']);
export const OUTLINE_KINDS = new Set(['Tarea', 'Discusión']);
const DAY = 864e5;

// Los enlaces que la tarea conoce: los del enunciado y los del material (con `deep`, tambien
// los que van dentro del texto de cada material: sirven para hacer clicables los nombres en
// Destacados, no para adjuntar mas material: una pagina enlaza a otras que la tarea no pide).
export function knownLinks(data, { deep = true } = {}) {
  const mats = data.materials || [];
  return [...linksOf(data.markdown), ...mats.map((m) => ({ text: m.title, url: m.download || m.url })), ...(deep ? mats.flatMap((m) => linksOf(m.text || '')) : [])]
    .filter((l) => l.text && l.text.length >= 4 && /^https?:/.test(l.url));
}

// Una pagina publica (Resource Center): se baja y se limpia igual que con Extraer. Si
// resulta ser un indice (una lista de enlaces, como "Learning Strategies"), se bajan
// tambien las paginas que enlaza: ese es el contenido de verdad.
export async function fetchExternal(url, title) {
  const page = await fetchPage(url, title);
  const lines = page.text.split('\n').filter((l) => l.trim());
  const linkLines = lines.filter((l) => /^\s*(?:[-*]|\d+\.)?\s*\[[^\]]+\]\([^)]+\)\s*$/.test(l));
  if (linkLines.length < 4 || linkLines.length / lines.length < 0.5) return [page];
  const host = new URL(url).host;
  const kids = linksOf(page.text).filter((l) => { try { return new URL(l.url).host === host && l.url !== url; } catch { return false; } }).slice(0, 20);
  return [{ ...page, kind: 'enlace', text: '', children: kids.map((k) => ({ title: k.text, url: k.url })) }];
}

// Es de archivo (Excel) cuando Canvas solo acepta xls/xlsx.
export function esArchivo(data) {
  const fmt = ((data.meta || []).find(([k]) => /formatos/i.test(k)) || [])[1] || '';
  return /\bxlsx?\b/i.test(String(fmt)) && !/\b(docx?|pdf)\b/i.test(String(fmt));
}

export const instructionsOf = (data) => (data.sections || []).find((x) => /instrucciones|consigna/i.test(x.title))?.body || '';
// Los profesores del curso, guardados al leer el curso en Canvas (canvas.js, courseName).
export async function profesDe(data) {
  const { courseNames = {} } = (await globalThis.chrome?.storage?.local?.get('courseNames').catch(() => null)) || {};
  return courseNames[data?.courseId]?.profes || [];
}

// ---------- 1. Material ----------

// Reune el material si falta o si la ultima vez quedo a medias (un tropiezo de red no
// convierte una tarea en "sin material" para siempre). Devuelve el parche guardado.
// Hace falta reunir el material: nunca se reunió, quedó a medias, cambiaron las reglas o la
// página (la reextracción pone `materialsV` a 0), o se reunió cuando la página aún no tenía
// contenido y ahora enlaza algo. Lo último pasó con el Gathering de W04: abierto el sábado
// antes de su semana, quedó sin material, y los Destacados salieron sin la agenda (23-09).
export function needsMaterials(data) {
  if (!TASK_KINDS.has(data.kind)) return false;
  if (!data.materials || data.materialsPartial || data.materialsV !== MATERIALS_V) return true;
  if (data.materials.length) return false;
  // Solo enlaces que dan material: ni ruido ni tareas o cuestionarios de Canvas (esos nunca
  // dan nada, y se volvería a reunir en cada apertura).
  return linkRoles(linksWithContext(data.markdown)).some((l) => l.role !== 'ruido' && (parseItemUrl(l.url)?.kind ?? 'pages') === 'pages');
}

// `force`: Rehacer, desde la vista. Los archivos que puso Daniel no salen de la página: se quedan.
export async function prepararMaterial(origin, data, force = false) {
  if (!TASK_KINDS.has(data.kind)) return null;
  if (!force && !needsMaterials(data)) return null;
  const got = await gatherMaterials(origin, data);
  const own = (data.materials || []).filter((m) => m.kind === 'adjunto');
  const patch = { materials: dedupeMaterials([...got.materials, ...own]), module: got.module, materialsPartial: got.errors?.length ? true : false, materialsErrors: got.errors || [], materialsV: MATERIALS_V };
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return patch;
}

// ---------- 2. Destacados (briefing) ----------

export function briefingInput(data) {
  // Solo el material principal: lo complementario (guias, FAQ) no lleva texto ni debe
  // colarse en "Preparar".
  return { title: data.title, kind: data.kind, markdown: data.markdown, links: linksOf(data.markdown), materials: (data.materials || []).filter((m) => !m.optional).map((m) => ({ kind: m.kind, title: m.title, text: m.text })) };
}

// El briefing de una tarea, sin streaming (para el segundo plano). La vista lo pide con
// streaming cuando no esta hecho, para que se vea aparecer.
export async function prepararBriefing(data) {
  // Solo tareas y discusiones: cuestionarios, Gathering y lecturas tienen su propio molde.
  if (!OUTLINE_KINDS.has(data.kind) || data.tramite || data.opcional) return null;
  if (data.briefing && data.briefingKind === 'task') return null;
  const settings = await getSettings();
  const r = await askAi({ kind: 'briefing', input: briefingInput(data), provider: heavyProvider(settings) });
  const text = String(r?.text || '').trim();
  if (!text) return null;
  const patch = { briefing: text, briefingKind: 'task' };
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return patch;
}

// ---------- 3. Lo que el briefing manda estudiar ----------

// Lo que el briefing manda estudiar en "Preparar" tiene que estar en el material (es lo
// que usa el desarrollo): las paginas de Canvas y del Resource Center que nombre se adjuntan.
// Devuelve true si anadio algo (y ya lo guardo).
export async function lessonsFromBriefing(data) {
  if (!TASK_KINDS.has(data.kind) || !data.briefing) return false;
  // La seccion que manda estudiar: "Preparar" en una tarea, "Repasa" en un cuestionario.
  const re = data.kind === 'Cuestionario'
    ? /Repasa\s*:?([\s\S]*?)(?:\n\**\s*Consejo\s*:|$)/i
    : /Preparar\s*:?([\s\S]*?)(?:\n\**\s*(?:Entregar|Ojo)\s*:|$)/i;
  const prep = re.exec(data.briefing)?.[1] || '';
  if (!prep.trim()) return false;
  // Candidatos: los enlaces conocidos y las paginas del modulo de la semana (el enunciado
  // puede nombrar la leccion sin enlazarla).
  const modulePages = (data.module?.pages || []).map((p) => ({ text: p.title, url: p.url }));
  const mention = (t) => new RegExp('(?<![\\w])' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])', 'i').test(prep);
  // Nunca guias de herramientas, FAQ, archivos ni pies de pagina: aunque Destacados los
  // nombre, no son material de estudio.
  const known = [...knownLinks(data, { deep: false }), ...modulePages].filter((l) => l.text && l.text.length >= 4 && mention(l.text) && !isHowTo(l.url, l.text) && !isFileUrl(l.url) && !isBoilerplate(l.url, l.text));
  data.materials = data.materials || [];
  const have = coveredUrls(data.materials);
  let added = false;
  for (const l of known) {
    if (have.has(normUrl(l.url))) continue;
    const ref = parseItemUrl(l.url);
    try {
      let ms = [];
      if (ref && ref.kind === 'pages') ms = await attachPage(ref.origin, ref.courseId, ref.id, l.url);
      else if (/^https:\/\/[^/]*byupathway\.(org|edu)\//.test(l.url)) ms = await fetchExternal(l.url, l.text);
      for (const m of ms) { data.materials.push(m); have.add(normUrl(m.url)); if (m.alias) have.add(normUrl(m.alias)); added = true; }
      const pg = (data.module?.pages || []).find((p) => normUrl(p.url) === normUrl(l.url));
      if (pg) pg.attached = true;
    } catch (err) { console.warn('[BYU Companion] no se pudo adjuntar', l.text, err?.message); }
  }
  if (added) { data.materials = dedupeMaterials(data.materials); await updateExtract(data.id, { materials: data.materials, module: data.module }); }
  return added;
}

// ---------- 4. Preguntas de Responder ----------

export const templateOf = (data) => (data.materials || []).find((m) => m.kind === 'plantilla' && m.download && !esXlsx(m)) || null;

export async function templateBytes(tpl) {
  if (fileBytes.has(tpl.download)) return fileBytes.get(tpl.download);
  const r = await fetch(tpl.download, { credentials: 'include' });
  if (!r.ok) throw new Error('La plantilla respondió ' + r.status);
  const buf = await r.arrayBuffer();
  fileBytes.set(tpl.download, buf);
  return buf;
}

// Los Word del material (plantilla, ejemplo) leidos con un lector anterior (docx.js, DOCX_V)
// se vuelven a leer del archivo: sin modelo y sin tocar lo demas; el español se rehace al
// verlo. No cuenta como material cambiado: los Destacados siguen valiendo.
const oldDocx = (m) => (m.kind === 'plantilla' || m.kind === 'ejemplo') && !!m.download && !!m.text && !/\.pdf$/i.test(m.title || '') && !esXlsx(m) && (m.docxV || 1) < DOCX_V;
export const needsDocx = (data) => (data.materials || []).some(oldDocx);
export async function upgradeDocx(data) {
  let changed = false;
  for (const m of (data.materials || []).filter(oldDocx)) {
    let buf;
    try { buf = await templateBytes(m); } catch { continue; } // sin red o sin sesion: la proxima vez
    const text = await docxToMarkdown(buf).catch(() => null); // un PDF de ejemplo se queda como esta
    if (text) { m.text = text.slice(0, MAX_TEXT); delete m.textEs; }
    m.docxV = DOCX_V;
    changed = true;
  }
  if (changed) await updateExtract(data.id, { materials: data.materials, materialsAt: data.materialsAt });
  return changed;
}

// Preguntas hechas con un detector de huecos anterior (docx.js, FIELDS_V): hay que mirar si
// los huecos siguen siendo los mismos.
// Tambien las preguntas abiertas de antes que no se contestaron: pasan al plan de juego (02-10);
// y un plan hecho con reglas anteriores que no se toco se rehace solo (03-10).
// Nada de eso si ya hay trabajo suyo: toques, haber pulsado Escribir, respuestas a preguntas de
// seguimiento, entregable o descarga (03-10, revision final).
const sinTrabajo = (data) => !data.campos && !data.filled && !data.juego?.medida && !(data.juego?.toques) && !(data.preguntas?.lista || []).some((q) => q.extra && String(data.respuestas?.[q.id] || '').trim());
// Si rehacerlo dio un plan que no pasa la revision (no un fallo de red), no se reintenta en cada apertura.
const planViejo = (data) => data.preguntas?.modo === 'juego' && ((data.preguntas.plan?.v || 0) < JUEGO_V || otroMaterial(data)) && (data.preguntas.planFallo || 0) < JUEGO_V && sinTrabajo(data);
// El plan se hizo con otras lecciones (06-10: W05 sin la leccion de la semana, sin ejemplos del curso).
const leccionesDe = (data) => lessonMaterials(data).filter((m) => m.text).map((m) => m.title);
const otroMaterial = (data) => !!data.preguntas?.plan && JSON.stringify(data.preguntas.plan.materiales ?? null) !== JSON.stringify(leccionesDe(data));
// Abiertas sin contestar pasan al juego una vez por version: si el juego no salio (el modelo dio
// un plan que no pasa), se quedan las abiertas y no se reintenta en cada apertura.
const abiertasAlJuego = (data) => !data.preguntas?.modo && !answered(data) && sinTrabajo(data) && (data.preguntas?.juegoV || 0) < JUEGO_V;
export const needsFieldsCheck = (data) => OUTLINE_KINDS.has(data.kind) && !data.tramite && !data.opcional && !esArchivo(data) && !!data.preguntas && data.preguntas.modo !== 'archivo' && ((data.preguntas.fieldsV || 1) < FIELDS_V || abiertasAlJuego(data) || planViejo(data));
const answered = (data) => data.preguntas?.modo !== 'juego' && Object.entries(data.respuestas || {}).some(([k, v]) => k !== '_previo' && String(v || '').trim());
const touched = (data) => data.preguntas?.modo === 'juego' ? (data.juego?.toques || 0) > 0 : answered(data);
const fieldsSig = (fs) => JSON.stringify((fs || []).map((f) => [f.type, f.label, f.hint || '']));

// Rehacer la semana (Daniel, 30-11: "cambiamos cómo se genera todo"): lo que hizo la IA se olvida
// para que la preparación lo haga otra vez con las reglas de ahora. Nunca su trabajo: respuestas,
// entregable, nota, adjuntos, lo quitado o incluido en Material, las transcripciones de video. Las
// preguntas de Responder, solo si no empezó. Devuelve el parche que hay que guardar.
export function olvidarGenerado(data) {
  const patch = { briefing: '', briefingKind: '', briefingAt: 0, short: '', leadBrief: '', prepAt: 0 };
  if (OUTLINE_KINDS.has(data.kind) && data.preguntas && !touched(data) && sinTrabajo(data) && !data.archivo) patch.preguntas = null;
  return patch;
}

// Las preguntas salen de los campos de la plantilla (o los define el modelo si no hay),
// de la rubrica y del material. Devuelve el parche guardado, o null si ya estaban.
// Si se hicieron con un detector anterior y los huecos cambiaron, se rehacen solas mientras
// no haya respuestas (W05 Managing Finances preguntaba por dos instrucciones del Excel); con
// respuestas se quedan como estan (al generar, los campos se leen de nuevo de la plantilla).
export async function prepararPreguntas(data, { force = false } = {}) {
  if (!OUTLINE_KINDS.has(data.kind) || data.tramite || data.opcional) return null;
  if (esArchivo(data)) return prepararPreguntasArchivo(data, { force });
  const tpl = templateOf(data);
  let fields = null;
  if (data.preguntas && data.preguntas.modo !== 'archivo' && !force) {
    if (!needsFieldsCheck(data)) return null;
    const enteras = abiertasAlJuego(data) || planViejo(data); // se rehacen enteras
    if (!enteras) {
      if (tpl && !touched(data) && sinTrabajo(data)) {
        fields = await docxFields(await templateBytes(tpl)).catch(() => null);
        if (!fields) return null; // sin red: se mira la proxima vez
      }
      if (!fields || fieldsSig(fields) === fieldsSig(data.preguntas.fields)) {
        data.preguntas = { ...data.preguntas, fieldsV: FIELDS_V };
        await updateExtract(data.id, { preguntas: data.preguntas });
        return null;
      }
    }
  }
  if (!fields) fields = tpl ? await docxFields(await templateBytes(tpl)) : [];
  const settings = await getSettings();
  const sample = (data.materials || []).find((m) => m.kind === 'ejemplo')?.text || '';
  const materials = lessonMaterials(data);
  // El plan de juego; si el modelo no da uno que pase la revision, las preguntas de antes. Si
  // se estaba rehaciendo un plan viejo y falla, se queda el que habia: sin red, se reintenta
  // la proxima vez; con un plan que no pasa, se anota para no pagar otra llamada en cada apertura.
  const viejo = !force && planViejo(data);
  const antes = data.preguntas?.at || 0;
  let red = false;
  const juego = await planDeJuego(data, fields, settings, { sample, materials, force }).catch((err) => { red = true; console.warn('[BYU Companion] plan de juego:', err?.message); return null; });
  if (juego) return juego;
  if (viejo) {
    // La marca va sobre lo guardado y solo si nadie guardo algo mas nuevo entretanto (Que toca
    // trabaja con una copia que puede ser vieja). Con ella se sella fieldsV: no se relee la plantilla.
    if (!red) {
      const ahora = await getExtract(data.id).catch(() => null);
      if (ahora?.preguntas && (ahora.preguntas.at || 0) === antes && sinTrabajo(ahora)) {
        data.preguntas = { ...ahora.preguntas, planFallo: JUEGO_V, fieldsV: FIELDS_V };
        await updateExtract(data.id, { preguntas: data.preguntas });
      }
    }
    return null;
  }
  const r = await askAiOnce('preguntas:' + data.id, { kind: 'preguntas', input: { task: data.title, instructions: instructionsOf(data), rubric: data.rubric || [], fields, sample, materials, adjuntos: attachmentsOf(data) }, provider: heavyProvider(settings) });
  const j = parseJson(r?.text || '');
  if (!j?.preguntas?.length) throw new Error('El modelo no devolvió preguntas.');
  if (!fields.length) fields = (j.campos || []).filter((f) => f?.id && f?.label).map((f) => ({ id: String(f.id), type: ['inline', 'table'].includes(f.type) ? f.type : 'block', label: String(f.label), hint: '' }));
  if (!fields.length) fields = [{ id: 'c1', type: 'block', label: 'Texto de la tarea', hint: '' }];
  const lista = j.preguntas.map((q, k) => ({ id: String(q.id || 'q' + (k + 1)), texto: String(q.texto || '').trim(), campos: Array.isArray(q.campos) ? q.campos.map(String) : [], pista: String(q.pista || '').trim(), ejemplo: String(q.ejemplo || '').trim() })).filter((q) => q.texto);
  const patch = { preguntas: { fields, lista, derivados: Array.isArray(j.derivados) ? j.derivados.map(String) : [], at: Date.now(), fieldsV: FIELDS_V, juegoV: JUEGO_V }, respuestas: data.respuestas || {} };
  const guardado = await yaGuardado(data, antes, force);
  if (guardado) return guardado;
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return patch;
}

// Mientras el modelo pensaba, otra pestana (o Que toca, con una copia vieja) pudo guardar un plan
// mas nuevo, o Daniel pudo trabajar (tocar, contestar, escribir): entonces se queda lo guardado y
// no se pisa. "Rehacer" (force) solo cede ante un plan guardado mas nuevo: lo elegido se pierde a
// proposito (lo confirmo).
async function yaGuardado(data, antes, force) {
  const ahora = await getExtract(data.id).catch(() => null);
  if (!ahora?.preguntas) return null;
  const nuevo = (ahora.preguntas.at || 0) > antes;
  const trabajo = !sinTrabajo(ahora) || (ahora.preguntas.modo !== 'juego' && answered(ahora));
  if (!nuevo && (force || !trabajo)) return null;
  const guardado = { preguntas: ahora.preguntas, respuestas: ahora.respuestas || {}, juego: ahora.juego || null };
  Object.assign(data, guardado);
  return guardado;
}

// El plan de juego (02-10): las decisiones de Daniel como piezas que se tocan (core/juego.js).
// Lo que ya contesto con las preguntas de antes no se pierde: entra como "lo que ya dijo".
async function planDeJuego(data, fields, settings, { sample, materials, force = false }) {
  const antes = data.preguntas?.at || 0;
  const historial = await historialDe(data);
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  const sinPlantilla = !fields.length;
  // Lo que dijo con sus palabras no se pierde al rehacer (las preguntas abiertas contestadas o, de un
  // plan de juego, sus experiencias, frases, notas y respuestas de seguimiento) y el plan nuevo se
  // hace sobre ello (13-10: al rehacer, el plan recomendaba otra cosa y el redactor recibia las dos).
  const suyo = data.preguntas?.modo === 'juego' ? respuestasDe({ ...data, respuestas: { ...(data.respuestas || {}), _previo: '' } }) : '';
  const previo = data.preguntas && !data.preguntas.modo ? respuestasDe(data) : [String(data.respuestas?._previo || ''), suyo].filter((x) => x.trim()).join('\n\n');
  const conocidos = conocidosDe(data, settings, await profesDe(data));
  const pedir = async (faltan = []) => {
    const r = await askAiOnce('juego:' + data.id, { kind: 'juego', input: { task: data.title, instructions: instructionsOf(data), rubric: data.rubric || [], fields: sinPlantilla ? [] : fields, sample, materials, adjuntos: attachmentsOf(data), historial, studentName: settings.studentName || '', today, faltan, previo, plantilla: plantillaDe(data), conocidos }, provider: heavyProvider(settings) });
    const j = parseJson(r?.text || '');
    if (!j) return null;
    let fs = fields;
    if (sinPlantilla) fs = (j.campos || []).filter((f) => f?.id && f?.label).map((f) => ({ id: String(f.id), type: ['inline', 'table'].includes(f.type) ? f.type : 'block', label: String(f.label), hint: '' }));
    if (!fs.length) fs = [{ id: 'c1', type: 'block', label: 'Texto de la tarea', hint: '' }];
    const plan = validarPlan(j, fs, data.rubric || [], { historial: [...historial, { texto: previo }], lecciones: materials });
    return plan ? { plan, fs } : null;
  };
  let hecho = await pedir();
  if (!hecho) return null;
  // Red de seguridad (13-10, W06): un plan que deja sin tarjeta un parrafo principal obliga a
  // Generar a preguntarle en frio. Se pide otro una vez, diciendole cuales faltan; gana el que
  // deja menos sin cubrir.
  const faltan = sinCubrir(hecho.plan, hecho.fs);
  if (faltan.length) {
    const otro = await pedir(faltan.map((f) => `${f.id} (${f.label})`)).catch(() => null);
    if (otro && sinCubrir(otro.plan, otro.fs).length < faltan.length) hecho = otro;
  }
  const { plan } = hecho;
  fields = hecho.fs;
  plan.historial = historial.map((h) => h.titulo); // para revisar despues de donde salio lo "tuyo"
  plan.materiales = leccionesDe(data); // si cambian (llega la leccion), el plan se rehace mientras no haya trabajo suyo
  const valores = valoresIniciales(plan);
  const lista = plan.tarjetas.map((t) => ({ id: t.id, texto: t.titulo, campos: t.campos }));
  if (plan.dados.length) lista.push({ id: 'dados', texto: 'Ya puesto', campos: plan.dados.flatMap((d) => d.campos) });
  // Siempre: una tarjeta que queda sin nada elegido manda sus campos aqui (componer).
  lista.push({ id: 'libres', texto: 'Desde la lección', campos: plan.libres || [] });
  const respuestas = { ...componer(plan, valores), ...(previo ? { _previo: previo } : {}) };
  const patch = { preguntas: { modo: 'juego', fields, plan, lista, at: Date.now(), fieldsV: FIELDS_V }, respuestas, juego: { valores, toques: 0, segundos: 0 } };
  const guardado = await yaGuardado(data, antes, force);
  if (guardado) return guardado;
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return patch;
}

// Tarea de archivo (Excel): las 0-3 decisiones de Daniel y las pestanas del libro.
// Con plantilla de Excel (25-11) las preguntas salen de la plantilla tal como la veria Daniel: solo
// lo que decide el (o su equipo); lo demas lo hace la plantilla o lo fijan los pasos.
export const preguntasXlsxViejas = (data) => !!plantillaXlsxDe(data) && data.preguntas?.modo === 'archivo' && (data.preguntas.plantilla || 0) < PLANTILLA_XLSX_V;
export async function prepararPreguntasArchivo(data, { force = false } = {}) {
  if (data.preguntas?.modo === 'archivo' && !force && !preguntasXlsxViejas(data)) return null;
  const mats = (data.materials || []).filter((m) => m.text && !esXlsx(m));
  const named = mats.filter((m) => /instruction|instrucci/i.test(m.title || ''));
  const steps = (named.length ? named : mats).sort((a, b) => b.text.length - a.text.length)[0]?.text || '';
  const settings = await getSettings();
  const tpl = plantillaXlsxDe(data);
  if (tpl) {
    const libro = await leerXlsx(await templateBytes(tpl));
    const historial = await historialDe(data).catch(() => []);
    const r = await askAiOnce('preguntas:' + data.id, { kind: 'preguntas-xlsx', input: { task: data.title, instructions: instructionsOf(data), steps, rubric: data.rubric || [], studentName: settings.studentName || '', vista: vistaPlantilla(libro).texto, historial }, provider: heavyProvider(settings) });
    const j = parseJson(r?.text || '');
    if (!j) throw new Error('El modelo no respondió en el formato esperado.');
    const lista = (j.preguntas || []).map((q, k) => ({ id: String(q.id || 'q' + (k + 1)), texto: String(q.texto || '').trim(), sugerencia: String(q.sugerencia || '').trim() })).filter((q) => q.texto);
    const patch = { preguntas: { modo: 'archivo', plantilla: PLANTILLA_XLSX_V, fields: [], lista, hojas: [], nota: String(j.nota || '').trim(), at: Date.now() }, respuestas: data.respuestas || {} };
    Object.assign(data, patch);
    await updateExtract(data.id, patch);
    return patch;
  }
  const r = await askAiOnce('preguntas:' + data.id, { kind: 'preguntas-archivo', input: { task: data.title, instructions: instructionsOf(data), steps, rubric: data.rubric || [], studentName: settings.studentName || '' }, provider: heavyProvider(settings) });
  const j = parseJson(r?.text || '');
  if (!j) throw new Error('El modelo no respondió en el formato esperado.');
  const lista = (j.preguntas || []).map((q, k) => ({ id: String(q.id || 'q' + (k + 1)), texto: String(q.texto || '').trim(), sugerencia: String(q.sugerencia || '').trim() })).filter((q) => q.texto);
  const hojas = (j.hojas || []).map((h) => String(h).trim()).filter(Boolean).slice(0, 6);
  const patch = { preguntas: { modo: 'archivo', fields: [], lista, hojas, nota: String(j.nota || '').trim(), at: Date.now() }, respuestas: data.respuestas || {} };
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return patch;
}

// ---------- 5a. Lecturas y devocionales ----------
// Lo que la vista de una lectura hacía al abrirla (la transcripción del discurso, "Para
// estudiar", Destacados y versión corta), aquí sin DOM para que Qué toca lo deje hecho
// antes (2026-09-22: "W04 Lesson: Thinking Errors" se generaba al abrirla).

// La página del devocional en Canvas solo enlaza el video; el texto vive en
// byupathway.edu/speech/… dentro de #transcript. Se trae una vez, se guarda con la lectura
// y los Destacados se hacen sobre el mensaje. Devuelve true si lo añadió.
// Una reextracción de Canvas conservaba la ficha (`transcript`) pero perdía el texto, y como
// la ficha estaba, no se volvía a traer: los Destacados y la versión corta del W04 Devotional
// salieron sin el discurso (22-09). Ahora se mira que el texto esté, no la ficha.
export const hasTranscript = (data) => (data.sections || []).some((x) => /^Transcripción:/.test(x.title || ''));
// "“You Belong in the Light of Christ”" → sin comillas (la vista pone las suyas).
export const cleanTalkTitle = (t) => String(t || '').replace(/\s+/g, ' ').trim().replace(/^[“"«]+|[”"»]+$/g, '').trim();
// Nombre y cargo que la página pone en dos bloques y el texto juntaba ("Patrick KearonQuorum…").
export const cleanSpeaker = (s) => String(s || '').replace(/([a-z.])(Quorum|Presiding|President|Presidency|First Presidency|Seventy|General|Relief Society|Young|Primary|Sunday School|BYU|Church|Commissioner)/g, '$1, $2').replace(/\s+/g, ' ').trim();
// "https://www.byupathway.edu/https:/byu-pathway.brightspotcdn.com/…/spa-….pdf" → la real.
export function speechPdfUrl(href, base) {
  if (!href) return '';
  const m = /https?:\/{1,2}([^/]*brightspotcdn\.com\/.+)$/i.exec(href);
  if (m) return 'https://' + m[1];
  try { return new URL(href, base).href; } catch { return ''; }
}
export const wwwSpeech = (u) => String(u || '').replace(/^https?:\/\/byupathway\.(edu|org)\//i, 'https://www.byupathway.$1/');
export async function prepararTranscripcion(data) {
  if (data.transcript && hasTranscript(data)) return false;
  let url = data.transcript?.url || (linksOf(data.markdown).find((l) => /byupathway\.(edu|org)\/speech\//i.test(l.url)) || {}).url;
  // Sin enlace directo (Canvas suele enlazar solo el índice de discursos): se localiza el
  // discurso por el nombre del video incrustado.
  if (!url) url = await speechFromVideo(data).catch((err) => { console.warn('[BYU Companion] discurso por video:', err?.message); return ''; });
  if (!url) return false;
  // Siempre con www (28-11): Canvas enlazó el W06 Devotional como https://byupathway.edu/speech/… y
  // el certificado del dominio sin www está caducado: la descarga fallaba y la versión corta salía
  // con solo el título y el enlace.
  url = wwwSpeech(url.replace(/#.*$/, ''));
  try {
    const r = await fetch(url, { credentials: 'omit' });
    if (!r.ok) throw new Error(`respondió ${r.status}`);
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    const box = doc.querySelector('#transcript') || doc.querySelector('main') || doc.body;
    // La traducción oficial al español (PDF, en la fila "view or print this speech in…"): la
    // vista en español usa ese texto en vez de traducir (Daniel, 22-09: los devocionales ya
    // vienen traducidos, y bien). La dirección viene mal formada ("…edu/https:/byu-pathway…").
    const esHref = [...doc.querySelectorAll('a')].find((a) => /^(spanish|español)$/i.test(a.textContent.trim()))?.getAttribute('href') || '';
    const esPdf = speechPdfUrl(esHref, url);
    // Fuera la fila "You can view or print this speech in…" y sus enlaces a PDF.
    for (const h of box.querySelectorAll('h3')) if (/view or print/i.test(h.textContent)) { h.nextElementSibling?.remove(); h.remove(); }
    const text = htmlToMarkdown(box, url).slice(0, 60000);
    if (text.split(/\s+/).length < 150) return false;
    const title = cleanTalkTitle(doc.querySelector('h1')?.textContent || 'Devocional');
    // Nombre y cargo por separado (la ficha los pone en dos bloques); si la página cambia de
    // forma, el primer bloque de autor con sus partes separadas por coma.
    // El cargo va DENTRO del bloque del nombre: el nombre es su primer <span>.
    const role = (doc.querySelector('.SpeechPage-authorTitle')?.textContent || '').replace(/\s+/g, ' ').trim();
    const nameEl = doc.querySelector('.SpeechPage-authorName');
    const name = ((nameEl?.querySelector('span') || nameEl)?.textContent || '').replace(role, '').replace(/\s+/g, ' ').trim();
    const box2 = name ? null : doc.querySelector('[class*="speaker"], [class*="author"], .SpeechPage-byline');
    const leaves = box2 ? [...box2.querySelectorAll('*')].filter((e) => !e.children.length).map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
    const speaker = name ? [name, role].filter(Boolean).join(', ') : (leaves.length ? leaves.join(', ') : cleanSpeaker(box2?.textContent || ''));
    data.transcript = { title, speaker, url };
    const section = { title: `Transcripción: “${title}”${speaker ? ' — ' + speaker : ''}`, body: text };
    if (esPdf) {
      try {
        const r2 = await fetch(esPdf);
        if (r2.ok) { const es = (await pdfToText(await r2.arrayBuffer(), 40)).trim(); if (es.split(/\s+/).length >= 150) section.es = es; }
      } catch (err) { console.warn('[BYU Companion] discurso en español:', err?.message); }
    }
    data.sections = [...(data.sections || []), section];
    data.markdown = data.markdown.trimEnd() + `\n\n---\n\n## ${section.title}\n\n${text}\n`;
    // El briefing anterior se hizo sin el mensaje: se rehace.
    data.briefing = ''; data.briefingKind = ''; data.short = '';
    await updateExtract(data.id, { transcript: data.transcript, sections: data.sections, markdown: data.markdown, briefing: '', briefingKind: '', short: '' });
    return true;
  } catch (err) { console.warn('[BYU Companion] transcripción del devocional:', err?.message); return false; }
}

// El video del devocional es un reproductor Brightcove: su API da el nombre del video
// ('Devotional: "Finding Your Own Sacred Grove" – September 4, 2026'); el título entre
// comillas es la dirección del discurso en byupathway.edu/speech/….
export async function speechFromVideo(data) {
  let html = '';
  const ref = parseItemUrl(data.url);
  if (ref && ref.kind === 'pages') html = (await api(ref.origin, `/courses/${ref.courseId}/pages/${decodeURIComponent(ref.id)}`)).body || '';
  const m = /players\.brightcove\.net\/(\d+)\/([\w-]+)\/index\.html\?[^"']*videoId=(\d+)/.exec(html);
  if (!m) return '';
  const [, account, player, videoId] = m;
  const js = await (await fetch(`https://players.brightcove.net/${account}/${player}/index.min.js`)).text();
  const pk = /policyKey\s*[:=]\s*["']([^"']+)["']/.exec(js)?.[1];
  if (!pk) return '';
  const v = await (await fetch(`https://edge.api.brightcove.com/playback/v1/accounts/${account}/videos/${videoId}`, { headers: { Accept: `application/json;pk=${pk}` } })).json();
  const quoted = /[“"]([^”"]+)[”"]/.exec(v.name || '')?.[1] || v.name || '';
  const slug = quoted.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) return '';
  const direct = `https://www.byupathway.edu/speech/${slug}`;
  const r = await fetch(direct, { method: 'HEAD' }).catch(() => null);
  if (r && r.ok) return direct;
  // Si la dirección no es exactamente el título, se busca en el índice de discursos.
  const idx = await (await fetch('https://www.byupathway.edu/speeches')).text();
  const words = slug.split('-').filter((w) => w.length > 3);
  const cands = [...new Set([...idx.matchAll(/href="(https:\/\/www\.byupathway\.edu\/speech\/[^"#?]+)"/g)].map((x) => x[1]))];
  const best = cands.map((u) => ({ u, n: words.filter((w) => u.includes(w)).length })).sort((a, b) => b.n - a.n)[0];
  return best && best.n >= Math.max(2, words.length - 1) ? best.u : '';
}

// Lo que la IA lee de una lectura: la página y las lecciones incrustadas que siguen en
// "Para estudiar" (una quitada con la x no entra en Destacados ni en la versión corta).
export function keptLessons(data) {
  const out = new Set((data.materials || []).filter((m) => m.optional).map((m) => normUrl(m.url)));
  return (data.lessons || []).filter((l) => !out.has(normUrl(l.url)));
}
export function readingText(data) {
  const kept = new Set(keptLessons(data));
  const out = new Set((data.lessons || []).filter((l) => !kept.has(l)).map((l) => l.title));
  if (!out.size) return data.markdown;
  const head = data.markdown.split(/\n---\n/)[0];
  const parts = (data.sections || []).filter((x) => !out.has(x.title));
  return [head, ...parts.map((x) => `## ${x.title}\n\n${x.body}`)].join('\n\n---\n\n');
}

// Los enlaces que trae la lectura. Arriba solo el material de estudio (páginas del curso,
// lecciones del Resource Center); el resto, plegado; el ruido (escrituras sueltas,
// transcripciones, "Video Source", direcciones a pelo), fuera.
export const NOISE = /^(https?:\/\/|www\.)|video source|^\(?(?:\d\s)?[A-Z][a-z]+\.?\s\d+:\d+|^d&c\s|^\(|\)$|^(here|click here|link|source)$/i;

export function studyLink(url) {
  if (isBoilerplate(url) || isFileUrl(url)) return false;
  const ref = parseItemUrl(url);
  if (ref) return true;
  try {
    const u = new URL(url);
    if (!/^resourcecenter\.byupathway\.(org|edu)$/.test(u.host)) return false;
    const segs = u.pathname.split('/').filter(Boolean);
    // Una lección tiene ruta propia; la portada, las secciones y las FAQ de Canvas no.
    return segs.length >= 1 && !/^(faqs|canvas|search)$/i.test(segs[0]) && !(segs.length === 1 && /^(writing|math|language|skills|tutoring)$/i.test(segs[0]));
  } catch { return false; }
}

// "Para estudiar" de una lectura: solo los enlaces de la propia página de Canvas
// ("Contenido"); los de las lecciones incrustadas (escrituras, videos del Resource Center)
// no son material de esta página. Se guarda en el extracto y se devuelve.
export async function readingMaterials(data) {
  const own = (data.sections || []).find((x) => x.title === 'Contenido')?.body || data.markdown;
  const self = isLessonTitle(data.title);
  const seen = new Set();
  const cands = [];
  for (const l of linkRoles(linksWithContext(own))) {
    if (l.text.length < 4 || l.text.length > 120 || NOISE.test(l.text) || normUrl(l.url) === normUrl(data.url) || seen.has(normUrl(l.url))) continue;
    // El discurso de un devocional ya está en la página (transcripción): su enlace no es material.
    if (/byupathway\.(edu|org)\/speech\//i.test(l.url)) continue;
    let role = l.role;
    if (role === 'ruido') continue;
    // En una preparación, la lección de la semana es una mención (ya es la primera lectura
    // de la semana); las prácticas y lo que no es de estudio (escrituras, videos, guías)
    // van a un clic.
    if (!self && (isWeekLesson(l.url) || isLessonTitle(l.text))) role = 'complementario';
    if (/\bpractice\b/i.test(l.text) || /\boptional\b/i.test(l.text)) role = 'complementario';
    if (/^(Cuestionario|Tarea|Discusión)$/.test(kindOfUrl(l.url))) role = 'complementario'; // se hace, no se estudia
    const file = isFileUrl(l.url) || /\/files\/\d+/.test(l.url);
    if (!file && !studyLink(l.url)) role = 'complementario';
    seen.add(normUrl(l.url));
    cands.push({ kind: file ? 'archivo' : 'enlace', label: file ? 'Archivo' : kindOfUrl(l.url), title: cleanTitle(l.text), url: l.url, text: '', optional: role === 'complementario' });
  }
  // Los del Resource Center se abren una vez: si alguno es un índice (Learning
  // Strategies), se despliega en sus lecturas.
  const rc = cands.filter((m) => !m.optional && m.kind === 'enlace' && /resourcecenter\.byupathway/.test(m.url)).slice(0, 6);
  const got = await Promise.allSettled(rc.map((m) => fetchExternal(m.url, m.title)));
  got.forEach((g, i) => { if (g.status === 'fulfilled' && g.value[0]?.children?.length) { const k = cands.indexOf(rc[i]); if (k >= 0) cands[k] = { ...cands[k], children: g.value[0].children, text: '' }; } });
  data.materials = dedupeMaterials(cands);
  data.materialsV = MATERIALS_V;
  await updateExtract(data.id, { materials: data.materials, materialsV: MATERIALS_V, readLinks: null });
  return data.materials;
}

export const readingBriefRequest = (data, settings) => ({ kind: 'reading-brief', input: { title: data.title, markdown: readingText(data), lessons: keptLessons(data).map((l) => l.title) }, provider: heavyProvider(settings) });
export const readingShortRequest = (data, settings) => ({ kind: 'reading-short', input: { title: data.title, markdown: readingText(data) }, provider: heavyProvider(settings) });

// "Tipo: preparación" en los Destacados de una lectura: una página puente.
export const isPrepBrief = (text) => /prepar/i.test(/^\**\s*Tipo\s*:?\**\s*:?\s*(.*)$/im.exec(String(text || ''))?.[1] || '');
// Sin versión corta: una pasarela sin lecciones dentro (no enseña contenido propio) y unas
// instrucciones paso a paso (se leen enteras: un paso que falta es un punto menos).
export const needsShort = (data) => !isInstructionsTitle(data.title) && !(isPrepBrief(data.briefing) && !(data.lessons || []).length);

// La versión corta, reparada sin modelo: cada imagen vuelve a la sección ("## ") donde está
// en el original, justo tras su primer párrafo (el modelo a veces la dejaba al final de la
// sección anterior, antes del título de la suya: W04 Writing Prep, "Fuente", 22-09). Las
// secciones se emparejan por orden (el prompt pide los mismos títulos en el mismo orden;
// aquí van traducidos) y solo si hay tantas en un lado como en el otro: si el modelo quitó o
// juntó alguna, no se toca nada (mover a ciegas sería peor).
// Lo que devuelve el modelo, con las direcciones reales de las imagenes en lugar de img-N.
export const finishShort = (text, data) => restoreImages(text, shortSource({ title: data.title, markdown: readingText(data) }));

// Direcciones de imagen que el modelo copio mal (versiones cortas guardadas antes de img-N):
// se cambian por la del original con el mismo texto alternativo o, si no, por la mas
// parecida (distancia de edicion menor que el 10 % de su largo). Si nada se parece, se deja.
function lev(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}
export function fixImageUrls(short, data) {
  const source = shortSource({ title: data.title, markdown: readingText(data) });
  const urls = imageUrls(source);
  if (!urls.length) return short;
  const known = new Set(urls);
  const byAlt = new Map([...source.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)].map((m) => [m[1].trim(), m[2]]));
  return String(short || '').replace(/(!\[([^\]]*)\])\(([^)\s]+)\)/g, (m, whole, alt, url) => {
    if (known.has(url)) return m;
    const ref = /^img-(\d+)$/.exec(url);
    if (ref && urls[ref[1] - 1]) return `${whole}(${urls[ref[1] - 1]})`;
    if (byAlt.has(alt.trim())) return `${whole}(${byAlt.get(alt.trim())})`;
    let best = null;
    let bestD = Infinity;
    for (const u of urls) { const d = lev(url, u); if (d < bestD) { bestD = d; best = u; } }
    return best && bestD <= url.length * 0.1 ? `${whole}(${best})` : m;
  });
}

// Devocional (02-12, Daniel: "el encabezado no se ve clarito"): el modelo copia los títulos de las
// secciones del original, "## Devocional W06" (vacía) y "## Transcripción: «Título» — Orador, cargo".
// Queda "## Título" y, debajo, el orador en cursiva. Sin modelo; también para lo ya generado.
export function cabeceraCorta(short, data) {
  if (!data?.transcript) return short;
  const lines = String(short || '').split('\n');
  const sig = (i) => { let k = i + 1; while (k < lines.length && !lines[k].trim()) k++; return lines[k] || ''; };
  const i0 = lines.findIndex((l) => l.trim());
  if (i0 >= 0 && /^##\s*Devocional\b/i.test(lines[i0]) && /^##\s/.test(sig(i0))) { lines.splice(i0, 1); while (lines[i0] !== undefined && !lines[i0].trim()) lines.splice(i0, 1); }
  const j = lines.findIndex((l) => /^##\s*Transcripci[óo]n\b/i.test(l));
  if (j >= 0 && j < 6) {
    const m = /^##\s*Transcripci[óo]n\s*:?\s*[«“"]?\s*(.+?)\s*[»”"]?\s*(?:[—–-]\s+(.+))?$/i.exec(lines[j].trim());
    const quien = m?.[2]?.trim();
    if (m) lines.splice(j, 1, `## ${m[1].trim()}`, ...(quien ? ['', `*${quien.charAt(0).toUpperCase() + quien.slice(1)}*`] : []));
  }
  return lines.join('\n');
}

export function repairShort(short, data) {
  return cabeceraCorta(repararImagenes(short, data), data);
}

function repararImagenes(short, data) {
  short = fixImageUrls(short, data);
  const blocks = (md) => {
    const out = [[]];
    for (const line of String(md || '').split('\n')) { if (/^## /.test(line)) out.push([line]); else out[out.length - 1].push(line); }
    return out;
  };
  const dst = blocks(short);
  if (dst.length < 3) return short;
  const src = [shortSource(data), shortSource(data, { legacy: true })].map(blocks).find((b) => b.length === dst.length);
  if (!src) return short;
  const img = (line) => /^!\[[^\]]*\]\(([^)\s]+)/.exec(String(line).trim())?.[1] || '';
  const home = new Map();
  src.forEach((b, i) => { for (const l of b) { const u = img(l); if (u && !home.has(u)) home.set(u, i); } });
  const moving = [];
  dst.forEach((b, i) => {
    for (let k = b.length - 1; k >= 1; k--) {
      const j = home.get(img(b[k]));
      if (j != null && j !== i && j > 0 && i > 0) { moving.unshift({ to: j, line: b[k] }); b.splice(k, 1); }
    }
  });
  if (!moving.length) return short;
  for (const b of new Set(moving.map((m) => m.to))) {
    const lines = moving.filter((m) => m.to === b).map((m) => m.line);
    const blk = dst[b];
    // Tras el primer párrafo de la sección (o tras el título si no hay texto).
    let at = 1;
    while (at < blk.length && !blk[at].trim()) at++;
    while (at < blk.length && blk[at].trim()) at++;
    blk.splice(at, 0, '', ...lines.flatMap((l, n) => (n ? ['', l] : [l])));
  }
  const parts = dst.map((b) => b.join('\n'));
  // El bloque de antes del primer "## " solo existe si la version corta empezaba con texto.
  return (dst[0].length ? parts[0] + '\n' : '') + parts.slice(1).join('\n');
}

// La lectura lista para abrirla: transcripción (devocional), "Para estudiar", Destacados y
// versión corta. Cada paso solo si falta. Devuelve true si hizo algo.
export async function prepararLectura(data) {
  if (data.kind !== 'Lectura' && data.kind !== 'Devocional') return false;
  let did = await prepararTranscripcion(data);
  if (!Array.isArray(data.materials) || data.materialsV !== MATERIALS_V) { await readingMaterials(data); did = true; }
  const settings = await getSettings();
  if (!(data.briefing && data.briefingKind === 'reading')) {
    const text = String((await askAi(readingBriefRequest(data, settings)))?.text || '').trim();
    if (!text) return did;
    Object.assign(data, { briefing: text, briefingKind: 'reading', short: '' });
    await updateExtract(data.id, { briefing: text, briefingKind: 'reading', short: '' });
    did = true;
  }
  if (!data.short && needsShort(data)) {
    const text = finishShort(String((await askAi(readingShortRequest(data, settings)))?.text || '').trim(), data);
    if (text) { data.short = text; await updateExtract(data.id, { short: text }); did = true; }
  }
  return did;
}

// ---------- 5b. Cuestionarios y Gathering ----------

// Qué evalúa el cuestionario y con qué se repasa (sus lecciones las adjunta después
// `lessonsFromBriefing`, por la sección "Repasa").
export const quizBriefRequest = (data, settings) => ({ kind: 'quiz-brief', input: { title: data.title, markdown: data.markdown, materials: (data.materials || []).filter((m) => m.text).map((m) => ({ title: m.title, text: m.text })) }, provider: heavyProvider(settings) });
export async function prepararQuizBrief(data) {
  if (data.kind !== 'Cuestionario' || data.tramite || data.opcional || (data.briefing && data.briefingKind === 'quiz')) return false;
  const text = String((await askAi(quizBriefRequest(data, await getSettings())))?.text || '').trim();
  if (!text) return false;
  Object.assign(data, { briefing: text, briefingKind: 'quiz' });
  await updateExtract(data.id, { briefing: text, briefingKind: 'quiz' });
  return true;
}

// La agenda del Gathering vive en el Resource Center: se lee una vez para los Destacados.
export const agendaOf = (data) => (data.materials || []).find((m) => m.agenda) || (data.materials || []).find((m) => /agenda/i.test(m.title || '') && !/\.pdf$/i.test(m.title || ''));
export async function prepararAgenda(data) {
  const m = (data.materials || []).find((x) => x.agenda && !x.text);
  if (!m) return false;
  const page = await fetchPage(m.url, m.title);
  m.text = page.text; m.kind = 'leccion';
  await updateExtract(data.id, { materials: data.materials });
  return true;
}
export const gatheringBriefRequest = (data, settings) => ({ kind: 'gathering-brief', input: { title: data.title, markdown: data.markdown, agenda: agendaOf(data)?.text || '', links: linksOf(data.markdown) }, provider: heavyProvider(settings) });
// Unos Destacados hechos sin la agenda (aún no se podía leer) se rehacen en cuanto está.
export const gatheringBriefStale = (data) => !!(data.briefing && data.briefingKind === 'gathering' && !data.briefAgenda && agendaOf(data)?.text);
export async function prepararGatheringBrief(data) {
  if (data.kind !== 'Gathering') return false;
  await prepararAgenda(data).catch((err) => console.warn('[BYU Companion] agenda:', err?.message));
  if (data.briefing && data.briefingKind === 'gathering' && !gatheringBriefStale(data)) return false;
  const text = String((await askAi(gatheringBriefRequest(data, await getSettings())))?.text || '').trim();
  if (!text) return false;
  const patch = { briefing: text, briefingKind: 'gathering', briefAgenda: !!agendaOf(data)?.text };
  Object.assign(data, patch);
  await updateExtract(data.id, patch);
  return true;
}

// ---------- 5. Todo junto, para el segundo plano ----------

// Prepara un elemento pendiente de Que toca: extracto (si no hay uno reciente), material,
// Destacados de su tipo, lo que esos Destacados mandan estudiar, preguntas (tareas) y
// version corta (lecturas). Marca `prepAt` y `prepV` para no repetir en el dia. Nunca muestra
// nada; si algo falla, se apunta en `prepError` y se reintenta otro dia.
// PREP_V 2 (2026-09-22): antes solo tareas y discusiones quedaban completas; lecturas,
// devocionales, cuestionarios y Gathering se generaban al abrirlos.
export const PREP_V = 4; // 4 (28-11): el texto completo en español, de antemano · 3 (22-09): el discurso de un devocional se vuelve a traer si se perdió
export async function prepararItem(origin, it) {
  const ref = parseItemUrl(it.url);
  if (!ref) return null;
  const index = await listExtracts();
  const known = index.find((e) => sameUrl(e.url) === sameUrl(it.url) || sameUrl(e.url) === sameUrl(ref.url));
  let data = known ? await getExtract(known.id).catch(() => null) : null;
  if (data && data.prepAt && data.prepV === PREP_V && Date.now() - data.prepAt < DAY && !needsMaterials(data) && !needsDocx(data) && !needsFieldsCheck(data)) return data;
  if (!data || Date.now() - (known?.at || 0) > DAY || (ref.kind === 'pages' && (data.lessonUrl === undefined || data.extractV !== EXTRACT_V))) {
    const fresh = await extractItem(ref);
    if (it.due && !fresh.due) { fresh.due = it.due; fresh.meta = [...fresh.meta, ['Entrega', new Date(it.due).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' })]]; }
    const id = await saveExtract(fresh);
    data = await getExtract(id);
  }
  if (!data) return null;
  try {
    // Cada paso mira el tipo y si ya está hecho: aquí solo va el orden.
    await prepararMaterial(origin, data);
    await upgradeDocx(data);
    if (!data.materialsPartial) {
      await prepararBriefing(data);        // tarea, discusión
      await prepararQuizBrief(data);       // cuestionario
      await prepararGatheringBrief(data);  // Gathering (con su agenda)
      await lessonsFromBriefing(data);
      await prepararPreguntas(data);
    }
    await prepararLectura(data);           // lectura, devocional
    await prepararTraduccion(data);        // el texto completo en español (solo la computadora)
    await updateExtract(data.id, { prepAt: Date.now(), prepV: PREP_V, prepError: '' });
  } catch (err) {
    await updateExtract(data.id, { prepError: String(err?.message || err) });
    throw err;
  }
  return data;
}

// El texto completo en español, de antemano, con el traductor local de la computadora (gratis):
// el teléfono lo encuentra hecho al pulsar "Español" y no paga la IA (28-11). Se guarda con la
// página (core/traduccion.js). Si el traductor local no está, no pasa nada: se traduce al pedirlo.
async function prepararTraduccion(data) {
  if (globalThis.BYU_MOVIL) return;
  const mem = { ...(data.esMem || {}) };
  const falta = faltanEs(mem, textosDe(data).texts);
  if (!falta.length) return;
  try {
    for (let i = 0; i < falta.length; i += 40) {
      const parte = falta.slice(i, i + 40);
      apuntarEs(mem, parte, await ask('translate-many', { texts: parte, from: 'en', target: 'es' }), { igual: true });
    }
  } catch (err) { console.warn('[BYU Companion] traducir de antemano:', err?.message); }
  data.esMem = recortarEs(mem);
  await updateExtract(data.id, { esMem: data.esMem });
}

// La cola: de uno en uno, en el orden dado, sin parar por un fallo. `onEach` se llama
// con (item, ok) para que quien la lance sepa por donde va.
let running = null;
export function prepararCola(origin, items, onEach) {
  if (running) return running;
  const report = typeof onEach === 'function' ? onEach : () => {};
  running = (async () => {
    for (const it of items) {
      try { await prepararItem(origin, it); report(it, true); }
      catch (err) { console.warn('[BYU Companion] preparar', it.title, err?.message); report(it, false); }
    }
  })().finally(() => { running = null; });
  return running;
}
