// La tarea en pasos, en el teléfono (docs/16, Fase 2): Entender · Responder · Entregable · Nota,
// una pantalla cada uno y la acción principal fija abajo, al alcance del pulgar. Es solo la piel:
// el motor (Destacados, el juego, el entregable, la nota) es el de la computadora y pinta lo
// mismo; aquí se decide qué parte se ve y qué botón va abajo. Ese botón es casi siempre el de la
// propia pantalla, "en espejo": el mismo botón, abajo (pulsarlo pulsa el de verdad, y su texto
// y su espera se copian solos). En Responder, una tarjeta del juego por pantalla con su avance.
// En la computadora no hace nada: sigue la página de siempre.

import { sameUrl } from '../core/library.js';
import { estadoEntregable, vigentePara } from '../core/avance.js';
import { deliveryFresh } from './campos.js';
import { paraClaudeCode } from './encargo.js';
import { $, OUTLINE_KINDS, S } from './shared.js';

let escuchando = false;
let paso = 0;           // 0: sin pasos (computadora, o tarea entregada o cerrada)
let carta = 0;          // la tarjeta del juego que se ve en Responder
let esperando = 0;      // desde cuándo se espera el entregable (tras pulsar Escribir)
let ocupado = false;    // y si ya se vio el botón escribiendo (antes puede pedir confirmación)
let observador = null;
let barra = null;
const usados = new Set(); // los botones de la pantalla que están ahora en la barra

// La nota es de una versión anterior del entregable (se corrigió y se volvió a traducir después).
const notaVieja = () => !!S.data?.grading && !vigentePara(S.data, S.data.grading);

const movil = () => document.documentElement.classList.contains('movil');
const esTarea = () => OUTLINE_KINDS.has(S.data?.kind) && !S.data.tramite && (!S.data.opcional || S.data.showFull);

// Dónde se quedó en esta tarea (mientras la app siga abierta): al volver de un material o de
// Tareas, se sigue en el mismo paso y la misma tarjeta.
const clave = (k) => `${k}:${S.data?.id}`;
const leer = (k) => { try { return sessionStorage.getItem(clave(k)); } catch { return null; } };
const apuntar = (k, v) => { try { sessionStorage.setItem(clave(k), String(v)); } catch { /* sin almacén: no pasa nada */ } };

export const enPasos = () => paso > 0;

/** Al abrir la tarea: en pasos desde el primer momento, salvo lo ya entregado (se ve entero). */
export async function montarPasosSiToca() {
  if (!esTarea() || document.body.classList.contains('completa')) return;
  const { todoCache } = await chrome.storage.local.get('todoCache');
  const it = (todoCache?.items || []).find((x) => sameUrl(x.url) === sameUrl(S.data.url));
  if (it?.submitted || it?.excused) return;
  montarPasos();
}

// El paso con que se abre: donde se quedó o, si no, por lo que ya está hecho.
function inicial() {
  const hay = !!(S.data.campos?.es || S.data.archivo || S.data.encargo); // tras "Empezar de cero" ya no hay entregable
  const visto = +leer('paso');
  if (visto === 4 && hay && !S.data.encargo && !deliveryFresh()) return 3;
  if (visto >= 1 && visto <= 4 && (visto < 3 || hay)) return visto;
  if (vigentePara(S.data, S.data.grading)) return 4;
  if (hay) return 3;
  return empezo() ? 2 : 1;
}
function empezo() {
  const r = S.data.respuestas || {};
  if (S.data.preguntas?.modo === 'juego') return (S.data.juego?.toques || 0) > 0;
  return Object.entries(r).some(([k, v]) => k !== '_previo' && String(v || '').trim());
}

