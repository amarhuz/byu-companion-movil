// El entregable por campos. La plantilla no son parrafos: son huecos dentro de frases,
// parrafos de respuesta y tablas. Con todo el contexto de Daniel (sus ideas por parte, en
// espanol) el modelo pone en cada campo lo que va, EN ESPANOL; Daniel lo revisa y corrige;
// luego se traduce campo a campo y se mete en el Word. Sin plantilla, un solo campo: el
// texto de la tarea.
//
// Estado en el extracto: S.data.campos = { fields, es: { campos, tablas }, en: { campos,
// tablas }, esAt, enOf } y S.data.delivery = { at, sig, doc, name }.

import { api, canvasFetch, fileBytes } from '../core/canvas.js';
import { lessonMaterials, profesDe } from '../core/preparar.js';
import { attachmentsOf, esXlsx, plantillaDe } from '../core/materiales.js';
import { docxEssay, docxFields, docxFillFields, docxFormat, docxToMarkdown, pickOption } from '../core/docx.js';
import { aplicarDados, aplicarPegados, componer, conocidosDe, faltaPegar, traducirIds } from '../core/juego.js';
import { humanError } from '../core/errores.js';
import { updateExtract } from '../core/library.js';
import { esHash, entregaVigente, inglesVigente } from '../core/avance.js';
import { aiCalls, askAi } from '../core/messaging.js';
import { parseJson } from '../core/prompts.js';
import { getSettings, heavyProvider, saveSettings } from '../core/settings.js';
import { downloadXlsx, partsForGradingArchivo } from './archivo.js';
import { addFollowUps, answersForFill, autosize, flushAnswers } from './responder.js';
import { estimarSolo, renderRubric } from './grading.js';
import { $, S, busy, escapeHtml, hint, idle, markHint, mdToHtml, note } from './shared.js';
import { icon } from '../ui/icons.js';
import { renderEntrega } from './entrega.js';

const templateCache = new Map();
let documentoEnMemoria = null;

function template() { return (S.data.materials || []).find((m) => m.kind === 'plantilla' && m.download && !esXlsx(m)) || null; }
export const templateOf = template;
export function hasTemplate() { return !!template(); }
// Sin plantilla pero la tarea pide subir un Word (un ensayo): la extensión lo arma con el formato del curso.
const wordFile = () => !template() && /\.docx?\b|Microsoft Word|Word document/i.test(S.data.markdown || '');

// Los términos del curso (lo que las lecciones ponen en negrita: "Deceit", "Thesis Statement"),
// para que la traducción use su nombre exacto (el 25-09 salió "Deception" por "Deceit"). Fuera
// los rótulos ("Step 1:", "Ponder and Record", "Check My Understanding", preguntas); primero lo
// que la lección resalta más de una vez, que son sus conceptos.
function courseTerms() {
  const seen = new Map();
  for (const m of S.data.materials || []) {
    if (m.kind !== 'leccion' || !m.text) continue;
    for (const [, t] of m.text.matchAll(/\*\*([^*\n]{3,40})\*\*/g)) {
      const term = t.trim().replace(/[.]$/, '');
      // Una palabra interrogativa en negrita es enfasis ("your **why**"), no un termino (15-10).
      if (!/\p{L}/u.test(term) || /[:?]$|^\d|^w\d{2}\b|^(step|example|ponder|check|answer|note|read|look up)\b|^(why|how|what|when|where|who)$/i.test(term) || term.split(/\s+/).length > 4) continue;
      const k = term.toLowerCase();
      // Si alguna vez sale en minusculas, esa es su forma (la mayuscula era de inicio de frase o titulo).
      const prev = seen.get(k)?.term;
      const forma = !prev ? term : term === k ? term : prev;
      seen.set(k, { term: forma, n: (seen.get(k)?.n || 0) + 1, at: seen.get(k)?.at ?? seen.size });
    }
  }
  return [...seen.values()].sort((a, b) => b.n - a.n || a.at - b.at).slice(0, 40).map((x) => x.term);
}

export async function templateBytes(tpl, say = () => {}) {
  if (templateCache.has(tpl.download)) return templateCache.get(tpl.download);
  // Si se acaba de reunir el material en esta pestana, los bytes ya estan en memoria.
  if (fileBytes.has(tpl.download)) { templateCache.set(tpl.download, fileBytes.get(tpl.download)); return fileBytes.get(tpl.download); }
  say('Bajando la plantilla original…');
  const r = await canvasFetch(tpl.download);
  if (!r.ok) throw new Error('La plantilla respondió ' + r.status);
  const buf = await r.arrayBuffer();
  templateCache.set(tpl.download, buf);
  return buf;
}

const enFresh = () => inglesVigente(S.data);
export const deliveryFresh = () => entregaVigente(S.data);

// Lo que Daniel dijo: sus respuestas a las preguntas (y lo del circuito anterior, si hay).
const context = () => answersForFill();
// Cada parte dice en que campo va: "Tu compromiso con la gestion del tiempo → c2" (15-10, W07: los
// dos campos de la plantilla se llaman igual, "write a commitment", y el redactor puso los dos
// compromisos en el primero y dejo el segundo vacio). Los ids del plan se traducen a los del lector
// de ahora; "Ya puesto" y "Desde la leccion" ya nombran sus campos en el texto.
export function conDestino(parts, fields) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const plan = S.data.preguntas?.modo === 'juego' && S.data.preguntas.plan ? traducirIds(S.data.preguntas.plan, S.data.preguntas.fields || [], fields) : null;
  return parts.map((p) => {
    if (!p.id || p.id === 'dados' || p.id === 'libres') return p;
    const campos = (plan?.tarjetas.find((t) => t.id === p.id)?.campos || p.campos || []).filter((id) => byId.has(id) && byId.get(id).type !== 'pegar');
    // Si el lector cambio y solo casan algunos, mejor no decir nada que mandar todo a uno solo.
    const completo = campos.length === (p.campos || []).length;
    return campos.length && completo ? { ...p, name: `${p.name} → ${campos.join(', ')}` } : p;
  });
}
// Los campos que tienen una parte suya con texto y el redactor dejo vacios.
export function vaciosConParte(parts, es, fields) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const vacio = (id) => { const f = byId.get(id); return f && f.type !== 'choice' && (f.type === 'table' ? !(es.tablas[id] || []).length : !String(es.campos[id] || '').trim()); };
  return [...new Set(parts.flatMap((p) => (/ → /.test(p.name) && p.text.trim() ? p.name.split(' → ').pop().split(', ') : []).filter(vacio)))];
}

