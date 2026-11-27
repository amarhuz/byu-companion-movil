// Prompts compartidos por el modelo local y la nube. "Mejorar respuesta" reenvía
// exactamente la misma consulta, solo cambia quién la responde.

import { quizCheckPrompt } from './quizcheck.js';

// Un system por familia (P25). El de tutor decia "que entienda, no hacerle el trabajo":
// valia para la burbuja, pero precedia a los prompts que SI hacen el trabajo (regla rectora
// vigente). Ahora cada familia dice lo que hace.
const RULES = `- Follow the requested output format exactly. Each line starts with its label.
- Be concrete and short. No introductions, no closing remarks.
- Never invent facts. If unsure, say so briefly in Spanish.
- Plain text only. No markdown tables, no code blocks, no bullet symbols other than "-".`;
export const SYSTEM_PROMPT = `You are an English tutor for Daniel, a Spanish-speaking university student at BYU-Pathway.
Your goal is that he understands the English in front of him.
Rules:
${RULES}`;
const SYSTEM_REDACTOR = `You do Daniel's academic paperwork. Daniel is a Spanish-speaking university student at BYU-Pathway: he gives the ideas and the decisions; you give the finished form, meeting the rubric.
Rules:
- Never invent his facts, numbers or examples. If something required is missing, mark it exactly as "[falta: …]" or ask; never hedge or pad.
- Follow the requested output format exactly. When a JSON shape is requested, respond with ONLY that JSON: no prose before or after, no code fences.
- Be concrete. No introductions, no closing remarks.`;
const SYSTEM_TRADUCTOR = `You translate and polish English for Daniel, a Spanish-speaking university student at BYU-Pathway.
Rules:
- Output English only: exactly what will be delivered, nothing else, no commentary in any language.
- Keep his meaning, his numbers and his structure. Fix grammar and spelling; do not add or remove content.
- When a JSON shape is requested, respond with ONLY that JSON.`;
const SYSTEM_BRIEF = `You prepare short briefings IN SPANISH for Daniel, a Spanish-speaking university student at BYU-Pathway, so he knows in one minute what a page, task, meeting or message is about and what he has to do.
Rules:
${RULES}`;
const FAMILY = {
  redactor: ['campos-es', 'campos-chat', 'fix', 'reply-draft', 'hoja-calculo', 'preguntas', 'preguntas-archivo', 'preguntas-xlsx', 'xlsx-rellenar', 'juego', 'pesos', 'grade', 'quiz-mock'],
  traductor: ['correct', 'to-english', 'draft-en', 'campos-en'],
  brief: ['briefing', 'lead-brief', 'gathering-brief', 'quiz-brief', 'reading-brief', 'announcement-brief', 'opcional-brief', 'tramite-brief', 'reading-short', 'summarize', 'summarize-merge', 'align']
};
export function systemFor(kind) {
  if (FAMILY.redactor.includes(kind)) return SYSTEM_REDACTOR;
  if (FAMILY.traductor.includes(kind)) return SYSTEM_TRADUCTOR;
  if (FAMILY.brief.includes(kind)) return SYSTEM_BRIEF;
  return SYSTEM_PROMPT;
}

// Cuanto razona la nube en cada tipo de consulta: medium solo donde se escribe o se juzga
// (los campos, el Excel, calificar, corregir, el simulacro); low donde se lee y ordena;
// none en lo mecanico e instantaneo. Esta tabla es la unica fuente (el tope de Opciones se
// quito el 19-09); `cap` queda para quien quiera bajar el techo desde codigo.
const REASONING = {
  'campos-es': 'medium', 'hoja-calculo': 'medium', 'xlsx-rellenar': 'medium', 'preguntas-xlsx': 'low', grade: 'medium', fix: 'medium', 'quiz-mock': 'medium', juego: 'medium', 'quiz-check': 'medium',
  briefing: 'low', 'campos-en': 'low', preguntas: 'low', revisar: 'low', 'campos-chat': 'low', 'announcement-brief': 'low', 'preguntas-archivo': 'low', 'reading-short': 'low', 'gathering-brief': 'low', 'quiz-brief': 'low', 'reading-brief': 'low',
};
const LEVELS = ['none', 'low', 'medium', 'high'];
export function reasoningFor(kind, cap = '') {
  const want = REASONING[kind] || 'none';
  if (!cap || !LEVELS.includes(cap)) return want;
  return LEVELS.indexOf(want) > LEVELS.indexOf(cap) ? cap : want;
}

// Limites de texto por proveedor (P29): la nube admite mucho mas que Nano. Cuando hay que
// recortar, se corta el centro y se deja una marca, para que el modelo sepa que falta.
let SCALE = 1;
function cut(text, n) {
  const t = String(text || '');
  const max = Math.round(n * SCALE);
  if (t.length <= max) return t;
  const half = Math.floor(max / 2);
  console.info('[BYU Companion] prompt recortado:', t.length - max, 'caracteres');
  return t.slice(0, half) + `\n[… ${t.length - max} characters omitted …]\n` + t.slice(-half);
}

export function buildPrompt(kind, input = {}, { provider = 'cloud' } = {}) {
  SCALE = provider === 'cloud' ? 4 : 1;
  const built = buildRaw(kind, input);
  SCALE = 1;
  const system = built.system === SYSTEM_PROMPT ? systemFor(kind) : built.system;
  // Los prompts que piden JSON lo marcan: el cliente de nube pide json_object y se
  // reintenta una vez si la respuesta no es JSON valido.
  const json = /Respond with ONLY a JSON object/.test(built.user || '');
  return { ...built, system, json };
}

function buildRaw(kind, input = {}) {
  switch (kind) {
    case 'explain':
      return { system: SYSTEM_PROMPT, user: explainPrompt(input) };
    case 'translate':
      return { system: SYSTEM_PROMPT, user: translatePrompt(input) };
    case 'idiom':
      return { system: SYSTEM_PROMPT, user: idiomPrompt(input) };
    case 'correct':
      return { system: SYSTEM_PROMPT, user: correctPrompt(input), outputLanguage: 'en' };
    case 'to-english':
      return { system: SYSTEM_PROMPT, user: toEnglishPrompt(input), outputLanguage: 'en' };
    case 'align':
      return { system: SYSTEM_PROMPT, user: String(input.prompt || '') };
    case 'image':
      return { system: SYSTEM_PROMPT, user: imagePrompt(input), image: input.image };
    case 'summarize':
      return { system: SYSTEM_PROMPT, user: summarizePrompt(input) };
    case 'summarize-merge':
      return { system: SYSTEM_PROMPT, user: mergePrompt(input) };
    case 'briefing':
      return { system: SYSTEM_PROMPT, user: briefingPrompt(input) };
    case 'lead-brief':
      return { system: SYSTEM_PROMPT, user: leadBriefPrompt(input) };
    case 'gathering-brief':
      return { system: SYSTEM_PROMPT, user: gatheringBriefPrompt(input) };
    case 'quiz-brief':
      return { system: SYSTEM_PROMPT, user: quizBriefPrompt(input) };
    case 'reading-brief':
      return { system: SYSTEM_PROMPT, user: readingBriefPrompt(input) };
    case 'announcement-brief':
      return { system: SYSTEM_PROMPT, user: announcementBriefPrompt(input) };
    case 'opcional-brief':
      return { system: SYSTEM_PROMPT, user: opcionalBriefPrompt(input) };
    case 'quiz-check':
      return { system: SYSTEM_PROMPT, user: quizCheckPrompt(input) };
    case 'tramite-brief':
      return { system: SYSTEM_PROMPT, user: tramiteBriefPrompt(input) };
    case 'pesos':
      return { system: SYSTEM_PROMPT, user: pesosPrompt(input) };
    case 'quiz-mock':
      return { system: SYSTEM_PROMPT, user: quizMockPrompt(input) };
    case 'reading-short':
      return { system: SYSTEM_PROMPT, user: readingShortPrompt(input) };
    case 'campos-es':
      return { system: SYSTEM_PROMPT, user: camposEsPrompt(input) };
    case 'campos-en':
      return { system: SYSTEM_PROMPT, user: camposEnPrompt(input), outputLanguage: 'en' };
    case 'campos-chat':
      return { system: SYSTEM_PROMPT, user: camposChatPrompt(input) };
    case 'preguntas':
      return { system: SYSTEM_PROMPT, user: preguntasPrompt(input) };
    case 'preguntas-archivo':
      return { system: SYSTEM_PROMPT, user: preguntasArchivoPrompt(input) };
    case 'juego':
      return { system: SYSTEM_PROMPT, user: juegoPrompt(input) };
    case 'hoja-calculo':
      return { system: SYSTEM_PROMPT, user: hojaCalculoPrompt(input) };
    case 'preguntas-xlsx':
      return { system: SYSTEM_PROMPT, user: preguntasXlsxPrompt(input) };
    case 'xlsx-rellenar':
      return { system: SYSTEM_PROMPT, user: xlsxRellenarPrompt(input) };
    case 'reply-draft':
      return { system: SYSTEM_PROMPT, user: replyDraftPrompt(input) };
    case 'draft-en':
      return { system: SYSTEM_PROMPT, user: draftEnPrompt(input), outputLanguage: 'en' };
    case 'grade':
      return { system: SYSTEM_PROMPT, user: gradePrompt(input) };
    case 'fill-plan':
      return { system: SYSTEM_PROMPT, user: fillPlanPrompt(input) };
    case 'fix':
      return { system: SYSTEM_PROMPT, user: fixPrompt(input) };
    case 'free':
      return { system: SYSTEM_PROMPT, user: String(input.text || '') };
    default:
      throw new Error('Tipo de consulta desconocido: ' + kind);
  }
}

function explainPrompt({ text, context, course }) {
  const lines = ['Explain this English expression to a Spanish-speaking student.', `Expression: "${clean(text)}"`];
  if (context && clean(context) !== clean(text)) lines.push(`It appears in this sentence: "${clean(context)}"`);
  if (course) lines.push(`Course: ${course}`);
  lines.push(
    '',
    'Answer with exactly these three lines and nothing else:',
    'Meaning: <IN ENGLISH, simple words a beginner knows, max 20 words. This line must be in English, not Spanish.>',
    'Traducción: <EN ESPAÑOL: la traducción que encaja en este contexto>',
    'Modismo: <EN ESPAÑOL: si es un modismo o expresión hecha, explica por qué se dice así; si no lo es, escribe "No es un modismo.">'
  );
  return lines.join('\n');
}

function idiomPrompt({ text, context }) {
  const lines = [
    'Decide if this English expression is an idiom, phrasal verb or set phrase whose meaning is NOT literal.',
    `Expression: "${clean(text)}"`
  ];
  if (context && clean(context) !== clean(text)) lines.push(`Sentence: "${clean(context)}"`);
  lines.push(
    '',
    'Answer with exactly one line:',
    'Modismo: No',
    'if the words mean what they literally say. Otherwise:',
    'Modismo: <EN ESPAÑOL, una sola frase: qué significa de verdad y por qué se dice así>'
  );
  return lines.join('\n');
}

function correctPrompt({ text, course }) {
  return [
    'You are checking English written by a Spanish-speaking university student for a course assignment' + (course ? ` (${course})` : '') + '.',
    'Correct grammar, spelling, word choice and punctuation. Keep his meaning, tone and length. Do not add ideas or rewrite freely.',
    'The corrected text MUST stay in English. Never translate it. If the text is already correct, repeat it unchanged.',
    '',
    'Text:',
    cut(text, 6000),
    '',
    'Answer exactly in this format:',
    'Corregido:',
    '<the full corrected text, same paragraphs>',
    'Cambios:',
    '- "<original words>" → "<corrected words>": <EN ESPAÑOL, la regla gramatical detrás del cambio, máximo 15 palabras>',
    '(one line per change, most important first, maximum 8 lines; if there is nothing to fix, write exactly "Cambios: Ninguno.")'
  ].join('\n');
}

function toEnglishPrompt({ text, course }) {
  return [
    'Translate this Spanish text into natural, correct English suitable for a university course' + (course ? ` (${course})` : '') + '.',
    'Keep the meaning, tone and length. Reply with the English text only, same paragraphs, nothing else.',
    '',
    cut(text, 6000)
  ].join('\n');
}

function imagePrompt({ alt }) {
  const lines = ['Read the text in this image from a BYU-Pathway lesson.'];
  if (alt) lines.push(`The page describes the image as: "${clean(alt)}"`);
  lines.push(
    '',
    'Answer in this format and nothing else:',
    'Texto:',
    '<all the English text in the image, keeping its line breaks and order>',
    'Traducción:',
    '<the same text in Spanish, same line structure>',
    'If the image has no readable text, answer exactly: Texto: (sin texto)'
  );
  return lines.join('\n');
}