/** Monta los pasos, o los repinta si ya están (task.js lo llama con cada barra de pasos). */
export function montarPasos() {
  if (!esTarea() || document.body.classList.contains('completa')) return;
  if (paso) { pintar(); return; }
  paso = inicial();
  carta = Math.max(0, +leer('carta') || 0);
  document.body.classList.add('pasos');
  barra = document.createElement('div');
  barra.id = 'accion';
  barra.className = 'accion';
  barra.innerHTML = '<button class="sec" hidden></button><button class="main primary"></button>';
  barra.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b?.accion && !b.disabled) b.accion(); });
  if (movil()) document.body.append(barra);
  else {
    const lateral = document.createElement('aside');
    lateral.id = 'revision';
    lateral.innerHTML = '<h2>Antes de entregar</h2><p class="fecha"></p><strong class="version"></strong><p class="nota-version"></p><details><summary>Rúbrica</summary><ul></ul></details>';
    for (const r of S.data.rubric || []) {
      const li = document.createElement('li');
      li.textContent = [r.criterio, r.detalle].filter(Boolean).join(' · ');
      lateral.querySelector('ul').append(li);
    }
    lateral.querySelector('details').hidden = !S.data.rubric?.length;
    lateral.append(barra);
    $('#steps').after(lateral);
    $('#modo-tarea').hidden = false;
    $('#vista-completa').onclick = () => {
      const completa = document.body.classList.toggle('completa');
      $('#vista-completa').textContent = completa ? 'Volver a los pasos' : 'Vista completa';
      if (completa) { quitarPasos(); $('#modo-tarea').hidden = false; }
      else montarPasos();
    };
  }
  $('#prep').insertAdjacentHTML('afterend', '<div id="avance-jg" class="avance-jg"><div class="lbl"><span></span><span></span></div><div class="pista"><i></i></div></div><p id="pasos-vacio" class="pasos-vacio" hidden></p>');
  // Escribir la tarea (desde la barra o desde la pantalla): al terminar se pasa solo al Entregable.
  if (!escuchando) document.addEventListener('click', (e) => { if (paso && e.target.closest?.('#q-gen')) { esperando = Date.now(); ocupado = false; } }, true);
  // Lo que pinta el motor (una tarjeta tocada, un botón que espera, el entregable que llega)
  // repinta la barra. Antes de dibujarse: sin parpadeo de tarjetas.
  escuchando = true;
  observador = new MutationObserver(pintar);
  for (const sel of ['#outline', '#rubric', '#entrega']) observador.observe($(sel), { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'class', 'open', 'hidden'] });
  pintar();
}

/** La tarea ya entregada o cerrada: la página entera, como en la computadora. */
export function quitarPasos() {
  if (!paso) return;
  paso = 0;
  observador?.disconnect(); observador = null;
  barra?.remove(); barra = null;
  $('#revision')?.remove();
  $('#modo-tarea').hidden = true;
  $('#avance-jg')?.remove(); $('#pasos-vacio')?.remove();
  document.body.classList.remove('pasos');
  for (const k of ['paso', 'juego', 'primera', 'ultima']) delete document.body.dataset[k];
  for (const el of document.querySelectorAll('.en-barra, .jg-card.actual')) el.classList.remove('en-barra', 'actual');
}

export function irPaso(n) {
  esperando = 0; ocupado = false; // ir a otro paso a mano: ya no se salta solo al llegar el entregable
  paso = n;
  apuntar('paso', n);
  pintar();
  enfocarPaso();
}

