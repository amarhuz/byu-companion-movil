import { ask, stream } from '../core/messaging.js';
import { humanError } from '../core/errores.js';
import { getConversation } from '../core/canvas-api.js';
import { getExtract, listExtracts, sameUrl, saveExtract } from '../core/library.js';
import { getSettings, heavyProvider } from '../core/settings.js';
import { $, S, escapeHtml, note, tituloEnPantalla } from './shared.js';
import { autosize, dictate } from './responder.js';
import { icon } from '../ui/icons.js';

// ---------- Mensaje de la bandeja de Canvas: leerlo en espanol y responder rapido ----------

// La vista del mensaje: la conversacion traducida (original plegado), una caja para tus
// ideas en espanol, Redactar → respuesta en ingles editable, Copiar e Ir al Inbox. La
// extension no envia nada: copias, vas al Inbox, pegas y envias.
export async function renderMessage(id) {
  const s = await getSettings();
  const origin = s.canvasOrigin;
  if (!origin) throw new Error('Todavía no sé dónde está tu Canvas. Abre una página del curso una vez.');
  for (const sel of ['.lang', '.acts .segmented', '#out']) $(sel).hidden = true;
  const conv = await getConversation(origin, id);
  document.title = conv.subject;
  $('#doc-title').textContent = conv.subject;
  tituloEnPantalla(conv.subject).catch(() => {}); // en español, y entero en el teléfono (02-12)
  $('#doc-link').textContent = conv.course || '';
  $('#doc-link').href = conv.url;
  // Queda en la Memoria como cualquier otra pagina (buscable, por curso).
  const md = conv.messages.map((m) => `**${m.by}** · ${m.at ? new Date(m.at).toLocaleDateString('es', { day: 'numeric', month: 'short' }) : ''}\n\n${m.body}`).join('\n\n---\n\n');
  S.data = { id: null, kind: 'Mensaje', title: conv.subject, url: conv.url, course: conv.course, markdown: `# ${conv.subject}\n\n${md}\n`, meta: [['Curso', conv.course], ['Tipo', 'Mensaje']], sections: [{ title: 'Conversación', body: md }] };
  // Queda en la memoria; la traduccion se guarda con el mensaje y no se repite mientras la
  // conversacion no cambie.
  const prev = (await listExtracts()).find((e) => sameUrl(e.url) === sameUrl(conv.url));
  const old = prev ? await getExtract(prev.id).catch(() => null) : null;
  let es = old?.transOf === md ? old.transEs : null;
  if (!es) {
    try {
      const lines = conv.messages.flatMap((m, k) => m.body.split('\n').map((l) => ({ k, l })));
      const todo = lines.filter((x) => x.l.trim());
      const out = await ask('translate-many', { texts: todo.map((x) => x.l), from: 'en', target: 'es' });
      let j = 0; es = conv.messages.map(() => []);
      for (const x of lines) es[x.k].push(x.l.trim() ? (out[j++] || x.l) : '');
      es = es.map((a) => a.join('\n'));
    } catch { es = null; }
  }
  saveExtract({ ...S.data, transEs: es, transOf: es ? md : '' }).then((eid) => { S.data.id = eid; }).catch(() => {});
  const box = $('#brief');
  box.hidden = false;
  const key = 'msg:' + id;
  const marks = (await chrome.storage.local.get('readMarks')).readMarks || {};
  box.innerHTML = `<h2>Mensaje</h2>` + conv.messages.map((m, k) => `<div class="cm"><div class="who">${escapeHtml(m.by)}${m.at ? ' · ' + new Date(m.at).toLocaleDateString('es', { day: 'numeric', month: 'short' }) : ''}</div><p>${escapeHtml(es?.[k] || m.body)}</p>${es?.[k] ? `<details><summary>En inglés</summary><p>${escapeHtml(m.body)}</p></details>` : ''}</div>`).join('')
    + `<p class="orig split"><span><button id="msg-seen" class="${marks[key] ? '' : 'primary'}">${marks[key] ? '✓ Leído' : 'Marcar como leído'}</button></span></p>`; // "Ir al Inbox", al final de la respuesta (30-11)
  $('#msg-seen').addEventListener('click', async () => {
    const m = (await chrome.storage.local.get('readMarks')).readMarks || {};
    if (m[key]) delete m[key]; else m[key] = Date.now();
    await chrome.storage.local.set({ readMarks: m });
    const b = $('#msg-seen'); b.textContent = m[key] ? '✓ Leído' : 'Marcar como leído'; b.classList.toggle('primary', !m[key]);
  });
  renderReply(conv);
}

