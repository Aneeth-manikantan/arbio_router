// Guest app: only their own stay — chat with Arbio and plain-language status of their requests.
import { api, esc, $, initials, render, append } from '../lib.js';
import { chatLayout, renderConversation, bindComposer } from './chatbox.js';
import { start } from '../app.js';

let busy = false;

export async function renderGuest(root, { refreshOnly = false } = {}) {
  if (busy && refreshOnly) return;
  const st = await api('guest').catch(() => null);
  if (!st) return start();
  if (!refreshOnly || !$('#ch-log', root)) {
    const g = st.guest;
    render(root, `
      <header class="topbar"><div class="brand"><div class="brand-mark"><i class="ti ti-home-heart"></i></div>Arbio</div><div class="spacer"></div>
        <div class="user"><div class="avatar">${esc(initials(g.name))}</div><span style="font-size:13px">${esc(g.name)}</span><button class="btn ghost sm" id="logout"><i class="ti ti-logout"></i></button></div></header>
      <main class="page" style="max-width:1100px">
        <div class="guest-head"><div class="g-avatar" aria-hidden="true">${esc(initials(g.name))}<span class="g-online"></span></div>
          <div><h1>Hi ${esc(g.firstName)}</h1><div class="g-facts">
            <span class="g-fact"><i class="ti ti-home"></i>${esc(g.unit)}</span>
            <span class="g-fact"><i class="ti ti-calendar"></i>${esc(fmt(g.arrival))} <i class="ti ti-arrow-right g-arrow"></i> ${esc(fmt(g.departure))}<span class="g-nights">${nights(g.arrival, g.departure)} night${nights(g.arrival, g.departure) === 1 ? '' : 's'}</span></span>
            <span class="g-fact"><i class="ti ti-ticket"></i>Booking <b>${esc(g.booking)}</b></span>
          </div></div></div>
        ${chatLayout()}
      </main>`);
    $('#logout').onclick = async () => { await api('logout', {}); start(); };
    bindComposer(root, {
      send: async (text, image) => { busy = true; try { return await api('chat', { text, image }); } finally { busy = false; } },
      onState: (s) => renderConversation(root, s, { showVia: false }),
    });
    // Demo chip: send the guest's question as soon as the chat is open.
    const q = sessionStorage.getItem('demoQuestion');
    if (q) { sessionStorage.removeItem('demoQuestion'); setTimeout(() => { $('#ch-text', root).value = q; $('#ch-form', root).requestSubmit(); }, 300); }
  }
  renderConversation(root, st, { showVia: false });
}

const nights = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / 86400000));
const fmt = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
