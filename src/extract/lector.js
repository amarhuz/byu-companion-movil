// El lector del teléfono (docs/16, Fase 3): en una lectura o un devocional, la letra se ajusta con
// "Aa" (cuatro tamaños; se recuerda en este teléfono), una barra fina bajo el título dice cuánto
// llevas, y al final de lo que se lee está "Marcar como leída" (el mismo botón de Destacados, que
// queda arriba por si ya la leíste en la computadora). En la computadora no hace nada.

import { $, S } from './shared.js';

// En rem: siguen además al tamaño de letra del iPhone (17·19·21·24 px con el tamaño normal).
const TAM = ['1rem', '1.118rem', '1.235rem', '1.412rem']; // el segundo es el de siempre en el teléfono
const CLAVE = 'byu-lector';

// Sin nada guardado, el de siempre (un vacío se leía como 0: el más pequeño).
const tamGuardado = () => { try { const v = localStorage.getItem(CLAVE); const k = v == null ? 1 : +v; return Number.isInteger(k) && k >= 0 && k < TAM.length ? k : 1; } catch { return 1; } };
const aplicar = (k) => document.documentElement.style.setProperty('--lector', TAM[k]);

export function montarLector() {
  if (document.body.classList.contains('lector')) return;
  document.body.classList.add('lector');
  // En la computadora, solo "Marcar como leída" al final (30-11): al terminar de leer se estaba abajo
  // y el botón quedaba arriba. Arriba sigue, por si ya la leíste. Letra y barra, solo en el teléfono.
  if (!document.documentElement.classList.contains('movil')) { finDeLectura(); return; }
  aplicar(tamGuardado());

  // Aa: un menú como el "•••" (en el teléfono sube como hoja). Tocar un tamaño lo aplica al momento.
  $('.bar .acts')?.insertAdjacentHTML('afterbegin', `<details class="menu" id="aa"><summary class="icon-btn aa" aria-label="Tamaño de la letra">Aa</summary><div class="sheet"><span class="sub">Tamaño de la letra</span><div class="segmented tam" role="group" aria-label="Tamaño de la letra">${TAM.map((t, k) => `<button data-tam="${k}" style="font-size:${14 + k * 3}px">A</button>`).join('')}</div></div></details>`);
  const pintarTam = () => { const k = tamGuardado(); for (const b of document.querySelectorAll('[data-tam]')) b.classList.toggle('on', +b.dataset.tam === k); };
  for (const b of document.querySelectorAll('[data-tam]')) b.addEventListener('click', () => {
    try { localStorage.setItem(CLAVE, b.dataset.tam); } catch { /* sin almacén: vale para esta pantalla */ }
    aplicar(+b.dataset.tam);
    pintarTam();
  });
  pintarTam();

  // Cuánto llevas: una barra fina al pie de la barra del título.
  const bar = $('.bar');
  bar?.insertAdjacentHTML('beforeend', '<div class="avance-lectura" aria-hidden="true"><i></i></div>');
  const i = bar?.querySelector('.avance-lectura i');
  let pendiente = false;
  const medir = () => {
    pendiente = false;
    const total = document.documentElement.scrollHeight - innerHeight;
    const w = total > 40 ? Math.min(100, Math.max(0, (scrollY / total) * 100)) : 0;
    if (i) i.style.width = w.toFixed(1) + '%';
  };
  const pedir = () => { if (!pendiente) { pendiente = true; requestAnimationFrame(medir); } };
  window.addEventListener('scroll', pedir, { passive: true });
  new ResizeObserver(pedir).observe(document.body);

  finDeLectura();
}

// Al final de lo que se lee: "Marcar como leída", espejo del botón de Destacados (mismo texto,
// mismo efecto: también marca en Canvas).
function finDeLectura() {
  $('#out')?.insertAdjacentHTML('afterend', '<div class="fin-lectura"><button id="fin-leida"></button></div>');
  const fin = $('#fin-leida');
  const copiar = () => {
    const b = S.readBtn;
    if (!b || !fin) return;
    fin.textContent = b.textContent;
    fin.className = b.classList.contains('primary') ? 'primary' : '';
    fin.title = b.title || '';
  };
  fin?.addEventListener('click', () => S.readBtn?.click());
  // También en el menú •••, para marcarla sin bajar hasta el final (02-12, Daniel).
  const menuB = $('#menu-leida');
  menuB?.addEventListener('click', () => { S.readBtn?.click(); const m = $('#menu'); if (m) m.open = false; });
  const copiarMenu = () => { const b = S.readBtn; if (!b || !menuB) return; menuB.textContent = b.textContent; menuB.hidden = false; };
  const conectar = (n = 0) => {
    if (!S.readBtn) { if (n < 50) setTimeout(() => conectar(n + 1), 200); return; }
    new MutationObserver(() => { copiar(); copiarMenu(); }).observe(S.readBtn, { childList: true, characterData: true, subtree: true, attributes: true });
    copiar(); copiarMenu();
  };
  conectar();
}
