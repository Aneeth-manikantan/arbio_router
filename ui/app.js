// App shell: session, routing, live updates (SSE), top bar. Views live in /views.
import { api, esc, $, toast, initials, SIDE, render, append } from './lib.js';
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

// Team views live under /team: /team (console), /team/cases/INC-0002, /team/queue/pm … — no hash in the URL.
export function route() {
  const [view, arg] = location.pathname.replace(/^\/team\/?/, '').split('/').map(decodeURIComponent);
  return { view: VIEWS[view] ? view : 'console', arg };
}
const pathOf = (to) => { const p = to.replace(/^#?\/?/, '').replace(/^console\/?$/, ''); return p ? `/team/${p}` : '/team'; };
export const go = (to) => { const url = pathOf(to); if (url !== location.pathname) history.pushState(null, '', url); renderShell(); };

// ---------------------------------------------------------------- live updates
let es = null;
let refreshTimer = null;
function connect() {
  es?.close();
  es = new EventSource(`/api/stream?as=${SIDE}`);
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
    render(root, `
      <header class="topbar">
        <div class="brand"><div class="brand-mark"><i class="ti ti-route"></i></div>Arbio Router</div>
        <nav class="tabs" id="tabs"></nav>
        <div class="spacer"></div>
        <select class="select" id="team" style="width:auto;height:32px;font-size:13px"></select>
        <div class="user"><div class="avatar">${esc(initials(store.me.name))}</div><button class="btn ghost sm" id="logout"><i class="ti ti-logout"></i></button></div>
      </header>
      <main class="page"><div id="view"></div></main>`);
    $('#logout').onclick = async () => { await api('logout', {}); store.me = null; start(); };
    $('#team').onchange = async (e) => { store.team = e.target.value; localStorage.setItem('team', store.team); await api('team', { team: store.team }); renderShell(); };
  }
  render($('#tabs'), TABS.map((t) => `<a class="tab ${view === t.id ? 'active' : ''}" href="#/${t.id}"><i class="ti ${t.icon}"></i><span class="label-t">${t.label}</span>${t.id === 'queue' && humanCount ? `<span class="count">${humanCount}</span>` : ''}${t.id === 'learned' && proposed ? `<span class="count">${proposed}</span>` : ''}</a>`).join(''));
  const teamSel = $('#team');
  if (!teamSel.options.length) render(teamSel, `<option value="all">All teams</option>${Object.entries(s.teams).filter(([k]) => !['technician', 'building_mgmt', 'owner'].includes(k)).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}`);
  teamSel.value = store.team;
  const v = $('#view');
  if (store.view !== view) { render(v, ''); store.view = view; }
  (VIEWS[view] || renderConsole)(v);
}

// ---------------------------------------------------------------- boot
export async function start() {
  // The landing page "/" only offers sign-in; each side lives at its own URL.
  if (!SIDE) return renderLogin(root, (me) => { if (me.team) localStorage.setItem('team', me.team); location.href = me.role === 'guest' ? '/guest' : '/team'; });
  store.me = await api('me').catch(() => ({ role: null }));
  store.view = null;
  render(root, '');
  if (!store.me.role) return renderLogin(root, async (me) => { store.me = me; if (me.team) { store.team = me.team; localStorage.setItem('team', me.team); } await start(); });
  connect();
  if (store.me.role === 'guest') return renderGuest(root, {});
  if (location.hash.startsWith('#/')) history.replaceState(null, '', pathOf(location.hash)); // old #/ links
  await refresh();
}

window.addEventListener('popstate', () => { if (store.me?.role === 'agent') renderShell(); });
// In-app links are written as "#/cases/…"; open them as /team/… paths without a page reload.
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#/"]');
  if (!a || store.me?.role !== 'agent' || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});
start();
