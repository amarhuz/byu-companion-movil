// Capa de proveedores. Toda llamada a IA pasa por aquí.
// Local por defecto; nube solo cuando se pide (provider:'cloud') o cuando el
// modelo local no existe en el equipo y hay key configurada (se informa en `provider`).

import * as tLocal from './translator-local.js';
import * as detector from './detector-local.js';
import * as aiLocal from './ai-local.js';
import * as aiCloud from './ai-cloud.js';
import { buildPrompt, parseJson, SYSTEM_PROMPT } from '../core/prompts.js';
import { codedError } from './errors.js';

export async function status() {
  const [translator, translatorBack, languageDetector, model] = await Promise.all([
    tLocal.availability('en', 'es'),
    tLocal.availability('es', 'en'),
    detector.availability(),
    aiLocal.availability()
  ]);
  return { translator, translatorBack, detector: languageDetector, model };
}

/** → { text, provider:'local' }. Siempre el traductor de Chrome; el respaldo DeepL se quito
 * el 2026-09-19 (nunca se configuro: si lo local falla, el error se ve y se arregla). */
export async function translate(text, { from = 'en', to = 'es' } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return { text: '', provider: 'local' };
  return { text: await tLocal.translate(clean, from, to), provider: 'local' };
}

/** Varias cadenas en una llamada (lectura bilingüe). → string[] */
export async function translateMany(texts, opts = {}) {
  const out = [];
  for (const t of texts || []) {
    try {
      out.push((await translate(t, opts)).text);
    } catch (err) {
      if (out.length === 0) throw err; // si falla la primera, algo está mal de verdad
      out.push('');
    }
  }
  return out;
}

export function warm() {
  return aiLocal.warm(SYSTEM_PROMPT);
}

export function detect(text) {
  return detector.detect(text);
}

/**
 * kind: 'explain' | 'free'   input: { text, context, course }
 * → { text, provider:'local'|'cloud', model? }
 */
export async function ai(kind, input, { provider = 'local', config, signal, onChunk } = {}) {
  const avail = provider === 'cloud' ? null : await aiLocal.availability();
  // Lo que pide JSON (campos, preguntas, pesos, calificar…) necesita la nube: Nano no
  // sostiene esos contratos. Si hay key, va a la nube aunque se pidiera local.
  const probe = buildPrompt(kind, input, { provider: 'local' });
  const toCloud = provider === 'cloud' || (avail === 'unavailable' && config?.cloud?.apiKey) || (probe.json && config?.cloud?.apiKey);
  if (!toCloud && probe.json) throw codedError('needs-cloud', 'Esta acción necesita la nube (Opciones → Nube).');
  const { system, user, image, outputLanguage, json } = toCloud ? buildPrompt(kind, input, { provider: 'cloud' }) : probe;
  if (toCloud) {
    const r = await aiCloud.complete({ system, user, image, config: config?.cloud, signal, onChunk, json });
    // Si pedia JSON y no vino JSON, una segunda oportunidad con el crudo delante (P28).
    if (json && !parseJson(r.text)) {
      const again = await aiCloud.complete({ system, user: user + '\n\nYour previous answer was not valid JSON. Answer again with ONLY the JSON object. Previous answer:\n' + String(r.text || '').slice(0, 1500), image, config: config?.cloud, signal, json });
      return again;
    }
    return r;
  }
  if (image) return aiLocal.completeWithImage({ system, user, image, signal, onChunk });
  return aiLocal.complete({ system, user, signal, onChunk, outputLanguage });
}
