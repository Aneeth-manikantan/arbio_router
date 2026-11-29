// Console: metrics, live team-node graph (tickets travel along edges), live feed of what happened and why.
import { esc, $, caseIcon, prioDot, render, append } from '../lib.js';
import { store, go as nav } from '../app.js';

const POS = {
  engine: [80, 235], guest_comm: [330, 235], central_ops: [330, 78], guest_experience: [330, 395],
  pm: [585, 150], cleaning: [585, 318], finops: [585, 430],
  technician: [810, 62], building_mgmt: [810, 160], owner: [810, 258],
};
const W = (id) => (['technician', 'building_mgmt', 'owner'].includes(id) ? 140 : id === 'engine' ? 128 : 168);
const H = (id) => (['technician', 'building_mgmt', 'owner'].includes(id) ? 48 : 60);
const PARTIES = new Set(['technician', 'building_mgmt', 'owner']);
const SHORT = { guest_comm: 'Guest Communication', pm: 'Property Management', guest_experience: 'Guest Experience', central_ops: 'Central Ops', finops: 'FinOps', cleaning: 'Cleaning partner', technician: 'Technician', building_mgmt: 'Building mgmt', owner: 'Owner' };

/**
 * What the console shows for the selected team. "all" = everything. For one team: the cases that team worked on,
 * every ticket in those cases (to show how they flowed), and the teams those tickets passed through.
 */
function scoped(s) {
  if (store.team === 'all') return { all: true, incidents: s.incidents, tickets: s.tickets, bus: s.bus, caseIds: null, nodes: null };
  const caseIds = new Set(s.tickets.filter((t) => t.team === store.team).map((t) => t.incidentId));
  const tickets = s.tickets.filter((t) => caseIds.has(t.incidentId));
  const ticketIds = new Set(tickets.map((t) => t.id));
  const bus = s.bus.filter((b) => ticketIds.has(b.ticketId));
  const nodes = new Set(['engine', store.team, ...tickets.map((t) => t.team), ...tickets.map((t) => t.waitingParty).filter(Boolean), ...bus.flatMap((b) => [b.from, b.to])]);
  return { all: false, incidents: s.incidents.filter((i) => caseIds.has(i.id)), tickets, bus, caseIds, nodes };
}

let feedOpen = false; // the live-feed panel on the right
const seen = { tickets: new Set(), bus: 0, actions: {}, human: new Set(), init: false, feed: new Set() };

function graphSvg(nodes) {
  const edges = new Set();
  const lines = [];
  for (const [id, n] of Object.entries(nodes)) for (const to of n.edges || []) {
    const key = [id, to].sort().join('|');
    if (edges.has(key) || !POS[to]) continue;
    edges.add(key);
    lines.push(`<line class="g-edge" data-a="${id}" data-b="${to}" x1="${POS[id][0]}" y1="${POS[id][1]}" x2="${POS[to][0]}" y2="${POS[to][1]}"/>`);
  }
  const internal = ['guest_comm', 'pm', 'guest_experience', 'central_ops', 'finops', 'cleaning'];
  const engineLines = internal.map((id) => `<line class="g-edge engine" data-a="engine" data-b="${id}" x1="${POS.engine[0]}" y1="${POS.engine[1]}" x2="${POS[id][0]}" y2="${POS[id][1]}"/>`).join('');
  const box = (id, title, sub, cls = '') => {
    const [x, y] = POS[id]; const w = W(id), h = H(id);
    return `<g class="g-node ${cls}" id="gn-${id}" data-id="${id}" transform="translate(${x - w / 2},${y - h / 2})" style="cursor:pointer">
      <rect class="box" width="${w}" height="${h}" rx="12"/>
      <text class="g-title" x="${w / 2}" y="${h > 50 ? 24 : 21}" text-anchor="middle">${esc(title)}</text>
      <text class="g-sub" id="gs-${id}" x="${w / 2}" y="${h > 50 ? 43 : 37}" text-anchor="middle">${sub}</text></g>`;
  };
  // Background zones: the automated team nodes, and a grey column for the people outside Arbio (technician, building management, owner).
  const zones = `<g class="g-zones">
    <rect class="g-zone team" x="236" y="8" width="446" height="456" rx="16"/><text class="g-zone-l" x="252" y="28">Arbio team nodes · automated</text>
    <rect class="g-zone people" x="722" y="8" width="174" height="456" rx="16"/><text class="g-zone-l people" x="809" y="26" text-anchor="middle">People · outside Arbio</text>
  </g>`;
  return `<svg class="graph" viewBox="0 0 900 470" role="img" aria-label="Team-node network">
    ${zones}
    <g>${engineLines}${lines.join('')}</g>
    ${box('engine', 'Rulebook', 'signals → tickets', 'engine')}
    ${Object.keys(POS).filter((id) => id !== 'engine').map((id) => box(id, SHORT[id], '', PARTIES.has(id) ? 'external' : '')).join('')}
    <g id="g-dots"></g></svg>`;
}

