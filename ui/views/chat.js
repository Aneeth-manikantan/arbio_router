// Agent tab: chat as any demo guest (to demo the live LLM without switching logins) and watch the network react.
import { api, esc, $, render, append } from '../lib.js';
import { chatLayout, renderConversation, bindComposer } from './chatbox.js';
import { store } from '../app.js';

let selected = null;
let bookings = null;
let busy = false;

export async function renderChat(el) {
  if (!bookings) bookings = await api('bookings').catch(() => []);
  if (!selected) selected = bookings[0]?.reservationId;
  if (!$('#ag-chat', el)) {
    render(el, `<div id="ag-chat">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap">
        <h1>Guest chat</h1><span class="muted" style="font-size:13px">Write as a guest. The message goes through the same live pipeline.</span>
        <select class="select" id="ag-guest" style="width:auto;margin-left:auto">${bookings.map((b) => `<option value="${b.reservationId}">${esc(b.name)} · ${esc(b.unit)} · ${esc(b.situation)}</option>`).join('')}</select>
      </div>
      ${chatLayout()}</div>`);
    $('#ag-guest', el).value = selected;
    $('#ag-guest', el).onchange = (e) => { selected = e.target.value; load(el); };
    bindComposer(el, {
      send: async (text, image) => { busy = true; try { return await api('chat', { reservationId: selected, text, image }); } finally { busy = false; } },
      onState: (s) => renderConversation(el, s),
    });
  }
  if (!busy) load(el);
}

async function load(el) {
  const st = await api(`guest/${selected}`).catch(() => null);
  if (st && store.view === 'chat') renderConversation(el, st);
}
