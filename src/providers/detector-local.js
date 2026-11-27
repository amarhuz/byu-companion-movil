// Chrome Language Detector API (on-device).

import { codedError } from './errors.js';

let detectorPromise = null;

export function isSupported() {
  return typeof LanguageDetector !== 'undefined';
}

export async function availability() {
  if (!isSupported()) return 'unavailable';
  try {
    return await LanguageDetector.availability();
  } catch {
    return 'unavailable';
  }
}

export function get({ monitor } = {}) {
  if (detectorPromise) return detectorPromise;
  detectorPromise = (async () => {
    if (!isSupported()) throw codedError('local-unavailable', 'Este Chrome no expone la Language Detector API.');
    try {
      return await LanguageDetector.create({ monitor });
    } catch (err) {
      console.error('LanguageDetector.create() falló:', err);
      if (err?.name === 'NotAllowedError') {
        throw codedError('needs-download', 'El detector de idioma no está descargado. Ábrelo en Opciones → Modelos locales.');
      }
      throw codedError(err?.name || 'error', `${err?.name || 'Error'}: ${err?.message || err}`);
    }
  })();
  detectorPromise.catch(() => { detectorPromise = null; });
  return detectorPromise;
}

/** → { language: 'en' | 'es' | …, confidence: 0..1 } */
export async function detect(text) {
  const d = await get();
  const results = await d.detect(String(text || '').slice(0, 1000));
  const top = results?.[0];
  const candidates = (results || []).slice(0, 4).map((r) => ({ language: r.detectedLanguage, confidence: r.confidence }));
  return { language: top?.detectedLanguage || 'und', confidence: top?.confidence || 0, candidates };
}
