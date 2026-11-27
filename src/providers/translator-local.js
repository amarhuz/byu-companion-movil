// Chrome Translator API (on-device). Se ejecuta en el offscreen document o en
// páginas de la extensión (opciones, para la descarga inicial con progreso).

import { codedError } from './errors.js';

const cache = new Map(); // "en>es" → Promise<Translator>
const IDLE_MS = 5 * 60 * 1000;
let idleTimer = null;

export function isSupported() {
  return typeof Translator !== 'undefined';
}

export async function availability(from = 'en', to = 'es') {
  if (!isSupported()) return 'unavailable';
  try {
    return await Translator.availability({ sourceLanguage: from, targetLanguage: to });
  } catch {
    return 'unavailable';
  }
}

/** Chrome limita cuántos traductores pueden existir a la vez: se liberan tras 5 min sin uso. */
export function release() {
  clearTimeout(idleTimer);
  for (const p of cache.values()) p.then((t) => { try { t.destroy(); } catch {} }).catch(() => {});
  cache.clear();
}

function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(release, IDLE_MS);
}

/**
 * Obtiene (y cachea) un traductor para el par de idiomas.
 * `monitor` solo se pasa desde la página de opciones, donde hay clic del usuario
 * y barra de progreso; ahí sí se permite iniciar la descarga.
 */
export function get(from, to, { monitor } = {}) {
  const key = from + '>' + to;
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    if (!isSupported()) throw codedError('local-unavailable', 'Este Chrome no expone la Translator API.');
    try {
      // Sin esperas antes de create(): si hay clic del usuario, no lo perdemos.
      return await Translator.create({ sourceLanguage: from, targetLanguage: to, monitor });
    } catch (err) {
      console.error(`Translator.create(${from}→${to}) falló: ${err?.name}: ${err?.message}`);
      if (err?.name === 'NotAllowedError') {
        throw codedError('needs-download', 'El pack de traducción no está descargado. Ábrelo en Opciones → Modelos locales.');
      }
      const avail = await availability(from, to);
      throw codedError(err?.name || 'error', `${err?.name || 'Error'}: ${err?.message || err} (estado: ${avail})`);
    }
  })();
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  touch();
  return p;
}

/** Descarga el pack (desde opciones) y libera el traductor: solo hacía falta el pack. */
export async function download(from, to, { monitor } = {}) {
  const t = await get(from, to, { monitor });
  try { t.destroy(); } catch {}
  cache.delete(from + '>' + to);
  return availability(from, to);
}

export async function translate(text, from = 'en', to = 'es') {
  touch();
  try {
    const t = await get(from, to);
    return await t.translate(text);
  } catch (err) {
    // El traductor pudo quedar inválido (límite de servicios, cambio de estado): uno nuevo y reintento.
    if (err?.code === 'needs-download' || err?.code === 'local-unavailable') throw err;
    release();
    const t = await get(from, to);
    return await t.translate(text);
  }
}
