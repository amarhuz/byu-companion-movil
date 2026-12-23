// Ajustes globales.

export const DEFAULT_SETTINGS = {
  enabled: true,
  modules: { read: true, write: true, video: true },
  video: { mode: 'es' }, // es | en (sin bilingue ni off desde el 2026-09-19: para no ver subtitulos se apaga con ⌘E)
  canvasOrigin: '', // https://xxx.instructure.com, aprendido la primera vez que Daniel abre Canvas
  // Cuanto razona la nube lo decide el tipo de consulta (tabla en prompts.js), no un ajuste.
  cloud: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-6-luna', apiKey: '', transcribeModel: 'whisper-1' },
  // Tareas pesadas (corregir, resumir, imágenes) a la nube cuando hay key.
  // Traducir siempre es local. El modelo local en frío tarda 10-17 s en este Mac.
  cloudFirst: true,
  // Memoria en la nube (Supabase): URL del proyecto y clave publica; el token lo registra la
  // extension sola la primera vez y es el que da acceso a las filas.
  // La clave publica (publishable) no es secreta: lo que protege los datos es el token.
  supabase: { url: 'https://bnwffwqyslxrfvxvtjwl.supabase.co', key: 'sb_publishable_x-XkGWnn2eQ2SSxTv_SfEA_R-BkSQrH', token: '' },
  backgroundCheck: true,
  actividad: { sync: true, preparar: true, modelos: true, indice: true },
  // Dia de la semana del Gathering por curso (0 = domingo … 6 = sabado). Tareas lo pregunta
  // una vez por curso nuevo; lo usa el plan de cada tarea para no preguntarlo (juego.js).
  gatheringDay: {},
  // Nombre completo para el campo "Name" de las plantillas; se pregunta una vez.
  studentName: ''
};

const COURSE_HOSTS = ['byupathway.edu', 'instructure.com'];

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return deepMerge(DEFAULT_SETTINGS, settings || {});
}

export async function saveSettings(patch) {
  const current = await getSettings();
  const next = deepMerge(current, patch);
  await chrome.storage.local.set({ settings: next });
  return next;
}

export async function ensureDefaults() {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
}

/** ¿Es una página de curso (Resource Center o Canvas)? */
export function isCourseSite(url) {
  try {
    const h = new URL(url).hostname;
    return COURSE_HOSTS.some((d) => h === d || h.endsWith('.' + d));
  } catch {
    return false;
  }
}

/**
 * Clave estable del curso a partir de la URL.
 *  resourcecenter.byupathway.edu/PC-101-W01-Lesson-...  → "PC-101"
 *  byupw.instructure.com/courses/59798/pages/...        → "canvas-59798"
 *  cualquier otro sitio                                 → hostname
 */
export function courseFromUrl(url) {
  try {
    const u = new URL(url);
    const h = u.hostname;
    if (h === 'byupathway.edu' || h.endsWith('.byupathway.edu')) {
      const m = u.pathname.match(/^\/([A-Za-z]{1,6}-\d{2,4}[A-Za-z]?)(?:[-/]|$)/);
      return m ? m[1].toUpperCase() : 'byupathway';
    }
    if (h.endsWith('.instructure.com')) {
      const m = u.pathname.match(/\/courses\/(\d+)/);
      return m ? 'canvas-' + m[1] : 'canvas';
    }
    return h.replace(/^www\./, '') || 'desconocido';
  } catch {
    return 'desconocido';
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = isPlainObject(v) && isPlainObject(base?.[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

/** ¿Las tareas pesadas van a la nube? Solo si hay key y la opción está activa. */
export function heavyProvider(settings) {
  return settings?.cloudFirst !== false && settings?.cloud?.apiKey ? 'cloud' : 'local';
}
