// Restos de lo que se quitó, en el almacén de cada aparato (Daniel dio el OK el 30-11): el plan de
// Hoy y sus pesos y medidas (28-11), el registro de consultas y lecturas, el glosario manual y las
// transcripciones del Gathering (27-11), y dos ajustes viejos (la capa en vivo). En la nube ya están
// marcados como borrados. Una sola vez por aparato, al abrir Tareas; no toca nada más.

const CLAVES = ['hoyPlan', 'pesoCache', 'sizeCache', 'glossary'];
const PREFIJOS = ['lookups:', 'readings:', 'gathering:'];
const HECHO = 'limpieza-2026-11-30';

export async function limpiarRestos() {
  if ((await chrome.storage.local.get(HECHO))[HECHO]) return 0;
  // Solo los nombres (Chrome 130+): leerlo todo de una vez son decenas de megas en la computadora.
  const claves = chrome.storage.local.getKeys ? await chrome.storage.local.getKeys() : Object.keys(await chrome.storage.local.get(null));
  const quitar = claves.filter((k) => CLAVES.includes(k) || PREFIJOS.some((p) => k.startsWith(p)));
  if (quitar.length) await chrome.storage.local.remove(quitar);
  const { settings: s } = await chrome.storage.local.get('settings');
  if (s && ('live' in s || (s.modules && 'gathering' in s.modules))) {
    const n = { ...s, modules: { ...(s.modules || {}) } };
    delete n.live;
    delete n.modules.gathering;
    // En el teléfono la clave de la IA es una marca del puente que pone la plataforma al leer: no se guarda.
    if (n.cloud?.apiKey === 'puente') n.cloud = { ...n.cloud, apiKey: '' };
    await chrome.storage.local.set({ settings: n });
  }
  await chrome.storage.local.set({ [HECHO]: Date.now() });
  return quitar.length;
}