function renderReply(conv) {
  const box = $('#outline');
  box.hidden = false;
  box.innerHTML = `<h2>Responder</h2>
    <div class="work reply">
      <div class="stage" data-stage="notes">
        <div class="lab"><span></span><button class="mic" data-mic="r" title="Dictar">${icon('mic')}</button></div>
        <textarea class="notes" data-notes="r" placeholder="Qué quieres contestar, en español, como te salga."></textarea>
        <div class="btns"><button class="primary" id="reply-go">Redactar</button><span class="st" id="reply-st"></span></div>
      </div>
      <div class="stage" id="reply-es-stage" hidden>
        <div class="lab">En español, revísalo</div>
        <textarea class="es" id="reply-es"></textarea>
        <div class="btns"><button class="primary" id="reply-trans">Traducir</button><span class="st" id="reply-st2"></span></div>
      </div>
      <div class="stage" id="reply-out" hidden>
        <div class="lab">En inglés, listo para pegar</div>
        <textarea class="en" id="reply-en"></textarea>
        <div class="btns"><button class="primary" id="reply-copy">Copiar</button><a class="btn" href="${escapeHtml(conv.url)}" target="_blank" rel="noreferrer">Ir al Inbox ${icon('external')}</a></div>
      </div>
    </div>`;
  for (const ta of box.querySelectorAll('textarea')) { autosize(ta); ta.addEventListener('input', () => autosize(ta)); }
  box.querySelector('[data-mic]').addEventListener('click', (e) => dictate('r', e.currentTarget));
  const settingsP = getSettings();
  const draft = async () => {
    const notes = $('[data-notes="r"]').value.trim();
    if (!notes) { note('Escribe o dicta primero qué quieres contestar.'); return; }
    const es = $('#reply-es'); const st = $('#reply-st');
    $('#reply-es-stage').hidden = false; $('#reply-out').hidden = true; es.value = ''; st.textContent = 'Redactando…'; $('#reply-go').disabled = true;
    const settings = await settingsP;
    stream(
      { kind: 'reply-draft', input: { subject: conv.subject, messages: conv.messages.slice(-4), notes, to: conv.messages.find((m) => !/molina/i.test(m.by))?.by || '' }, provider: heavyProvider(settings) },
      {
        onChunk: (t) => { es.value += t; autosize(es); },
        onDone: (r) => { es.value = (r?.text ?? es.value).trim(); autosize(es); st.textContent = ''; const g = $('#reply-go'); g.disabled = false; g.textContent = 'Redactar de nuevo'; g.classList.remove('primary'); es.focus(); },
        onError: (e) => { st.textContent = 'No se pudo redactar: ' + humanError(e); $('#reply-go').disabled = false; }
      }
    );
  };
  const translate = async () => {
    const text = $('#reply-es').value.trim();
    if (!text) return;
    const en = $('#reply-en'); const st = $('#reply-st2');
    $('#reply-out').hidden = false; en.value = ''; st.textContent = 'Traduciendo…'; $('#reply-trans').disabled = true;
    const settings = await settingsP;
    stream(
      { kind: 'draft-en', input: { part: 'mensaje al instructor', text }, provider: heavyProvider(settings) },
      {
        onChunk: (t) => { en.value += t; autosize(en); },
        onDone: (r) => { en.value = (r?.text ?? en.value).trim(); autosize(en); st.textContent = ''; const t = $('#reply-trans'); t.disabled = false; t.textContent = 'Traducir de nuevo'; t.classList.remove('primary'); en.focus(); },
        onError: (e) => { st.textContent = 'No se pudo traducir: ' + humanError(e); $('#reply-trans').disabled = false; }
      }
    );
  };
  $('#reply-go').addEventListener('click', draft);
  $('#reply-trans').addEventListener('click', translate);
  $('#reply-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#reply-en').value); const b = $('#reply-copy'); b.textContent = 'Copiado'; setTimeout(() => { b.textContent = 'Copiar'; }, 1400); }
    catch { note('No se pudo copiar; selecciona el texto y cópialo.'); }
  });
}