// Los campos como los ve el grader: nombre del campo y texto en ingles.
// En ingles, «…» son comillas de otro idioma: van “…”, con el punto o la coma de despues dentro
// (15-10, W06: la traduccion las dejaba y el grader las cuenta en Conventions).
export const comillasIngles = (t) => String(t ?? '').replace(/«\s*([^«»]*?)\s*»([.,]?)/g, (m, q, p) => `“${q}${p}”`);

export function partsForGrading() {
  if (S.data.archivo) return partsForGradingArchivo();
  const c = S.data.campos;
  if (!c?.en) return [];
  return c.fields.map((f) => ({ name: f.label, text: f.type === 'table' ? (c.en.tablas[f.id] || []).map((r) => r.join(' | ')).join('\n') : String(c.en.campos[f.id] || '') })).filter((p) => p.text.trim());
}
export function partsForFix() {
  const c = S.data.campos;
  if (!c?.es) return [];
  // Las casillas no se corrigen (se eligen); el numero de cada parte sigue siendo su indice.
  return c.fields.map((f, i) => ({ n: i + 1, name: f.label, text: f.type === 'table' ? (c.es.tablas[f.id] || []).map((r) => r.join(' | ')).join('\n') : String(c.es.campos[f.id] || ''), choice: f.type === 'choice' || f.type === 'pegar' })).filter((p) => !p.choice).map(({ choice, ...p }) => p);
}
// El valor de una casilla tiene que ser una de sus opciones ("Sí" → "Yes"); si no casa, se
// queda el que tenia (el chat o Corregir no pueden dejarla en blanco con texto libre).
export function valorCampo(f, v, antes = '') {
  if (f.type !== 'choice') return String(v ?? '').trim();
  const k = pickOption(f.options || [], v);
  return k >= 0 ? f.options[k] : antes;
}
// Corregir devuelve partes por numero: se vuelven a poner en su campo (en espanol).
export async function applyFixed(fixed) {
  const c = S.data.campos;
  if (!c?.es) return;
  for (const [k, text] of Object.entries(fixed)) {
    const f = c.fields[+k];
    if (!f) continue;
    if (f.type === 'table') c.es.tablas[f.id] = String(text).split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((r) => r.some(Boolean));
    else c.es.campos[f.id] = valorCampo(f, text, c.es.campos[f.id] || '');
  }
  await updateExtract(S.data.id, { campos: c });
}

// ---------- Generar (en espanol) ----------

