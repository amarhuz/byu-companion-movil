// Lo que Daniel ya dijo en otras tareas (02-10): sus respuestas, de la mas reciente a la
// mas antigua y primero las de su mismo curso. Es la fuente de las opciones "tuyo" del plan
// de juego: su semana, su familia, sus metas, sus habitos, dichos por el. Sin DOM.

import { getExtract, listExtracts, updateExtract } from './library.js';
import { componer, migrarToco, pegadoDe } from './juego.js';
import { api } from './canvas-api.js';
import { docxToMarkdown } from './docx.js';
import { filasXlsx, leerXlsx } from './xlsxplantilla.js';

// Lo que entrego en Canvas (27-11): W02, W03 y W05 de PC 102 se hicieron fuera de la extension (con
// Claude o con el equipo) y el historial no sabia nada (W06 sale de los numeros de W05). Se baja su
// entrega (Word, Excel, PDF o texto), se resume y se guarda con la tarea; solo lectura. Se vuelve a
// mirar si cambia la fecha de entrega; sin entrega, una vez al dia.
const DIA = 24 * 3600 * 1000;
const textoHtml = (html) => String(html || '').replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n\s*\n+/g, '\n').trim();
export async function leerEntrega(buf, nombre = '', tipo = '') {
  if (/\.xlsx?$/i.test(nombre) || /spreadsheetml|ms-excel/.test(tipo)) return filasXlsx(await leerXlsx(buf));
  if (/\.docx?$/i.test(nombre) || /wordprocessingml|msword/.test(tipo)) return docxToMarkdown(buf);
  if (/\.pdf$/i.test(nombre) || /pdf/.test(tipo)) { const { pdfToText } = await import('./pdf.js'); return pdfToText(buf, 10); }
  return '';
}
export async function entregaDe(data) {
  if (!data?.canvasId || data.canvasKind !== 'assignments' || !data.courseId || !data.url) return '';
  const e = data.entrega;
  if (e && (e.de || (Date.now() - (e.at || 0) < DIA))) {
    // Con entrega guardada, solo se vuelve a mirar si en Canvas cambio (una vez al dia como mucho).
    if (!e.de || Date.now() - (e.visto || 0) < DIA) return e.texto || '';
  }
  const origin = new URL(data.url).origin;
  const s = await api(origin, `/courses/${data.courseId}/assignments/${data.canvasId}/submissions/self`).catch(() => null);
  if (!s) return e?.texto || '';
  const de = s.submitted_at || null;
  if (e?.de && e.de === de) { data.entrega = { ...e, visto: Date.now() }; await updateExtract(data.id, { entrega: data.entrega }).catch(() => {}); return e.texto || ''; }
  const partes = [];
  if (s.body) partes.push(textoHtml(s.body));
  for (const a of (s.attachments || []).slice(0, 3)) {
    try {
      const r = await fetch(a.url, { credentials: 'include' });
      if (!r.ok) continue;
      const t = await leerEntrega(await r.arrayBuffer(), a.filename || a.display_name || '', a['content-type'] || '');
      if (t) partes.push(`(${a.display_name || a.filename})\n${t}`);
    } catch { /* un adjunto que no se lee no tumba el resto */ }
  }
  data.entrega = { de, at: Date.now(), visto: Date.now(), texto: partes.join('\n\n').slice(0, 4000) };
  await updateExtract(data.id, { entrega: data.entrega }).catch(() => {});
  return data.entrega.texto;
}

const KINDS = new Set(['Tarea', 'Discusión']);

/** Texto plano de lo que contesto en una tarea: pregunta → respuesta, o lo que eligio. */
export function respuestasDe(data) {
  const r = data?.respuestas || {};
  const lista = data?.preguntas?.lista || [];
  const out = [];
  if (String(r._previo || '').trim()) out.push(String(r._previo).trim());
  // Con el juego, lo que eligio del curso no es suyo (y lo "tuyo" ya salio de aqui): solo
  // pasan sus experiencias, lo que dijo, sus notas y lo que contesto si Generar le pregunto.
  const juego = data?.preguntas?.modo === 'juego';
  // Con el juego, el texto se rehace desde lo elegido (asi un plan de antes, que marcaba frases de
  // oficio, no cuela como suyo lo que no toco).
  const plan = data?.preguntas?.plan;
  const rehecho = juego && plan && data?.juego?.valores ? componer(plan, migrarToco(plan, structuredClone(data.juego)).valores) : null;
  for (const q of lista) {
    let a = String((rehecho && !q.extra ? rehecho[q.id] : r[q.id]) || '').trim();
    if (juego && !q.extra) a = a.split('\n').filter((l) => /^(Su experiencia|Dijo:|Nota de Daniel)/.test(l)).join('\n');
    // Una opcion tocada de una pregunta de seguimiento la propuso el modelo: no es suya. Solo
    // pasa lo que dijo debajo con sus palabras.
    const op = q.extra && (q.opciones || []).find((o) => a === o || a.startsWith(o + '\n'));
    if (op) a = a.slice(op.length).trim();
    if (a) out.push(q.texto ? `${q.texto}\n→ ${a}` : a);
  }
  // Lo que pego (la oferta de trabajo de W01) no son palabras suyas, pero las tareas siguientes
  // salen de ahi (el resume de W02 se escribe para esa oferta).
  if (juego && plan) for (const t of pegadoDe(plan, data?.juego?.valores)) if (t) out.push(`Texto que pegó en esta tarea:\n→ ${t}`);
  return out.join('\n\n');
}

/** Hasta `max` tareas con respuestas, sin la actual: [{ titulo, curso, texto }]. */
export async function historialDe(data, { max = 8, mirar = 30 } = {}) {
  const index = (await listExtracts().catch(() => [])).filter((e) => e.id !== data?.id && KINDS.has(e.kind));
  const curso = (data?.meta || []).find((m) => m[0] === 'Curso')?.[1] || data?.course || '';
  index.sort((a, b) => (b.course === curso) - (a.course === curso) || (b.at || 0) - (a.at || 0));
  const out = [];
  for (const e of index.slice(0, mirar)) {
    if (out.length >= max) break;
    const full = await getExtract(e.id).catch(() => null);
    const entregado = await entregaDe(full).catch(() => '');
    const texto = [respuestasDe(full), entregado ? `Lo que entregó en Canvas:\n${entregado}` : ''].filter(Boolean).join('\n\n');
    if (texto) out.push({ titulo: e.title, curso: e.course || '', texto });
  }
  return out;
}
