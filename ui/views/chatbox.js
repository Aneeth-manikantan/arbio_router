// Shared chat + "your requests" panel, used by the guest app and the agent's guest-chat tab.
import { esc, $, toast } from '../lib.js';

const LANG_HINT = { en: 'Write a message…', de: 'Nachricht schreiben…', it: 'Scrivi un messaggio…', fr: 'Écrire un message…', es: 'Escribe un mensaje…' };

export function chatLayout() {
  return `<div class="guest-grid">
    <div class="card chat"><div class="chat-log" id="ch-log"></div>
      <form class="composer" id="ch-form"><textarea class="textarea" id="ch-text" rows="1"></textarea><button class="btn primary" type="submit"><i class="ti ti-send"></i>Send</button></form></div>
    <div class="card"><div class="card-h"><h2>Requests</h2><span class="faint" id="ch-now" style="font-size:12.5px"></span></div><div class="card-b" id="ch-req"></div></div>
  </div>`;
}

let lastKey = null;
let lastCount = 0;
export function renderConversation(root, st, { sending = false, showVia = true } = {}) {
  const log = $('#ch-log', root);
  if (!log) return;
  const key = st.guest?.reservationId;
  const prev = key === lastKey ? lastCount : st.conversation.length;
  lastKey = key; lastCount = st.conversation.length;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.innerHTML = st.conversation.map((m, i) => `<div class="bubble ${m.from}${i >= prev ? ' new' : ''}">${esc(m.text)}<div class="meta">${esc(m.local?.slice(5) || '')}${showVia && m.from === 'arbio' && m.via && !['automation', 'auto_reply', 'staff', 'arbio'].includes(m.via) ? ` · ${esc(String(m.via).replace('learned:', 'learned answer '))}` : ''}</div></div>`).join('') + (sending ? '<div class="typing"><span></span><span></span><span></span></div>' : '');
  if (atBottom || sending) log.scrollTop = log.scrollHeight;
  $('#ch-text', root).placeholder = LANG_HINT[st.guest?.language] || LANG_HINT.en;
  $('#ch-now', root).textContent = st.now ? `as of ${st.now.slice(5)}` : '';
  $('#ch-req', root).innerHTML = st.requests.length
    ? st.requests.map((r) => `<div class="req"><div class="ic ${r.done ? 'done' : ''}"><i class="ti ${r.done ? 'ti-check' : 'ti-loader-2'}"></i></div><div><div style="font-weight:500">${esc(r.label)}</div><div class="muted" style="font-size:12.5px">${esc(r.stage)}${r.nextUpdate && !r.done ? ` · next update by ${esc(r.nextUpdate)}` : ''}</div></div></div>`).join('')
    : '<div class="muted" style="font-size:13px">No open requests. Ask anything about your stay.</div>';
}

export function bindComposer(root, { send, onState }) {
  const form = $('#ch-form', root);
  const ta = $('#ch-text', root);
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    ta.value = '';
    const btn = form.querySelector('button');
    btn.disabled = true;
    const log = $('#ch-log', root);
    log.insertAdjacentHTML('beforeend', `<div class="bubble guest">${esc(text)}</div><div class="typing"><span></span><span></span><span></span></div>`);
    log.scrollTop = log.scrollHeight;
    try { onState(await send(text)); } catch (x) { toast(x.message); }
    btn.disabled = false;
    ta.focus();
  };
}