function animateDot(from, to, cls = '') {
  const layer = $('#g-dots');
  if (!layer || !POS[from] || !POS[to]) return;
  const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  c.setAttribute('r', '6');
  c.setAttribute('class', `g-dot ${cls}`);
  layer.append(c);
  const [x1, y1] = POS[from]; const [x2, y2] = POS[to];
  const t0 = performance.now(); const dur = 950;
  const tick = (t) => {
    const k = Math.min(1, (t - t0) / dur); const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    c.setAttribute('cx', x1 + (x2 - x1) * e); c.setAttribute('cy', y1 + (y2 - y1) * e);
    c.setAttribute('opacity', k > 0.9 ? (1 - k) * 10 : 1);
    if (k < 1) requestAnimationFrame(tick); else c.remove();
  };
  requestAnimationFrame(tick);
}

function pulse(id) {
  const g = $(`#gn-${id}`);
  if (!g) return;
  g.classList.remove('pulse'); void g.getBBox(); g.classList.add('pulse');
}

function updateGraph(s, sc) {
  for (const [id, n] of Object.entries(s.nodes)) {
    const sub = $(`#gs-${id}`);
    if (!sub) continue;
    // Whole network: the node's own counters. One team: counted only over the tickets in that team's cases.
    let auto, person, waiting, asked;
    if (sc.all) { auto = n.counters.auto + n.counters.handoff; person = n.humanQueue; waiting = n.waiting; asked = n.counters.waiting; }
    else {
      const mine = sc.tickets.filter((t) => t.team === id);
      auto = mine.filter((t) => t.resolution === 'auto').length;
      person = mine.filter((t) => t.status === 'needs_human').length;
      waiting = PARTIES.has(id) ? sc.tickets.filter((t) => t.status === 'waiting_external' && t.waitingParty === id).length : mine.filter((t) => t.status === 'waiting_external').length;
      asked = sc.tickets.filter((t) => t.waitingParty === id).length;
    }
    const parts = PARTIES.has(id)
      ? [waiting ? `<tspan class="wait">${waiting} waiting</tspan>` : `<tspan>${asked} asked</tspan>`]
      : [`<tspan>${auto} auto</tspan>`, person ? `<tspan class="human"> · ${person} person</tspan>` : '', waiting ? `<tspan class="wait"> · ${waiting} waiting</tspan>` : ''];
    render(sub, parts.join(''));
    const g = $(`#gn-${id}`);
    g.classList.toggle('dim', !sc.all && !sc.nodes.has(id));
    g.classList.toggle('has-human', person > 0);
    g.classList.toggle('mine', store.team !== 'all' && store.team === id);
    const sig = n.lastAction ? `${n.lastAction.ticketId}|${n.lastAction.outcome}` : '';
    if (seen.init && sig && seen.actions[id] !== sig) pulse(id);
    seen.actions[id] = sig;
  }
  for (const l of document.querySelectorAll('#c-graph .g-edge')) l.classList.toggle('dim', !sc.all && !(sc.nodes.has(l.dataset.a) && sc.nodes.has(l.dataset.b)));
  const handoffTickets = new Set(s.bus.map((b) => b.ticketId));
  if (seen.init) {
    const inScope = new Set(sc.tickets.map((t) => t.id));
    for (const b of s.bus.slice(seen.bus)) if (inScope.has(b.ticketId)) animateDot(b.from, b.to, b.byHuman ? 'human' : '');
    for (const t of s.tickets) if (!seen.tickets.has(t.id) && !handoffTickets.has(t.id) && inScope.has(t.id)) animateDot('engine', t.team, 'engine');
  }
  seen.bus = s.bus.length;
  for (const t of s.tickets) seen.tickets.add(t.id);
  seen.init = true;
}

