// Responder como juego (02-10): las decisiones de Daniel como piezas que se tocan. El plan
// lo propone el modelo y lo revisa core/juego.js; aqui se pinta y se juega. Cada toque se
// guarda y rehace el texto. Las sugerencias requieren revisión antes de redactar.
//
// Estado: S.data.juego = { valores, toques, segundos, medida }; el texto de cada tarjeta en
// S.data.respuestas[tarjeta] (y 'dados'), como las respuestas de antes.

import { getExtract, updateExtract } from '../core/library.js';
import { componer, elegidasTarjeta, hechos, migrarToco, tarjetaLista, valoresIniciales } from '../core/juego.js';
import { $, S, escapeHtml, markHint } from './shared.js';
import { icon } from '../ui/icons.js';
import { autosize, dictate } from './responder.js';

const plan = () => S.data.preguntas?.plan;
function estado() {
  const j = S.data.juego || (S.data.juego = { valores: valoresIniciales(plan()), toques: 0, segundos: 0 });
  if (!j.valores) j.valores = valoresIniciales(plan());
  migrarToco(plan(), j); // planes de antes: lo que ya habia tocado sigue siendo suyo
  return j;
}
// El tiempo hasta "Escribir" se cuenta en silencio (S.juegoDesde: desde cuando se esta jugando;
// la medida la fija campos.js cuando de verdad escribe). Se acumula entre visitas: al salir de
// la pestana se suma lo jugado y se guarda con el plan que se ve.
// Solo se suma el tiempo, sobre lo guardado y si es el mismo plan: una pestana vieja de la
// misma tarea no pisa lo que se jugo en otra.
document.addEventListener?.('visibilitychange', async () => {
  const j = S.data?.juego;
  if (!j || j.medida || !S.data?.preguntas?.plan) return;
  if (!document.hidden) { if (!S.juegoDesde) S.juegoDesde = Date.now(); return; }
  if (!S.juegoDesde) return;
  const mas = (Date.now() - S.juegoDesde) / 1000;
  S.juegoDesde = 0;
  j.segundos = Math.round((j.segundos || 0) + mas);
  const ahora = await getExtract(S.data.id).catch(() => null);
  if (!ahora?.juego || ahora.juego.medida || (ahora.preguntas?.at || 0) !== (S.data.preguntas.at || 0)) return;
  updateExtract(S.data.id, { juego: { ...ahora.juego, segundos: Math.round((ahora.juego.segundos || 0) + mas) } });
});
// "Toco" por parte de un "dilo" (con el booleano de antes, ya era toda la pieza).
const marcar = (x, k) => { if (x.toco !== true) x.toco = { ...(x.toco || {}), [k]: true }; };

// ---------- Pintar ----------