function translatePrompt({ text, context }) {
  const lines = ['Translate this English text into natural Spanish, keeping the meaning it has in context.', `Text: "${clean(text)}"`];
  if (context && clean(context) !== clean(text)) lines.push(`Context sentence: "${clean(context)}"`);
  lines.push('', 'Reply with the Spanish translation only, nothing else.');
  return lines.join('\n');
}

const FINAL_FORMAT = [
  'Resumen:',
  '- <idea principal 1, en español, una línea>',
  '- <idea 2>',
  '- <idea 3>',
  '(entre 4 y 6 líneas; cada una dice algo concreto de ESTA lección, no generalidades)',
  'Términos clave:',
  '1. <English term> — <qué significa aquí, en español, máximo 8 palabras>',
  '2. …',
  '(exactly 5 terms, in English, that the student will meet in this lesson)'
].join('\n');

function summarizePrompt({ text, title, course, part = 1, parts = 1 }) {
  const head = [`This is ${parts > 1 ? `part ${part} of ${parts} of` : ''} a BYU-Pathway lesson${title ? ` titled "${clean(title)}"` : ''}${course ? ` (course ${course})` : ''}.`];
  if (parts > 1) {
    head.push(
      'Write notes IN SPANISH for this part only, in this format and nothing else:',
      'Ideas:',
      '- <idea 1>',
      '- <idea 2>',
      '(3 to 5 lines)',
      'Términos: <up to 5 important English terms from this part, separated by commas>'
    );
  } else {
    head.push('The student will read it after this. Write a short pre-reading map IN SPANISH, in this format and nothing else:', FINAL_FORMAT);
  }
  head.push('', 'Text:', cut(text, 20000));
  return head.join('\n');
}

function mergePrompt({ notes = [], title, course }) {
  return [
    `These are notes, part by part, of a BYU-Pathway lesson${title ? ` titled "${clean(title)}"` : ''}${course ? ` (course ${course})` : ''}.`,
    'Merge them into one short pre-reading map IN SPANISH, in this format and nothing else:',
    FINAL_FORMAT,
    '',
    'Notes:',
    ...notes.map((n, i) => `--- Part ${i + 1} ---\n${n}`)
  ].join('\n');
}

// Con la nube se pide JSON con forma fija (sin analizadores por regex); el modelo local
// sigue con el formato de texto. La vista intenta JSON primero y cae al texto.
export function jsonNote(schema) {
  return `\nRespond with ONLY a JSON object (no markdown fences, no text before or after) with exactly this shape, all strings in Spanish unless the field says otherwise:\n${schema}`;
}

// Saca el JSON de una respuesta (con o sin vallas de codigo). null si no lo hay.
export function parseJson(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  const raw = t.slice(a, b + 1);
  try { return JSON.parse(raw); } catch { /* se intenta reparar */ }
  // Los modelos a veces meten saltos de linea sin escapar dentro de las cadenas (parrafos)
  // o una coma sobrante antes de cerrar: se arregla y se vuelve a intentar.
  try { return JSON.parse(repairJson(raw)); } catch (err) { console.warn('[BYU Companion] JSON no válido:', err?.message, raw.slice(0, 400)); return null; }
}