const TICKET_RE = /^ticket_created \[(.+?)\] (.+) \((\w+), due (.+)\)$/;
function feedItem(h, s) {
  const t = h.ticketId ? s.tickets.find((x) => x.id === h.ticketId) : null;
  const inc = s.incidents.find((i) => i.id === h.incidentId);
  const c = h.change || '';
  let ic = 'ti-point', cls = '', main = esc(c), why = h.reason || '';
  const tt = t ? esc(t.title) : '';
  if (c.startsWith('incident_opened')) { ic = 'ti-circle-plus'; cls = 'case'; main = `New case · <b>${esc(inc?.label || '')}</b>${inc?.guests?.length ? ` <span class="muted">· ${esc(inc.guests.join(', '))}</span>` : ''}`; }
  else if (c === 'proactive') { ic = 'ti-eye'; cls = 'case'; main = 'Caught before the guest noticed'; }
  else if (TICKET_RE.test(c)) { const m = c.match(TICKET_RE); ic = 'ti-arrow-right'; main = `<b>${esc(m[1])}</b> · ${esc(m[2])}`; why = (h.reason || '').replace(/^R-[\w-]+: /, ''); }
  else if (/status: \w+ → done/.test(c) && /resolution: — → auto/.test(c)) { ic = 'ti-bolt'; cls = 'auto'; main = `Done automatically · ${tt}`; why = (h.reason || '').replace(/^[^:]+ node: /, ''); }
  else if (/→ needs_human/.test(c)) { ic = 'ti-user'; cls = 'human'; main = `Needs a person · ${tt}`; }
  else if (/→ waiting_external/.test(c)) { ic = 'ti-hourglass'; cls = 'wait'; main = `Waiting for ${esc(t?.waitingParty || 'partner')} · ${tt}`; why = (h.reason || '').replace(/^[^:]+ node: /, ''); }
  else if (/→ cancelled/.test(c)) { ic = 'ti-x'; main = `Cancelled · ${tt}`; }
  else if (/status: needs_human → done/.test(c)) { ic = 'ti-user-check'; cls = 'auto'; main = `Resolved by a person · ${tt}`; }
  else if (c.startsWith('scope_promoted')) { ic = 'ti-building'; cls = 'case'; main = 'Promoted to a building incident'; }
  else if (c.startsWith('priority')) { ic = 'ti-arrow-big-up-lines'; main = `Priority ${esc(c.replace('priority ', ''))}`; }
  else if (c.startsWith('learned')) { ic = 'ti-school'; cls = 'learn'; main = `Learned ${esc(c.replace('learned ', ''))}`; }
  else if (c.startsWith('guest_message')) { ic = 'ti-message'; main = c.includes('sent') ? 'Message sent to guest' : 'Message drafted'; }
  else if (c.startsWith('flag')) { ic = 'ti-flag'; main = `Flag · ${esc(c.replace(/^flag:? ?/, '').replace(/_/g, ' '))}`; }
  else if (c === 'incident_closed') { ic = 'ti-circle-check'; cls = 'auto'; main = `Case closed · ${esc(inc?.label || '')}`; }
  else if (c.startsWith('guest_added')) { ic = 'ti-user-plus'; cls = 'case'; main = 'Arriving guest added to building incident'; }
  else if (c.startsWith('merged')) { ic = 'ti-git-merge'; cls = 'case'; main = 'Cases merged'; }
  else if (/priority: \w+ → \w+/.test(c)) { ic = 'ti-arrow-big-up-lines'; main = `Raised · ${tt}`; }
  const key = `${h.at}|${h.change}|${h.ticketId || ''}`;
  const isNew = seen.feedInit && !seen.feed.has(key);
  seen.feed.add(key);
  return `<div class="feed-item${isNew ? ' new' : ''}" data-inc=""${esc(h.incidentId || '')}" style="cursor:${h.incidentId ? 'pointer' : 'default'}">
    <span class="t">${esc(h.local.slice(11))}</span><span class="ic ${cls}"><i class="ti ${ic}"></i></span>
    <div><div class="main">${main}</div>${why ? `<div class="why">${esc(why)}</div>` : ''}</div></div>`;
}

