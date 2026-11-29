// Agent tab: chat as any demo guest (to demo the live LLM without switching logins) and watch the network react.
import { api, esc, $, render, append } from '../lib.js';
import { chatLayout, renderConversation, bindComposer } from './chatbox.js';
import { store } from '../app.js';

let selected = null;
let busy = false;
let lastList = '';

export async function renderChat(el) {
  // Only guests who have written in the app (refreshed on every update).
  const bookings = await api('bookings').catch(() => []);
  if (!bookings.length) {
    lastList = '';
    render(el, `<div class="card empty"><i class="ti ti-messages"></i><h2>No guest has written yet</h2><p>Sign in as a guest at /guest and send a message. Their chat then appears here.</p></div>`);
    return;
  }
  if (!selected || !bookings.some((b) => b.reservationId === selected)) selected = bookings[0].reservationId;
  const listKey = bookings.map((b) => b.reservationId).join();
  if (!$('#ag-chat', el)) {
    lastList = '';
    render(el, `<div id="ag-chat">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;flex-wrap:wrap">
        <h1>Guest chat</h1><span class="muted" style="font-size:13px">Guests who have written. Reply as them to test the live pipeline.</span>
        <select class="select" id="ag-guest" style="width:auto;margin-left:auto"></select>
      </div>
      ${chatLayout()}</div>`);
    $('#ag-guest', el).onchange = (e) => { selected = e.target.value; load(el); };
    bindComposer(el, {
      send: async (text, image) => { busy = true; try { return await api('chat', { reservationId: selected, text, image }); } finally { busy = false; } },
      onState: (s) => renderConversation(el, s),
    });
  }
  const sel = $('#ag-guest', el);
  if (listKey !== lastList && document.activeElement !== sel) {
    lastList = listKey;
    render(sel, bookings.map((b) => `<option value="${esc(b.reservationId)}">${esc(b.name)} · ${esc(b.unit)}</option>`).join(''));
    sel.value = selected;
  }
  if (!busy) load(el);
}

async function load(el) {
  const st = await api(`guest/${selected}`).catch(() => null);
  if (st && store.view === 'chat') renderConversation(el, st);
}
