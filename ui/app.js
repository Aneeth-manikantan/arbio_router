// App shell: session, routing, live updates (SSE), top bar. Views live in /views.
import { api, esc, $, toast, initials } from './lib.js';
import { renderLogin } from './views/login.js';
import { renderConsole } from './views/console.js';
import { renderCases } from './views/cases.js';
import { renderQueue } from './views/queue.js';
import { renderChat } from './views/chat.js';
import { renderLearned } from './views/learned.js';
import { renderGuest } from './views/guest.js';

export const store = { me: null, state: null, team: localStorage.getItem('team') || 'all', view: null };
const root = $('#app');

const TABS = [
  { id: 'console', label: 'Console', icon: 'ti-topology-star-3' },
  { id: 'cases', label: 'Cases', icon: 'ti-stack-2' },
  { id: 'queue', label: 'Human queue', icon: 'ti-user-check' },
  { id: 'chat', label: 'Guest chat', icon: 'ti-messages' },
  { id: 'learned', label: 'Learned', icon: 'ti-school' },
];
const VIEWS = { console: renderConsole, cases: renderCases, queue: renderQueue, chat: renderChat, learned: renderLearned };

export function route() {
  const [view, arg] = location.hash.replace(/^#\/?/, '').split('/');
  return { view: view || 'console', arg };
}
export const go = (hash) => { location.hash = hash; };

// ---------------------------------------------------------------- live updates
let es = null;
let refreshTimer = null;
function connect() {
  es?.close();
  es = new EventSource('/api/stream');
  es.addEventListener('update', () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 120); });
  es.onerror = () => { es.close(); setTimeout(connect, 2000); };
}

export async function refresh() {
  if (!store.me?.role) return;
  if (store.me.role === 'agent') {
    try { store.state = await api('state'); } catch (e) { if (e.status === 401) return start(); }
    renderShell();
  } else {
    renderGuest(root, { refreshOnly: true });
  }
}

// ---------------------------------------------------------------- shell
function renderShell() {
  const s = store.state;
  if (!s) return;
  const { view } = route();
  const humanCount = s.tickets.filter((t) => t.status === 'needs_human' && (store.team === 'all' || t.team === store.team)).length;
  const proposed = [...s.learning.answers, ...s.learning.skills, ...s.learning.rules].filter((x) => x.status === 'proposed').length;
  if (!$('.topbar')) {
    root.innerHTML = `
      <header class="topbar">
        <div class="brand"><div class="brand-mark"><i class="ti ti-route"></i></div>Arbio Router</div>
        <nav class="tabs" id="tabs"></nav>
        <div class="spacer"></div>
        <span class="mode" id="clock"></span>
        <span class="mode" id="mode"></span>
        <select class="select" id="team" style="width:auto;height:32px;font-size:13px"></select>
        <div class="user"><div class="avatar">${esc(initials(store.me.name))}</div><button class="btn ghost sm" id="logout"><i class="ti ti-logout"></i></button></div>
      </header>
      <main class="page"><div id="view"></div></main>`;
    $('#logout').onclick = async () => { await api('logout', {}); store.me = null; start(); };
    $('#team').onchange = async (e) => { store.team = e.target.value; localStorage.setItem('team', store.team); await api('team', { team: store.team }); renderShell(); };
  }
  $('#tabs').innerHTML = TABS.map((t) => `<a class="tab ${view === t.id ? 'active' : ''}" href="#/${t.id}"><i class="ti ${t.icon}"></i><span class="label-t">${t.label}</span>${t.id === 'queue' && humanCount ? `<span class="count">${humanCount}</span>` : ''}${t.id === 'learned' && proposed ? `<span class="count">${proposed}</span>` : ''}</a>`).join('');
  $('#mode').innerHTML = `<span class="${s.mode.startsWith('Live') ? 'live' : 'off'}"></span>${esc(s.mode)}`;
  const teamSel = $('#team');
  if (!teamSel.options.length) teamSel.innerHTML = `<option value="all">All teams</option>${Object.entries(s.teams).filter(([k]) => !['technician', 'building_mgmt', 'owner'].includes(k)).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}`;
  teamSel.value = store.team;
  $('#clock').innerHTML = `<i class="ti ti-clock"></i>${esc(new Date(s.clock.local.replace(' ', 'T') + ':00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }))} · ${esc(s.clock.local.slice(11))}`;
  const v = $('#view');
  if (store.view !== view) { v.innerHTML = ''; store.view = view; }
  (VIEWS[view] || renderConsole)(v);
}

// ---------------------------------------------------------------- boot
export async function start() {
  store.me = await api('me').catch(() => ({ role: null }));
  store.view = null;
  root.innerHTML = '';
  if (!store.me.role) return renderLogin(root, async (me) => { store.me = me; if (me.team) { store.team = me.team; localStorage.setItem('team', me.team); } await start(); });
  connect();
  if (store.me.role === 'guest') return renderGuest(root, {});
  if (!location.hash) location.hash = '#/console';
  await refresh();
}

window.addEventListener('hashchange', () => { if (store.me?.role === 'agent') renderShell(); });
start();
