// El plan de juego de Responder (02-10). Lo que propone el modelo se revisa aqui, sin
// modelo, antes de pintarse (piezas del catalogo, una tarjeta por criterio como mucho,
// opciones con limites); si no pasa, Responder vuelve a las preguntas de antes. Y las
// elecciones de Daniel se convierten aqui en el texto que lee quien escribe los campos.
// Sin DOM: lo usan la vista de la tarea y las pruebas.
//
// Plan: { v, dados: [{ campos, valor, por, texto }], tarjetas: [{ id, titulo, puntos,
// campos, piezas: [pieza] }] }. Piezas: uno | varios { opciones: [{ id, texto, fuente,
// de, rec }], min, max } · tepaso { opcional, situaciones: [{ id, texto, para, detalles:
// [{ id, pregunta, fichas }] }] } · dilo { partes: [{ inicio, fichas, rec }] }. Hasta tres
// piezas por tarjeta (un desafio y su solucion son dos "uno", mas un "¿te pasó?"). Los ids
// de opcion son unicos en toda la tarjeta (el modelo numera cada pieza desde "a").
// Valores (por id de pieza): uno { sel } · varios { sel: [] } · tepaso { resp: { [id]: { si,
// det: { [id]: ficha }, ok } }, parar, mas } · dilo { partes: [], toco: { [k]: true }, propio }; y
// 'nota:<tarjeta>'. "toco" es por parte: solo lo que el toco o dijo es suyo (antes era un booleano).

import { pickOption } from './docx.js';