export function renderConsole(el) {
  const s = store.state;
  const sc = scoped(s);
  const m = sc.all ? s.metrics : teamMetrics(sc);
  const humanTotal = sc.tickets.filter((t) => t.status === 'needs_human').length;
  if (!$('#c-graph', el)) {
    seen.init = false; seen.tickets = new Set(); seen.bus = 0; seen.feed = new Set(); seen.feedInit = false;
    render(el, `
      <div id="c-banner"></div>
      <div class="metrics" id="c-metrics"></div>
      <div class="console-main${feedOpen ? ' feed-open' : ''}" id="c-main">
        <div class="card">
          <div class="card-h"><h2>Team network<span class="m-help page-help" tabindex="0" id="c-scope" data-tip="">?</span></h2>
            <button class="btn sm feed-btn${feedOpen ? ' on' : ''}" id="c-feed-btn" type="button"><span class="live-dot"></span>Live feed</button></div>
          <div class="graph-wrap" id="c-graph">${graphSvg(s.nodes)}</div>
          <div class="legend"><span><i class="dot" style="background:var(--text)"></i>new ticket from the rulebook</span><span><i class="dot" style="background:var(--accent)"></i>handoff between teams</span><span><i class="dot" style="background:#e0a100"></i>needs a person</span><span><i class="dot" style="background:var(--wait)"></i>waiting on a partner</span></div>
        </div>
        <aside class="card feed-panel" id="c-feed-panel">
          <div class="card-h"><h2><span class="live-dot"></span>Live feed</h2><span class="faint" style="font-size:12.5px">what happened and why</span>
            <button class="q-close" id="c-feed-close" type="button" aria-label="Close the live feed"><i class="ti ti-x"></i></button></div>
          <div class="feed" id="c-feed"></div>
        </aside>
      </div>`);
    $('#c-graph', el).onclick = (e) => { const g = e.target.closest('.g-node'); if (g && g.dataset.id !== 'engine') nav(`#/queue/${g.dataset.id}`); };
    const toggleFeed = (open) => { feedOpen = open; $('#c-main', el).classList.toggle('feed-open', open); $('#c-feed-btn', el).classList.toggle('on', open); };
    $('#c-feed-btn', el).onclick = () => toggleFeed(!feedOpen);
    $('#c-feed-close', el).onclick = () => toggleFeed(false);
    $('#c-feed', el).onclick = (e) => { const it = e.target.closest('.feed-item'); if (it?.dataset.inc) nav(`#/cases/${it.dataset.inc}`); };
  }
  $('#c-scope', el).dataset.tip = sc.all
    ? 'Each box is an Arbio team (a node). Dots show work moving live: black = a new task from the rulebook, blue = a handoff between teams. The grey column is people outside Arbio the network waits for. Click a team to see its tasks that need a person.'
    : `Showing only the flow of ${s.teams[store.team] || store.team}'s cases; other teams are faded. Pick All teams in the top bar to see everything.`;
  render($('#c-banner', el), s.status === 'booting' ? '<div class="banner"><span class="spin"></span>Starting…</div>' : s.bootError ? `<div class="banner">Started with a warning: ${esc(s.bootError)}</div>` : '');
  // Tiles are built once; live updates only change the numbers inside, so an open "?" explanation stays put.
  const metricsHtml = `
    <div class="metric m-auto"><div class="k"><i class="ti ti-bolt"></i>Solved automatically<span class="m-help" tabindex="0" data-tip="Share of team tasks the network finished on its own, without a person. Counted over tasks that are already done.">?</span></div><div class="v">${Math.round((m.autoRate || 0) * 100)}%</div><div class="s">${m.ticketsAuto || 0} of ${(m.ticketsAuto || 0) + (m.ticketsHuman || 0)} team tasks</div></div>
    <div class="metric m-time"><div class="k"><i class="ti ti-clock-check"></i>Team time saved<span class="m-help" tabindex="0" data-tip="Estimated team time saved: automatic tasks × the minutes a person would spend on each one (placeholder value, to confirm with Arbio).">?</span></div><div class="v">${duration((m.ticketsAuto || 0) * (s.timeSaved?.minutesPerAutoTask || 8))}</div><div class="s">≈ ${s.timeSaved?.minutesPerAutoTask || 8} min per automatic task</div></div>
    <div class="metric m-open"><div class="k"><i class="ti ti-stack-2"></i>Open cases<span class="m-help" tabindex="0" data-tip="Cases still being worked on. One case is one guest problem (or one building problem), possibly with tasks for several teams.">?</span></div><div class="v">${m.incidentsOpen || 0}</div><div class="s">${m.incidentsClosed || 0} closed</div></div>
    <div class="metric m-human"><div class="k"><i class="ti ti-user"></i>Needs a person<span class="m-help" tabindex="0" data-tip="Tasks waiting for a person right now — each has a stated reason (a visit, an owner decision, money above a limit, no answer in the data…).">?</span></div><div class="v">${humanTotal}</div><div class="s">each with a reason</div></div>
    <div class="metric m-wait"><div class="k"><i class="ti ti-hourglass"></i>Waiting on partners<span class="m-help" tabindex="0" data-tip="Tasks waiting for someone outside Arbio to answer: a technician, the building management or the owner.">?</span></div><div class="v">${m.ticketsWaitingExternal || 0}</div><div class="s">technician · owner · building</div></div>
    <div class="metric m-hand"><div class="k"><i class="ti ti-arrows-exchange"></i>Team handoffs<span class="m-help" tabindex="0" data-tip="How often one team handed work to another team along the network, without a person routing it.">?</span></div><div class="v">${m.handoffs || 0}</div><div class="s">along the network</div></div>`;
  const box = $('#c-metrics', el);
  if (!box.querySelector('.metric')) render(box, metricsHtml);
  else {
    const tmp = document.createElement('div');
    render(tmp, metricsHtml);
    const olds = box.querySelectorAll('.metric');
    tmp.querySelectorAll('.metric').forEach((n, k) => {
      for (const part of ['.v', '.s']) {
        const o = olds[k]?.querySelector(part), fresh = n.querySelector(part);
        if (o && fresh && o.textContent !== fresh.textContent) o.textContent = fresh.textContent;
      }
    });
  }
  updateGraph(s, sc);
  const feed = [...s.feed].reverse().filter((h) => !/^(cleaning_finished|recheck|guide_checked)$/.test(h.change) && (sc.all || ownEvent(h, s))).slice(0, 70);
  render($('#c-feed', el), feed.length ? feed.map((h) => feedItem(h, s)).join('') : `<div class="empty" style="padding:30px">${sc.all ? 'Waiting for guests. Sign in as a guest in another window and send a message.' : 'Nothing for this team yet.'}</div>`);
  seen.feedInit = true;
  setTimeout(() => document.querySelectorAll('.feed-item.new').forEach((x) => x.classList.remove('new')), 1600);
}