export async function generateCampos() {
  // El progreso va en el boton que se pulso (Generar de Responder, o Generar/Rehacer del entregable).
  const btn = $('#q-gen') || $('#cam-go') || $('#cam-redo');
  const st = $('#q-st') || $('#cam-st');
  const say = (t) => busy(btn, t);
  if (st) st.textContent = '';
  for (const b of document.querySelectorAll('#cam-go, #cam-redo, #q-gen')) b.disabled = true;
  const pulsado = Date.now(); // la medida no cuenta lo que tarda el modelo
  try {
    await flushAnswers();
    const parts = context();
    const sinPegar = S.data.preguntas?.modo === 'juego' && faltaPegar(S.data.preguntas.plan, S.data.juego?.valores);
    if (sinPegar || (!parts.length && !attachmentsOf(S.data).length)) {
      // Nunca se queda bloqueado: el boton vuelve y se dice que falta (en el juego, cual tarjeta).
      idle(btn);
      for (const b of document.querySelectorAll('#cam-go, #cam-redo, #q-gen')) b.disabled = false;
      const falta = document.querySelector('.jg-card:not(.lista)');
      if (falta) { falta.closest('details')?.setAttribute('open', ''); falta.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'center' }); if (st) st.textContent = sinPegar ? 'Pega primero el texto: de ahí salen las respuestas.' : 'Falta tocar algo en la tarjeta sin ✓.'; }
      else if (st) st.textContent = 'Contesta al menos una pregunta o adjunta un archivo.';
      return;
    }
    const tpl = template();
    // Los campos: los de la plantilla; sin plantilla, los que definieron las preguntas.
    let fields;
    if (tpl) { fields = await docxFields(await templateBytes(tpl, say)); }
    // Una plantilla sin huecos reconocibles (sin marcadores ni texto azul) no se puede
    // rellenar: el texto se entrega aparte para pegarlo, y se dice.
    const noSlots = !!tpl && !(fields && fields.length);
    if (!fields || !fields.length) fields = S.data.preguntas?.fields || [];
    if (!fields.length) fields = [{ id: 'c1', type: 'block', label: 'Texto de la tarea', hint: '' }];
    if (fields.some((f) => /\bname\b|nombre/i.test(f.label))) await ensureStudentName();
    // Lo "Ya puesto" se le dice al redactor con los ids de ahora (el lector pudo cambiar desde el plan).
    if (S.data.preguntas?.modo === 'juego' && S.data.juego?.valores) {
      const ya = componer(traducirIds(S.data.preguntas.plan, S.data.preguntas.fields || [], fields), S.data.juego.valores).dados || '';
      for (const p of parts) if (p.name === 'Ya puesto') p.text = ya;
    }
    say('Poniendo tus ideas en cada campo…');
    const settings = await getSettings();
    const instructions = (S.data.sections || []).find((x) => /instrucciones|consigna/i.test(x.title))?.body || '';
    const sample = (S.data.materials || []).find((m) => m.kind === 'ejemplo')?.text || '';
    const materials = lessonMaterials(S.data);
    const partes = conDestino(parts, fields);
    const input = { task: S.data.title, instructions, rubric: S.data.rubric || [], fields, parts: partes, sample, studentName: settings.studentName || '', materials, adjuntos: attachmentsOf(S.data), plantilla: plantillaDe(S.data), conPlantilla: !!tpl, today: new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), course: S.data.course || '', conocidos: conocidosDe(S.data, settings, await profesDe(S.data)) };
    const r = await askAi({ kind: 'campos-es', input, provider: heavyProvider(settings) });
    let j = parseJson(r?.text || '');
    if (!j) throw new Error('El modelo no devolvió los campos.');
    // Red de seguridad: un campo con una parte suya que vino vacio se pide otra vez, una sola, diciendo
    // cual; se queda la respuesta que deja menos vacios.
    const vacios = Object.keys(j.campos || {}).length ? vaciosConParte(partes, normalize(j, fields), fields) : [];
    if (vacios.length) {
      say('Completando lo que faltó…');
      const r2 = await askAi({ kind: 'campos-es', input: { ...input, vacios }, provider: heavyProvider(settings) }).catch(() => null);
      const j2 = parseJson(r2?.text || '');
      if (j2 && Object.keys(j2.campos || {}).length && vaciosConParte(partes, normalize(j2, fields), fields).length < vacios.length) j = j2;
    }
    // Le falto algo importante: pregunta en vez de escribir (P11: una sola llamada).
    // Le falto algo: pregunta, con opciones para tocar si el modelo las dio (13-10, W06).
    const follow = (j.preguntas || []).map((x) => ({ texto: String(x?.texto || x || '').trim(), opciones: (Array.isArray(x?.opciones) ? x.opciones : []).map((o) => String(o || '').trim()).filter(Boolean).slice(0, 4) })).filter((x) => x.texto).slice(0, 3);
    if (follow.length && !Object.keys(j.campos || {}).length) { idle(btn); for (const b of document.querySelectorAll('#q-gen')) b.disabled = false; await addFollowUps(follow); return; }
    const es = normalize(j, fields);
    // Lo dado por hecho (casillas, datos conocidos) va directo, sin depender del modelo. Si el
    // lector de plantillas cambio desde que se hizo el plan, sus ids se traducen a los de ahora.
    const juego = S.data.preguntas?.modo === 'juego' ? S.data.juego : null;
    if (juego) aplicarDados(es, traducirIds(S.data.preguntas.plan, S.data.preguntas.fields || [], fields), fields);
    aplicarPegados(es, S.data.preguntas?.plan, S.data.juego?.valores, fields);
    S.data.campos = { fields, es, esAt: Date.now(), en: null, enOf: '', noSlots };
    if (noSlots) note('La plantilla no tiene huecos reconocibles: el texto se entrega aparte para pegarlo en el Word.');
    S.data.delivery = null;
    // La medida (toques y segundos hasta escribir de verdad), una vez, sin mostrarse.
    if (juego && !juego.medida) juego.medida = { toques: juego.toques || 0, segundos: Math.round((juego.segundos || 0) + (S.juegoDesde ? Math.max(0, pulsado - S.juegoDesde) / 1000 : 0)) };
    await updateExtract(S.data.id, { campos: S.data.campos, delivery: null, ...(juego ? { juego } : {}) });
    idle(btn);
    for (const b of document.querySelectorAll('#q-gen')) b.disabled = false;
    renderCampos();
    renderRubric();
    $('#outline .post.campos')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    // Paso 3: mientras lo lees en español, se traduce y se estima la nota (si hay huecos
    // "[falta: …]", se para y lo dice: no se traduce lo incompleto).
    translateCampos();
  } catch (err) {
    idle(btn);
    if (st) st.textContent = 'No se pudo generar: ' + humanError(err);
    for (const b of document.querySelectorAll('#cam-go, #cam-redo, #q-gen')) b.disabled = false;
  }
}

function normalize(j, fields) {
  const campos = {}; const tablas = {};
  for (const f of fields) {
    if (f.type === 'table') {
      const rows = Array.isArray(j.tablas?.[f.id]) ? j.tablas[f.id] : Array.isArray(j.campos?.[f.id]) ? j.campos[f.id] : [];
      tablas[f.id] = rows.map((r) => (Array.isArray(r) ? r : String(r).split('|')).map((x) => String(x ?? '').trim()).slice(0, f.cols || undefined));
    } else if (f.type === 'choice') {
      const k = pickOption(f.options || [], j.campos?.[f.id]);
      campos[f.id] = k >= 0 ? f.options[k] : '';
    } else campos[f.id] = String(j.campos?.[f.id] ?? j.tablas?.[f.id] ?? '').trim();
  }
  return { campos, tablas };
}

// ---------- Traducir y meter en el Word ----------