// 3 (03-10, revision final): ids unicos por tarjeta, "¿te pasó?" obligatorio solo si la
// rubrica exige una experiencia propia, "dilo" sin marcar de oficio.
// 4 (06-10): una pieza con una sola opcion vale (W05 perdio la tarjeta de los intereses: el
// modelo dio solo el ejemplo de 2,051 → 750 y la revision la tiraba); los campos sin tarjeta
// se escriben desde la leccion (`libres`).
// 5 (13-10): patron de ensayo (ideas con su apoyo, cita exacta de la leccion, encabezado dado);
// W06 salio con una sola tarjeta y el redactor tuvo que preguntar tres cosas.
// 6 (13-10): prueba con cuatro tareas: lo "tuyo" lleva sus palabras ("apoyo"), el horario sale
// de lo elegido, lo que ya dijo en la tarea entra en el plan, el texto de la plantilla tambien.
// 7 (04-11): la zona para pegar de una plantilla es una tarjeta que pone el codigo (W01 de PC 102:
// la oferta de trabajo quedaba fuera del Word).
export const JUEGO_V = 7;
const TIPOS = new Set(['uno', 'varios', 'tepaso', 'dilo']);
const FUENTES = new Set(['tuyo', 'curso', '']);
const txt = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
// Con sus saltos de linea (un encabezado son cuatro lineas).
const lineas = (s, n) => String(s ?? '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, n);
// Para comprobar que un trozo esta tal cual en su historial: sin mayusculas, comillas ni signos.
const plano = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// De una respuesta larga (dictada, sin puntos), el trozo con unas 60 palabras a cada lado.
function ventana(texto, trozo, n = 60) {
  const palabras = String(texto).split(/\s+/).filter(Boolean);
  const fichas = palabras.flatMap((w, i) => plano(w).split(' ').filter(Boolean).map((p) => [p, i]));
  const buscado = plano(trozo).split(' ');
  for (let k = 0; k + buscado.length <= fichas.length; k++) {
    if (buscado.every((p, j) => fichas[k + j][0] === p)) {
      const ini = fichas[k][1]; const fin = fichas[k + buscado.length - 1][1];
      return (ini - n > 0 ? '… ' : '') + palabras.slice(Math.max(0, ini - n), fin + n + 1).join(' ') + (fin + n + 1 < palabras.length ? ' …' : '');
    }
  }
  return trozo;
}
const list = (a) => (Array.isArray(a) ? a : []);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const esSi = (v) => v === true || v === 'true';
function idMaker(prefix) {
  const seen = new Set(); let n = 0;
  return (v) => { let id = txt(v, 24).replace(/[^\w-]/g, ''); if (!id || seen.has(id)) { do id = prefix + (++n); while (seen.has(id)); } seen.add(id); return id; };
}

// `ctx.oid`: ids de opcion de la tarjeta; `ctx.crudo`: id que dio el modelo → id final (para
// traducir el "para" de un "¿te pasó?"; si dos piezas repiten el id, vale la primera).
function opciones(p, ctx) {
  const out = list(p.opciones).map((o) => {
    // La fuente va en su etiqueta, no en el texto ("Del curso: …").
    // Una cita entre comillas que no esta tal cual en las lecciones pierde las comillas (13-10): el
    // redactor copia las citas palabra por palabra, y una inventada acabaria como cita en la entrega.
    const texto = txt(o?.texto, 200).replace(/^(del curso|de la lecci[oó]n|tuyo|lo tuyo)\s*[:·-]\s*/i, '').replace(/^\p{Ll}/u, (c) => c.toUpperCase())
      .replace(/[«“"]([^«»“”"]{6,})[»”"]/g, (m, q) => (!ctx.lecciones || ctx.lecciones.includes(plano(q)) || ctx.hist.some((r) => r.plano.includes(plano(q))) ? m : q));
    if (!texto) return null;
    let fuente = FUENTES.has(o?.fuente) ? o.fuente : '';
    const de = txt(o?.de, 30);
    if (fuente === 'tuyo' && !de) fuente = ''; // "tuyo" sin decir de donde no es suyo
    // Sus palabras de donde sale lo "tuyo" (13-10): solo si estan tal cual en su historial; asi el
    // redactor desarrolla con sus razones y no con unas inventadas.
    // Si esta, pasa su respuesta entera (hasta 900 caracteres): sus razones y detalles, no 40 palabras.
    const trozo = fuente === 'tuyo' ? txt(o?.apoyo, 300).replace(/^[«"“'\s]+|[»"”'\s]+$/g, '') : '';
    const deDonde = trozo && plano(trozo).length >= 12 ? ctx.hist.find((r) => r.plano.includes(plano(trozo))) : null;
    const apoyo = deDonde ? (deDonde.texto.length <= 900 ? deDonde.texto : ventana(deDonde.texto, trozo)) : '';
    return { id: ctx.oid(o?.id), crudo: String(o?.id ?? ''), texto, fuente, de: fuente === 'tuyo' ? de : '', rec: esSi(o?.rec), ...(apoyo ? { apoyo } : {}) };
  }).filter(Boolean).slice(0, 6);
  if (!out.length) return null; // una sola opcion tambien vale: viene marcada
  // El "para" se traduce con los ids crudos de las piezas que valen; si dos piezas repiten un
  // id ("a" en el desafio y en la solucion), es ambiguo y el "para" queda vacio.
  const vistos = new Set();
  for (const o of out) { if (o.crudo && !vistos.has(o.crudo)) { vistos.add(o.crudo); ctx.crudo.set(o.crudo, ctx.crudo.has(o.crudo) ? null : o.id); } delete o.crudo; }
  return out;
}

// La recomendada: la que marco el modelo; si no, lo suyo, luego lo del curso, luego el orden.
function marcarRec(ops, n) {
  const order = [...ops.filter((o) => o.rec), ...ops.filter((o) => !o.rec && o.fuente === 'tuyo'), ...ops.filter((o) => !o.rec && o.fuente === 'curso'), ...ops.filter((o) => !o.rec && !o.fuente)];
  const keep = new Set(order.slice(0, n).map((o) => o.id));
  for (const o of ops) o.rec = keep.has(o.id);
}

function pieza(p, nid, ctx, propio) {
  const tipo = String(p?.tipo || '');
  if (!TIPOS.has(tipo)) return null;
  const base = { id: nid(p?.id), tipo, pregunta: txt(p?.pregunta, 140) };
  if (tipo === 'uno' || tipo === 'varios') {
    const ops = opciones(p, ctx);
    if (!ops) return null;
    const min = tipo === 'uno' ? 1 : clamp(parseInt(p.min, 10) || 1, 1, ops.length);
    const max = tipo === 'uno' ? 1 : clamp(parseInt(p.max, 10) || min, min, ops.length);
    marcarRec(ops, min);
    return { ...base, min, max, opciones: ops };
  }
  if (tipo === 'tepaso') {
    const sid = idMaker('s');
    const situaciones = list(p.situaciones).map((s) => {
      const texto = txt(s?.texto, 160);
      if (!texto) return null;
      const did = idMaker('d');
      const detalles = list(s.detalles).map((d) => {
        const fichas = list(d?.fichas).map((f) => txt(f, 50)).filter(Boolean).slice(0, 5);
        return d?.pregunta && fichas.length >= 2 ? { id: did(d.id), pregunta: txt(d.pregunta, 70), fichas } : null;
      }).filter(Boolean).slice(0, 3);
      return { id: sid(s.id), texto, para: ctx.crudo.get(String(s.para ?? '')) || '', detalles };
    }).filter(Boolean).slice(0, 5);
    if (!situaciones.length) return null;
    // Sin modelo, con la rubrica: si exige una experiencia propia, el "¿te pasó?" es
    // obligatorio; si no ("del curso o de tu vida"), es un extra. Lo que diga el modelo no
    // decide (03-10: en W05 exigio una experiencia que nadie pedia y la tarjeta no quedaba lista).
    return { ...base, opcional: !propio, situaciones };
  }
  const partes = list(p.partes).map((x) => {
    const inicio = txt(x?.inicio, 140);
    if (!inicio) return null;
    const fichas = list(x.fichas).map((f) => txt(f, 70)).filter(Boolean).slice(0, 4);
    // "rec": la ficha que viene marcada, solo si el modelo la marco (frases generales; lo
    // dice el prompt). Nunca se marca una de oficio: podria ser un sentimiento suyo.
    const r = typeof x.rec === 'string' && /^\d+$/.test(x.rec) ? +x.rec : x.rec;
    const rec = Number.isInteger(r) && r >= 0 && r < fichas.length ? r : -1;
    return { inicio, fichas, rec };
  }).filter(Boolean).slice(0, 3);
  return partes.length ? { ...base, partes } : null;
}

// ¿Pide la rubrica una experiencia propia sin alternativa? Se mira frase a frase: "examples
// from the course reading or the student's life" no la exige (W05); "shares a personal
// experience and connects it to the lesson" si.
// "their/his/her story" es de otro (el autor, el discurso): solo cuenta con own/personal.
const PROPIO = /\b(personal|own|student'?s?)\s+(life\s+)?(experiences?|story|stories)\b|\b(your|their|his|her)\s+(own|personal)\s+(life\s+)?(experiences?|story|stories|examples?)\b|\byour\s+(life\s+)?(experiences?|story|stories)\b|\b(personal|own)\s+examples?\b|\bfrom\s+(your|their|his|her|the\s+student'?s?)\s+(own\s+)?(life|lives)\b|\ba\s+time\s+when\s+(you|they|the\s+student)\b|\b(shares?|describes?|shared|described|relates?)\s+an?\s+(specific\s+|real\s+)?personal\s+experience\b|\byour\s+(own\s+)?example\s+of\s+(applying|using|living|how\s+you)\b/i;
// La alternativa tiene que estar pegada a la "or" por los dos lados: "the course reading or the
// student's life" si; "a personal experience and connects it to the lesson or reading" no.
const O_CURSO = /\b(course|reading|readings|lesson|lessons|material|materials|scripture|talk)\b[^.;]{0,25}\bor\b[^.;]{0,25}\b(student'?s?|your|their|his|her|personal|own|life|lives|experiences?)\b|\b(personal|own|life|lives|experiences?)\b[^.;]{0,25}\bor\b[^.;]{0,25}\b(course|reading|readings|lesson|lessons|material|materials)\b/i;
// O una lista de alternativas: "a supporting detail from the approved list (i.e. fact, expert
// testimony, statistic, personal experience)" (W06, 13-10: el "¿te pasó?" salia obligatorio).
// Es lista si en la misma frase hay otros tipos de apoyo y una marca de enumeracion; "a personal
// experience, such as a time you persevered" no lo es (exige la experiencia).
const TIPOS_APOYO = /\b(facts?|testimony|testimonies|statistics?|quotes?|quotations?|data|research|sources?|expert)\b/i;
const MARCA_LISTA = /\b(i\.?\s?e|e\.?\s?g|such as|approved list|any of|one of|types? of|for example|or)\b|,/i;
const O_LISTA = { test: (f) => TIPOS_APOYO.test(f) && MARCA_LISTA.test(f) };
export function exigePropio(rubric = []) {
  return list(rubric).some((r) => {
    const t = [r?.criterio, r?.detalle, ...list(r?.niveles).map((n) => n?.texto)].filter(Boolean).join('. ');
    // Se parte por punto y coma o por fin de frase, no por los puntos de "i.e." ni "e.g.".
    return t.replace(/\b(i\.e|e\.g)\./gi, '$1').split(/(?<!\b[ie])[.;]\s+|\n+/).some((f) => PROPIO.test(f) && !O_CURSO.test(f) && !O_LISTA.test(f));
  });
}

// Lo que un plan deja sin tarjeta ni dato y no sale solo de lo elegido: el encabezado, el titulo,
// la introduccion y la conclusion si salen; un parrafo del cuerpo o una respuesta, no.
const DERIVABLE = /\b(name|nombre|heading|header|encabezado|t[ií]tulo|title|date|fecha|introduc|conclu|cierre|closing|references?|referencias?|works cited|bibliograf)/i;
export function sinCubrir(plan, fields = []) {
  if (fields.some((f) => f.type === 'pegar')) return []; // lo que pregunta por lo pegado sale de ahi
  const libres = new Set(plan?.libres || []);
  // Las lineas de una plantilla de muestra (07-11) salen de los hechos que piden sus tarjetas: el
  // resumen o la lista de habilidades no son un parrafo que haya que preguntar aparte.
  return fields.filter((f) => libres.has(f.id) && f.type !== 'inline' && !f.molde && !DERIVABLE.test(f.label || ''));
}

// Lo que la extension ya sabe y el plan y el redactor no tienen que preguntar (13-10): el dia del
// Gathering (Tareas lo pregunta una vez por curso; W03 lo preguntaba) y la instructora (Canvas, con el curso).
const DIAS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function conocidosDe(data, settings = {}, profes = []) {
  const curso = data?.courseId ?? String(data?.url || '').match(/\/courses\/(\d+)/)?.[1];
  const d = settings.gatheringDay?.[curso];
  return [
    d != null && DIAS[d] ? `his weekly PathwayConnect Gathering is on ${DIAS[d]} (about one hour)` : '',
    profes.length ? `his instructor: ${profes.join(', ')}` : ''
  ].filter(Boolean);
}

/** El plan revisado, o null si no sirve (entonces se usan las preguntas de antes). */
export function validarPlan(j, fields = [], rubric = [], { historial = [], lecciones = [] } = {}) {
  if (!j || typeof j !== 'object') return null;
  // Sus respuestas, una a una ("pregunta\n→ respuesta"): de ahi sale el "apoyo" de lo "tuyo".
  const hist = historial.flatMap((h) => String(h.texto || '').split(/\n\s*\n/)).map((b) => b.replace(/^[^\n]*\n→\s*/, '').trim()).filter(Boolean).map((texto) => ({ texto, plano: plano(texto) }));
  const leccionesPlano = lecciones.length ? lecciones.map((m) => plano(m.text || m)).join(' | ') : '';
  const propio = exigePropio(rubric);
  const byId = new Map(fields.map((f) => [f.id, f]));
  const camposOk = (a) => [...new Set(list(a).map(String).filter((id) => byId.has(id) && byId.get(id).type !== 'pegar'))];
  const dados = [];
  for (const d of list(j.dados)) {
    const campos = camposOk(d?.campos);
    // Una tabla (su semana) solo va con otras tablas: son hechos para construirla, no su valor.
    const esTabla = campos.some((id) => byId.get(id).type === 'table');
    if (esTabla && !campos.every((id) => byId.get(id).type === 'table')) continue;
    let valor = lineas(d?.valor, esTabla ? 1200 : 400);
    // Un dato que no se sabe no es un dato: el campo lo escribe el redactor (con su [falta] a la
    // vista). Un encabezado con una linea que falta sigue valiendo: esa linea queda a la vista.
    if (!campos.length || !valor || /^\[falta[^\]]*\]$/i.test(valor)) continue;
    const por = txt(d?.por, 20);
    const choice = campos.map((id) => byId.get(id)).find((f) => f.type === 'choice');
    if (choice) {
      // Lo que la tarea mando hacer, hecho: la casilla va en "Yes" aunque el modelo diga otra cosa.
      const si = /hicist|hecho|asign/i.test(por) ? pickOption(choice.options || [], 'Yes') : -1; // con una sola opcion (una lista), "Yes" la marca
      const k = si >= 0 ? si : pickOption(choice.options || [], valor);
      if (k < 0) continue;
      valor = choice.options[k];
    }
    dados.push({ campos, valor, por, texto: txt(d?.texto, 160) || txt(valor, 160), ...(esTabla ? { tabla: true } : {}) });
  }
  const tid = idMaker('t'); const pid = idMaker('p');
  const tarjetas = [];
  for (const t of list(j.tarjetas)) {
    const ctx = { oid: idMaker('o'), crudo: new Map(), hist, lecciones: leccionesPlano };
    const raw = list(t?.piezas).slice(0, 3);
    // Primero las piezas con opciones (el "para" de un "¿te pasó?" apunta a ellas), luego en su orden.
    const hechas = new Map();
    for (const p of [...raw.filter((x) => x?.tipo !== 'tepaso'), ...raw.filter((x) => x?.tipo === 'tepaso')]) {
      const ok = pieza(p, pid, ctx, propio);
      if (ok) hechas.set(p, ok);
    }
    const piezas = raw.map((p) => hechas.get(p)).filter(Boolean);
    if (!piezas.length) continue;
    const puntos = Number(t.puntos);
    tarjetas.push({ id: tid(t.id), titulo: txt(t.titulo, 140) || piezas[0].pregunta, puntos: Number.isFinite(puntos) && puntos > 0 ? puntos : null, campos: camposOk(t.campos), piezas });
  }
  const max = rubric.length || 5;
  // La zona para pegar no la decide el modelo: el texto lo pega el y va tal cual. La tarjeta la
  // pone el codigo, la primera, porque lo demas suele salir de lo que pegue (04-11, W01 de PC 102).
  const pegar = fields.filter((f) => f.type === 'pegar').map((f) => ({ id: tid('pegar'), titulo: 'Pega aquí el texto completo', puntos: null, campos: [f.id], piezas: [{ id: pid('pegar'), tipo: 'pegar', pregunta: f.label }] }));
  if (!tarjetas.length && !dados.length && !pegar.length) return null;
  const elegidas = [...pegar, ...tarjetas.slice(0, max)];
  // Lo que ninguna tarjeta ni dato cubre (una tarjeta que no paso la revision) no se queda sin
  // guia: el redactor lo escribe desde la leccion y la rubrica.
  const cubiertos = new Set([...dados.flatMap((d) => d.campos), ...elegidas.flatMap((t) => t.campos)]);
  const libres = fields.filter((f) => f.type !== 'choice' && !cubiertos.has(f.id)).map((f) => f.id);
  const tablas = fields.filter((f) => f.type === 'table').map((f) => f.id);
  return { v: JUEGO_V, dados, tarjetas: elegidas, libres, ...(tablas.length ? { tablas } : {}) };
}

/** Lo que viene marcado al abrir: las recomendadas; lo demas, sin tocar. */
export function valoresIniciales(plan) {
  const v = {};
  for (const t of plan.tarjetas) for (const p of t.piezas) {
    if (p.tipo === 'uno') v[p.id] = { sel: p.opciones.find((o) => o.rec)?.id || '' };
    else if (p.tipo === 'varios') v[p.id] = { sel: p.opciones.filter((o) => o.rec).map((o) => o.id) };
    else if (p.tipo === 'tepaso') v[p.id] = { resp: {} };
    else if (p.tipo === 'pegar') v[p.id] = { texto: '' };
    else v[p.id] = { partes: p.partes.map((x) => (x.rec >= 0 ? x.fichas[x.rec] : '')) };
  }
  return v;
}

const answeredAll = (p, val) => p.situaciones.every((s) => val?.resp?.[s.id]);
/** ¿Toco el la parte k de un "dilo"? (planes guardados con el booleano de antes: toda la pieza) */
export const tocada = (val, k) => val?.toco === true || !!val?.toco?.[k];
const someYes = (p, val) => p.situaciones.some((s) => val?.resp?.[s.id]?.si);
const dicho = (val, k) => String(val?.partes?.[k] || '').trim();

/** ¿Esta lista la pieza? (la marca ✓ de la tarjeta) */
export function piezaLista(p, val, nota = '', elegidas = null) {
  if (p.opciones && val?.personal) return !!val.libre?.trim();
  if (p.tipo === 'uno') return !!val?.sel;
  if (p.tipo === 'varios') return (val?.sel || []).length >= p.min;
  if (p.tipo === 'pegar') return !!String(val?.texto || '').trim();
  // Obligatorio: hace falta una experiencia confirmada (de una opcion que sigue elegida, si
  // apunta a una), o contarla en la nota.
  if (p.tipo === 'tepaso') return p.opcional || p.situaciones.some((s) => val?.resp?.[s.id]?.si && (!s.para || !elegidas || elegidas.has(s.para))) || !!nota.trim();
  // Todas las partes: si falta una (la solucion, por ejemplo), no llega al redactor.
  return p.partes.every((x, k) => dicho(val, k)) || !!nota.trim();
}
/** ¿Esta lista la tarjeta? Un "¿te pasó?" obligatorio todo en "No" lo cubre un "dilo" lleno de la misma tarjeta. */
export function tarjetaLista(t, valores) {
  const nota = valores['nota:' + t.id] || '';
  const elegidas = elegidasTarjeta(t, valores);
  // Lo cubre un "dilo" que el lleno (no la frase que vino marcada); la nota ya cuenta en piezaLista.
  const dilo = t.piezas.some((p) => p.tipo === 'dilo' && p.partes.some((x, k) => tocada(valores[p.id], k) && dicho(valores[p.id], k)) && piezaLista(p, valores[p.id], ''));
  return t.piezas.every((p) => piezaLista(p, valores[p.id], nota, elegidas) || (p.tipo === 'tepaso' && dilo));
}

/** Lo que dijo de una situacion, como hechos sueltos: "Se dañó algo caro · La moto · Este año". */
export function hechos(s, r) {
  return [s.texto, ...s.detalles.map((d) => r?.det?.[d.id]).filter(Boolean)].join(' · ');
}

const eligio = (o, dichos = new Set()) => {
  const base = `Eligió${o.fuente === 'curso' ? ' (del curso)' : o.fuente === 'tuyo' ? ` (sale de algo que dijo él en ${o.de})` : ''}: ${o.texto}`;
  if (!o.apoyo) return base;
  // La misma respuesta suya va una vez (13-10, W03: dos opciones de W04 la repetian y el redactor
  // contaba la misma anecdota en dos campos).
  if (dichos.has(o.apoyo)) return `${base}\n(Sus palabras de ${o.de}: las de arriba; el mismo hecho no abre dos campos.)`;
  dichos.add(o.apoyo);
  return `${base}\nLo que dijo él en ${o.de}, tal cual (lo que dice que hace es un hecho; lo que dice que hará, un plan): «${o.apoyo}»`;
};
/** Los ids de opcion elegidos en toda la tarjeta. */
export const elegidasTarjeta = (t, valores) => new Set(t.piezas.filter((p) => p.opciones).flatMap((p) => elegidasDe(p, valores[p.id]).map((o) => o.id)));
const elegidasDe = (p, val) => (p.tipo === 'uno' ? [val?.sel].filter(Boolean) : val?.sel || []).map((id) => p.opciones.find((x) => x.id === id)).filter(Boolean);

/** El texto de cada tarjeta para quien escribe los campos (en espanol, hechos y elecciones). */
export function componer(plan, valores) {
  const out = {};
  const vacias = [];
  const dichos = new Set();
  for (const t of plan.tarjetas) {
    const lines = [];
    const conOpciones = t.piezas.some((p) => p.opciones);
    const nota = String(valores['nota:' + t.id] || '').trim();
    const diloDicho = t.piezas.some((p) => p.tipo === 'dilo' && p.partes.some((x, k) => dicho(valores[p.id], k) && tocada(valores[p.id], k)));
    // Lo elegido en cada pieza, buscado en su propia pieza (no en un mapa de toda la tarjeta).
    const elegidas = new Map(t.piezas.filter((p) => p.opciones).flatMap((p) => elegidasDe(p, valores[p.id]).map((o) => [o.id, o])));
    for (const p of t.piezas) {
      const val = valores[p.id];
      if (p.opciones) {
        if (val?.personal) { if (val.libre) lines.push('Dijo: ' + val.libre); continue; }
        for (const o of elegidasDe(p, val)) lines.push(eligio(o, dichos));
      } else if (p.tipo === 'tepaso') {
        for (const s of p.situaciones) {
          const r = val?.resp?.[s.id];
          if (!r?.si) continue;
          // "apoya" solo si la opcion a la que apunta sigue elegida; si ya no lo esta, se dice.
          const para = !s.para ? '' : elegidas.has(s.para) ? ` — apoya «${elegidas.get(s.para).texto}»` : ' — la opción que apoyaba ya no está elegida: usarla solo si encaja con una elegida';
          const det = s.detalles.filter((d) => r.det?.[d.id]).map((d) => `${d.pregunta} ${r.det[d.id]}.`).join(' ');
          lines.push(`Su experiencia (hechos que confirmó; no añadir otros)${para}: ${s.texto}${/[.?!…]$/.test(s.texto) ? '' : '.'}${det ? ' ' + det : ''}`);
        }
        // Sin experiencia suya y sin opciones en la tarjeta: el redactor toma un ejemplo de la leccion.
        if (p.opcional && !someYes(p, val) && !conOpciones && !nota && !diloDicho) lines.push('Sin ejemplo propio: usar uno específico de la lección.');
      } else if (p.tipo === 'pegar') {
        const pegado = String(val?.texto || '').trim();
        if (pegado) lines.push(`Pegó este texto (va tal cual en su zona, solo; lo que pregunte por él se contesta con él):\n${pegado}`);
      } else {
        // "Cuando estoy cansado, me digo…" + "…y lo que siento es": una frase seguida. Solo es
        // "Dijo" lo que el toco o dijo (parte a parte); lo que vino marcado y no toco es una
        // propuesta (no va al historial).
        const frase = (suya) => p.partes.map((x, k) => (dicho(val, k) && tocada(val, k) === suya ? `${x.inicio.replace(/^[….\s]+|[….\s]+$/g, '')} ${dicho(val, k)}` : '')).filter(Boolean).reduce((acc, d) => (acc ? acc + (/^\p{Ll}/u.test(d) ? ', ' : '. ') + d : d), '');
        if (frase(true)) lines.push(`Dijo: ${frase(true)}.`);
        if (frase(false)) lines.push(`Eligió (frase propuesta, no la tocó): ${frase(false)}.`);
      }
    }
    if (nota) lines.push(`Nota de Daniel, en sus palabras: ${nota}`);
    if (lines.length) out[t.id] = lines.join('\n');
    else vacias.push(...(t.campos || [])); // 13-10 (W03): una tarjeta sin nada elegido no deja su campo a ciegas
  }
  const libres = [...new Set([...(plan.libres || []), ...vacias])];
  const tablas = new Set(plan.tablas || []);
  const conPegado = plan.tarjetas.some((t) => t.piezas.some((p) => p.tipo === 'pegar'));
  const como = [conPegado ? 'lo que pregunta por el texto que pegó se contesta con ese texto' : '', libres.some((id) => !tablas.has(id)) ? 'una introducción o una conclusión salen de las ideas elegidas' : '', libres.some((id) => tablas.has(id)) ? 'un horario, de las metas o actividades elegidas y los compromisos fijos del curso' : ''].filter(Boolean).join('; ');
  if (libres.length) out.libres = `Sin decisión suya (${libres.join(', ')}): escribirlos a partir de lo que eligió en las tarjetas, la lección y la rúbrica (${como}); nada personal que él no haya dado.`;
  // Lo calculado se calcula al escribir (13-10, W03: "Horas por semana de la meta 1 en tu guía" iba
  // como valor fijo); lo demas no se cambia.
  // Lo que dijo de su semana para una tabla son hechos con que construirla, junto con lo elegido.
  const tabla = (d) => !!d.tabla;
  const conCampo = plan.dados.filter((d) => d.campos.length); // si el lector cambio, un dato puede quedarse sin campo
  const fijos = conCampo.filter((d) => d.por !== 'calculado' && !tabla(d));
  const calc = conCampo.filter((d) => d.por === 'calculado' && !tabla(d));
  const hechosTabla = conCampo.filter(tabla);
  // Un valor de varias lineas (el encabezado) va en bloque, sin la explicacion pegada a su ultima linea.
  const linea = (d) => (d.valor.includes('\n') ? `${d.campos.join(', ')}:\n${d.valor}` : `${d.campos.join(', ')} = ${d.valor}${d.texto && d.texto !== d.valor ? ` (${d.texto})` : ''}`);
  if (conCampo.length) out.dados = [
    fijos.length ? 'Ya decidido (no cambiar):\n' + fijos.map(linea).join('\n') : '',
    calc.length ? 'Calcular de lo que se escriba en los demás campos (lo que sigue dice cómo; poner solo el resultado):\n' + calc.map(linea).join('\n') : '',
    hechosTabla.length ? 'Hechos suyos para construir la tabla (lo que dijo antes; se le suma lo que eligió en las tarjetas; no inventar otros):\n' + hechosTabla.map((d) => `${d.campos.join(', ')}:\n${d.valor}`).join('\n') : ''
  ].filter(Boolean).join('\n');
  return out;
}

/** Lo dado por hecho entra directo en los campos, sin pasar por el modelo: las casillas y lo conocido siempre; lo calculado nunca (lo calcula el redactor); el resto, si quedo vacio. */
export function aplicarDados(es, plan, fields) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  for (const d of plan?.dados || []) for (const id of d.campos) {
    const f = byId.get(id);
    if (!f || f.type === 'table') continue;
    if (f.type === 'choice') { const k = pickOption(f.options || [], d.valor); if (k >= 0) es.campos[id] = f.options[k]; }
    else if (d.por === 'calculado') continue; // lo calcula el redactor con lo que escribio
    // Lo conocido (su nombre, el encabezado) va tal cual, con sus lineas, aunque el redactor lo junte.
    else if (d.por === 'conocido' || !String(es.campos[id] || '').trim()) es.campos[id] = d.valor;
  }
  return es;
}

const piezasPegar = (plan) => (plan?.tarjetas || []).flatMap((t) => t.piezas).filter((p) => p.tipo === 'pegar');
// Planes de antes de la zona para pegar: lo pegado quedo en una frase "con mis palabras".
function pegadoEnFrase(plan, valores) {
  const frases = (plan?.tarjetas || []).flatMap((t) => t.piezas).filter((p) => p.tipo === 'dilo').flatMap((p) => (valores?.[p.id]?.partes || []).map(String));
  const larga = frases.sort((a, b) => b.length - a.length)[0] || '';
  return larga.length >= 300 ? larga.trim() : '';
}
/** Lo que pego para cada zona, por orden. */
export function pegadoDe(plan, valores) {
  const piezas = piezasPegar(plan).map((p) => String(valores?.[p.id]?.texto || '').trim());
  return piezas.length ? piezas : [pegadoEnFrase(plan, valores)].filter(Boolean);
}
/** ¿Falta pegar algo? Sin eso no hay de donde contestar. */
export const faltaPegar = (plan, valores) => piezasPegar(plan).length > 0 && pegadoDe(plan, valores).some((t) => !t);
/** Lo pegado entra tal cual en su zona, sin pasar por el modelo; si no hay, se ve que falta. */
export function aplicarPegados(es, plan, valores, fields) {
  const pegados = pegadoDe(plan, valores);
  fields.filter((f) => f.type === 'pegar').forEach((f, i) => { es.campos[f.id] = pegados[i] || '[falta: pega aquí el texto completo]'; });
  return es;
}

/** Planes de antes de JUEGO_V 3 ya jugados: "toco" no existia. Cuenta como suyo lo que no es la ficha que vino marcada. */
export function migrarToco(plan, juego) {
  if (!plan || (plan.v || 0) >= 3 || !(juego?.toques > 0) || !juego.valores) return juego;
  for (const t of plan.tarjetas || []) for (const p of t.piezas || []) {
    if (p.tipo !== 'dilo') continue;
    const val = juego.valores[p.id];
    if (!val || typeof val.toco === 'object') continue;
    val.toco = Object.fromEntries((p.partes || []).map((x, k) => [k, !!dicho(val, k) && (x.rec < 0 || val.partes[k] !== x.fichas[x.rec])]).filter(([, si]) => si));
    // Lo que el codigo de antes marco de oficio y el no toco no se escribe como suyo.
    (p.partes || []).forEach((x, k) => { if (!val.toco[k] && x.rec >= 0 && val.partes?.[k] === x.fichas[x.rec]) val.partes[k] = ''; });
  }
  return juego;
}

/** Los ids de campos del plan pasados a los de `nuevos` (el detector cambio), casando tipo, etiqueta y hueco. */
export function traducirIds(plan, viejos = [], nuevos = []) {
  const usados = new Set();
  // "Yes _____" salia como hueco suelto (FIELDS_V 4); ahora es una opcion de una eleccion.
  const eleccion = (f) => f.type === 'inline' && /^_+$/.test(f.hint || '') && nuevos.find((x) => !usados.has(x) && x.type === 'choice' && (x.options || []).some((o) => o.toLowerCase() === String(f.label).toLowerCase()));
  const mapa = new Map(viejos.map((f) => { const n = nuevos.find((x) => !usados.has(x) && x.type === f.type && x.label === f.label && (x.hint || '') === (f.hint || '')) || eleccion(f); if (n) usados.add(n); return [f.id, n?.id || null]; }));
  const tr = (ids) => (ids || []).map((id) => (mapa.has(id) ? mapa.get(id) : id)).filter(Boolean);
  return { ...plan, dados: (plan?.dados || []).map((d) => ({ ...d, campos: tr(d.campos) })), tarjetas: (plan?.tarjetas || []).map((t) => ({ ...t, campos: tr(t.campos) })) };
}
