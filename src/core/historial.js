// Lo que Daniel ya dijo en otras tareas (02-10): sus respuestas, de la mas reciente a la
// mas antigua y primero las de su mismo curso. Es la fuente de las opciones "tuyo" del plan
// de juego: su semana, su familia, sus metas, sus habitos, dichos por el. Sin DOM.

import { getExtract, listExtracts } from './library.js';
import { componer, migrarToco, pegadoDe } from './juego.js';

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
    const texto = respuestasDe(full);
    if (texto) out.push({ titulo: e.title, curso: e.course || '', texto });
  }
  return out;
}