/** The same metrics as the network-wide ones, counted over one team's cases. */
function teamMetrics(sc) {
  const done = sc.tickets.filter((t) => t.resolution);
  const auto = done.filter((t) => t.resolution === 'auto').length;
  const human = done.filter((t) => t.resolution === 'human').length;
  return {
    autoRate: auto + human ? auto / (auto + human) : 0, ticketsAuto: auto, ticketsHuman: human,
    incidentsOpen: sc.incidents.filter((i) => i.status !== 'closed').length, incidentsClosed: sc.incidents.filter((i) => i.status === 'closed').length,
    ticketsWaitingExternal: sc.tickets.filter((t) => t.status === 'waiting_external').length, handoffs: sc.bus.length,
  };
}

/**
 * Live feed for one team: only that team's own work — its tickets (created, done, waiting, needs a person, handoffs to or
 * from it) and the open/close of cases it works on. Guest messages belong to Guest Communication. The supervisor sees all.
 */
function ownEvent(h, s) {
  const team = store.team;
  if (h.ticketId) {
    const t = s.tickets.find((x) => x.id === h.ticketId);
    if (t?.team === team) return true;
    // Another team's ticket: only the moment this team handed it over, not that team's own progress.
    return /^ticket_created/.test(h.change || '') && s.bus.some((b) => b.ticketId === h.ticketId && b.from === team);
  }
  if (/^guest_message/.test(h.change || '')) return team === 'guest_comm' && s.tickets.some((t) => t.incidentId === h.incidentId && t.team === team);
  return /^(incident_opened|incident_closed|proactive|scope_promoted)/.test(h.change || '') && s.tickets.some((t) => t.incidentId === h.incidentId && t.team === team);
}

/** 95 → "1 h 35 min", 40 → "40 min". */
function duration(min) {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
