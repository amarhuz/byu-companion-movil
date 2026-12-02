// Títulos en español (02-12, Daniel): los de los anuncios y los mensajes salían en inglés en Avisos,
// y al abrirlos el título se cortaba en la barra. Se traducen una vez (en la computadora, con el
// traductor local, gratis; en el teléfono, con la nube: unas pocas palabras) y se guardan en este
// aparato: titulosEs = { inglés: español }, los últimos 400.

import { ask } from './messaging.js';

const CLAVE = 'titulosEs';
const MAX = 400;
let memo = null;
const intentados = new Set(); // lo que falló no se vuelve a pedir en esta pantalla

async function cargar() {
  if (!memo) memo = (await chrome.storage.local.get(CLAVE))[CLAVE] || {};
  return memo;
}

/** Todos los guardados (copia), para pintar una lista sin esperar. */
export async function titulosEs() { return { ...(await cargar()) }; }

/** El de un título, o '' si aún no está. */
export async function tituloEs(t) { return (await cargar())[String(t || '').trim()] || ''; }

/** Traduce los que faltan, de una vez. Devuelve cuántos nuevos hay. */
export async function traducirTitulos(textos) {
  const m = await cargar();
  const falta = [...new Set((textos || []).map((t) => String(t || '').trim()).filter((t) => t && !m[t] && !intentados.has(t)))];
  if (!falta.length) return 0;
  for (const t of falta) intentados.add(t);
  const out = await ask('translate-many', { texts: falta, from: 'en', target: 'es' });
  let n = 0;
  falta.forEach((t, k) => { const es = String(out?.[k] || '').trim(); if (es) { m[t] = es; n++; } });
  const claves = Object.keys(m);
  if (claves.length > MAX) for (const k of claves.slice(0, claves.length - MAX)) delete m[k];
  await chrome.storage.local.set({ [CLAVE]: m });
  return n;
}
