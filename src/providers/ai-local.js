// Chrome Prompt API (Gemini Nano, on-device).
//
// Una sola sesión BASE con el system prompt, cargada una vez (8 GB de RAM).
// Cada consulta corre sobre un clon ligero que se destruye al terminar, así una
// consulta nunca arrastra el historial de otra. La base se libera tras 5 min sin uso.

import { codedError } from './errors.js';

const IDLE_MS = 5 * 60 * 1000;
let base = null;
let basePromise = null;
let idleTimer = null;

export function isSupported() {
  return typeof LanguageModel !== 'undefined';
}

const LANG_OPTS = {
  expectedInputs: [{ type: 'text', languages: ['en', 'es'] }],
  expectedOutputs: [{ type: 'text', languages: ['es'] }]
};

export async function availability() {
  if (!isSupported()) return 'unavailable';
  try {
    // Chrome pide el idioma de salida también aquí; sin él, avisa en la consola.
    return await LanguageModel.availability(LANG_OPTS);
  } catch {
    return 'unavailable';
  }
}

function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(release, IDLE_MS);
}

export function release() {
  clearTimeout(idleTimer);
  try { base?.destroy(); } catch {}
  base = null;
  basePromise = null;
}

// La base solo mantiene el modelo cargado: su system es fijo (las consultas llevan el suyo
// en su propia sesion). Antes cambiaba con el system y cada familia costaba un arranque.
const BASE_SYSTEM = 'You are a helpful assistant.';
async function getBase(system) {
  system = BASE_SYSTEM;
  if (base && base.__system === system) {
    touch();
    return base;
  }
  if (base) release();
  if (!basePromise) {
    basePromise = (async () => {
      const avail = await availability();
      if (avail === 'unavailable') throw codedError('local-unavailable', 'El modelo local no está disponible en este equipo.');
      if (avail === 'downloadable') {
        throw codedError('needs-download', 'El modelo local aún no está descargado. Ábrelo en Opciones → Modelos locales.');
      }
      const params = await LanguageModel.params();
      const session = await LanguageModel.create({
        initialPrompts: [{ role: 'system', content: system }],
        expectedInputs: [{ type: 'text', languages: ['en', 'es'] }],
        expectedOutputs: [{ type: 'text', languages: ['es'] }],
        temperature: Math.min(0.5, params?.maxTemperature ?? 1),
        topK: params?.defaultTopK ?? 3
      });
      session.__system = system;
      base = session;
      return session;
    })().finally(() => { basePromise = null; });
  }
  const s = await basePromise;
  touch();
  return s;
}

/**
 * Ejecuta una consulta en streaming.
 * → { text, provider:'local' }
 */
export async function complete({ system, user, signal, onChunk, outputLanguage = 'es' }) {
  // La base mantiene el modelo cargado; la consulta corre en una sesión propia porque
  // clone() no conserva el idioma de salida y Chrome lo exige en cada petición.
  await getBase(system);
  const params = await LanguageModel.params();
  const session = await LanguageModel.create({
    initialPrompts: [{ role: 'system', content: system }],
    expectedInputs: [{ type: 'text', languages: ['en', 'es'] }],
    expectedOutputs: [{ type: 'text', languages: [outputLanguage] }],
    temperature: Math.min(0.5, params?.maxTemperature ?? 1),
    topK: params?.defaultTopK ?? 3,
    signal
  });
  try {
    let full = '';
    const stream = session.promptStreaming(user, { signal });
    for await (const delta of stream) {
      full += delta;
      if (delta) onChunk?.(delta);
    }
    return { text: full.trim(), provider: 'local' };
  } finally {
    try { session.destroy(); } catch {}
    touch();
  }
}

/**
 * Consulta con imagen (texto dentro de capturas de pantalla). Sesión aparte y temporal:
 * la base solo acepta texto. `image` es un data URL.
 */
export async function completeWithImage({ system, user, image, signal, onChunk }) {
  const avail = await availability();
  if (avail !== 'available') throw codedError('local-unavailable', 'El modelo local no está listo para leer imágenes.');
  const blob = await (await fetch(image)).blob();
  const bitmap = await createImageBitmap(blob);
  let session;
  try {
    session = await LanguageModel.create({
      initialPrompts: [{ role: 'system', content: system }],
      expectedInputs: [{ type: 'text', languages: ['en'] }, { type: 'image' }],
      expectedOutputs: [{ type: 'text', languages: ['es'] }]
    });
    let full = '';
    const stream = session.promptStreaming(
      [{ role: 'user', content: [{ type: 'text', value: user }, { type: 'image', value: bitmap }] }],
      { signal }
    );
    for await (const delta of stream) {
      full += delta;
      if (delta) onChunk?.(delta);
    }
    return { text: full.trim(), provider: 'local' };
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw codedError(err?.name || 'error', `El modelo local no pudo leer la imagen: ${err?.message || err}`);
  } finally {
    try { session?.destroy(); } catch {}
    try { bitmap.close(); } catch {}
  }
}

/** Carga el modelo en segundo plano para que la primera consulta no arranque en frío. */
export async function warm(system) {
  try {
    await getBase(system);
    return true;
  } catch {
    return false;
  }
}

/** Descarga el modelo con progreso. Solo desde una página con clic del usuario. */
export async function download({ monitor } = {}) {
  try {
    const s = await LanguageModel.create({ monitor, expectedOutputs: [{ type: 'text', languages: ['es'] }] });
    s.destroy();
  } catch (err) {
    console.error('LanguageModel.create() falló:', err);
    throw codedError(err?.name || 'error', `${err?.name || 'Error'}: ${err?.message || err}`);
  }
  return availability();
}