function enfocarPaso() {
  const destino = [...document.querySelectorAll('.jg-card.actual h3, #brief h2, #outline h2, #outline .post, #rubric h2, #entrega h2')].find(el => el.offsetHeight) || $('#steps');
  destino.tabIndex = -1;
  destino.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function otraCarta(d) {
  carta += d;
  apuntar('carta', carta);
  pintar();
  enfocarPaso();
}

// ---------- Pintar: qué se ve y qué va abajo ----------

// Solo se escribe lo que cambia: lo que se escribe dentro de la tarea avisa al observador, y
// escribir lo mismo otra vez no debe volver a avisar.
const marca = (el, c, on) => { if (el && el.classList.contains(c) !== !!on) el.classList.toggle(c, !!on); };
const dato = (k, v) => { const b = document.body; if (v == null) { if (k in b.dataset) delete b.dataset[k]; } else if (b.dataset[k] !== v) b.dataset[k] = v; };

function pintar() {
  if (!paso || !barra) return;
  llego(); // primero: puede cambiar de paso, y lo que se mide abajo tiene que ser lo que ya se ve
  dato('paso', String(paso));
  for (const a of document.querySelectorAll('#steps [data-paso]')) {
    const actual = +a.dataset.paso === paso;
    marca(a, 'visto', actual);
    if (actual) {
      a.setAttribute('aria-current', 'step');
      const btn = $('#steps .elegir-paso');
      if (btn) btn.textContent = `${paso} de 4 · ${a.dataset.nombre}   ·   Pasos ⌄`;
    } else a.removeAttribute('aria-current');
  }
  // Responder: las preguntas, siempre a la vista. Con entregable la computadora las pliega en una
  // línea, y aquí esa línea no se ve: en una tarea de Excel ya creada, Responder salía vacío.
  const fold = paso === 2 && $('#outline .qfold');
  if (fold && !fold.open) fold.open = true;
  const juego = paso === 2 ? cartas() : null;
  dato('juego', juego ? '' : null);
  dato('primera', juego && juego.k === 0 ? '' : null);
  dato('ultima', juego && juego.k === juego.n - 1 ? '' : null);
  avance(juego);
  vacio();
  crecer();
  usados.clear();
  const lateral = $('#revision');
  if (lateral) {
    const fecha = S.data.due && new Date(S.data.due);
    lateral.querySelector('.fecha').textContent = [fecha && fecha.toLocaleString('es', {dateStyle:'medium',timeStyle:'short'}), S.data.points && S.data.points + ' pts'].filter(Boolean).join(' · ');
    lateral.querySelector('.version').textContent = estadoEntregable(S.data) || (paso === 1 ? 'Revisa las instrucciones' : 'Responde las preguntas');
    lateral.querySelector('.nota-version').textContent = notaVieja() ? 'La estimación corresponde a una versión anterior.' :
      vigentePara(S.data, S.data.grading) ? 'Estimación vigente' : S.data.filled && !vigentePara(S.data, S.data.filled) ? 'La copia anterior no incluye tus cambios.' : 'La entrega se hace en Canvas.';
  }
  const { main, sec } = accion(juego);
  poner(barra.querySelector('.main'), main);
  poner(barra.querySelector('.sec'), sec);
  for (const el of document.querySelectorAll('.en-barra')) if (!usados.has(el)) marca(el, 'en-barra', false);
}

// Tras pulsar Escribir: si llegó el entregable nuevo, al Entregable; si el redactor pregunta algo
// o falta tocar una tarjeta, se queda en Responder mostrando eso.
function llego() {
  if (!esperando || paso !== 2) return;
  const nuevo = (S.data.campos?.esAt || 0) > esperando || (S.data.archivo?.at || 0) > esperando || (S.data.encargo?.at || 0) > esperando;
  if (nuevo && $('#outline > .post')) { esperando = 0; ocupado = false; paso = 3; apuntar('paso', 3); window.scrollTo(0, 0); return; }
  if ($('#q-gen')?.disabled) { ocupado = true; return; } // escribiendo
  if (!ocupado) return; // aún no empezó (pide confirmación, guarda lo elegido)
  esperando = 0; ocupado = false;
  const cs = [...document.querySelectorAll('#jg > .jg-card')];
  const extra = (S.data.preguntas?.lista || []).some((p) => p.extra && !String(S.data.respuestas?.[p.id] || '').trim());
  if (extra) carta = cs.length - 1; // las preguntas que faltan van con la última tarjeta
  else { const k = cs.findIndex((c) => !c.classList.contains('lista')); if (k >= 0) carta = k; }
}

// El juego: una tarjeta por pantalla. Las demás se esconden (clase .actual en la que se ve).
function cartas() {
  if (S.data.preguntas?.modo !== 'juego') return null;
  const cs = [...document.querySelectorAll('#jg > .jg-card')];
  if (!cs.length) return null;
  carta = Math.min(Math.max(0, carta), cs.length - 1);
  cs.forEach((c, k) => marca(c, 'actual', k === carta));
  return { n: cs.length, k: carta, pts: cs[carta].querySelector('.jg-pts')?.textContent || '' };
}

function avance(juego) {
  const el = $('#avance-jg');
  if (!el || !juego) return;
  const [a, b] = el.querySelectorAll('.lbl span');
  const t = `Pregunta ${juego.k + 1} de ${juego.n}`;
  if (a.textContent !== t) a.textContent = t;
  if (b.textContent !== juego.pts) b.textContent = juego.pts;
  const w = Math.round(((juego.k + 1) / juego.n) * 100) + '%';
  const i = el.querySelector('i');
  if (i.style.width !== w) i.style.width = w;
}

// Las cajas de texto se ajustan a lo que llevan, pero las de un paso o una tarjeta escondidos se
// midieron sin verse: salían todas con la misma altura, cortando un correo largo y dejando
// enorme un asunto de una línea (30-11, W06 en el iPhone). Cada caja se mide la primera vez que
// se ve, y otra vez en cada cambio de paso o de tarjeta; al escribir, la ajusta su propia pantalla.
let medidas = new WeakSet();
let medido = '';
const minimo = (ta) => (ta.classList.contains('inline') ? 38 : ta.classList.contains('jg-ta') ? 44 : 64);
function crecer() {
  const ahora = paso + ':' + carta;
  if (ahora !== medido) { medido = ahora; medidas = new WeakSet(); }
  for (const ta of document.querySelectorAll('#outline textarea, #rubric textarea')) {
    if (medidas.has(ta) || !ta.offsetParent) continue; // escondida: se mide al verse
    medidas.add(ta);
    ta.style.height = 'auto';
    ta.style.height = Math.max(minimo(ta), ta.scrollHeight + 2) + 'px';
  }
}

// Un paso sin nada que ver todavía lo dice, en una línea.
function vacio() {
  const el = $('#pasos-vacio');
  if (!el) return;
  const t = paso === 3 && !$('#outline > .post') ? (paraClaudeCode(S.data) ? 'Aquí aparece el encargo para Claude Code cuando lo prepares en Responder.' : 'Aquí aparece tu entregable cuando escribas la tarea en Responder.')
    : paso === 4 && $('#rubric').hidden && $('#entrega').hidden ? 'Cuando el entregable esté en inglés, aquí lo descargas y lo subes.' : '';
  if (el.textContent !== t) el.textContent = t;
  if (el.hidden !== !t) el.hidden = !t;
}

// El botón de la pantalla, abajo: lo mismo que dice y lo mismo que hace.
function espejo(orig) {
  usados.add(orig);
  marca(orig, 'en-barra', true);
  return { texto: orig.textContent.trim(), off: orig.disabled, fn: () => orig.click() };
}

const volver = () => ({ texto: 'Volver a Tareas', fn: () => $('.bar .back')?.click() });

function accion(juego) {
  if (paso === 1) {
    if (S.data.encargo && paraClaudeCode(S.data)) return { main: { texto: 'Ir al encargo', fn: () => irPaso(3) } };
    if (S.data.campos?.es || S.data.archivo) return { main: { texto: 'Ir al entregable', fn: () => irPaso(3) } };
    return { main: { texto: empezo() ? 'Seguir respondiendo' : 'Empezar a responder', fn: () => irPaso(2) } };
  }
  if (paso === 2) {
    const atras = juego && juego.k > 0 ? { texto: 'Anterior', fn: () => otraCarta(-1) } : null;
    if (juego && juego.k < juego.n - 1) return { main: { texto: 'Siguiente', fn: () => otraCarta(1) }, sec: atras };
    const gen = $('#q-gen');
    // "¿Escribir de nuevo? … Sí · No": mientras se confirma, el botón no está; abajo, lo mismo.
    const conf = $('#outline .confirm');
    if (!gen && conf) return { main: { texto: 'Sí, ' + (conf.textContent.match(/¿([^?]+)\?/)?.[1] || 'seguir').toLowerCase(), fn: () => conf.children[1].click() }, sec: { texto: 'No', fn: () => conf.children[2].click() } };
    if (!gen) return { main: { texto: 'Preparando las opciones…', off: true } };
    // Ya escrita: abajo, ir a verla; "Escribir de nuevo" queda en la pantalla, sin destacar.
    if (!gen.classList.contains('primary') && !gen.disabled && (S.data.campos?.es || S.data.archivo)) return { main: { texto: 'Ver el entregable', fn: () => irPaso(3) }, sec: atras };
    return { main: espejo(gen), sec: atras };
  }
  if (paso === 3) {
    // Presentación o Excel: copiar el encargo para Claude Code; copiado, a Entregar.
    if (paraClaudeCode(S.data)) {
      const c = $('#enc-copy');
      if (!c) return { main: { texto: 'Ir a Responder', fn: () => irPaso(2) } };
      return c.classList.contains('primary') ? { main: espejo(c) } : { main: { texto: 'Entregar', fn: () => irPaso(4) }, sec: { texto: 'Copiar', fn: () => c.click() } };
    }
    const post = $('#outline > .post');
    if (!post) return { main: { texto: 'Ir a Responder', fn: () => irPaso(2) } };
    // Listo en inglés: lo siguiente es la nota y, tras ella, Entregar (descargar y subir). Si no,
    // el botón de la pantalla (traducir).
    if (deliveryFresh()) {
      if (!(S.data.rubric || []).length) return { main: { texto: 'Entregar', fn: () => irPaso(4) } };
      // Estimándose sola (Paso 3): se ve que está en ello; tocar lleva a la Nota.
      const gg = $('#grade-go');
      if (gg?.classList.contains('busy')) return { main: { texto: gg.textContent.trim() || 'Estimando…', fn: () => irPaso(4) } };
      const estimar = !S.data.grading || notaVieja();
      return { main: { texto: estimar ? (S.data.grading ? 'Estimar de nuevo' : 'Estimar la nota') : 'Ver la nota', fn: () => { irPaso(4); const g = $('#grade-go'); if (estimar && g && !g.disabled) g.click(); } } };
    }
    const orig = post.querySelector('button.primary, a.btn.primary');
    if (!orig) return { main: volver() };
    // Si no pudo (huecos "[falta: …]" sin completar, un error), el aviso sale al pie del entregable,
    // lejos de la vista: se lleva allí, al primer hueco o al aviso.
    const e = espejo(orig);
    return { main: { ...e, fn: () => { e.fn(); const st = $('#cam-st, #arc-st'); if (st?.textContent.trim() && !orig.disabled) ($('#outline .field.falta') || st).scrollIntoView({ block: 'center' }); } } };
  }
  // Nota y, debajo, Entregar: estimar → corregir lo que falta → descargar → subir en Canvas.
  const ent = $('#entrega:not([hidden]) button.primary, #entrega:not([hidden]) a.btn.primary');
  if ($('#rubric').hidden) return { main: ent ? espejo(ent) : volver() };
  const g = $('#grade-go');
  if (g?.disabled && !g.classList.contains('busy')) { // cambió en español: se traduce antes de estimar
    const cambios = !!S.data.campos?.en;
    return { main: { texto: cambios ? 'Traducir los cambios' : 'Ir al entregable', fn: () => { irPaso(3); const t = cambios && $('#cam-tr.primary'); if (t && !t.disabled) t.click(); } } };
  }
  if (g && (!S.data.grading || notaVieja())) return { main: espejo(g) };
  const fx = $('#fix-send') || $('#fix-go');
  if (fx) return { main: espejo(fx) };
  if (ent) return { main: espejo(ent) };
  return { main: volver() };
}

function poner(btn, a) {
  if (!a) { if (!btn.hidden) btn.hidden = true; btn.accion = null; return; }
  if (btn.hidden) btn.hidden = false;
  if (btn.textContent !== a.texto) btn.textContent = a.texto;
  if (btn.disabled !== !!a.off) btn.disabled = !!a.off;
  btn.accion = a.fn || null;
}