const attr = (t) => escapeHtml(t).replace(/"/g, '&quot;');
// "Tuyo" siempre se ve; "Del curso" solo si distingue (en la misma pieza hay de otra fuente).
const tag = (o, mezcla) => (o.fuente === 'tuyo' ? `<span class="jg-tag tuyo">Tuyo · ${escapeHtml(o.de)}</span>` : o.fuente === 'curso' && mezcla ? '<span class="jg-tag">Del curso</span>' : '');
const opBtn = (p, o, on, mezcla, visto) => `<button class="jg-op${on && !visto ? ' sugerida' : ''}${on ? ' on' : ''}" data-op="${p.id}" data-o="${o.id}" aria-pressed="${on}"><span class="jg-mark">${on && visto ? icon('check') : ''}</span><span class="jg-txt">${tag(o, mezcla)}${on ? `<span class="jg-tag">${visto ? 'Confirmada' : 'Sugerencia'}</span>` : ''}<span class="opcion-texto">${escapeHtml(o.texto)}</span></span></button>`;
const chip = (attrs, text, on) => `<button class="jg-chip${on ? ' on' : ''}" ${attrs} aria-pressed="${on}">${on ? icon('check') : ''}${escapeHtml(text)}</button>`;

function piezaHtml(t, p, v) {
  const val = v.valores[p.id] || {};
  const q = p !== t.piezas[0] && p.pregunta && p.pregunta !== t.titulo ? p.pregunta : '';
  if (p.tipo === 'uno' || p.tipo === 'varios') {
    const sel = p.tipo === 'uno' ? [val.sel] : val.sel || [];
    const cuenta = p.tipo === 'varios' ? `<span class="jg-cnt">${p.min === p.max ? `elige ${p.min}` : `elige de ${p.min} a ${p.max}`}</span>` : '';
    const mezcla = new Set(p.opciones.map((o) => o.fuente)).size > 1;
    return `<div class="jg-p">${q || cuenta ? `<p class="jg-q">${escapeHtml(q)}${cuenta}</p>` : ''}<div class="jg-ops">${p.opciones.map((o) => opBtn(p, o, sel.includes(o.id), mezcla, val.visto)).join('')}</div>
    <button class="ghost" data-propia="${p.id}" aria-pressed="${!!val.personal}">Otra respuesta</button>
    ${val.personal ? `<textarea class="jg-ta" data-libre="${p.id}" aria-label="${attr(p.pregunta || t.titulo)}">${escapeHtml(val.libre || '')}</textarea>` : ''}</div>`;
  }
  if (p.tipo === 'pegar') return `<div class="jg-p"><p class="jg-q">${escapeHtml(p.pregunta)}</p><textarea class="jg-ta jg-pegar" data-pegar="${p.id}" placeholder="Pégalo aquí: va tal cual en el Word">${escapeHtml(val.texto || '')}</textarea></div>`;
  if (p.tipo === 'tepaso') return `<div class="jg-p jg-tp"><p class="jg-q">${escapeHtml(p.pregunta || '¿Tienes un ejemplo tuyo?')}${p.opcional ? '<span class="jg-cnt">si quieres</span>' : ''}</p>${tepasoHtml(t, p, val)}</div>`;
  // dilo
  const partes = p.partes.map((x, k) => {
    const dicho = String(val.partes?.[k] || '');
    const propio = dicho && !x.fichas.includes(dicho);
    return `<p class="jg-ini">${escapeHtml(x.inicio)}</p><div class="jg-chips">${x.fichas.map((f) => chip(`data-dilo="${p.id}" data-k="${k}" data-v="${attr(f)}"`, f, dicho === f)).join('')}<button class="jg-chip jg-otra${propio ? ' on' : ''}" data-otra="${p.id}" data-k="${k}">${icon('mic')}Con mis palabras</button></div>${propio || val.abierta === k ? `<div class="jg-nota"><textarea class="jg-ta" data-parte="${p.id}" data-k="${k}" placeholder="Dilo o escríbelo">${escapeHtml(propio ? dicho : '')}</textarea><button class="mic" data-pmic="${p.id}" data-k="${k}" title="Dictar">${icon('mic')}</button></div>` : ''}`;
  }).join('');
  return `<div class="jg-p jg-dilo">${q ? `<p class="jg-q">${escapeHtml(q)}</p>` : ''}${partes}</div>`;
}

// "¿Te pasó?": una situacion a la vez; con un si, sus detalles en fichas; luego "¿Así fue?".
function tepasoHtml(t, p, val) {
  const resp = val.resp || {};
  // No se pregunta por situaciones de una opcion que no eligio (la experiencia no tendria donde ir).
  const elegidas = elegidasTarjeta(t, estado().valores);
  const vale = (s) => !s.para || elegidas.has(s.para);
  const si = p.situaciones.filter((s) => resp[s.id]?.si);
  const siQueVale = si.filter(vale); // una experiencia de una opcion que ya no eligio no cuenta
  const pendientes = p.situaciones.filter((s) => !resp[s.id] && vale(s));
  const ocultas = p.situaciones.some((s) => !resp[s.id] && !vale(s));
  let html = '';
  for (const s of si) {
    const r = resp[s.id];
    const faltan = s.detalles.filter((d) => !r.det?.[d.id]);
    if (faltan.length) {
      html += `<div class="jg-sit si"><p class="jg-sit-t">${escapeHtml(s.texto)}</p>${s.detalles.map((d) => `<p class="jg-ini">${escapeHtml(d.pregunta)}</p><div class="jg-chips">${d.fichas.map((f) => chip(`data-det="${p.id}" data-s="${s.id}" data-d="${d.id}" data-v="${attr(f)}"`, f, r.det?.[d.id] === f)).join('')}</div>`).join('')}<p class="jg-mini"><button class="ghost tiny" data-quitar="${p.id}" data-s="${s.id}">No, mejor no</button></p></div>`;
    } else if (!r.ok) {
      html += `<div class="jg-sit si"><p class="jg-ini">¿Así fue?</p><p class="jg-hechos">${escapeHtml(hechos(s, r))}</p><p class="jg-mini">Es la idea: al escribir se desarrolla, sin añadir nada que no hayas tocado.</p><div class="jg-chips">${chip(`data-asi="${p.id}" data-s="${s.id}"`, 'Sí, así fue', false)}${s.detalles.length ? `<button class="jg-chip" data-cambiar="${p.id}" data-s="${s.id}">Cambiar</button>` : ''}<button class="jg-chip" data-ajustar="${t.id}" data-tp="${p.id}" data-s="${s.id}">${icon('mic')}Añadir algo</button></div><p class="jg-mini"><button class="ghost tiny" data-quitar="${p.id}" data-s="${s.id}">No, mejor no</button></p></div>`;
    } else {
      html += `<div class="jg-sit ok"><p class="jg-hechos">${icon('check')}${escapeHtml(hechos(s, r))}${vale(s) ? '' : ' <span class="jg-cnt">ya no corresponde a lo que elegiste</span>'}</p><button class="ghost tiny" data-quitar="${p.id}" data-s="${s.id}">Quitar</button></div>`;
    }
  }
  const enCurso = si.some((s) => !resp[s.id].ok);
  if (enCurso) return html;
  if (val.parar) return html + (siQueVale.length ? '' : `<p class="jg-mini">Va lo que está marcado. <button class="ghost tiny" data-seguir="${p.id}">Cambiar</button></p>`);
  if (pendientes.length && (!siQueVale.length || val.mas)) {
    const s = pendientes[0];
    html += `<div class="jg-sit"><p class="jg-sit-t">${escapeHtml(s.texto)}</p><div class="jg-chips">${chip(`data-no="${p.id}" data-s="${s.id}"`, 'No', false)}${chip(`data-si="${p.id}" data-s="${s.id}"`, 'Sí, me pasó', false)}</div>${p.opcional && !siQueVale.length ? `<p class="jg-mini"><button class="ghost tiny" data-parar="${p.id}">Ahora no</button></p>` : ''}</div>`;
  } else if (pendientes.length) {
    html += `<p class="jg-mini"><button class="ghost tiny" data-mas="${p.id}">Tengo otro</button></p>`;
  } else if (!siQueVale.length && !pendientes.length && ocultas && !p.situaciones.some((s) => resp[s.id] && vale(s))) {
    html += `<p class="jg-mini">No hay situaciones para lo que elegiste arriba.</p>`;
  } else if (!siQueVale.length) {
    html += p.opcional ? `<p class="jg-mini">Ninguna te pasó: va lo que está marcado. <button class="ghost tiny" data-reiniciar="${p.id}">Ver otra vez</button></p>`
      : `<p class="jg-mini">Ninguna te pasó: cuéntalo con tus palabras. <button class="ghost tiny" data-abrirnota="${t.id}">${icon('mic')} Decirlo</button> <button class="ghost tiny" data-reiniciar="${p.id}">Ver otra vez</button></p>`;
  }
  return html;
}

function pendiente(t, valores) {
  return t.piezas.some(p => p.opciones && !valores[p.id]?.visto);
}
export function revisarSugerencias() {
  const v = estado();
  leerTextos(v);
  if (plan().tarjetas.some(t => t.piezas.some(p => v.valores[p.id]?.personal && !v.valores[p.id].libre))) {
    $('#q-st').textContent = 'Completa tu respuesta o elige una opción.';
    return false;
  }
  if (!plan().tarjetas.some(t => pendiente(t, v.valores))) return true;
  if (!confirm('Quedan sugerencias sin revisar. ¿Las revisaste y coinciden con tu experiencia?')) return false;
  for (const t of plan().tarjetas) for (const p of t.piezas) if (p.opciones && v.valores[p.id]) v.valores[p.id].visto = true;
  repintar();
  return true;
}

function tarjetaHtml(t, v) {
  const lista = tarjetaLista(t, v.valores) && !pendiente(t, v.valores);
  const criterios = (S.data.rubric || []).map(r => [r.criterio, r.detalle].filter(Boolean).join(' · ')).filter(Boolean);
  const nota = String(v.valores['nota:' + t.id] || '');
  const abierta = nota || v.notaAbierta === t.id;
  return `<section class="jg-card${lista ? ' lista' : ''}" data-t="${t.id}">
    <header><h3 tabindex="-1">${escapeHtml(t.piezas[0]?.pregunta || t.titulo)}</h3>${t.puntos ? `<span class="jg-pts">${t.puntos} pts</span>` : ''}</header>
    ${t.piezas.map((p) => piezaHtml(t, p, v)).join('')}
    <details class="criterio"><summary>Ver criterio</summary><p>${escapeHtml(t.titulo)}</p>${criterios.length ? `<strong>Rúbrica de la tarea</strong>${criterios.map(c => `<p>${escapeHtml(c)}</p>`).join('')}` : ''}</details>
    ${abierta ? `<div class="jg-nota"><textarea class="jg-ta" data-nota="${t.id}" placeholder="Algo que quieras añadir, con tus palabras">${escapeHtml(nota)}</textarea><button class="mic" data-nmic="${t.id}" title="Dictar">${icon('mic')}</button></div>` : `<p class="jg-mini"><button class="ghost tiny" data-abrirnota="${t.id}">${icon('plus')} Nota</button></p>`}
  </section>`;
}

function dadosHtml(pl) {
  // Lo que se escribe desde la leccion, sin decision suya, tambien se dice aqui.
  const fields = S.data.preguntas?.fields || [];
  const libres = (pl.libres || []).map((id) => fields.find((f) => f.id === id)?.label || id);
  const items = [...pl.dados.map((d) => d.texto), ...(libres.length ? [`Desde la lección: ${libres.join(' · ')}`] : [])];
  if (!items.length) return '';
  return `<details class="jg-dados"><summary>${icon('check')} Ya puesto, sin preguntarte: ${items.length === 1 ? escapeHtml(items[0]) : items.length + ' cosas'}</summary><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></details>`;
}

/** El cuerpo de Responder en modo juego (sin el boton de generar, que pone responder.js). */
export function juegoHtml() {
  const pl = plan();
  const v = estado();
  if (!S.juegoDesde) S.juegoDesde = Date.now();
  return `<div class="jg" id="jg">${dadosHtml(pl)}${pl.tarjetas.map((t) => tarjetaHtml(t, v)).join('')}${pl.tarjetas.length ? '' : '<p class="hint">Esta tarea no necesita nada de ti: se escribe directo.</p>'}</div>`;
}

export function juegoResumen() {
  const pl = plan(); const v = estado();
  const listas = pl.tarjetas.filter((t) => tarjetaLista(t, v.valores) && !pendiente(t, v.valores)).length;
  return pl.tarjetas.length ? `${listas}/${pl.tarjetas.length} listas` : 'Nada que decidir';
}

function repintar() {
  const box = $('#jg');
  if (!box) return;
  const scroll = window.scrollY;
  box.outerHTML = juegoHtml();
  window.scrollTo(0, scroll);
  const sum = $('#outline .qfold > summary .sum'); if (sum) sum.textContent = juegoResumen();
  wireJuego();
}

// ---------- Jugar ----------

let saveTimer = null;
function guardar() {
  clearTimeout(saveTimer); saveTimer = null;
  saveTimer = setTimeout(() => flushJuego(false), 300);
}

// Lo escrito o dictado en las cajas pasa al estado (antes de repintar, para no perderlo).
function leerTextos(v) {
  for (const ta of document.querySelectorAll('[data-libre]')) v.valores[ta.dataset.libre].libre = ta.value.trim();
  for (const ta of document.querySelectorAll('[data-nota]')) v.valores['nota:' + ta.dataset.nota] = ta.value.trim();
  // Pegar cuenta como trabajo suyo: el plan ya no se rehace solo.
  for (const ta of document.querySelectorAll('[data-pegar]')) {
    const val = v.valores[ta.dataset.pegar] || (v.valores[ta.dataset.pegar] = {});
    if (ta.value.trim() !== (val.texto || '')) { val.texto = ta.value.trim(); v.toques = (v.toques || 0) + 1; }
  }
  for (const ta of document.querySelectorAll('[data-parte]')) {
    const val = v.valores[ta.dataset.parte];
    if (val) { val.partes = val.partes || []; if (ta.value.trim() && ta.value.trim() !== val.partes[+ta.dataset.k]) marcar(val, +ta.dataset.k); val.partes[+ta.dataset.k] = ta.value.trim(); }
  }
}

// Dictado en una caja del juego: lo que entra se guarda; un repintado lo corta antes.
let dictando = null;
function dictar(btn, ta) {
  if (!btn || !ta) return;
  dictate(null, btn, ta);
  dictando = btn.rec ? btn : null;
  btn.rec?.addEventListener('result', guardar);
  btn.rec?.addEventListener('end', () => { if (dictando === btn) dictando = null; guardar(); });
}

/** Lee las notas y frases escritas, rehace el texto de cada tarjeta y guarda. */
export function guardarJuego() { if (saveTimer) return flushJuego(); }

export async function flushJuego(escribir = false) {
  clearTimeout(saveTimer); saveTimer = null;
  const pl = plan();
  if (!pl) return;
  const v = estado();
  leerTextos(v);
  const previo = S.data.respuestas?._previo;
  const extras = Object.fromEntries((S.data.preguntas.lista || []).filter((q) => q.extra).map((q) => [q.id, S.data.respuestas?.[q.id] || '']));
  S.data.respuestas = { ...componer(pl, v.valores), ...extras, ...(previo ? { _previo: previo } : {}) };
  // El plan va con lo elegido: si la preparacion en segundo plano lo rehizo a la vez, lo
  // guardado es lo que el ve (y sus toques casan con sus piezas).
  await updateExtract(S.data.id, { juego: v, respuestas: S.data.respuestas, preguntas: S.data.preguntas });
}

function toque(fn) {
  const v = estado();
  dictando?.rec?.stop();
  leerTextos(v);
  fn(v.valores, v);
  if (!v.toques) markHint('juego'); // la ayuda se muestra hasta el primer uso
  v.toques = (v.toques || 0) + 1;
  repintar();
  guardar();
}

const piezaDe = (id) => plan().tarjetas.flatMap((t) => t.piezas).find((p) => p.id === id);

export function wireJuego() {
  const box = $('#jg');
  if (!box || box.wired) return;
  box.wired = true;
  requestAnimationFrame(() => {
    for (const texto of box.querySelectorAll('.opcion-texto')) {
      if (texto.scrollHeight > texto.clientHeight + 1) texto.classList.add('larga');
    }
  });
  for (const ta of box.querySelectorAll('textarea:not([aria-label])')) ta.setAttribute('aria-label', ta.closest('.jg-p')?.querySelector('.jg-q')?.textContent || ta.placeholder || 'Respuesta');
  box.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !box.contains(b)) return;
    const d = b.dataset;
    const recorte = b.querySelector('.opcion-texto');
    if (recorte && recorte.scrollHeight > recorte.clientHeight + 1) {
      recorte.classList.add('extendida');
      b.title = 'Pulsa para elegir esta opción';
      return;
    }
    if (d.propia) return toque(val => {
      const x = val[d.propia] || (val[d.propia] = {});
      x.personal = true; x.visto = true;
      x.sel = piezaDe(d.propia).tipo === 'uno' ? '' : [];
      setTimeout(() => $(`[data-libre="${d.propia}"]`)?.focus(), 0);
    });
    if (d.op) return toque((val) => {
      const p = piezaDe(d.op); const x = val[d.op] || (val[d.op] = {});
      x.visto = true; x.personal = false;
      if (p.tipo === 'uno') { x.sel = d.o; return; }
      const sel = x.sel || (x.sel = []);
      if (sel.includes(d.o)) { x.sel = sel.filter((id) => id !== d.o); return; }
      sel.push(d.o);
      if (sel.length > p.max) sel.shift(); // la mas antigua sale: elegir nunca bloquea
    });
    const tp = (id) => { const val = estado().valores; return val[id] || (val[id] = { i: 0, resp: {} }); };
    if (d.si) return toque(() => { const x = tp(d.si); x.resp[d.s] = { si: true, det: {}, ok: false }; x.mas = false; });
    if (d.no) return toque(() => { tp(d.no).resp[d.s] = { si: false }; });
    if (d.det) return toque(() => { const r = tp(d.det).resp[d.s]; if (r) r.det = { ...(r.det || {}), [d.d]: d.v }; });
    if (d.asi) return toque(() => { const r = tp(d.asi).resp[d.s]; if (r) r.ok = true; });
    // "No, mejor no" / "Quitar": esa situacion queda en "no" (no vuelve a preguntarse; "Ver otra vez" la trae).
    if (d.quitar) return toque(() => { tp(d.quitar).resp[d.s] = { si: false }; });
    if (d.cambiar) return toque(() => { const r = tp(d.cambiar).resp[d.s]; if (r) { r.det = {}; r.ok = false; } });
    if (d.parar) return toque(() => { tp(d.parar).parar = true; });
    if (d.seguir) return toque(() => { tp(d.seguir).parar = false; });
    if (d.mas) return toque(() => { tp(d.mas).mas = true; });
    if (d.reiniciar) return toque(() => { const x = tp(d.reiniciar); x.resp = {}; x.parar = false; });
    if (d.ajustar) return toque((val, v) => { const r = tp(d.tp).resp[d.s]; if (r) r.ok = true; v.notaAbierta = d.ajustar; setTimeout(() => { const ta = $(`[data-nota="${d.ajustar}"]`); ta?.focus(); dictar($(`[data-nmic="${d.ajustar}"]`), ta); }, 0); });
    // "dilo": tocar una ficha la elige (o la quita); lo que dijo con sus palabras se guarda aparte
    // y "Con mis palabras" lo devuelve. Tocar es suyo: desde ahi cuenta como "Dijo".
    if (d.dilo) return toque((val) => {
      const x = val[d.dilo] || (val[d.dilo] = { partes: [] }); const k = +d.k; x.partes = x.partes || []; marcar(x, k);
      const fichas = piezaDe(d.dilo).partes[k]?.fichas || [];
      if (x.partes[k] && !fichas.includes(x.partes[k])) x.propio = { ...(x.propio || {}), [k]: x.partes[k] };
      x.partes[k] = x.partes[k] === d.v ? '' : d.v; if (x.abierta === k) x.abierta = null;
    });
    if (d.otra) return toque((val) => {
      const x = val[d.otra] || (val[d.otra] = { partes: [] }); const k = +d.k; x.partes = x.partes || []; marcar(x, k); x.abierta = k;
      if ((piezaDe(d.otra).partes[k]?.fichas || []).includes(x.partes[k]) || !x.partes[k]) x.partes[k] = x.propio?.[k] || '';
      setTimeout(() => { const ta = $(`[data-parte="${d.otra}"][data-k="${d.k}"]`); ta?.focus(); if (!ta?.value) dictar($(`[data-pmic="${d.otra}"][data-k="${d.k}"]`), ta); }, 0);
    });
    if (d.abrirnota) return toque((val, v) => { v.notaAbierta = d.abrirnota; setTimeout(() => $(`[data-nota="${d.abrirnota}"]`)?.focus(), 0); });
    if (d.nmic) dictar(b, $(`[data-nota="${d.nmic}"]`));
    if (d.pmic) dictar(b, $(`[data-parte="${d.pmic}"][data-k="${d.k}"]`));
  });
  for (const ta of box.querySelectorAll('textarea.jg-ta')) {
    autosize(ta, 44);
    ta.addEventListener('input', () => { autosize(ta, 44); if (ta.dataset.parte) { const x = estado().valores[ta.dataset.parte]; if (x) marcar(x, +ta.dataset.k); } guardar(); });
    ta.addEventListener('blur', guardar);
    if (ta.dataset.pegar) ta.addEventListener('change', () => { leerTextos(estado()); repintar(); guardar(); }); // el ✓ de la tarjeta
  }
}

