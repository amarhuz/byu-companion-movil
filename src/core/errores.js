// Un error, dicho en lenguaje humano y con lo que hay que hacer. Todo mensaje que llegue a
// la pantalla pasa por aqui; lo tecnico se queda en la consola.

export function humanError(err) {
  const code = err?.code || '';
  const msg = String(err?.message || err || '');
  if (code === 'canvas-login' || /sesión de Canvas caducó/i.test(msg)) return 'La sesión de Canvas caducó: abre Canvas, inicia sesión y vuelve a intentarlo.';
  if (code === 'cloud-not-configured' || /API key de nube|apiKey/i.test(msg)) return 'Falta la API key de la nube (Opciones → Nube).';
  if (/\b401\b|\b403\b|invalid.*key|incorrect api key|unauthorized/i.test(msg)) return 'La nube rechazó la API key (Opciones → Nube).';
  if (code === 'cloud-quota' || /insufficient_quota|exceeded your current quota/i.test(msg)) return 'Se acabó el saldo de la cuenta de OpenAI: recárgalo en platform.openai.com (Billing) y vuelve a intentarlo.';
  if (/\b429\b|rate limit/i.test(msg)) return 'Se pasó el límite de consultas por minuto de tu cuenta de OpenAI (se esperó y se reintentó sola). Prueba de nuevo en un minuto.';
  if (code === 'needs-cloud') return 'Esta acción necesita la nube: pon la API key en Opciones → Nube.';
  if (code === 'cloud-stalled') return 'La nube tardó demasiado y se cortó: vuelve a intentarlo.';
  // Ya se reintento sola cuatro veces en unos 20 s (ai-cloud.js).
  if (code === 'cloud-network') return globalThis.navigator?.onLine === false ? 'No hay internet en este momento: en cuanto vuelva, inténtalo otra vez.' : 'No hubo conexión con la nube (se reintentó sola durante unos 20 segundos). Suele ser un corte pasajero: inténtalo otra vez en un momento; si se repite, revisa la URL de la nube en Opciones.';
  if (code === 'cloud-truncated') return 'La respuesta de la nube se cortó por longitud: vuelve a intentarlo (si se repite, es demasiado largo para una sola llamada).';
  if (code === 'cloud-error') return msg;
  if (/\b5\d\d\b|overloaded|server error/i.test(msg)) return 'OpenAI está fallando en este momento (se reintentó sola). Suele arreglarse en unos minutos: prueba más tarde.';
  if (/Failed to fetch|NetworkError|network|ERR_/i.test(msg)) return 'Sin conexión o el sitio no responde. Revisa la red y vuelve a intentarlo.';
  if (/Canvas respondió 404/.test(msg)) return 'Canvas no encuentra esa página: puede que la hayan quitado o que no tengas acceso.';
  if (code === 'disconnected' || /perdió la conexión con la extensión|message port closed|Receiving end does not exist/i.test(msg)) return 'La extensión se reinició a mitad: vuelve a intentarlo (si se repite, recarga esta pestaña).';
  if (/offscreen|Prompt API|LanguageModel|not available/i.test(msg)) return 'El modelo local no está listo (Opciones → Configuración inicial → Preparar modelos locales).';
  return msg || 'No se pudo. Vuelve a intentarlo.';
}