function repairJson(raw) {
  let out = '';
  let inStr = false, esc = false;
  for (const ch of raw) {
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch; continue;
    }
    if (ch === '"') inStr = true;
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

function clean(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
}

// Briefing de una tarea: lo que piden, en espanol, en una pantalla. No hace la tarea:
// la explica para que Daniel empiece a trabajar sin releer las instrucciones tres veces.
function briefingPrompt({ title, kind, markdown, links = [], materials = [] }) {
  const body = cut(markdown, 14000);
  const named = links.filter((l) => l.text && l.text.length >= 4).slice(0, 12).map((l) => `- ${clean(l.text)}`);
  const mats = materials.filter((m) => m.text).map((m) => `=== ${m.kind === 'plantilla' ? 'TEMPLATE FILE' : m.kind === 'ejemplo' ? 'SAMPLE (a filled example from the instructor: shows the expected form, not Daniel\'s content)' : m.kind === 'adjunto' ? 'DANIEL\'S OWN FILE (his data for this task)' : 'LESSON'}: ${clean(m.title)} ===\n${cut(m.text, 5000)}`);
  return [
    `Below are the instructions of a ${kind || 'task'} from Daniel's course, titled "${clean(title)}", extracted from Canvas, plus the template and lessons it points to.`,
    'Write a briefing IN SPANISH so he understands in one minute what is being asked and what he must have ready. Think it through: read the template and lessons too, because the decisive details often live there, not in the Canvas text.',
    'Answer with exactly these labeled lines, in this order, and nothing else. Never repeat in one label what another label already says.',
    '',
    'Piden: <una frase general: qué tiene que producir y sobre qué>',
    '- <los pasos del trabajo en el orden en que se hacen, máximo 5 viñetas, concretos y específicos de ESTA tarea (no "revisa la ortografía"); sin bajar plantillas ni subir archivos>',
    'Preparar:',
    '- <lo que hay que tener hecho o leído ANTES de empezar y que la tarea exige: qué lección o página concreta estudiar (por su nombre exacto), qué artículos leer y cuántos, qué decisión tomar (elegir un tema). Máximo 4 viñetas, cada una accionable. NUNCA lo opcional ni las prácticas voluntarias, NUNCA "descargar la plantilla", NUNCA guías de herramientas ni FAQ ("How do I…", cómo usar Word, Excel o Microsoft 365), ni avisos de honor académico: eso no es material de estudio. Si no hay nada, escribe "- Nada especial.">',
    'Entregar: <UNA frase, sin enlaces, que diga QUÉ es el entregable: p. ej. "La plantilla de Word rellenada, como archivo .docx, subida en la página de la tarea" o "Un cuestionario en Canvas" o "Un texto escrito en la caja de la discusión". Incluye longitud o cantidad solo si las instrucciones las fijan>',
    'Ojo: <UNA frase de texto corrido, o la palabra "Nada". Solo un requisito DETERMINANTE y ESPECÍFICO de esta tarea que sea fácil pasar por alto por no leer todo: p. ej. "los dos detalles de apoyo tienen que ser de la lista aprobada: hecho, testimonio de experto, estadística o experiencia personal" o "hay que incluir cinco citas textuales de la lectura". PROHIBIDO lo genérico: nada de "con tus propias palabras", "revisa la ortografía", "sube el archivo correcto", "sigue la rúbrica", "sigue las instrucciones de la plantilla". Si no hay nada así de concreto, escribe exactamente "Ojo: Nada">',
    ...(named.length ? ['', 'When you mention one of these linked resources, write its name EXACTLY as listed (they become clickable):', ...named] : []),
    '',
    '=== INSTRUCTIONS (Canvas) ===',
    body,
    ...(mats.length ? ['', ...mats] : [])
  ].join('\n');
}






// Opcional (practica, vocabulario, listening): una frase de que es, cuanto tarda y si de
// verdad aporta algo a la tarea de la semana, para decidir en un segundo si se salta.
function opcionalBriefPrompt({ title, markdown }) {
  return [
    `Below is an OPTIONAL item from Daniel's course ("${clean(title)}"): a practice, a vocabulary list, a typing or listening exercise or similar. His goal is to spend the least time possible.`,
    'Write IN SPANISH one or two plain sentences: what it is, roughly how long it takes, and whether it helps with this week\'s graded work or can be skipped without losing anything (say it plainly, e.g. "Se puede saltar."). No labels, no lists, nothing else.',
    '',
    cut(markdown, 6000)
  ].join('\n');
}

// Tramite (encuesta, reporte de asistencia, check-in): una o dos frases con que hay que
// hacer y cuanto tarda. Nada mas.
function tramiteBriefPrompt({ title, markdown }) {
  return [
    `Below is a small administrative item from Daniel's course ("${clean(title)}"): a survey, an attendance report, a check-in or similar.`,
    'Write IN SPANISH one or two plain sentences: what exactly he has to do and roughly how long it takes (e.g. "Una encuesta de 8 preguntas sobre cómo va el curso; unos 5 minutos. No cuenta para la nota."). No labels, no lists, nothing else.',
    '',
    cut(markdown, 6000)
  ].join('\n');
}

// Pesos relativos de lo pendiente, para repartirlo por dias. El modelo no pone tiempos:
// compara. Las anclas fijan la escala para que dos llamadas distintas midan igual (los
// pesos se guardan por elemento y se mezclan con los de otras llamadas).
function pesosPrompt({ items = [] }) {
  const lines = items.map((it) => {
    const z = it.size || {};
    const facts = [];
    if (z.palabras) facts.push(`${z.palabras} words${z.lecciones ? ` (incl. ${z.lecciones} linked lesson${z.lecciones > 1 ? 's' : ''} to read)` : ''}`);
    if (z.videos) facts.push(`${z.videos} video${z.videos > 1 ? 's' : ''}`);
    if (z.preguntas) facts.push(`${z.preguntas} questions`);
    if (z.minutos) facts.push(`${z.minutos} min limit`);
    if (z.criterios) facts.push(`${z.criterios} rubric criteria`);
    if (z.entrega) facts.push(`submit: ${z.entrega}`);
    if (z.plantilla) facts.push('Word template to fill');
    if (z.respuestas) facts.push(`reply to ${z.respuestas} classmates`);
    if (z.puntos != null) facts.push(`${z.puntos} pts`);
    if (z.tramite) facts.push('administrative');
    return `- key=${it.key} | ${it.kind} | ${clean(it.title)} | due ${String(it.due || '').slice(0, 10)} | ${facts.join(', ') || 'no size data'}`;
  });
  return [
    'Below is Daniel\'s pending course work for the coming days, one item per line, with size signals measured from Canvas. Daniel reads and writes through Spanish: he drafts in Spanish and translates, so WRITING weighs more than reading, and a quiz weighs more than a reading of the same length.',
    'For each item give "peso": its relative effort on a 1–10 scale, consistent with these anchors:',
    '1 = a short survey, a check-in, a one-question report',
    '2 = a short reading (up to ~400 words, no video)',
    '2 = a quiz of up to ~10 questions (about 15 minutes, one attempt; a math quiz with a calculator is closer to 1). Attempts allowed do not change the effort.',
    '4 = a devotional (a 20–30 minute talk to watch), or a reading of ~1000 words with a video',
    '5 = a full lesson (~2500 words with a video)',
    '6 = the weekly PathwayConnect Gathering: the item in Canvas is a one-question attendance report, but the work is attending a one-hour meeting',
    '7 = a written assignment with a rubric: draft, translate, fill a template, upload',
    '9 = a long assignment with many rubric criteria (8 or more), an essay, or a spreadsheet built from scratch',
    'The scale measures the TIME it takes Daniel, not difficulty or importance. Use the signals, not the title. Interpolate between anchors. Also give "motivo": IN SPANISH, at most 8 words, what the item is for within this set (e.g. "Base de la tarea del sábado", "Reporte de asistencia, un minuto", "Práctica de la lección"). Every key in the input must appear exactly once in the output.',
    '',
    ...lines
  ].join('\n') + jsonNote('{"items": [{"key": "…", "peso": 5, "motivo": "…"}]}');
}

// Respuesta a un mensaje del Inbox: lo que Daniel quiere decir (en espanol), en un correo
// corto, cortes y natural en ingles, listo para pegar. Sin inventar contenido.
function replyDraftPrompt({ subject, messages = [], notes, to }) {
  return [
    `Daniel is replying to a Canvas Inbox message${to ? ` from ${clean(to)}` : ''} (subject: "${clean(subject)}").`,
    'Recent messages, oldest first:',
    ...messages.map((m) => `[${clean(m.by)}] ${cut(m.body, 1500)}`),
    '',
    'What he wants to say (Spanish, as he said it):',
    cut(notes, 3000),
    '',
    'Write the reply IN SPANISH, as a short courteous email he will review and then translate: greeting, his message in 2-6 sentences, a short closing, and "Daniel" on its own line. Say only what he said; do not add promises, questions or details he did not give.',
    'How to address the person: exactly as Daniel does in his notes. At BYU-Pathway people address each other as "Hermana"/"Hermano" + last name (in English, "Sister"/"Brother"); if he wrote "hermana Spinelli", the greeting is "Hermana Espineli," using the correct spelling of the last name from the message header. If he did not say, use Hermana/Hermano + the last name from the message.',
    'IMPORTANT: output the email text only, exactly as it will be sent. No labels like "Saludo:", no headings, no quotes, no notes.'
  ].join('\n');
}

// Traducir: el texto en espanol ya ordenado, a ingles academico correcto y fiel.
function draftEnPrompt({ part, text }) {
  return [
    `Translate this Spanish text (the part "${clean(part)}" of a university assignment) into clear, correct academic English for a first-year course.`,
    '- Translate what it says, sentence by sentence: do not add, remove, reorder or embellish ideas.',
    '- Correct grammar, spelling and word choice; use natural connectors; keep first person if he used it.',
    '- Ignore any line starting with "Falta:".',
    '- Keep greetings and closings as they are, translating forms of address the BYU-Pathway way ("Hermana X" → "Sister X", "Hermano X" → "Brother X").',
    'Answer with the English text only, exactly as it will be delivered. No labels, no headings, no quotes, no notes.',
    '',
    'Text:',
    cut(text, 6000)
  ].join('\n');
}

// Calificar: el trabajo terminado frente a la rubrica, criterio por criterio, con nota
// proyectada y lo que falta. Objetivo, como lo haria un grader.
function gradePrompt({ task, rubric = [], parts = [], template, document, format = '', graderNotes = [], json }) {
  const levels = rubric.some((r) => r.niveles?.length);
  return [
    `Grade Daniel's finished work for the task "${clean(task)}" against its rubric, strictly and objectively, exactly like the course grader would: for each criterion, pick the ONE level whose description matches the work.`,
    ...(graderNotes.length ? ['How this course\'s grader has commented on his previous work (their standards and what they notice):', ...graderNotes.map((n) => `- [${clean(n.task)}${n.score != null ? `, ${n.score}${n.points ? '/' + n.points : ''}` : ''}] ${clean(n.text).slice(0, 500)}`), ''] : []),
    template ? 'Template instructions (for context):\n' + cut(template, 3000) : '',
    '',
    'Rubric:',
    ...rubric.flatMap((r, i) => [
      `${i + 1}. ${clean(r.criterio)} (${r.puntos} pts)${r.detalle ? ' — ' + clean(r.detalle) : ''}`,
      ...(r.niveles || []).map((n) => `   [${n.puntos}] ${n.nombre ? n.nombre + ': ' : ''}${clean(n.texto)}`)
    ]),
    '',
    ...(document ? ['THE DOCUMENT AS IT WILL BE SUBMITTED (the template with his texts inside, read as text). A paragraph starting with "→" has a first-line indent. The grader sees ONLY this document: if a section of it is still a placeholder ("Enter … here", "Paste … here"), empty, or missing his text, that part was NOT submitted and the criterion that grades it gets the lowest level, even if the text appears in the list below. Everything in the document that is not his text (labels, instructions, headings) belongs to the template: never grade its language or content.', cut(document, 9000), ''] : []),
    ...(format ? ['THE FILE\'S FORMATTING, read from the .docx itself (reliable: this is what the grader will see when opening the file; judge formatting criteria from it, not from the plain text above): ' + format, ''] : []),
    document ? 'His texts, by part (for reference on content and language; they count only where they actually appear in the document):' : 'His work, by part:',
    ...parts.map((p) => `[${clean(p.name)}]\n${String(p.text || '(vacío)').slice(0, 3000)}`),
    '',
    'Answer IN SPANISH with exactly one line per rubric criterion, in order, and nothing else:',
    levels
      ? 'Criterio <n>: <puntos del nivel elegido, exactamente uno de los puntos listados>/<puntos máximos> — <nombre del nivel>. <si no es el nivel máximo: qué falta concretamente para subir, máximo 25 palabras; si es el máximo, nada más>'
      : 'Criterio <n>: <puntos que daría>/<puntos máximos> — <qué cumple y qué falta, concreto, máximo 30 palabras>',
    'Then a final line:',
    'Total: <suma>/<máximo> — <la mejora que más puntos recupera, en una frase; si todo está al máximo, "Nada: está completo.">'
  ].filter((l) => l !== '').join('\n') + (json ? jsonNote('{"criterios": [{"n": 1, "puntos": 13, "max": 13, "nivel": "Good", "comentario": "qué falta para subir, vacío si es el máximo"}], "total": {"puntos": 40, "max": 40, "comentario": "la mejora que más puntos recupera, o Nada: está completo."}}') : '');
}

// Preparar entrega: donde va cada parte dentro de la plantilla de Word. La IA ve los
// parrafos numerados del documento y decide detras de cual (o en lugar de cual) va cada
// texto. Nada de contenido: solo posiciones.
function fillPlanPrompt({ task, paragraphs = [], parts = [], instructions, feedback, json }) {
  const tag = (p) => [p.sample ? 'SAMPLE' : '', p.slot ? 'SLOT' : '', p.heading ? 'HEADING' : '', p.table ? 'TABLE' : ''].filter(Boolean).join(',');
  return [
    `Daniel must submit the Word template below, filled with his texts, for the task "${clean(task)}". Decide WHERE each of his texts goes in the template.`,
    instructions ? 'Task instructions (for format requirements):\n' + cut(instructions, 2500) + '\n' : '',
    'The template, paragraph by paragraph. Tags were derived from the document structure: SLOT = a placeholder meant to be replaced by the student\'s text; SAMPLE = part of a worked example (never write there); HEADING = a title or label; empty paragraphs are "(vacío)".',
    ...paragraphs.map((p) => `${p.i}${tag(p) ? ' [' + tag(p) + ']' : ''}: ${p.text ? clean(p.text).slice(0, 160) : '(vacío)'}`),
    '',
    'His texts:',
    ...parts.map((p) => `Parte ${p.n} [${clean(p.name)}]: ${String(p.text).slice(0, 300).replace(/\s+/g, ' ')}${p.text.length > 300 ? '…' : ''}`),
    ...(feedback ? ['', 'PREVIOUS ATTEMPT FAILED: ' + clean(feedback) + ' Choose differently this time.'] : []),
    '',
    'Answer with exactly one line per part, in order, and nothing else:',
    'Parte <n>: reemplaza <índice>    (the text takes the place of that SLOT paragraph — the normal case)',
    'Parte <n>: después de <índice>   (only when a section has no SLOT: the text goes right after that section\'s label)',
    'Parte <n>: no va                 (this text has no place in the template)',
    'Append ", con sangría" when that section must be indented as a paragraph (the template or the instructions ask for a first-line indent, e.g. the complete paragraph).',
    'Rules: prefer SLOT paragraphs; NEVER choose a SAMPLE paragraph or a HEADING; each text goes in exactly one place, matched to the section whose label names it (topic sentence → the topic sentence slot, complete paragraph → the "paste together" slot); if the template has a section for the complete text and also sections for its pieces, fill all of them; if the template has no slots at all, put the texts in order after the last paragraph.'
  ].filter((l) => l !== '').join('\n') + (json ? jsonNote('{"partes": [{"n": 1, "accion": "reemplaza | después de | no va", "indice": 36, "sangria": false}]}') : '');
}

// Corregir: reescribe las partes que la calificacion senala, con las ideas de Daniel
// intactas y la forma que pide la rubrica. Si falta informacion, pregunta en vez de inventar.
function fixPrompt({ task, rubric = [], parts = [], template, answers, materials = [], document, json }) {
  const short = rubric.filter((r) => r.got != null && r.got < +r.max);
  // Cada material con su nombre: el ejemplo del instructor es solo forma; lo suyo, datos.
  const etiqueta = (m) => (m.kind === 'ejemplo' ? 'SAMPLE FROM THE INSTRUCTOR (form only; never copy its content or examples)' : m.kind === 'adjunto' ? "DANIEL'S OWN DATA" : 'LESSON');
  const mats = materials.filter((m) => m.text && m.kind !== 'plantilla').map((m) => `=== ${etiqueta(m)}: ${clean(m.title)} ===\n${cut(m.text, 3500)}`);
  const lecciones = materials.some((m) => m.text && !['plantilla', 'ejemplo', 'adjunto'].includes(m.kind) && !/paragraph|essay|writing|sentence|high-quality responses|open-ended/i.test(m.title || ''));
  return [
    `Daniel's work for the task "${clean(task)}" was graded against the rubric. Fix ONLY what the grading points out, so each criterion below reaches full points.`,
    'Rules:',
    '- Keep his ideas, examples and experiences exactly; change the FORM (structure, clarity, completeness of explanation, connection to the main idea, length, register) as the rubric and the lessons require. Write the corrected text IN SPANISH: he reviews and approves it, then translates it.',
    parts.some((p) => p.join) ? '- The part marked [FINAL TEXT] is what he submits, assembled from the others: correct THAT part (the whole text), not the pieces.' : '',
    '- If a fix needs information only he has (a missing example, a reason, a fact about his life), do NOT invent it: ask him instead. Ask only what is strictly needed, IN SPANISH, one question per line: "Pregunta: <…>". If you ask questions, do not rewrite anything in this answer.',
    // 03-10: con el juego, un ejemplo del curso es suyo por eleccion; no se le pregunta.
    lecciones ? '- Exception: when the rubric accepts examples from the course reading and a criterion lacks a specific example (missing or too vague), take a specific example from the LESSONS below (who, what, numbers, quotes) and write it; do not ask for it. Ask only for facts of his own life.' : '',
    answers ? `- He answered your questions: "${clean(answers)}". Use that and rewrite now; do not ask again.` : '',
    '- Rewrite only the parts that need it, complete, in Spanish. For each rewritten part output first a line "Cambio <n>: <qué cambiaste y por qué, en una frase, en español>" and then "Parte <n>: " followed by the full corrected text of that part on the next lines. Parts not listed stay as they are. No other text.',
    '',
    '- Formatting (first-line indent, single paragraph, sections) is applied by the document generator, not by the text: if a criterion fails ONLY for formatting, do not rewrite; output the single line "Formato: <qué formato falta>" instead.',
    '',
    'Criteria below full points:',
    ...short.map((r) => `- ${clean(r.criterio)}: ${r.got}/${r.max} — ${clean(r.comment)}${r.top ? ' | Full-points level: ' + clean(r.top) : ''}`),
    ...(document ? ['', 'The document as it would be submitted ("→" = first-line indent):', cut(document, 6000)] : []),
    template ? '\nTemplate instructions:\n' + cut(template, 3000) : '',
    '',
    'His work, by part:',
    ...parts.map((p) => `Parte ${p.n} [${clean(p.name)}]${p.join ? ' [FINAL TEXT]' : ''}\n${String(p.text || '(vacío)').slice(0, 3000)}`),
    ...(mats.length ? ['', 'Lessons (for form, and the source of course examples when the rubric accepts them):', ...mats] : [])
  ].filter((l) => l !== '').join('\n') + (json ? jsonNote('{"preguntas": ["... (vacío si no falta información)"], "partes": [{"n": 2, "cambio": "qué cambiaste y por qué", "texto": "el texto completo corregido, en español"}]}') : '');
}

// Briefing de una lectura: la idea principal y los puntos clave, para saber de que va y
// decidir si leerla entera. No sustituye la lectura: la orienta.
function readingBriefPrompt({ title, markdown, lessons = [] }) {
  const talk = /^## Transcripción:/m.test(String(markdown || ''));
  const embedded = lessons.length ? ` It embeds the full text of the ${lessons.length} lesson(s) it sends to (${lessons.slice(0, 8).map(clean).join('; ')}): it IS a reading of those lessons ("lectura"), never "preparación"; the idea and key points come from the lessons, not from the Canvas page around them.` : '';
  return [
    `Below is a reading from Daniel's course, titled "${clean(title)}" (Markdown).${talk ? ' It includes the full transcript of a devotional talk: base the orientation on the TALK (its message, its stories, its invitations), not on the Canvas page around it.' : ''}${embedded}`,
    'Write IN SPANISH a short orientation so he knows what it is about before reading it in English. Exactly this format and nothing else:',
    'Tipo: <"lectura" si enseña algo que hay que aprender; "preparación" si solo organiza el trabajo de la semana: manda a leer otras páginas, hacer prácticas o repite las instrucciones de una tarea sin enseñar contenido propio>',
    'Idea: <la idea principal en una o dos frases; si es preparación, para qué tarea prepara y qué manda hacer, en una frase>',
    'Claves:',
    '- <punto clave concreto que NO repita la idea principal; máximo 3 viñetas, solo lo que de verdad hay que retener; con los términos en inglés entre paréntesis cuando sean los del curso>',
    'Sirve: <para qué le sirve en el curso o en su tarea, una frase>',
    '',
    'Reading:',
    cut(markdown, 16000)
  ].join('\n');
}

// La version corta de una lectura: lo que Daniel lee en vez de la leccion entera. En
// espanol, a un tercio, con los mismos titulos y las mismas imagenes, sin relleno.
// Lo que lee el modelo para la version corta (y contra lo que se repara despues): fuera la
// ficha del extracto (Curso, Enlace, Extraido…). El titulo "Contenido" no es leccion: en una
// pagina sola se quita (el modelo lo copiaba al principio); en una pasarela con lecciones
// dentro es la parte de la propia pagina (tema, instrucciones) y lleva su titulo, para que
// no quede pegada a la ultima leccion (visto en W04 Writing Prep, 22-09). `legacy`: como se
// hacia antes, para reparar versiones cortas ya guardadas.
export function shortSource({ title, markdown }, { legacy = false } = {}) {
  const md = String(markdown || '').replace(/^# .*\n(?:\s*- \*\*[^\n]*\n)+\s*---\s*\n/, '');
  const others = (md.match(/^## (?!Contenido[ \t]*$).+$/gm) || []).length;
  if (legacy || !others) return md.replace(/^## Contenido\s*\n/m, '');
  return md.replace(/^## Contenido[ \t]*$/m, `## ${clean(title)}`);
}

// Las direcciones de las imagenes no pasan por el modelo: las copiaba mal (en una de 300
// caracteres cambiaba un guion por un punto y el servidor devolvia su dibujo gris de
// "Image": 5 de 9 en W04 Writing Prep, 22-09). Van como img-1, img-2… y se restauran al
// guardar con `restoreImages`, contra el mismo texto (`shortSource`).
const IMG = /(!\[[^\]]*\])\(([^)\s]+)\)/g;
export const imageUrls = (md) => [...String(md || '').matchAll(IMG)].map((m) => m[2]);
const withImageRefs = (md) => { let n = 0; return String(md || '').replace(IMG, (m, alt) => `${alt}(img-${++n})`); };
export function restoreImages(text, sourceMd) {
  const urls = imageUrls(sourceMd);
  return String(text || '').replace(/(!\[[^\]]*\])\(img-(\d+)\)/g, (m, alt, n) => (urls[n - 1] ? `${alt}(${urls[n - 1]})` : m));
}

function readingShortPrompt({ title, markdown }) {
  const talk = /^## Transcripción:/m.test(String(markdown || ''));
  markdown = withImageRefs(shortSource({ title, markdown }));
  // Un presupuesto en palabras, no una proporcion: con "un tercio" el modelo devolvia el
  // 60 % (medido en las lecturas reales de W03 y W04).
  const words = cut(markdown, 40000).split(/\s+/).filter(Boolean).length;
  const target = Math.max(150, Math.round(words / 3));
  const max = Math.max(250, Math.round(words / 2));
  return [
    `Below is a reading from Daniel's course, titled "${clean(title)}" (Markdown).${talk ? ' It includes the full transcript of a devotional talk: condense the TALK (its message, stories and invitations), not the Canvas page around it.' : ''}`,
    `Write IN SPANISH a condensed version that he can read INSTEAD of the original and still learn everything it teaches. The original has about ${words} words: aim for ${target} words and NEVER exceed ${max} (count as you go; if you are running long, cut illustrative anecdotes and repeated ideas, never the model texts). Rules:`,
    '- Keep the structure: the same headings (Markdown #, ##, ###), in the same order, translated. Every "## " section of the original keeps its own "## " heading: never merge two sections or leave one without its heading.',
    '- Keep every image line exactly as it is (lines starting with "![", with a short reference like (img-3) — copy the whole line verbatim, reference included) INSIDE THE SAME SECTION where it appears in the original, at the same point: never move an image before the heading of its section or into another section. Keep tables if they carry content, condensed.',
    '- Remove everything that does not teach: greetings, transitions, repeated ideas, motivational padding, "in this lesson you will…", references to other weeks, and the reflection prompts ("Ponder and Record", "Think about…", questions addressed to the student) — drop those blocks entirely, headings included. Keep numbers, steps, definitions, formulas, scripture references that are the point.',
    '- Examples come in two kinds. Illustrative anecdotes (a story, a metaphor) may be condensed or dropped. MODEL TEXTS — a sample paragraph, a sample thesis or topic sentence, a sample supporting detail with an expert quote, a worked math problem — must be kept COMPLETE: translate them faithfully into Spanish, sentence by sentence, without paraphrasing, shortening or merging, as a blockquote (lines starting with "> "), preceded by one short Spanish line saying what the model shows ("Ejemplo de detalle de apoyo con testimonio de experto:"). Numbers, names and formulas stay as they are.',
    '- Course terms: the first time, the English term in parentheses after the Spanish ("idea de control (controlling idea)").',
    '- Plain Markdown: headings, paragraphs, lists, bold for key terms. No introduction, no closing remark, no notes about what you removed.',
    '',
    'Reading:',
    cut(markdown, 40000)
  ].join('\n');
}

// El entregable por campos. Primero en espanol: la plantilla dice que campos hay (huecos,
// parrafos, tablas) y el modelo pone en cada uno lo que sale del contexto de Daniel (sus
// ideas por parte). El revisa; luego se traduce campo a campo.
function fieldLines(fields, { plantilla = true } = {}) {
  return fields.map((f) => {
    // 07-11: una plantilla de muestra (un résumé de ejemplo) se reemplaza linea a linea.
    if (f.molde) return `- ${f.id} (SAMPLE ${f.molde === 'lista' ? 'BULLET LIST: one item per line, as many items as the content needs' : f.molde === 'izq' ? 'LINE, left part (e.g. a job title or credential)' : f.molde === 'der' ? 'LINE, right part (the dates, e.g. "Oct. 2024 - Present")' : 'LINE'}) in "${clean(f.label.split(' · ')[0])}" — sample now: "${clean(f.hint).slice(0, f.molde === 'lista' ? 300 : 160)}"`;
    if (f.type === 'pegar') return `- ${f.id} (PASTE ZONE, filled automatically with the text Daniel pastes: never write it, no card, no dado): "${clean(f.label).slice(0, 120)}"`;
    // Sin plantilla, un campo corto es el encabezado o el titulo, no un hueco dentro de una frase.
    if (f.type === 'inline' && !plantilla) return `- ${f.id} (SHORT FIELD: a heading or a title, one item per line): "${clean(f.label).slice(0, 220)}"`;
    if (f.type === 'table') return `- ${f.id} (TABLE, ${f.cols} columns × up to ${f.rows} rows available; columns: ${(f.colNames || []).join(' | ')}${f.groups?.length ? `; column groups: ${f.groups.join(' | ')}` : ''}) — context: "${clean(f.label).slice(0, 200)}"`;
    if (f.type === 'choice' && (f.options || []).length === 1) return `- ${f.id} (CHECKBOX "${clean(f.options[0])}": the value is "Yes" to mark it, "" to leave it): "${clean(f.label).slice(0, 220)}"`;
    if (f.type === 'choice') return `- ${f.id} (CHOICE: the value is exactly one of ${(f.options || []).map((o) => `"${clean(o)}"`).join(', ')}, kept in English): "${clean(f.label).slice(0, 220)}"`;
    return `- ${f.id} (${f.type === 'inline' ? 'BLANK inside a sentence' : 'PARAGRAPH'}): "${clean(f.label).slice(0, 220)}"${f.hint ? ` [placeholder: ${clean(f.hint).slice(0, 60)}]` : ''}`;
  });
}

function camposEsPrompt({ task, instructions, rubric = [], fields = [], parts = [], sample = '', studentName = '', materials = [], adjuntos = [], plantilla = '', conPlantilla, today = '', course = '', conocidos = [], vacios = [] }) {
  const ctx = parts.map((p) => `=== ${clean(p.name)} ===\n${cut(p.text, 4000)}`);
  const word = conPlantilla ?? fields.some((f) => f.type === 'table' || f.type === 'inline');
  return [
    `Daniel has to hand in the task "${clean(task)}"${word ? ' using a Word template' : ''}. Below: the task instructions, the rubric, the FIELDS of the deliverable (in document order), the lesson(s), and Daniel's answers, in Spanish, in his own words (ideas and facts, not finished text). ${sample ? 'A filled sample from the instructor is attached: use it only to see the expected FORM and LENGTH of each field, never its content.' : ''}`,
    'Write every field IN SPANISH from his answers: this is where the task gets DONE. Order and develop his ideas, give them the form the field needs, meet the full-points level of each rubric criterion, use the lesson\'s concepts and terms where they apply. Rules:',
    '- His ideas, his facts, his numbers, his examples: never invent content. Developing means explaining and connecting what he said, not adding what he did not. If a field needs something he did not give, write exactly "[falta: <qué hace falta, en pocas palabras>]" so he can fill it. The one exception: commitments that are certain from the course itself (the weekly PathwayConnect Gathering, the weekly quiz) may be added to a schedule or plan if he omitted them.',
    ...(adjuntos.length ? ['- He attached his own data files (DANIEL\'S OWN DATA below): they are the source of facts. Copy their numbers, amounts, dates, names and categories EXACTLY (compute totals from them when a field asks for a total; show the arithmetic result only). Do not paraphrase them into vague statements and do not ask for what is already there.'] : []),
    // 25-09: una cita de un experto que Daniel dio en inglés salió traducida y, de vuelta al
    // inglés, ya no era literal; y su definición del error (la del curso) se cambió por otra.
    '- Quotations he gives (words in quotation marks from an expert, a source or the course) are copied EXACTLY, word for word, in their ORIGINAL language (an English quote stays in English inside the Spanish text), with who said it. Never translate or paraphrase a quotation. To introduce a source, use who and where as the lesson gives them, and when only if the lesson gives it: never invent a date and never write "[falta]" for one.',
    '- Keep the meaning of his definitions and of his main claim (thesis): sharpen the wording, never replace his explanation with a different one. A thesis names its topic explicitly (not "este error").',
    '- A BLANK inside a sentence gets only what completes the sentence (a short phrase, a number, a name), never a full paragraph.',
    '- A CHOICE field gets exactly one of its options, as written (in English).',
    // 02-10: con el plan de juego, sus respuestas son elecciones. Un ejemplo del curso que
    // eligio es su eleccion (se escribe con los datos de la leccion); su experiencia trae
    // solo los hechos que confirmo con toques.
    materials.some((m) => m.text && !['plantilla', 'ejemplo', 'adjunto'].includes(m.kind)) ? '- When he picked a point from the course and the field also needs an EXAMPLE he did not give, take a specific example from the lesson (names, numbers, quotes): course content is not his personal facts, and the rubric accepts course examples. Never write "[falta]" for a course example.' : '- There is no lesson text below: never invent "course" examples, names, numbers or quotes. If a field needs an example he did not give, write "[falta: un ejemplo]".',
    '- "Eligió (sale de algo que dijo él …)": the fact he told is true; anything the option adds to it is his choice or plan for now. Write it as what he will do, never as something he already did, unless the option says he does it. A "Lo que dijo él en …: «…»" line under it holds his own words from that task: true facts and reasons, use them to develop the point.',
    '- "Eligió …" lines are his picks: write them, developed. A course example he picked is written with the lesson\'s specific details (who, what, numbers, quotes). "Su experiencia …" lines hold the ONLY facts of his experience: explain them and connect them to the point, but never add events, places, amounts, people or feelings he did not give.',
    parts.some((p) => /^Pegó este texto/m.test(p.text)) ? '- "Pegó este texto": the fields that ask about it are answered from it, specifically. It is never copied into a field: the PASTE ZONE is filled automatically.' : '',
    fields.some((f) => f.molde) ? '- The template is a SAMPLE DOCUMENT (e.g. a model résumé): every SAMPLE field holds example or instruction text that is REPLACED with Daniel\'s own content in the same form and length as the sample (a name for "Name", his contact line for the sample contact line, a short headline, a 3-4 sentence summary, short bullet items starting with an action verb, dates for dates). Instruction text ("Make sure…", "goes here", "(if used)") never stays. A field for an extra block he has nothing for (a second job, a second school, an optional subheading, a closing instruction) gets "" and is removed from the document. Only his facts: what he did not give is "[falta: …]".' : '',
    '- A PARAGRAPH field gets a developed answer: relevant to the question and showing his thinking with his details (points + support). Paragraphs separated by a blank line if more than one.',
    // 15-10 (W07): dos campos con el mismo rotulo; los dos compromisos acabaron en el primero.
    '- A part of WHAT DANIEL SAID whose title ends in "→ c2" is for field c2: write it THERE and only there. Each field gets its own part; never merge two parts into one field and never leave empty a field that has a part. Do not start a field with its own heading or number ("Compromiso 1:"): the document already has it.',
    vacios.length ? `IMPORTANT — a previous answer left empty these fields, although Daniel's parts are for them: ${vacios.join(', ')}. Write every field now, each with its own part.` : '',
    '- A TABLE gets rows: an array of arrays, one array per row, exactly as many cells as columns (empty string for an empty cell). Follow the column headers literally (e.g. Activities | Time pairs under each day). The KIND of value in each column comes from the sample when there is one (if the sample puts durations like "2 hours" under "Time", put durations, not clock times); Daniel\'s data is converted to that form. Short cell texts, one activity per row.',
    `- Name fields: ${studentName ? `"${clean(studentName)}"` : '"[falta: tu nombre]"'}.${today ? ` Today's date: ${today}.` : ''}${course ? ` The course: "${clean(course)}".` : ''}${conocidos.length ? ` Also known: ${conocidos.map(clean).join('; ')}.` : ''}`,
    '- Numbers that the fields ask to compute (hours per week, totals) come from his own data; show the number only.',
    '- Consistency: the same goal has the same wording everywhere; explanations refer to the goal they belong to.',
    '- BEFORE writing, check his answers against what the fields, the rubric and the sample expect. If something REQUIRED is missing or contradictory and cannot be filled honestly (e.g. a weekly plan with no study time, a table whose numbers cannot be computed, a goal with no explanation), do NOT write the fields: return only "preguntas" (at most 3 short questions IN SPANISH, each answerable in a sentence, saying what the task expects and asking for what is missing). Each question brings 2-4 "opciones" he can just tap: concrete answers taken from the lessons (an idea, a quote copied verbatim with who said it) or from what he said; for a personal experience, options are situations he may recognize, never invented facts. Otherwise "preguntas" is empty and the fields are written; small gaps go as "[falta: …]".',
    '',
    'FIELDS:',
    ...fieldLines(fields, { plantilla: word }),
    '',
    // 13-10: quien escribe ve el mismo nivel maximo que el plan (antes solo el nombre del criterio).
    taskContext({ instructions, rubric, sample, materials, adjuntos, plantilla }, { rubricTop: true }),
    '',
    'WHAT DANIEL SAID:',
    ...ctx
  ].filter((l) => l !== '').join('\n') + jsonNote('{"preguntas": [{"texto": "… (vacío si no falta nada importante)", "opciones": ["…", "…", "…"]}], "campos": {"c1": "texto o frase", "c2": "…"}, "tablas": {"c8": [["celda", "celda", "…"], ["…"]]}}');
}


// El contexto canonico de una tarea (P26): INSTRUCTIONS, RUBRIC, SAMPLE y LESSONS con el
// mismo texto, el mismo corte y el mismo orden en toda la cadena (preguntas → campos →
// chat), para que cada paso razone sobre lo mismo y el prefijo sea cacheable.
function taskContext({ instructions = '', rubric = [], sample = '', materials = [], adjuntos = [], plantilla = '' } = {}, { rubricTop = false } = {}) {
  const rub = rubric.map((r, i) => { const top = rubricTop ? (r.niveles || []).find((n) => +n.puntos === +r.puntos) : null; return `${i + 1}. ${clean(r.criterio)} (${r.puntos} pts)${r.detalle ? ': ' + clean(r.detalle) : ''}${top?.texto ? ` — full points: ${clean(top.texto)}` : ''}`; });
  // 4000 (16 000 en la nube): una leccion de la semana entera cabe (W06 Perseverance, 16 k).
  const mats = materials.filter((m) => m.text && m.kind !== 'plantilla' && m.kind !== 'ejemplo' && m.kind !== 'adjunto').map((m) => `=== LESSON: ${clean(m.title)} ===\n${cut(m.text, 4000)}`);
  // Sus archivos: datos de verdad, no contexto. Van enteros (hasta el tope) y se usan tal cual.
  const own = adjuntos.filter((a) => a.text).map((a) => `=== DANIEL'S OWN DATA — file "${clean(a.title)}" (use it LITERALLY: its exact numbers, names, dates and categories are the facts of the deliverable; never round, summarize or invent around them) ===\n${cut(a.text, 12000)}`);
  return [
    'INSTRUCTIONS:',
    cut(instructions, 5000),
    rub.length ? '\nRUBRIC:\n' + rub.join('\n') : '',
    // 13-10 (W07): "follow all of the instructions on the template"; antes solo llegaban sus huecos.
    plantilla ? '\nTEMPLATE (the Word form he fills: its instructions apply; its blanks are the FIELDS):\n' + cut(plantilla, 1500) : '',
    sample ? '\nSAMPLE FROM THE INSTRUCTOR (form only):\n' + cut(sample, 4500) : '',
    ...(own.length ? ['', ...own] : []),
    ...(mats.length ? ['', ...mats] : [])
  ].filter((l) => l !== '').join('\n');
}

// Las preguntas de una tarea: salen de los campos del entregable (la plantilla) y de la
// rubrica. Pocas, agrupadas, con la pista de lo que una buena respuesta lleva. Daniel
// contesta con ideas; el relleno hace el resto. Sin plantilla, define tambien los campos.
function preguntasPrompt({ task, instructions, rubric = [], fields = [], sample = '', materials = [], adjuntos = [] }) {
  return [
    `Daniel (Spanish-speaking student) will do the task "${clean(task)}" by answering a few questions IN HIS OWN WORDS; then the fields of the deliverable get written from his answers. Your job now: the questions.`,
    fields.length ? 'The deliverable is a Word template with these FIELDS (document order):' : 'There is no template. First define the FIELDS of the deliverable from the instructions (what texts must be handed in: e.g. one paragraph of 5-7 sentences, an answer per question, a title…), then the questions.',
    ...fieldLines(fields),
    '',
    'Rules for the questions:',
    '- As few as possible: group the fields that come from the same idea into ONE question (three goals and their three explanations = one question; a table of activities and hours = one question; the name = no question, it is known).',
    '- Each question asks for IDEAS and FACTS only Daniel has (his goals, his week, his opinion, his examples). Never ask for form, structure, length or wording: that is done later from the lesson and the rubric.',
    '- But the question MUST tell him what the instructor expects to see there, in plain words, when the instructions or the sample make it clear: which kinds of items (e.g. for a weekly plan: "las actividades que apoyan tus metas —estudio, planificación, Gathering— y las fijas: trabajo, iglesia, comidas, descanso"), how many, about what. He cannot know that; the question is where he learns it.',
    '- If the instructions require a prior decision (choose a topic, a strategy, a case), that is the first question, with the options.',
    '- Order: the order of the fields in the deliverable.',
    '- "texto": ONE question, in plain Spanish, that already says what to include (e.g. "¿Cuáles son tus tres metas sobre tu tiempo y por qué cada una te ayuda a terminar PathwayConnect?"). Do not explain it again afterwards.',
    '- "pista": ONLY a concrete requirement that the question does not say and the rubric or lesson demands (a count, a length, something that must appear), at most 12 words in Spanish; otherwise "". Never repeat the question.',
    '- "ejemplo": only if a sample from the instructor is attached: copy the sample\'s answer for those fields VERBATIM, translated faithfully into Spanish (sentence by sentence, no summarizing, no describing); for a table, its header and first two rows as "Actividad | Tiempo" lines. Otherwise "".',
    '- Skip fields whose value is computed from others (weekly totals from the table): do not ask them, but list them in "derivados".',
    ...(adjuntos.length ? ['- Daniel attached his own data (below). Anything the fields need that is already in those files (his expenses, income, dates, categories, names) is NOT asked: it will be taken from the files. Ask only what the files do not contain.'] : []),
    '',
    taskContext({ instructions, rubric, sample, materials, adjuntos }, { rubricTop: true })
  ].filter((l) => l !== '').join('\n') + jsonNote('{"campos": [{"id": "c1", "type": "block|inline|table", "label": "…"}] (only when there is no template; else []), "preguntas": [{"id": "q1", "texto": "la pregunta, en español, directa y fácil de contestar hablando", "campos": ["c2", "c3"], "pista": "…", "ejemplo": "…"}], "derivados": ["c9", "c10"]}');
}

// El plan de juego de una tarea (02-10): en vez de preguntas abiertas, las pocas decisiones
// que son de Daniel, cada una con una pieza de un catalogo fijo (la pinta la extension; el
// modelo nunca da HTML). Lo que la tarea manda hacer, lo conocido y lo calculado va ya
// puesto ("dados"). Las opciones salen de su historial (lo que dijo en otras tareas) y de
// la leccion; cualquier opcion vale la nota completa. El plan se revisa sin modelo en
// core/juego.js; si no pasa, vuelven las preguntas de antes.
function juegoPrompt({ task, instructions, rubric = [], fields = [], sample = '', materials = [], adjuntos = [], historial = [], studentName = '', today = '', faltan = [], previo = '', plantilla = '', conocidos = [] }) {
  const hist = historial.map((h) => `=== ${clean(h.titulo)}${h.curso ? ` (${clean(h.curso)})` : ''} ===\n${cut(h.texto, 1600)}`);
  return [
    `Daniel (Spanish-speaking student at BYU-Pathway) does his tasks at night, tired. The extension does the work; he only makes the choices that are his, with taps, never writing from zero. Your job: the GAME PLAN for the task "${clean(task)}" — the few taps that give the deliverable everything it needs from him.`,
    '',
    'How to think:',
    '1. First work out the whole deliverable yourself (FIELDS below) from the instructions, the rubric (full-points level), the lessons and DANIEL\'S HISTORY. Only then decide what you need from him. A card exists only where his choice, or a fact of his life, changes the result.',
    '2. Zero taps ("dados"), never asked:',
    '   - Anything the task told him to do (did you download / complete / classify / adjust / read / track…?): he always does the assigned work. The value is the option that earns full points ("Yes"; if "Yes" and another option both earn full points, "Yes").',
    `   - Known data: his name${studentName ? ` ("${clean(studentName)}")` : ''}, today's date (${today}), the course, the instructor and similar facts that appear in his history or the task${conocidos.length ? `; also: ${conocidos.map(clean).join('; ')}` : ''}. A fact you do not know is not a dado: leave that field to the writer.`,
    '   - Values computed from other values.',
    '   - A field whose content does not depend on him at all.',
    '3. Cards ("tarjetas"): at most ONE per rubric criterion, only for criteria that depend on him; the fields of one criterion go together. Document order. A card has 1 to 3 PIECES from this fixed catalog (no other types):',
    '   - "uno": pick one option — a decision (a topic, an approach, which example).',
    '   - "varios": pick between "min" and "max" options — when the rubric asks for N items (reasons, goals…).',
    '   - "tepaso" ("¿te pasó?"): brings out a personal experience without making him think from zero. 3-4 everyday SITUATIONS someone like him may have lived, each a short statement ("Se dañó algo caro y no tenía ahorro"), shown one at a time; he answers yes or no. On yes, 2-3 DETAILS, each a short question with 3-4 chips: exactly the details that make an example SPECIFIC (what, when, how it ended). "para": the id of the option (in another piece of the same card) this experience would support, or "".',
    '   - "dilo": his own words when no list can hold them (an opinion, a feeling, a plan, a schedule): 1-3 sentence starters ("inicio"), each with 3-4 chips that complete it; he can tap a chip or dictate. Never an empty box. "rec": the index of a chip to come marked, only when the starter and the chip are a general statement (never a personal fact, feeling or opinion, never in a card whose experience the rubric requires).',
    // 03-10: con W05 de verdad el modelo dio razones sin ejemplo (la rubrica pide ejemplo por
    // razon), exigio una experiencia personal en el desafio (no la pide) sin nada marcado y no
    // uso nada de su historial. Por eso los patrones y la regla de "completa al abrir".
    '4. EVERY CARD MUST BE COMPLETE WITH ITS "rec" PICKS ALONE: if he touches nothing and presses Write, the deliverable gets full points. The only exception is a task that REQUIRES a personal experience or opinion that no option can hold. Patterns:',
    '   - Points that need support (reasons + examples, claims + evidence): ONE "varios" (or "uno") where EACH option carries the point AND its specific course example in the same text ("Fondo de emergencia: José guardó grano siete años antes de la hambruna"), so picking it gives both; plus a "tepaso" with "opcional": true whose situations support those options ("para").',
    '   - A problem and how to solve it (a challenge and a way to overcome it): TWO "uno" pieces, one for the problem and one for the solution, each with "rec"; solutions from his history first ("tuyo"), then from the lesson. EVERY solution option must directly overcome the recommended problem (06-10: "an unexpected expense" was paired with "the envelope system", which does not answer it), and the problems should be ones those solutions also answer. The remedy the lesson gives for a specific problem supports the solution that matches it (with its character); a story that only illustrates the problem goes with the problem.',
    '   - "tepaso", in any pattern: only when the rubric accepts or asks for a personal experience; at most 3 situations when it is an extra. Each situation must illustrate the option it supports ("para") as the LESSON defines that idea, not a loosely related fact of his.',
    '   - An ESSAY that answers a prompt with N ideas (a thesis, a body paragraph per idea, introduction, conclusion): ONE "varios" (min = max = N) whose options are candidate ideas — from the lesson first (if it lists principles or ways, those are the options), a "tuyo" only when it genuinely fits — and EACH option carries its supporting detail in the same text, so picking N options gives N body paragraphs. If the rubric requires a credible SOURCE integrated with a quote, the supporting detail of each option IS a quote copied VERBATIM from the LESSONS below, a full clause of 6-25 words that STATES or SHOWS the idea as the prompt asks it (not one that only names the topic; when cutting, keep the part that carries the idea), preferably from the example the lesson itself uses to illustrate that idea, with who said it and where (Author, Title of the talk or article: «…»): whatever ideas he picks, the source comes with them. Never invent a quote, never add a reference the lesson does not give. Optional "tepaso" for a personal experience that can support an idea ("para" its option). The introduction, the conclusion and the transitions come from those choices: no card for them. The heading (his name, the instructor, the course, the date) is a "dado" when his history has it, one item per line.',
    '   - A SCHEDULE or table of his week: the writer builds it from the options he picks in the other cards and the fixed course commitments (the weekly Gathering). What his history says about his week (work, church, meals, study hours) goes in a "dado" on the table field, one line per day or group of days, as he said it; the writer adds his picks. If his history does not have his week, no dado: at most an extra card for his other activities. Never a card that is the only source of a criterion and comes empty.',
    '   - Commitments or plans that apply what the course taught: each option NAMES the course skill or concept first, as the course names it ("<Skill, as the course names it>: …"), then what he will do, when or how often, and how. The SAMPLE shows the level of detail (when, how long, where), never the action to copy. Life skills come from the content lessons and his history, not from writing lessons.',
    '   - Items that will be scheduled or added up (goals with hours): the recommended ones must not overlap, and each says its days and duration. Every chip or option that feeds a table carries its days and duration. Course activities that are plans, not facts of his life (reading the lesson, the weekly quiz, preparing the Gathering), can come recommended in a schedule card.',
    '   - Days, numbers and durations in an option come from his history or the lesson; if neither gives one, the option goes without it. Options in different cards never rest on the same fact of his, and none contradicts what he said about his week.',
    '   - When the lesson gives a principle or concept a proper name, the option carries it in English in parentheses after the Spanish label ("Tener un propósito (Have a Purpose)").',
    '   - An opinion, feeling or plan of his own that nothing in his history or the lesson can hold: "dilo". A commitment or plan that can be built from his history or the course goes as "uno"/"varios" options with "rec" (15-10, W07: it came as "dilo" without "rec" and cost 5 taps). The chips of a "dilo" are real alternatives, never synonyms of the same thing.',
    '5. Every option must earn FULL points on its criterion by itself: relevant, correct use of the course concepts, specific (the lesson\'s names, numbers and quotes beat general statements). Choosing never costs points: he picks by truth or taste, not by quality.',
    '6. Where options come from:',
    '   - "tuyo": built on a fact he SAID in an earlier task (DANIEL\'S HISTORY below). "de": the week or short name of that task ("W03"). Two cases: (a) something that HAPPENED or that he does, used as he said it; (b) a PLAN or proposal for this task that builds on one of his facts and names it ("Usar tu hora de planificación del sábado para revisar el presupuesto"): a choice, not a memory. Claiming that one of his facts also HAPPENED in a new topic is a guess: it goes only as a "tepaso" situation he confirms ("Cuando estás cansado, ¿dejas para mañana anotar tus gastos?").',
    '   - "curso": from the lesson, with its specific names, numbers and quotes (e.g. a story with who did what; "pagar 100 extra baja los intereses de 2,051 a 750"), told in third person; what it means for him is a plan ("te ayudará a…"), never an effect he already lives. Names, titles and scripture references are written as the lesson writes them, in English (never translated). Never take an option\'s content from the SAMPLE or from a model paragraph inside a writing lesson (a worked example): they show the form only. «» only around words copied literally; a paraphrase goes without them.',
    '   - Every "tuyo" option carries "apoyo": the fragment of his history it rests on, copied literally (up to 40 words). The writer uses it to develop the option with his own reasons; an "apoyo" not found in his history is dropped.',
    '   - "": general.',
    '   READ HIS HISTORY FIRST. A fact in it that GENUINELY supports a criterion (a routine, his schedule, a habit, a goal, his family, his church, his work, how he plans his week) should show up: as a "tuyo" option when it fits as he said it, or as a "tepaso" situation when applying it here is a guess. Never stretch a fact to fit (06-10: "you listed Housing and Food in your W03 budget" is not an example of peace and stability): a forced "tuyo" is worse than none.',
    '   "rec": true marks the recommended pick (exactly one in "uno"; exactly "min" in "varios"): the strongest option for full points — a "tuyo" only if it is at least as strong as the best "curso" one. An experience you imagine is NEVER an option: personal experiences he has not told go only as "tepaso" situations.',
    '   If the LESSONS below are missing or say nothing about a criterion, do not invent course content: use "tuyo", general options, or a "tepaso". Every paragraph or field that depends on a choice must be covered by a card: never leave the main content to be written later from nothing.',
    '7. Plain Spanish. "pregunta": at most 12 words. Option "texto": at most 22 words, concrete and self-contained. Chips: 1-5 words. "titulo": what the card decides, in plain words ("Tus dos razones y sus ejemplos"). "dados" texto: what was put and why, e.g. "Tu nombre: Daniel Molina", "¿Hiciste el presupuesto? Sí". Never ask about form, wording, length, or anything the extension can do.',
    '',
    previo ? `WHAT HE ALREADY SAID FOR THIS TASK (his own words, before this plan): build the plan on it. His decisions there are the recommended picks ("tuyo", "de": "esta tarea", "apoyo" from this text); never contradict them and never ask again what it already answers.\n${cut(previo, 2500)}\n` : '',
    faltan.length ? `IMPORTANT — a previous plan left these fields without any card or dado, so the deliverable could not be written without asking him: ${faltan.join(', ')}. Cover each of them now (a card if it depends on a choice of his, a dado if it does not).` : '',
    fields.some((f) => f.molde) ? 'The template is a SAMPLE DOCUMENT (e.g. a model résumé): its fields are sample lines that get replaced with his own facts. The cards must collect those facts, section by section, as "dilo" pieces with chips from his history when it has them: for each job, business or project the title, the place, the start date and 2-3 results with real numbers (customers, sales, hours); his studies with dates; anything else a section needs. Contact data, his name and course facts are dados when known. Never offer an invented job, achievement or number as an option.' : '',
    fields.some((f) => f.type === 'pegar') ? 'Daniel pastes a text into the PASTE ZONE (the extension adds that step first, as its own card). What the template asks ABOUT that text cannot be known yet: leave those fields out (no card, no dado), the writer answers them from what he pastes. What the task told him to do is still a dado.' : '',
    fields.length ? 'FIELDS (document order):' : 'There is no template. First define the FIELDS of the deliverable from the instructions in "campos" (what texts must be handed in: one paragraph, an answer per question, a title…), then the plan over those ids. A document with a heading (an essay): ONE "inline" field labeled "Encabezado" (all its lines, one per line) and ONE "inline" field labeled "Título", then a "block" field per paragraph.',
    ...fieldLines(fields),
    '',
    hist.length ? 'DANIEL\'S HISTORY (his own answers to earlier tasks, in Spanish; the only source for "tuyo"):\n' + hist.join('\n\n') : 'DANIEL\'S HISTORY: none yet (no "tuyo" options).',
    '',
    taskContext({ instructions, rubric, sample, materials, adjuntos, plantilla }, { rubricTop: true })
  ].filter((l) => l !== '').join('\n') + jsonNote('{"campos": [{"id": "c1", "type": "block|inline", "label": "…"}] (only when there is no template; else []), "dados": [{"campos": ["c8"], "valor": "Yes", "por": "lo hiciste|conocido|calculado|sin ti", "texto": "¿Hiciste el presupuesto? Sí"}], "tarjetas": [{"id": "t1", "titulo": "Tus dos razones y sus ejemplos", "puntos": 15, "campos": ["c2", "c3"], "piezas": [{"id": "p1", "tipo": "varios", "pregunta": "…", "min": 2, "max": 2, "opciones": [{"id": "a", "texto": "razón: su ejemplo del curso", "fuente": "curso", "de": "", "rec": true}]}, {"id": "p2", "tipo": "tepaso", "pregunta": "¿Tienes un ejemplo tuyo?", "opcional": true, "situaciones": [{"id": "s1", "texto": "…", "para": "a", "detalles": [{"id": "d1", "pregunta": "¿Qué fue?", "fichas": ["…", "…", "…"]}]}]}]}, {"id": "t2", "titulo": "Un desafío y cómo superarlo", "puntos": 15, "campos": ["c11", "c12"], "piezas": [{"id": "p3", "tipo": "uno", "pregunta": "¿Cuál es tu desafío?", "opciones": [{"id": "g", "texto": "…", "fuente": "", "de": "", "rec": true}]}, {"id": "p4", "tipo": "uno", "pregunta": "¿Cómo lo superas?", "opciones": [{"id": "j", "texto": "…", "fuente": "tuyo", "de": "W03", "apoyo": "…", "rec": true}]}]}, {"id": "t3", "titulo": "…", "campos": ["c13"], "piezas": [{"id": "p5", "tipo": "dilo", "pregunta": "…", "partes": [{"inicio": "Un desafío común es…", "fichas": ["…", "…", "…"], "rec": 0}]}]}]}');
}

// Tarea "de archivo": la entrega es un libro de Excel construido siguiendo pasos, no un
// texto. La extension lo construye; a Daniel solo se le pregunta lo que decide el (fechas,
// categorias, nombres), con una sugerencia lista para aceptar. Si no hace falta nada, nada.
function preguntasArchivoPrompt({ task, instructions, rubric = [], steps = '', studentName = '' }) {
  const rub = rubric.map((r, i) => `${i + 1}. ${clean(r.criterio)} (${r.puntos} pts)${r.detalle ? ': ' + clean(r.detalle) : ''}`);
  return [
    `Daniel (Spanish-speaking student) has the task "${clean(task)}": an Excel workbook built by following step-by-step instructions. The extension will BUILD the workbook for him from the steps. Your job now: find the few things only he can decide and ask them, with a suggestion each, so he can just accept.`,
    'Rules:',
    '- Ask ONLY for what the steps leave to him (a date range, his categories, a choice between options, a text of his own). Never ask about anything the steps already fix (cell texts, formulas, formatting, sheet names, colors). Never ask for his name: ' + (studentName ? `it is "${clean(studentName)}".` : 'it is set elsewhere.'),
    '- Each question: "texto" in plain Spanish, one sentence, saying what it is for; "sugerencia": a concrete ready-to-use answer (e.g. the next two full weeks starting next Monday, given today is ' + new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) + '; or 8 usual budget categories in English as the sheet expects them). If he answers nothing, the suggestion is used.',
    '- If nothing is left to him, return an empty list.',
    '- "nota": one or two sentences IN SPANISH for him: what the file will contain and, only if useful, a recommendation for his real use of it (max 40 words). No greetings.',
    '- "hojas": the names of the sheets (tabs) the steps create, exactly as the steps name them, in order.',
    '',
    'INSTRUCTIONS (task page):',
    cut(instructions, 3000),
    steps ? '\nSTEPS (instructions page):\n' + cut(steps, 9000) : '',
    rub.length ? '\nRUBRIC:\n' + rub.join('\n') : ''
  ].filter((l) => l !== '').join('\n') + jsonNote('{"preguntas": [{"id": "q1", "texto": "…", "sugerencia": "…"}], "nota": "…", "hojas": ["Tracking Sheet", "Budget"]}');
}

// Plantilla de Excel (25-11): la plantilla da la estructura, las formulas ocultas y sus propias
// comprobaciones; el modelo la ve como la veria Daniel en Excel (valores ya calculados).
const XLSX_VISTA = 'THE TEMPLATE as Daniel sees it in Excel (values already calculated; "=…" is the formula of the cell; [TO FILL] marks the cells the student edits; dropdown cells list their options; CHECK cells are the template\'s own ✓ feedback):';
function preguntasXlsxPrompt({ task, instructions, rubric = [], steps = '', studentName = '', vista = '', historial = [] }) {
  const rub = rubric.map((r, i) => `${i + 1}. ${clean(r.criterio)} (${r.puntos} pts)${r.detalle ? ': ' + clean(r.detalle) : ''}`);
  const hist = historial.map((h) => `=== ${clean(h.titulo)} ===\n${cut(h.texto, 1600)}`);
  return [
    `Daniel (Spanish-speaking student) has the task "${clean(task)}": fill an Excel TEMPLATE that the course gives. The extension fills it for him (names, numbers, formulas, formats, charts, answers): it reads the template, calculates it like Excel and checks it with the template's own ✓ cells. Your job now: find the few things only HE (or his team) decides, and ask them, with a suggestion each, so he can just accept.`,
    'Rules:',
    '- Ask ONLY what the instructions leave to him or his team and cannot be derived from the template, the instructions or the lesson: e.g. the name his team gave to a product, a price the team chose. Never ask what the template calculates, what the steps fix (headings, formulas, formats, charts), answers that can be worked out from the data (questions about the chart or the numbers), or his name' + (studentName ? ` ("${clean(studentName)}")` : '') + '.',
    '- READ HIS HISTORY: if a team decision is already there (the product name in an earlier team task), use it as the suggestion and say where it comes from ("el nombre que tu equipo eligió en W04").',
    '- Each question: "texto" in plain Spanish, one sentence; "sugerencia": a concrete ready-to-use answer (if he answers nothing, it is used). A choice that must match data (a price and its % of demand from a chart) is suggested as a pair that matches, and the question says it has to match.',
    '- If nothing is left to him, return an empty list.',
    '- "nota": one or two sentences IN SPANISH: what the extension will fill and anything he must do himself (e.g. agree the name with the team). Max 40 words.',
    '',
    'INSTRUCTIONS (task page):',
    cut(instructions, 4000),
    steps ? '\nSTEPS / LESSON:\n' + cut(steps, 6000) : '',
    rub.length ? '\nRUBRIC:\n' + rub.join('\n') : '',
    '',
    XLSX_VISTA,
    cut(vista, 12000),
    hist.length ? '\nDANIEL\'S HISTORY (his answers to earlier tasks of this course):\n' + hist.join('\n\n') : ''
  ].filter((l) => l !== '').join('\n') + jsonNote('{"preguntas": [{"id": "q1", "texto": "…", "sugerencia": "…"}], "nota": "…"}');
}
function xlsxRellenarPrompt({ task, instructions, rubric = [], steps = '', answers = [], studentName = '', vista = '', previo = null }) {
  const rub = rubric.map((r, i) => `${i + 1}. ${clean(r.criterio)} (${r.puntos} pts)${r.detalle ? ': ' + clean(r.detalle) : ''}`);
  const qa = answers.map((a) => `- ${clean(a.name)}: ${String(a.text || '').slice(0, 600)}`);
  return [
    `Fill the Excel TEMPLATE of the task "${clean(task)}" for Daniel, so that every rubric item reaches its full-points level. The extension writes exactly the cells you give into the real template, recalculates it like Excel and reads the template's own ✓ checks.`,
    'Rules:',
    '- Fill every cell marked [TO FILL] that the instructions ask for (a cell already showing the right value can be left out). Never write other cells: the sheet is protected.',
    '- Each cell: {"hoja": sheet name, "ref": "D2", and ONE of "texto" (text), "numero" (a number: 0.5 for 50%, 0.9 for $0.90), "formula" (WITHOUT the leading "=")}. Optional "formato": "moneda" ($ with 2 decimals), "moneda0", "porcentaje", "entero", "decimal2" — when the instructions ask for that format or the cell holds money or a percent.',
    '- Where the instructions say calculate, use a formula or use cell references, write a FORMULA with cell references, never the typed result. A fixed cell that the formula keeps when copied down gets an absolute reference ($D$6); the cell that moves (the year in that row) stays relative (H6). Formulas the instructions give are written literally with the template\'s cells, with the parentheses the order of operations needs.',
    '- A dropdown cell gets exactly one of its options, copied exactly. Answers that can be worked out from the data (which line crosses a point, which line has the greater slope) are worked out from the calculated values shown: compute, do not guess.',
    `- The student's name: "${clean(studentName) || 'the student'}". Choices left to Daniel or his team come from DANIEL'S ANSWERS below; a choice that must match data (a price and its % of demand on a price/demand graph) must match it.`,
    '- A written answer (a reflection, "Type your response here") is in English, 3-5 sentences, relevant to the question and developed: a clear point supported with specific numbers from the sheet. Never invent personal facts about Daniel.',
    '- Charts: only when the instructions ask to create one and the sheet has no chart for it yet. {"hoja", "tipo": "dispersion" (smooth lines with markers; also for "scatter") | "lineas" | "columnas", "titulo", "ejeX", "ejeY" (axis titles exactly as the instructions give them), "formatoY": "moneda0" for money, "x": the range of the x values, "series": [{"nombre": the header cell of the series, e.g. "J5", "y": its range}], "ancla": the empty box where the template says to place the chart, e.g. "T4:V12"}.',
    '- "recomendaciones": 0 to 2 short lines IN SPANISH for Daniel (what to look at in Excel before uploading). Nothing else.',
    previo ? `\nPREVIOUS ATTEMPT — its cells are already applied in the template below. The template's checks say: ${previo.mal.length ? previo.mal.map((m) => `${m.ref} = "${m.valor}"`).join(', ') + ' (C = correct, A = the answer is wrong but the cell references are right, CR = the answer is right but the cell references are wrong, N = both wrong)' : 'nothing wrong'}${previo.vacias?.length ? `; still empty: ${previo.vacias.join(', ')}` : ''}. Return the COMPLETE list of cells again, fixing what the checks flag (look at the calculated values to see why).` : '',
    '',
    'INSTRUCTIONS (task page):',
    cut(instructions, 5000),
    steps ? '\nSTEPS / LESSON:\n' + cut(steps, 6000) : '',
    rub.length ? '\nRUBRIC:\n' + rub.join('\n') : '',
    qa.length ? '\nDANIEL\'S ANSWERS:\n' + qa.join('\n') : '',
    '',
    XLSX_VISTA,
    cut(vista, 14000)
  ].filter((l) => l !== '').join('\n') + jsonNote('{"celdas": [{"hoja": "Student Template", "ref": "J6", "formula": "H6*12*$D$6", "formato": "moneda"}], "graficos": [], "recomendaciones": []}');
}

// La descripcion del libro de Excel, celda a celda, desde los pasos. La extension la
// convierte en el archivo .xlsx: por eso el formato es estricto.
function hojaCalculoPrompt({ task, instructions, steps = '', rubric = [], answers = [], studentName = '', faltan = [], hoja = '', hojas = [] }) {
  const rub = rubric.map((r, i) => `${i + 1}. ${clean(r.criterio)}${r.detalle ? ': ' + clean(r.detalle) : ''}`);
  const qa = answers.map((a) => `- ${clean(a.name)}: ${String(a.text || '').slice(0, 800)}`);
  return [
    hoja ? `The Excel workbook for the task "${clean(task)}" has these sheets: ${hojas.map((h) => `"${clean(h)}"`).join(', ')}. Describe ONLY the sheet "${clean(hoja)}", cell by cell: go through every numbered step that builds that sheet, in order, and translate each into cells (typically 25-50 cells plus merges and tables). Skip the steps of the other sheets. Output exactly one sheet. Never stop early, never summarize.` : `Build the Excel workbook for the task "${clean(task)}" as a cell-by-cell description. Work through EVERY numbered step to the last one, in order, and translate each into cells; a task like this usually needs 50-90 cells plus tables and merges. Never stop early, never summarize.`,
    `Follow the STEPS literally: every cell text, formula, merge, border, fill, bold, alignment, column width and table they specify, in the exact cells they name, so the workbook meets the "Good" level of every rubric item. Where the steps say "your name", use "${clean(studentName) || 'the student'}"; where they leave something to the student, use DANIEL'S ANSWERS below (or the suggestion he accepted). Optional steps that you can express in this format (conditional formatting) are included.`,
    'Format rules:',
    '- "texto" for text, "numero" for a number, "formula" for a formula WITHOUT the leading "=" (e.g. "SUM(D5:D105)"). One of the three per cell; a cell with only formatting has none.',
    '- Formatting per cell: "negrita": true, "fondo": hex fill like "DDEBF7" (light) or "1F4E78" (dark; then "letra": "FFFFFF"), "centro": true or "derecha": true, "borde": true (all borders). Pick pleasant, readable colors when the steps only say "a color".',
    '- "anchos": column widths in characters, wide enough for the longest text in that column (a title of 30 characters needs about 32).',
    '- "unir": merged ranges like "A1:G1"; the text and format go in the range\'s first cell.',
    '- "tablas": Excel tables (Insert > Table) with "rango", "columnas" (the header names, in order; also write them as cells in the header row) and "estilo" like "TableStyleMedium2"/"TableStyleMedium7" (different styles when the steps ask for different colors).',
    '- "condicional": [{"rango": "E4:F4", "menorQue": 0}] highlights red when below the value.',
    '- Dates are text. Daniel\'s answers take the FORM the steps show in their examples (e.g. the example "April 13 - April 27, 2026" means his range gets the same shape, with the year). Do not add rows of data the steps do not ask for. Do not add a sheet the steps do not ask for.',
    '- Sections that the steps format alike get the same style; a section the steps add later (a balance block) gets the style of its neighbours (same fill family, bold labels, borders) even if the steps do not say so: the workbook has to look like one piece.',
    '- "archivo": the file name the steps ask for, without extension.',
    '- "recomendaciones": 0 to 3 short lines IN SPANISH for Daniel: what to check in Excel before uploading, or what to do next with the file. Nothing else.',
    faltan.length ? `\nWARNING: a previous attempt skipped steps. These cells are named in the STEPS and were missing: ${faltan.join(', ')}. Go through the steps one by one and include EVERY cell, formula, merge and table they name, including these.` : '',
    '',
    'INSTRUCTIONS (task page):',
    cut(instructions, 3000),
    steps ? '\nSTEPS:\n' + cut(steps, 12000) : '',
    rub.length ? '\nRUBRIC:\n' + rub.join('\n') : '',
    qa.length ? '\nDANIEL\'S ANSWERS:\n' + qa.join('\n') : ''
  ].filter((l) => l !== '').join('\n') + jsonNote('{"archivo": "Molina Tracking Sheet and Budget", "hojas": [{"nombre": "Tracking Sheet", "anchos": {"A": 32}, "celdas": [{"ref": "A1", "texto": "…", "negrita": true}, {"ref": "H5", "formula": "SUM(D5:D105)", "fondo": "DDEBF7", "borde": true}], "unir": ["A1:G1"], "tablas": [{"rango": "A10:C30", "columnas": ["…"], "estilo": "TableStyleMedium2"}], "condicional": [{"rango": "E4:F4", "menorQue": 0}]}], "recomendaciones": ["…"]}');
}

// El chat del entregable: Daniel da una instruccion (o pide rehacer un campo); el modelo
// pregunta si le falta algo o aplica los cambios a los campos que toque, en espanol.
function camposChatPrompt({ task, instructions, fields = [], campos = {}, tablas = {}, parts = [], sample = '', chat = [], target = '' }) {
  const meta = Object.fromEntries(fields.map((f) => [f.id, f]));
  const current = fields.map((f) => f.type === 'table' ? `${f.id} (table; columns: ${(f.colNames || []).join(' | ')}): ${JSON.stringify(tablas[f.id] || [])}` : f.type === 'choice' ? `${f.id} (CHOICE, the value is exactly one of ${(f.options || []).map((o) => `"${clean(o)}"`).join(', ')}, in English; "${clean(f.label).slice(0, 100)}"): ${String(campos[f.id] || '')}` : `${f.id} ("${clean(f.label).slice(0, 100)}"): ${String(campos[f.id] || '')}`);
  const ctx = parts.map((p) => `=== ${clean(p.name)} ===\n${cut(p.text, 2500)}`);
  const convo = chat.map((m) => `${m.role === 'daniel' ? 'DANIEL' : 'ASSISTANT'}: ${m.text}`);
  return [
    `Daniel is reviewing the fields of the deliverable for the task "${clean(task)}" (all in Spanish, before translation). He talks to you below. Act on his last message: if you can do it with what you know (his ideas, the current fields, the instructions, the sample), CHANGE the fields that need it and say briefly what you changed; if you genuinely need information only he has, ask ONE short question and change nothing.`,
    target ? `He pressed "redo" on field ${target}: rewrite that field (and only fields that depend on it), following his message if there is one.` : '',
    'Rules: only his ideas and facts; never invent numbers or details; keep every other field exactly as it is; a table gets the same shape as the sample (kind of value per column); answer IN SPANISH, one or two sentences, no lists of options.',
    '',
    'CURRENT FIELDS:',
    ...current,
    '',
    taskContext({ instructions, rubric: [], sample, materials: [] }),
    '',
    'WHAT DANIEL SAID WHILE DEVELOPING:',
    ...ctx,
    '',
    'CONVERSATION:',
    ...convo
  ].filter((l) => l !== '').join('\n') + jsonNote('{"respuesta": "qué hiciste o qué preguntas, en una o dos frases", "pregunta": true|false, "cambios": {"campos": {"c3": "texto nuevo"}, "tablas": {"c8": [["…"]]}}}');
}

// Traduccion campo a campo, fiel, con la ortografia y la gramatica corregidas. Nada se
// anade ni se quita; los numeros y las estructuras se conservan.
function camposEnPrompt({ task, fields = [], campos = {}, tablas = {}, terms = [] }) {
  const meta = Object.fromEntries(fields.map((f) => [f.id, f]));
  const items = Object.entries(campos).map(([id, v]) => `${id} (${meta[id]?.molde ? `${meta[id].molde === 'lista' ? 'bullet list, one item per line' : 'line'} of a résumé-style document, sample: "${clean(meta[id].hint).slice(0, 80)}"` : meta[id]?.type === 'inline' ? 'blank in: ' + clean(meta[id].label).slice(0, 120) : 'paragraph'}):\n${String(v)}`);
  const tables = Object.entries(tablas).map(([id, rows]) => `${id} (table; columns: ${(meta[id]?.colNames || []).join(' | ')}):\n${JSON.stringify(rows)}`);
  return [
    `Translate into natural, correct academic English the fields Daniel wrote in Spanish for the task "${clean(task)}". Faithful translation: same content, same order, same number of paragraphs and rows; fix spelling and grammar; do not add, remove or "improve" ideas. Numbers, times and names stay as they are. Text in quotation marks that is already in English (a quotation) is copied exactly, word for word. Keep any "[falta: …]" marker as is. Church titles: Hermana → Sister, Hermano → Brother, Élder → Elder.`,
    terms.length ? `COURSE GLOSSARY (mandatory): these are the course's own English names for its concepts. Whenever the Spanish text names one of them AS THAT CONCEPT, write this English name and never a synonym (e.g. "el engaño" as a thinking error → "Deceit", not "deception"). An ordinary use of the same words is translated normally ("sin rendirse ante los obstáculos" → "without giving up in the face of obstacles"; "por qué" → "why"). Capitalization follows normal English: mid-sentence a term is lowercase unless it is a proper name or the name of a listed item referred to as such ("the thinking error Giving Up"): ${terms.map(clean).join('; ')}.` : '',
    // 15-10 (W06): salieron «…» en el ingles y mayusculas a mitad de frase ("without Giving Up", "remembered Why").
    fields.some((f) => f.molde) ? 'Lines of a résumé-style document keep that style: short, no period at the end of a bullet or a heading line, the same number of lines; dates in the sample\'s form ("oct. 2024 - actualidad" → "Oct. 2024 - Present").' : '',
    'Quotation marks are English double quotes “…” (never «…»); a period or comma that ends the sentence goes inside the closing quote.',
    '',
    ...items,
    ...(tables.length ? ['', ...tables] : [])
  ].join('\n') + jsonNote('{"campos": {"c1": "English text", "…": "…"}, "tablas": {"c8": [["cell", "cell", "…"]]}}').replace('all strings in Spanish unless the field says otherwise', 'all strings in English');
}

// Destacados de un anuncio de la instructora: de que va, que hay que hacer y, sobre todo,
// si vale la pena ver cada video o si solo repite lo que ya dicen la tarea y la leccion.
function announcementBriefPrompt({ title, markdown, videos = [], related = [], json }) {
  const vids = videos.map((v, i) => `=== VIDEO ${i + 1}: ${clean(v.title || 'video')} ===\n${v.text ? cut(v.text, 12000) : '(no transcript available)'}`);
  const rel = related.map((r) => `=== ${r.kind.toUpperCase()}: ${clean(r.title)} ===\n${cut(r.text, 7000)}`);
  return [
    `Below is an announcement from Daniel's instructor, titled "${clean(title)}", with the audio transcript of each video it embeds${rel.length ? ', and the course material of that same week that Daniel already has in writing (task instructions, lessons): check each video against it first' : ''}.`,
    'Write IN SPANISH what he needs to get from it without watching anything. Exactly this format and nothing else:',
    'Note: due dates in the attached course material are already converted to Daniel\'s local time; the announcement may state them in UTC or Mountain Time. A difference of a few hours is the same deadline: never report it as a discrepancy.',
    'Resumen: <una frase: para qué publicó la instructora este anuncio (bienvenida a la semana, aclarar una tarea, avisar de un cambio, dar consejos…)>',
    'Claves:',
    '- <solo lo que cambia lo que Daniel hará o cómo lo hará esta semana: reglas, aclaraciones, correcciones, consejos concretos, advertencias. UNA idea por viñeta, en una frase corta; ordenadas de más a menos importante; máximo 5. NO son claves: la lista de tareas de la semana, sus fechas de entrega ni los recordatorios genéricos (ya los tiene en Canvas); la escritura o el pensamiento espiritual de la semana; frases de ánimo. Si el anuncio no dice nada que cambie algo, deja una sola viñeta: "- Nada nuevo: solo presenta la semana.">',
    'Pide: <acciones concretas que el anuncio pide y que NO sean las tareas del curso (configurar algo, responder algo, traer algo, contactar a alguien), con su fecha si la da; si no pide nada así, "Nada.">',
    'Write dates and times as they apply to Daniel, without adding "hora local" or the year.',
    ...(videos.length ? [
      'Video <n>: <tipo: repaso de la semana | demostración de una tarea | reglas del curso | historia o motivación | explicación de un concepto | otro> · <NO HACE FALTA | OPCIONAL | VER> · Repite: <qué repite de lo que ya está escrito (el material de la semana adjunto, el texto del anuncio o las Claves de arriba); corto> · Nuevo: <lo que añade que NO esté escrito en ningún sitio, dicho de forma que Daniel lo sepa sin ver el video; si no añade nada, "nada">',
      'One "Video <n>" line per video, in order. You only have the AUDIO transcript: never claim the video "shows on screen" anything. First classify the video by its type, then fill "Repite" and "Nuevo" honestly, then derive the verdict:',
      '- repaso de la semana (walks through the week, lists the tasks, due dates, reminders, encouragement): NO HACE FALTA, always. If it announces a change or an exception, put the change in Claves; the video is still NO HACE FALTA.',
      '- historia o motivación (the instructor\'s personal story, testimony, encouragement): NO HACE FALTA.',
      '- demostración de una tarea: compare with that task\'s written instructions in the attached material. Same steps → NO HACE FALTA, even if demonstrated. A useful trick or requirement not written → OPCIONAL, with the trick written in "Nuevo". Only if the written instructions are unclear and the video resolves them → VER.',
      '- reglas del curso (syllabus, policies, grading, attendance, plagiarism): the rules themselves go into Claves. Then NO HACE FALTA if Claves capture them; OPCIONAL if a nuance did not fit; VER only if they are long and detailed enough that the Claves cannot hold them.',
      '- explicación de un concepto: compare with the lesson in the attached material. Same content → NO HACE FALTA; deeper, with examples the lesson lacks → OPCIONAL (say what) or VER if it is substantial.',
      'Never count as new: listing the week\'s tasks, due dates, reminders (check the rubric, attend the right gathering, set the time zone), or steps already written. NO HACE FALTA is the default; VER must be rare and justified by "Nuevo".'
    ] : []),
    '',
    '=== ANNOUNCEMENT TEXT ===',
    cut(markdown, 9000) || '(no text: only the video)',
    ...(vids.length ? ['', ...vids] : []),
    ...(rel.length ? ['', ...rel] : [])
  ].join('\n') + (json ? jsonNote('{"resumen": "...", "claves": ["..."], "pide": "... o Nada.", "videos": [{"n": 1, "tipo": "repaso de la semana | demostración de una tarea | reglas del curso | historia o motivación | explicación de un concepto | otro", "veredicto": "NO HACE FALTA | OPCIONAL | VER", "repite": "...", "nuevo": "... o nada"}]}') : '');
}

// Destacados de un cuestionario: que evalua, que repasar (de la leccion de la semana) y un
// consejo practico. Los datos duros (preguntas, intentos, tiempo) los pone la vista, no la IA.
function quizBriefPrompt({ title, markdown, materials = [] }) {
  const mats = materials.filter((m) => m.text).map((m) => `=== LESSON: ${clean(m.title)} ===\n${cut(m.text, 7000)}`);
  return [
    `Below is a quiz from Daniel's course, titled "${clean(title)}", with its description from Canvas and the lesson(s) of that week.`,
    'Write IN SPANISH what he needs to know to pass it, without inventing questions. Exactly this format and nothing else:',
    'Evalúa: <una frase: sobre qué trata el cuestionario y qué tipo de preguntas espera (según la descripción)>',
    'Repasa:',
    '- <concepto, definición o dato concreto de la lección que conviene tener claro, con el término en inglés entre paréntesis; máximo 8 viñetas, ordenadas como en la lección. Si no hay lección adjunta, di en una viñeta qué página del curso estudiar>',
    'Consejo: <un consejo práctico y específico para ESTE cuestionario (intentos, tiempo, si se puede consultar material, qué mirar primero); una frase>',
    '',
    '=== QUIZ (Canvas) ===',
    cut(markdown, 6000),
    ...(mats.length ? ['', ...mats] : [])
  ].join('\n');
}

// Simulacro de un cuestionario: cinco preguntas del mismo tipo que las reales, sacadas de
// la leccion, para saber si ya se puede hacer el quiz sin releer todo. Nunca responde el
// quiz real: las preguntas son propias.
function quizMockPrompt({ title, markdown, materials = [], seed = 1 }) {
  const mats = materials.filter((m) => m.text).map((m) => `=== LESSON: ${clean(m.title)} ===\n${cut(m.text, 9000)}`);
  return [
    `Below is a quiz from Daniel's course, titled "${clean(title)}", with its description from Canvas and the study material it covers (usually a preparation page that lists the quiz TOPICS, followed by the lesson of each topic). Write a PRACTICE quiz of exactly 5 questions of the same type the real quiz will ask (per the description and the material: if it is a math quiz, real problems with numbers to compute; if it is about concepts, questions about the concepts), one per topic, covering as many different topics as possible. Never ask about material that is not one of the quiz topics. Multiple choice, 4 options each, exactly one correct, plausible distractors (for math: typical mistakes). Variation ${seed}: pick different questions than another run would.`,
    'Each question in English (as the real quiz) and in Spanish. Options in English and in Spanish (numbers and formulas stay the same in both). "porque": IN SPANISH, one short sentence with the reason or the calculation, citing the lesson.',
    'Never reuse a question from the quiz description itself.',
    '',
    '=== QUIZ (Canvas) ===',
    cut(markdown, 6000),
    ...(mats.length ? ['', ...mats] : [])
  ].join('\n') + jsonNote('{"preguntas": [{"en": "…", "es": "…", "opciones": [{"en": "…", "es": "…"}, {"en": "…", "es": "…"}, {"en": "…", "es": "…"}, {"en": "…", "es": "…"}], "correcta": 0, "porque": "…"}]}');
}

// Destacados de un Gathering (la reunion semanal por Zoom): de que va, que se hara, que
// preparar. Sale de la agenda de la semana; el reporte de asistencia lo pone la vista.
function gatheringBriefPrompt({ title, markdown, agenda, links = [] }) {
  const named = links.filter((l) => l.text && l.text.length >= 4).slice(0, 8).map((l) => `- ${clean(l.text)}`);
  return [
    `Below is the Canvas page of "${clean(title)}", the weekly PathwayConnect gathering (a Zoom meeting with other students and missionaries), and the week's gathering agenda.`,
    'Write IN SPANISH what Daniel needs before going, as a participant (not as the leader). Exactly this format and nothing else:',
    'Tema: <el tema de la reunion de esta semana, una frase>',
    'Haremos:',
    '- <cada actividad o bloque de la agenda, en orden, corto; máximo 6>',
    'Prepara:',
    '- <lo que se pide llevar hecho, leído o pensado antes de la reunión; si la agenda no pide nada, "- Nada especial: solo asistir y participar.">',
    'If neither the page nor the agenda says the topic, leave the Tema line out entirely (never write that it is not specified). Leave out how to find the meeting time in the portal: Daniel already knows it.',
    ...(named.length ? ['', 'When you mention one of these resources, write its name EXACTLY as listed, in English (they become clickable):', ...named] : []),
    '',
    '=== CANVAS PAGE ===',
    cut(markdown, 5000),
    ...(agenda ? ['', '=== AGENDA ===', cut(agenda, 9000)] : [])
  ].join('\n');
}

// Guia para dirigir el Gathering (lead student): paso a paso, con tiempos, a partir de la
// agenda y de la guia del programa.
function leadBriefPrompt({ title, agenda, guide }) {
  return [
    `Daniel will LEAD this week's PathwayConnect gathering ("${clean(title)}") as the lead student. Below are the week's agenda and the program's gathering guide (the part for lead students matters most).`,
    'Write IN SPANISH a practical, complete guide for him to run the meeting. Exactly this format and nothing else:',
    'Antes:',
    '- <cada cosa que debe hacer antes de la reunión: preparar, leer, contactar, tener listo; concreto>',
    'Durante:',
    '- <cada bloque de la agenda en orden, con su duración si la agenda la da, y qué hace o dice él como conductor en ese bloque; máximo 10>',
    'Frases:',
    '- <3 a 5 frases útiles EN INGLÉS para conducir la reunión (abrir, dar la palabra, cerrar), cada una con su traducción entre paréntesis>',
    'Después:',
    '- <lo que debe hacer al terminar, si la guía lo pide (reportar, enviar algo); si no, "- Nada más.">',
    '',
    '=== AGENDA ===',
    cut(agenda, 9000),
    ...(guide ? ['', '=== GATHERING GUIDE ===', cut(guide, 14000)] : [])
  ].join('\n');
}