// `all`: "Traducir de nuevo" retraduce todo (lo pide Daniel a propósito, p. ej. tras un
// arreglo de la traducción); "Traducir los cambios" solo lo que cambió.
export async function translateCampos(all = false) {
  const c = S.data.campos;
  if (!c?.es) return;
  const btn = $('#cam-tr'); const st = $('#cam-st');
  const say = (t) => busy(btn, t);
  if (st) st.textContent = '';
  for (const b of document.querySelectorAll('#cam-redo')) b.disabled = true;
  try {
    readForm();
    const missing = Object.values(c.es.campos).filter((v) => /\[falta:/i.test(v)).length + Object.values(c.es.tablas).flat(2).filter((v) => /\[falta:/i.test(v)).length;
    if (missing) { if (st) st.textContent = `Hay ${missing} hueco${missing > 1 ? 's' : ''} marcado${missing > 1 ? 's' : ''} "[falta: …]": complétalo antes de traducir.`; for (const b of document.querySelectorAll('#cam-redo')) b.disabled = false; return; }
    const origen = esHash(c.es);
    say('Traduciendo…');
    const settings = await getSettings();
    // Solo se traduce lo que cambio desde la ultima traduccion (P10): tras corregir un
    // campo no se retraducen los otros siete. Lo que falte en la respuesta se pide una
    // vez mas solo para esos campos (P13).
    const prevSrc = c.enSrc || { campos: {}, tablas: {} };
    const same = (f) => c.en && (f.type === 'table' ? JSON.stringify(prevSrc.tablas[f.id] || null) === JSON.stringify(c.es.tablas[f.id] || null) : (prevSrc.campos[f.id] ?? null) === (c.es.campos[f.id] ?? null));
    const en = c.en ? { campos: { ...c.en.campos }, tablas: { ...c.en.tablas } } : { campos: {}, tablas: {} };
    // Una casilla ya esta en ingles (es el rotulo de la plantilla) y lo pegado va tal cual: no se traducen.
    const tal = (f) => f.type === 'choice' || f.type === 'pegar';
    for (const f of c.fields) if (tal(f)) en.campos[f.id] = c.es.campos[f.id] || '';
    const todo = (all ? c.fields.slice() : c.fields.filter((f) => !same(f))).filter((f) => !tal(f));
    const translate = async (fields) => {
      if (!fields.length) return;
      const campos = Object.fromEntries(fields.filter((f) => f.type !== 'table').map((f) => [f.id, c.es.campos[f.id] || '']));
      const tablas = Object.fromEntries(fields.filter((f) => f.type === 'table').map((f) => [f.id, c.es.tablas[f.id] || []]));
      const r = await askAi({ kind: 'campos-en', input: { task: S.data.title, fields, campos, tablas, terms: courseTerms() }, provider: heavyProvider(settings) });
      const j = parseJson(r?.text || '');
      if (!j) throw new Error('El modelo no devolvió la traducción.');
      const got = normalize(j, fields);
      for (const id of Object.keys(got.campos || {})) got.campos[id] = comillasIngles(got.campos[id]);
      for (const f of fields) {
        if (f.type === 'table') { if ((got.tablas[f.id] || []).length || !(c.es.tablas[f.id] || []).length) en.tablas[f.id] = got.tablas[f.id] || []; }
        else if (got.campos[f.id] || !(c.es.campos[f.id] || '').trim()) en.campos[f.id] = got.campos[f.id] || '';
      }
    };
    // Un campo que cambió no puede suplirse con su traducción anterior.
    for (const f of todo) delete (f.type === 'table' ? en.tablas : en.campos)[f.id];
    await translate(todo);
    // Cobertura: lo que vino vacio teniendo texto en espanol se vuelve a pedir una vez.
    const pendientes = () => todo.filter((f) => f.type === 'table' ? (c.es.tablas[f.id] || []).length && !(en.tablas[f.id] || []).length : (c.es.campos[f.id] || '').trim() && !(en.campos[f.id] || '').trim());
    const faltan = pendientes();
    if (faltan.length) { say(`Completando ${faltan.length} campo${faltan.length > 1 ? 's' : ''}…`); await translate(faltan); }
    if (pendientes().length) throw new Error('Faltan campos en inglés. Inténtalo otra vez.');
    const doc = await buildDoc({ ...c, en }, say);
    if (c !== S.data.campos || origen !== esHash(c.es)) throw new Error('Cambió el texto. Vuelve a traducir los cambios.');
    c.en = en;
    c.enSrc = structuredClone(c.es);
    c.enOf = origen;
    S.data.delivery = doc.delivery;
    documentoEnMemoria = doc;
    await updateExtract(S.data.id, { campos: c, delivery: S.data.delivery });
    idle(btn);
    renderCampos();
    renderRubric();
    estimarSolo(); // Paso 3: traducido, la nota se estima sola
  } catch (err) {
    idle(btn);
    if (st) st.textContent = 'No se pudo traducir: ' + humanError(err);
    for (const b of document.querySelectorAll('#cam-redo')) b.disabled = false;
  }
}

// "Daniel Molina" a partir del nombre completo: primer nombre y primer apellido (con dos
// nombres y dos apellidos, el tercer token; con tres tokens, el segundo).
export function shortName(full) {
  const t = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (t.length >= 4) return `${t[0]} ${t[2]}`;
  if (t.length === 3) return `${t[0]} ${t[1]}`;
  return t.join(' ');
}

async function buildDoc(c, say) {
  const tpl = template();
  // La plantilla pide el nombre en el archivo: "Daniel Molina - W03 Application Activity….docx".
  const who = shortName((await getSettings()).studentName);
  const clean = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  const name = `${who ? who + ' - ' : ''}${clean(S.data.title || 'entrega').slice(0, 70)}.docx`;
  let bytes;
  if (wordFile() && !c.noSlots) {
    // Encabezado (sus cuatro líneas), título y párrafos: cada campo en su sitio, en el orden del documento.
    // 13-10: sin plantilla, el modelo define los campos a su manera ("Encabezado" en bloque, o uno
    // por linea: "Encabezado: tu nombre", "Encabezado: fecha"…). Todos los del encabezado van arriba.
    const isHead = (f) => /^\s*(encabezado|heading|header)\b/i.test(f.label) || (f.type === 'inline' && /encabezado|heading|header/i.test(f.label));
    const isTitle = (f) => !isHead(f) && (/^\s*(t[íi]tulo|title)\b/i.test(f.label) || (f.type === 'inline' && /t[íi]tulo|title/i.test(f.label)));
    const text = (f) => String(c.en.campos[f.id] || '').trim();
    const heads = c.fields.filter(isHead);
    const title = c.fields.find(isTitle);
    const paragraphs = c.fields.filter((f) => !heads.includes(f) && f !== title && f.type !== 'table').flatMap((f) => text(f).split(/\n\s*\n/)).map((t) => t.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
    say('Armando el documento…');
    bytes = await docxEssay({ header: heads.flatMap((f) => text(f).split('\n')).map((l) => l.trim()).filter(Boolean), title: title ? text(title) : '', paragraphs });
  } else if (!tpl || c.noSlots) {
    const doc = c.fields.map((f) => c.en.campos[f.id] || '').join('\n\n').trim();
    if (!doc) throw new Error('Falta texto para copiar.');
    return { bytes: null, delivery: { at: Date.now(), sig: esHash(c.en), doc, name: '' } };
  } else {
    say('Armando el documento…');
    const buf = await templateBytes(tpl, say);
    bytes = await docxFillFields(buf, { ...c.en.campos, ...c.en.tablas }, c.fields);
  }
  const doc = await docxToMarkdown(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { marks: true });
  const format = await docxFormat(bytes).catch(() => '');
  return { bytes, delivery: { at: Date.now(), sig: esHash(c.en), doc, name, format } };
}

export async function downloadDoc() {
  if (S.data.archivo) return downloadXlsx();
  const delivery = S.data.delivery;
  if (!deliveryFresh()) return;
  const btn = $('#cam-dl'); const st = $('#ent-st') || $('#cam-st');
  const say = (t) => busy(btn, t);
  try {
    if (!delivery.name) {
      if (!delivery.doc?.trim()) throw new Error('Falta texto para copiar.');
      await navigator.clipboard.writeText(delivery.doc);
    } else {
      // Al reabrir, reconstruir los bytes sin cambiar la fecha que identifica la versión.
      let bytes = documentoEnMemoria?.delivery === delivery && documentoEnMemoria.bytes;
      if (!bytes) {
        const doc = await buildDoc(S.data.campos, say);
        if (!doc.bytes || doc.delivery.doc !== delivery.doc) throw new Error('El documento cambió. Traduce de nuevo antes de descargar.');
        bytes = doc.bytes;
      }
      if (delivery !== S.data.delivery || !deliveryFresh()) return;
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = delivery.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    if (delivery !== S.data.delivery || !deliveryFresh()) return;
    S.data.filled = { name: delivery.name, sourceAt: delivery.at, at: Date.now(), calls: (S.data.filled?.calls || 0) + aiCalls.n };
    aiCalls.n = 0;
    await updateExtract(S.data.id, { filled: S.data.filled });
    renderRubric();
  } catch (err) {
    if (st) st.textContent = (delivery.name ? 'No se pudo descargar: ' : 'No se pudo copiar: ') + humanError(err);
  } finally { idle(btn); }
}

// ---------- La tarjeta ----------

let saveTimer = null;
function readForm() {
  const c = S.data.campos;
  if (!c?.es) return;
  for (const f of c.fields) {
    if (f.type === 'table') {
      const rows = [...document.querySelectorAll(`[data-tbl="${f.id}"] tbody tr`)].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent.trim()));
      c.es.tablas[f.id] = rows.filter((r) => r.some(Boolean));
    } else {
      const ta = document.querySelector(`[data-field="${f.id}"]`);
      if (ta) c.es.campos[f.id] = ta.value.trim();
    }
  }
}
// Editar abre la caja del campo (en español); Listo guarda y vuelve a mostrarlo como texto, con
// el aviso de "falta traducirlo" si ya había inglés.
let cerradoAl = 0; // el "Listo" del teclado cerró el campo: el toque que sigue no lo vuelve a abrir
async function editarCampo(field) {
  if (!field) return;
  const b = field.querySelector('[data-edit]');
  if (field.classList.contains('editando')) {
    // Corrigiendo desde la vista en inglés, se sigue en inglés (con el aviso de "falta traducirlo").
    if (field.closest('.post.campos')?.dataset.lang === 'en') { try { sessionStorage.setItem('clang:' + S.data.id, 'en'); } catch { /* sin almacén */ } }
    clearTimeout(saveTimer); saveTimer = null; readForm();
    await updateExtract(S.data.id, { campos: S.data.campos });
    renderCampos(); renderRubric();
    $(`#outline .field[data-f="${field.dataset.f}"]`)?.scrollIntoView({ block: 'nearest' });
    return;
  }
  field.classList.add('editando');
  if (b) b.textContent = 'Listo';
  const ta = field.querySelector(':scope > textarea');
  // El cursor, al final: al abrirse quedaba al principio y lo escrito se metía delante del texto.
  if (ta) { autosize(ta, ta.classList.contains('inline') ? 38 : 64); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  else field.querySelector(':scope > select, :scope > .tblwrap td')?.focus();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  const antes = deliveryFresh();
  readForm();
  if (antes !== deliveryFresh()) paintStatus();
  saveTimer = setTimeout(guardarEdicion, 300);
}

export function guardarEdicion() {
  if (!saveTimer) return;
  clearTimeout(saveTimer); saveTimer = null;
  return updateExtract(S.data.id, { campos: S.data.campos });
}

function paintStatus() {
  // La rubrica depende de si el entregable esta al dia: se repinta con cada cambio.
  renderRubric();
  const b = $('#cam-tr'); const s = $('#cam-st');
  if (!b) return;
  const fresh = deliveryFresh();
  b.textContent = fresh ? 'Traducir de nuevo' : S.data.campos.en ? 'Traducir los cambios' : 'Traducir al inglés';
  b.classList.toggle('primary', !fresh);
  b.classList.toggle('ghost', fresh);
  if (s) s.textContent = fresh ? 'Listo en inglés' : '';
}

// ---------- El entregable como documento (teléfono, docs/16 Fase 2) ----------
// En el iPhone cada campo se lee como texto, no como caja: en español (lo que revisas) o en inglés
// (lo que se entrega), con los huecos "[falta: …]" resaltados. «Editar» abre la caja de siempre
// (se corrige en español; luego se traduce). En la computadora se ven las cajas, como siempre.
const conFalta = (h) => h.replace(/\[falta:[^\]]*\]/gi, (m) => `<mark class="falta">${m}</mark>`);
function textoDoc(v) {
  const t = String(v || '').trim();
  if (!t) return '<p class="vacio">—</p>';
  return t.split(/\n\s*\n/).map((p) => `<p>${conFalta(escapeHtml(p.trim())).replace(/\n/g, '<br>')}</p>`).join('');
}
const tablaDoc = (rows, f) => {
  if (!rows?.length) return '<p class="vacio">—</p>';
  const cab = f?.colNames?.length ? `<thead><tr>${f.colNames.slice(0, Math.max(...rows.map((r) => r.length))).map((n) => `<th>${escapeHtml(n)}</th>`).join('')}</tr></thead>` : '';
  return `<div class="tblwrap"><table>${cab}<tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${conFalta(escapeHtml(x))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
};
function docDe(f, c) {
  const val = (lado) => (f.type === 'table' ? tablaDoc(c[lado]?.tablas?.[f.id], f) : textoDoc(f.type === 'choice' ? valorCampo(f, c[lado]?.campos?.[f.id] || '') : c[lado]?.campos?.[f.id]));
  const es = `<div class="fdoc es">${val('es')}</div>`;
  if (!c.en) return es;
  // Lo que cambió en español después de traducir se dice en la vista en inglés (se ve el inglés de antes).
  // Con la traducción al día, nada; sin la copia de lo traducido (tareas de antes de septiembre), no se
  // sabe cuál cambió y no se marca ninguno (abajo ya dice "Traducir los cambios").
  const cambio = !enFresh() && !!c.enSrc && (f.type === 'table' ? JSON.stringify(c.enSrc.tablas?.[f.id] ?? null) !== JSON.stringify(c.es.tablas[f.id] ?? null) : (c.enSrc.campos?.[f.id] ?? '') !== (c.es.campos[f.id] ?? ''));
  return es + `<div class="fdoc en">${cambio && f.type !== 'choice' ? '<p class="cambio">Cambió en español: falta traducirlo.</p>' : ''}${val('en')}</div>`;
}
const editBtn = (f) => `<button class="f-edit" data-edit="${f.id}">Editar</button>`;
// Qué idioma se lee: el que eligió (mientras la app siga abierta) o, si no, el inglés cuando ya
// está traducido al día (es lo que se entrega) y el español mientras tanto.
function langDoc() {
  try { const v = sessionStorage.getItem('clang:' + S.data.id); if (v === 'es' || v === 'en') return v; } catch { /* sin almacén */ }
  return enFresh() ? 'en' : 'es';
}

export function camposHtml() {
  const c = S.data.campos;
  const tpl = template();
  if (!c?.es) {
    return `<div class="post campos"><h3>Entregable</h3><p class="hint">${tpl ? 'La plantilla se rellena con tus ideas, campo por campo, primero en español para que lo revises.' : 'El texto de la tarea, primero en español para que lo revises.'}</p><p class="btns"><button class="primary" id="cam-go">Generar</button><span class="hint" id="cam-st"></span></p></div>`;
  }
  const rows = c.fields.map((f) => {
    if (f.type === 'table') {
      const data = c.es.tablas[f.id] || [];
      const cols = f.cols || (data[0] || []).length || 2;
      const head = f.groups?.length ? `<tr>${f.groups.map((g) => `<th colspan="${Math.max(1, Math.round(cols / f.groups.length))}">${escapeHtml(g)}</th>`).join('')}</tr>` : '';
      const sub = f.colNames?.length ? `<tr>${f.colNames.slice(0, cols).map((n) => `<th>${escapeHtml(n)}</th>`).join('')}</tr>` : '';
      const body = (data.length ? data : [Array(cols).fill('')]).map((r, i) => `<tr>${Array.from({ length: cols }, (_, j) => `<td contenteditable="true" role="textbox" aria-label="Fila ${i + 1}, ${escapeHtml(f.colNames?.[j] || ('columna ' + (j + 1))).replace(/"/g, '&quot;')}">${escapeHtml(r[j] || '')}</td>`).join('')}</tr>`).join('');
      return `<div class="field" data-f="${f.id}"><div class="flab"><span class="ftxt" id="label-${f.id}">${escapeHtml(f.label)}</span>${editBtn(f)}<button class="redo" data-redo="${f.id}" title="Rehacer este campo">${icon('refresh')}</button></div>${docDe(f, c)}<div class="tblwrap" tabindex="0" aria-label="Tabla desplazable"><table data-tbl="${f.id}"><thead>${head}${sub}</thead><tbody>${body}</tbody></table></div><p class="btns"><button class="ghost tiny" data-addrow="${f.id}">+ fila</button></p></div>`;
    }
    const v = c.es.campos[f.id] || '';
    if (f.type === 'choice') { const sel = valorCampo(f, v); return `<div class="field" data-f="${f.id}"><div class="flab"><span class="ftxt" id="label-${f.id}">${escapeHtml(f.label)}</span>${editBtn(f)}</div>${docDe(f, c)}<select aria-labelledby="label-${f.id}" data-field="${f.id}" class="choice">${['', ...(f.options || [])].map((o) => `<option${o === sel ? ' selected' : ''} value="${escapeHtml(o).replace(/"/g, '&quot;')}">${escapeHtml(o || '—')}</option>`).join('')}</select></div>`; }
    const falta = /\[falta:/i.test(v);
    const redo = f.type === 'pegar' ? '' : `<button class="redo" data-redo="${f.id}" title="Rehacer este campo">${icon('refresh')}</button>`;
    // Una casilla de la plantilla ("___ Good. I really helped…" con una X): en el teléfono se lee
    // como casilla marcada o no, sin la línea de "—" debajo (30-11).
    const marca = /^\s*_{2,}/.test(f.label) && /^\s*[xX✓]?\s*$/.test(v);
    const label = marca ? f.label.replace(/^\s*_+\s*/, '') : f.label;
    return `<div class="field${falta ? ' falta' : ''}${marca ? ' marca' + (v.trim() ? ' marcada' : '') : ''}" data-f="${f.id}"><div class="flab"><span class="ftxt" id="label-${f.id}">${escapeHtml(label)}</span>${editBtn(f)}${redo}</div>${docDe(f, c)}<textarea aria-labelledby="label-${f.id}" data-field="${f.id}" class="${f.type}"${f.molde ? ' placeholder="Vacío: esta línea se quita del Word."' : ''}>${escapeHtml(v)}</textarea></div>`;
  }).join('');
  // El chat: instrucciones al asistente sobre los campos; puede preguntar y aplica cambios.
  const chat = (c.chat || []).slice(-8).map((m) => `<p class="${m.role}">${escapeHtml(m.text)}</p>`).join('');
  const chatBox = `<div class="chat"><div class="log" id="cam-log">${chat}</div><div class="ask"><textarea id="cam-msg" placeholder="Dile algo sobre el entregable: qué cambiar, qué no entendió…"></textarea><button id="cam-send">Enviar</button><button id="cam-undo" title="Deshacer el último cambio del asistente" ${c.undo?.length ? '' : 'disabled'}>Deshacer</button></div><span class="hint" id="cam-chat-st"></span></div>`;
  const fresh = deliveryFresh();
  const when = S.data.delivery ? new Date(S.data.delivery.at).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' }) : '';
  // Aquí se revisa y se traduce; descargar y subir van después de la nota, en Entregar (entrega.js).
  // Traducir también arma el Word (lo que se calificará y se bajará): eso no hace falta decirlo.
  const primary = !fresh
    ? `<button class="primary" id="cam-tr">${c.en ? 'Traducir los cambios' : 'Traducir al inglés'}</button>`
    : '<button class="ghost" id="cam-tr">Traducir de nuevo</button>';
  const enRow = `<p class="btns enrow">${primary}<span class="hint" id="cam-st">${fresh ? 'Listo en inglés · ' + escapeHtml(when) : ''}</span></p>`;
  // En el teléfono, el idioma en que se lee (solo cuando ya hay inglés).
  const lang = c.en ? langDoc() : 'es';
  const clang = c.en ? `<div class="segmented clang" role="group" aria-label="Idioma del entregable"><button data-clang="es" class="${lang === 'es' ? 'on' : ''}">Español</button><button data-clang="en" class="${lang === 'en' ? 'on' : ''}">Inglés · se entrega</button></div>` : '';
  return `<div class="post campos" data-lang="${lang}"><h3>Entregable</h3>${clang}${hint('campos', 'Revisa y corrige en español. Lo que falte está marcado "[falta: …]"; el botón junto a cada campo lo vuelve a escribir y abajo puedes darle instrucciones.')}${rows}${chatBox}${enRow}</div>`;
}

export function wireCampos() {
  $('#cam-go')?.addEventListener('click', generateCampos);
  // Teléfono: Español | Inglés, y Editar / Listo por campo (el documento; ver docDe).
  for (const b of document.querySelectorAll('[data-clang]')) b.addEventListener('click', () => {
    const post = $('#outline .post.campos');
    if (post) post.dataset.lang = b.dataset.clang;
    for (const x of document.querySelectorAll('[data-clang]')) x.classList.toggle('on', x === b);
    try { sessionStorage.setItem('clang:' + S.data.id, b.dataset.clang); } catch { /* sin almacén */ }
  });
  for (const b of document.querySelectorAll('[data-edit]')) b.addEventListener('click', () => { if (Date.now() - cerradoAl < 500) return; editarCampo(b.closest('.field')); });
  // Tocar el texto también lo abre (el botón «Editar» queda para quien lo busque).
  for (const d of document.querySelectorAll('.campos .field > .fdoc')) d.addEventListener('click', (e) => { if (e.target.closest('a') || Date.now() - cerradoAl < 500) return; editarCampo(d.closest('.field')); });
  // El "Listo" del teclado del iPhone también cierra el campo (el nuestro puede quedar arriba, fuera
  // de la vista, en un campo largo). Pasar a otra celda de la misma tabla no lo cierra.
  for (const el of document.querySelectorAll('.campos .field > textarea, .campos .field > select, .campos .field > .tblwrap td')) el.addEventListener('blur', () => {
    const field = el.closest('.field');
    setTimeout(() => { if (field.isConnected && field.classList.contains('editando') && !field.contains(document.activeElement)) { cerradoAl = Date.now(); editarCampo(field); } }, 250);
  });
  $('#cam-tr')?.addEventListener('click', () => { markHint('campos'); translateCampos(enFresh()); });
  // Las cajas crecen con su texto: se ve todo sin abrirlas una por una.
  for (const sel of document.querySelectorAll('select[data-field]')) sel.addEventListener('change', scheduleSave);
  for (const ta of document.querySelectorAll('textarea[data-field]')) { const min = ta.classList.contains('inline') ? 38 : 64; autosize(ta, min); ta.addEventListener('input', () => { autosize(ta, min); ta.closest('.field')?.classList.toggle('falta', /\[falta:/i.test(ta.value)); scheduleSave(); }); }
  for (const td of document.querySelectorAll('[data-tbl] td')) td.addEventListener('input', scheduleSave);
  $('#cam-send')?.addEventListener('click', () => sendChat());
  $('#cam-undo')?.addEventListener('click', async () => {
    const c = S.data.campos;
    const prev = c?.undo?.pop();
    if (!prev) return;
    c.es = prev;
    c.chat = [...(c.chat || []), { role: 'asistente', text: 'Deshecho: los campos vuelven a como estaban.' }];
    await updateExtract(S.data.id, { campos: c });
    renderCampos();
    renderRubric();
  });
  $('#cam-msg')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); } });
  for (const b of document.querySelectorAll('[data-redo]')) b.addEventListener('click', () => {
    const f = S.data.campos.fields.find((x) => x.id === b.dataset.redo);
    const msg = $('#cam-msg');
    if (!msg) return;
    if (!msg.value.trim()) { msg.value = `Rehaz «${f?.label?.slice(0, 60) || b.dataset.redo}»: `; msg.focus(); msg.setSelectionRange(msg.value.length, msg.value.length); }
    else sendChat(b.dataset.redo);
    pendingTarget = b.dataset.redo;
  });
  for (const b of document.querySelectorAll('[data-addrow]')) b.addEventListener('click', () => {
    const tb = document.querySelector(`[data-tbl="${b.dataset.addrow}"] tbody`);
    const n = tb.querySelector('tr')?.children.length || 2;
    tb.insertAdjacentHTML('beforeend', `<tr>${'<td contenteditable="true"></td>'.repeat(n)}</tr>`);
    for (const td of tb.lastElementChild.querySelectorAll('td')) td.addEventListener('input', scheduleSave);
  });
}

// ---------- El chat ----------

// Lo que se dice es lo que paso: el modelo puede decir "Agregué…" sin haber cambiado nada, o
// cambiando un campo que no existe (04-11, W01 de PC 102: dijo que agregó la oferta y no estaba).
const DIJO_HECHO = /(?<!\p{L})(agregu[eé]|a[nñ]ad[ií]|cambi[eé]|actualic[eé]|reescrib[ií]|puse|correg[ií]|modifiqu[eé]|quit[eé]|pegu[eé]|incorpor[eé]|inclu[ií]|hecho)(?!\p{L})/iu;
export function respuestaReal(reply, { changed = 0, pedidos = 0, pregunta = false } = {}) {
  if (changed || pregunta) return reply;
  return pedidos || DIJO_HECHO.test(reply) ? 'No cambié nada: ese cambio no se pudo aplicar a ningún campo del entregable.' : reply;
}

let pendingTarget = '';
async function sendChat(target = '') {
  const c = S.data.campos;
  const msg = $('#cam-msg'); const st = $('#cam-chat-st');
  const text = (msg?.value || '').trim();
  if (!c?.es || !text) return;
  target = target || pendingTarget; pendingTarget = '';
  // "Deshaz" se hace aqui, no en el modelo (el modelo no guarda lo anterior; solo diria que lo hizo).
  if (/^\s*(desha[sz]|deshace|deshacer|revierte|vuelve atr[aá]s)/i.test(text)) { msg.value = ''; $('#cam-undo')?.click(); if (!c.undo?.length) note('No hay ningún cambio del asistente que deshacer.'); return; }
  readForm();
  c.chat = [...(c.chat || []), { role: 'daniel', text }];
  msg.value = ''; msg.disabled = true; busy($('#cam-send'), 'Pensando…');
  $('#cam-log')?.insertAdjacentHTML('beforeend', `<p class="daniel">${escapeHtml(text)}</p>`);
  if (st) st.textContent = '';
  try {
    const settings = await getSettings();
    const instructions = (S.data.sections || []).find((x) => /instrucciones|consigna/i.test(x.title))?.body || '';
    const sample = (S.data.materials || []).find((m) => m.kind === 'ejemplo')?.text || '';
    const r = await askAi({ kind: 'campos-chat', input: { task: S.data.title, instructions, fields: c.fields, campos: c.es.campos, tablas: c.es.tablas, parts: conDestino(context(), c.fields), sample, chat: c.chat.slice(-8), target }, provider: heavyProvider(settings) });
    const j = parseJson(r?.text || '');
    if (!j) { console.warn('[BYU Companion] chat del entregable, respuesta cruda:', r?.text); throw new Error('La respuesta del modelo no vino en el formato esperado (queda en la consola). Prueba a repetirlo.'); }
    let reply = String(j.respuesta || '').trim() || (j.pregunta ? '¿Me das ese dato?' : 'Hecho.');
    // Antes de tocar nada, se guarda lo anterior para poder deshacer (hasta cinco pasos).
    const snapshot = JSON.parse(JSON.stringify(c.es));
    let changed = 0;
    let avisoCasilla = false;
    for (const [id, v] of Object.entries(j.cambios?.campos || {})) {
      const f = c.fields.find((x) => x.id === id && x.type !== 'table');
      if (!f) continue;
      const nuevo = valorCampo(f, v, c.es.campos[id] || '');
      // Una casilla con texto libre no se toca; si era un cambio de verdad, se dice (sin tapar la respuesta).
      if (f.type === 'choice' && pickOption(f.options || [], v) < 0) { if (String(v ?? '').trim() !== String(c.es.campos[id] || '').trim()) avisoCasilla = true; continue; }
      if (nuevo !== (c.es.campos[id] || '')) { c.es.campos[id] = nuevo; changed++; }
    }
    if (avisoCasilla && !changed) reply = (reply + ' Las casillas se eligen en su desplegable.').trim();
    for (const [id, rows] of Object.entries(j.cambios?.tablas || {})) { const f = c.fields.find((x) => x.id === id && x.type === 'table'); if (f && Array.isArray(rows)) { c.es.tablas[id] = rows.map((row) => (Array.isArray(row) ? row : String(row).split('|')).map((x) => String(x ?? '').trim()).slice(0, f.cols || undefined)); changed++; } }
    reply = respuestaReal(reply, { changed, pedidos: Object.keys(j.cambios?.campos || {}).length + Object.keys(j.cambios?.tablas || {}).length, pregunta: !!j.pregunta });
    c.chat.push({ role: 'asistente', text: reply });
    if (changed) c.undo = [...(c.undo || []).slice(-4), snapshot];
    await updateExtract(S.data.id, { campos: c });
    if (changed) { renderCampos(); renderRubric(); }
    else { $('#cam-log')?.insertAdjacentHTML('beforeend', `<p class="asistente">${escapeHtml(reply)}</p>`); idle($('#cam-send')); msg.disabled = false; msg.focus(); }
  } catch (err) {
    if (st) st.textContent = 'No se pudo: ' + humanError(err);
    idle($('#cam-send')); msg.disabled = false;
  }
}

export function renderCampos() {
  const box = $('#outline .post.campos');
  if (box) box.outerHTML = camposHtml();
  else $('#outline')?.insertAdjacentHTML('beforeend', camposHtml());
  wireCampos();
  renderEntrega();
}

// Nombre del estudiante para el campo "Name": se guarda una vez en Opciones.
// Nombre del estudiante para el campo "Name" y el nombre del archivo: lo dice Canvas
// (perfil), una sola vez; se puede corregir en Opciones. Nunca un dialogo.
export async function ensureStudentName() {
  const s = await getSettings();
  if (s.studentName) return s.studentName;
  try {
    const me = await api(new URL(S.data.url).origin, '/users/self');
    const n = String(me?.name || me?.short_name || '').trim();
    if (n) { await saveSettings({ studentName: n }); return n; }
  } catch (err) { console.warn('[BYU Companion] perfil:', err?.message); }
  note('No pude leer tu nombre de Canvas: ponlo en Opciones → Perfil.');
  return '';
}
