// Los pesos relativos de lo pendiente, puestos por el modelo con las señales de tamaño
// delante, y guardados por elemento: el modelo solo se llama para lo nuevo (o lo que
// cambió de tamaño), así que Actualizar tarda lo que tarda Canvas.

import { askAi } from './messaging.js';
import { parseJson } from './prompts.js';
import { getSettings, heavyProvider } from './settings.js';

const KEY = 'pesoCache';
const TTL = 30 * 864e5;
const FALLBACK_TTL = 36e5; // una hora: lo que no devolvio el modelo se reintenta despues

// Sin modelo, o si falla: un peso por tipo, para que Hoy siga funcionando.
const FALLBACK = { Tarea: 7, Discusión: 5, Cuestionario: 2, Lectura: 3, Devocional: 4, Gathering: 6, Evento: 4 };

// La version va en el hash: al cambiar las anclas del prompt, se vuelven a pedir los pesos.
const hashOf = (size) => 'v4:' + JSON.stringify(size || {});

// Devuelve los mismos elementos con `peso` y `motivo`. Las llamadas se encadenan: si dos
// vistas piden a la vez, la segunda espera y encuentra los pesos ya guardados.
let lock = Promise.resolve();
export function pesosDe(items) {
  const run = lock.then(() => pesosNow(items));
  lock = run.catch(() => {});
  return run;
}

async function pesosNow(items) {
  const { [KEY]: cache = {} } = await chrome.storage.local.get(KEY);
  const now = Date.now();
  const out = items.map((it) => {
    const hit = cache[it.key];
    const fresh = hit && hit.hash === hashOf(it.size) && now - hit.at < TTL;
    return fresh ? { ...it, peso: hit.peso, motivo: hit.motivo } : { ...it, peso: null, motivo: '' };
  });
  const missing = out.filter((it) => it.peso == null);
  // En el teléfono no se le pide nada a la IA de fondo (Daniel, 28-11: que prepare la
  // computadora): los pesos vienen de la nube (los puso la computadora) y lo que falte va con el
  // peso de su tipo, sin guardarlo (para no pisar los de la computadora).
  if (missing.length && globalThis.BYU_MOVIL) {
    for (const it of missing) { it.peso = FALLBACK[it.kind] ?? 3; it.motivo = ''; }
    return out;
  }
  if (missing.length) {
    const settings = await getSettings();
    let got = {};
    try {
      // Se manda la lista completa para que el modelo relacione (la lectura base de la
      // tarea), pero solo se guardan los que faltaban.
      const r = await askAi({ kind: 'pesos', input: { items: out }, provider: heavyProvider(settings) });
      const j = parseJson(r?.text || '');
      for (const row of j?.items || []) if (row?.key) got[row.key] = { peso: clamp(row.peso), motivo: String(row.motivo || '').trim().slice(0, 80) };
    } catch (err) {
      console.warn('[BYU Companion] pesos:', err?.message);
    }
    for (const it of missing) {
      const g = got[it.key];
      it.peso = g?.peso ?? FALLBACK[it.kind] ?? 3;
      it.motivo = g?.motivo || '';
      // Lo que el modelo no devolvio se guarda igual, con vida corta: si no, se le
      // volveria a pedir en cada redibujo (cada foco de ventana) mientras dure el hueco.
      cache[it.key] = g ? { at: now, hash: hashOf(it.size), peso: it.peso, motivo: it.motivo } : { at: now - TTL + FALLBACK_TTL, hash: hashOf(it.size), peso: it.peso, motivo: '', fallback: true };
    }
    for (const k of Object.keys(cache)) if (now - cache[k].at > TTL) delete cache[k];
    await chrome.storage.local.set({ [KEY]: cache });
  }
  return out;
}

const clamp = (n) => { const v = Number(n); return Number.isFinite(v) ? Math.min(10, Math.max(1, Math.round(v))) : null; };
