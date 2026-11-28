// UI server: zero dependencies (node:http). One engine + network + learner in memory; the browser reads the shared
// state through JSON endpoints and gets "update" pushes over SSE whenever the store changes.
// Usage: node server.mjs [--offline] [--port=3000]
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
if (args.includes('--offline')) process.env.LLM_OFF = '1';
const PORT = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1] || process.env.PORT || 3000);

const { loadWorld, senderKind } = await import('./core/world.mjs');
const { Engine, local } = await import('./core/engine.mjs');
const { Network, loadNetworkConfig } = await import('./core/network.mjs');
const { timeline } = await import('./core/replay.mjs');
const { ingestSmart } = await import('./core/understand.mjs');
const { buildFacts } = await import('./core/facts.mjs');
const { llmAvailable, llmConfig } = await import('./core/llm.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(here, 'ui');
const world = loadWorld();
const cfg = loadNetworkConfig();
const live = llmAvailable();

// ---------------------------------------------------------------- app state
const app = { engine: null, network: null, events: [], index: 0, playing: false, speed: 1, status: 'booting', bootError: null, lastHour: null, unsubscribe: null };
const sseClients = new Set();
let chain = Promise.resolve();
const run = (fn) => (chain = chain.then(fn).catch((e) => console.error('[run]', e)));

async function boot() {
  app.status = 'booting';
  app.playing = false;
  app.unsubscribe?.();
  const engine = new Engine(world, { facts: buildFacts(world) });
  const network = new Network(engine, cfg, { useLlm: live });
  app.engine = engine;
  app.network = network;
  app.events = timeline(world);
  app.index = 0;
  app.lastHour = null;
  app.unsubscribe = engine.store.subscribe('', scheduleBroadcast);
  broadcast();
  const smart = (sig, opts) => ingestSmart(engine, sig, opts);
  try {
    if (live) await engine.bootstrapWith(smart);
    else engine.bootstrap();
    await network.process();
    app.status = 'ready';
  } catch (e) {
    app.bootError = e.message;
    app.status = 'ready';
  }
  broadcast();
}

async function stepOnce() {
  const ev = app.events[app.index];
  if (!ev) { app.playing = false; return false; }
  const { engine, network } = app;
  const hour = ev.signal.at.slice(0, 13);
  if (hour !== app.lastHour) { engine.scan(ev.signal.at); app.lastHour = hour; }
  if (live) await ingestSmart(engine, ev.signal, { situationId: ev.situationId, fallback: ev.fallback });
  else engine.ingest(ev.signal, { situationId: ev.situationId, fallback: ev.fallback });
  await network.process();
  app.index++;
  broadcast();
  return true;
}

async function playLoop() {
  while (app.playing) {
    const ok = await run(stepOnce);
    if (ok === false || !app.playing) break;
    await new Promise((r) => setTimeout(r, Math.max(250, 2600 / app.speed)));
  }
  broadcast();
}

// ---------------------------------------------------------------- broadcasting
let pending = null;
function scheduleBroadcast() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; broadcast(); }, 180);
}
function broadcast() {
  const payload = `event: update\ndata: ${JSON.stringify({ at: app.engine?.now, index: app.index, status: app.status })}\n\n`;
  for (const res of sseClients) res.write(payload);
}

// ---------------------------------------------------------------- views
const teamName = (id) => cfg.nodes[id]?.name || id;
const CASE_LABEL = (c) => c.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());

function guestOf(rid) {
  const r = world.reservationById.get(rid);
  if (!r) return null;
  return { reservationId: rid, name: r.guest.fullName, firstName: r.guest.firstName, unit: world.resolveUnit(r.unitResourceId)?.name, arrival: r.arrivalDate, departure: r.departureDate, language: r.guest.preferredLanguage, booking: r.channelReservationId || r.externalId, channel: r.channelName };
}

function incidentSummary(i) {
  const tickets = app.engine.ticketsOf(i);
  return {
    id: i.id, caseType: i.caseType, label: CASE_LABEL(i.caseType), scope: i.scope, priority: i.priority, status: i.status,
    proactive: !!i.proactive, flags: i.flags, situationIds: i.situationIds, openedAt: i.openedAt, closedAt: i.closedAt || null,
    guests: i.reservationIds.map((r) => world.reservationById.get(r)?.guest.fullName).filter(Boolean),
    units: i.unitIds.map((u) => world.resolveUnit(u)?.name).filter(Boolean),
    tickets: { total: tickets.length, auto: tickets.filter((t) => t.resolution === 'auto').length, human: tickets.filter((t) => t.status === 'needs_human').length, open: tickets.filter((t) => ['open', 'waiting_external', 'blocked'].includes(t.status)).length },
    mergedInto: i.mergedInto || null,
  };
}

function ticketView(t) {
  return { id: t.id, incidentId: t.incidentId, key: t.key, team: t.team, teamName: t.teamName || teamName(t.team), title: t.title, priority: t.priority, status: t.status, resolution: t.resolution || null, dueAt: t.dueAt, dueLocal: t.dueAt ? local(t.dueAt) : null, createdAt: t.createdAt, updatedAt: t.updatedAt, actions: t.actions || [], humanReason: t.humanReason || null, humanReasonText: t.humanReason ? cfg.humanRequired[t.humanReason] : null, brief: t.brief || null, waitingParty: t.waitingParty || null, ruleId: t.ruleId || null };
}

function agentState() {
  const s = app.engine.store.state;
  app.engine.store.refreshViews();
  const nodes = Object.fromEntries(Object.entries(s.nodes).map(([k, n]) => [k, { id: k, name: n.name, role: n.role, edges: n.edges, external: !!n.external, inbox: n.inbox.length, waiting: n.waiting.length, humanQueue: n.humanQueue.length, counters: n.counters, lastAction: n.lastAction, skills: n.skills.length, skillList: n.skills }]));
  const ev = app.events[app.index];
  return {
    status: app.status, bootError: app.bootError,
    mode: live ? `Live · ${llmConfig().modelId.split(':')[0]}` : 'Offline fallback',
    clock: { now: s.clock.now, local: local(s.clock.now), snapshotAt: s.clock.snapshotAt },
    replay: { playing: app.playing, speed: app.speed, index: app.index, total: app.events.length, next: ev ? { at: local(ev.signal.at), situationId: ev.situationId, kind: ev.signal.kind, text: ev.signal.text.slice(0, 140) } : null, situations: world.raw.situations.map((x) => ({ id: x.id, title: x.title })) },
    metrics: s.metrics,
    nodes,
    incidents: s.incidents.filter((i) => !i.mergedInto).map(incidentSummary),
    tickets: s.tickets.map(ticketView),
    bus: s.bus.slice(-60),
    feed: s.history.slice(-120).map((h) => ({ ...h, local: local(h.at) })),
    alerts: s.alerts,
    learning: { answers: s.learning?.answers || [], skills: s.learning?.skills || [], rules: s.learning?.rules || [], resolutions: (s.learning?.resolutions || []).length },
    humanReasons: cfg.humanRequired,
    teams: Object.fromEntries(Object.entries(cfg.nodes).map(([k, n]) => [k, n.name])),
  };
}

function caseDetail(id) {
  const e = app.engine;
  const inc = e.incidents.find((i) => i.id === id);
  if (!inc) return null;
  const signals = inc.signalIds.map((sid) => e.signals.find((s) => s.id === sid)).filter(Boolean).map((s) => ({ id: s.id, at: s.at, local: local(s.at), kind: s.kind, by: s.by, text: s.text, classified: s.classified ? { caseType: s.classified.caseType, by: s.classified.by, cues: Object.keys(s.classified.cues || {}).filter((k) => s.classified.cues[k] === true) } : null }));
  return {
    ...incidentSummary(inc),
    cues: Object.keys(inc.cues).filter((k) => inc.cues[k] === true),
    offers: inc.offers,
    fixConfirmed: inc.fixConfirmed, guestInformed: inc.guestInformed,
    decision: inc.decision ? { because: inc.decision.because, firedRules: inc.decision.firedRules, facts: inc.decision.facts } : null,
    signals,
    tickets: e.ticketsOf(inc).map(ticketView),
    messages: inc.guestMessages.map((m) => ({ ...m, local: local(m.at), to: guestOf(m.reservationId)?.name })),
    history: e.history.filter((h) => h.incidentId === id).map((h) => ({ ...h, local: local(h.at) })),
    guestsDetail: inc.reservationIds.map(guestOf).filter(Boolean),
  };
}

/** What a guest may see: their own conversation and plain-language status. Never team names or internal notes. */
function guestState(rid) {
  const e = app.engine;
  const g = guestOf(rid);
  const conv = world.conversationByRsv.get(rid);
  const msgs = [];
  const nowTs = new Date(e.now).getTime();
  for (const m of conv?.messages || []) if (new Date(m.date).getTime() <= nowTs) msgs.push({ at: m.date, local: local(m.date), from: senderKind(m) === 'guest' ? 'guest' : 'arbio', text: m.body, via: senderKind(m) });
  for (const s of e.signals.filter((s) => s.kind === 'guest_message' && s.reservationId === rid && s.fromApp)) msgs.push({ at: s.at, local: local(s.at), from: 'guest', text: s.text });
  for (const s of e.signals.filter((s) => s.kind === 'guest_message' && s.reservationId === rid && !s.fromApp && !(conv?.messages || []).some((m) => m.body === s.text))) msgs.push({ at: s.at, local: local(s.at), from: 'guest', text: s.text });
  for (const inc of e.incidents) for (const m of inc.guestMessages) if (m.reservationId === rid && m.status === 'sent_auto') msgs.push({ at: m.sentAt || m.at, local: local(m.sentAt || m.at), from: 'arbio', text: m.text, via: m.via || 'arbio' });
  for (const m of msgs) m.ts = new Date(m.at).getTime();
  msgs.sort((a, b) => a.ts - b.ts || (a.from === 'guest' ? -1 : 1));
  const seen = new Set();
  const conversation = msgs.filter((m) => { const k = `${m.from}|${m.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const requests = e.incidents.filter((i) => !i.mergedInto && i.reservationIds.includes(rid) && !i.proactive).map((i) => {
    const open = e.ticketsOf(i).filter((t) => ['open', 'waiting_external', 'needs_human', 'blocked'].includes(t.status)).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
    const upcoming = open.find((t) => t.dueAt > e.now);
    const stage = i.status === 'closed' ? 'Resolved' : i.fixConfirmed ? 'Fixed — confirming with you' : open.some((t) => t.status === 'waiting_external') ? 'Waiting for a partner' : open.length ? 'In progress' : 'Handled';
    return { id: i.id, label: CASE_LABEL(i.caseType), stage, nextUpdate: upcoming ? local(upcoming.dueAt).slice(11) : null, done: i.status === 'closed' };
  });
  return { guest: g, now: local(e.now), conversation, requests, mode: live ? 'live' : 'offline' };
}

function demoGuests() {
  const ids = [...new Set(world.raw.situations.flatMap((s) => s.refs.reservationResourceIds))];
  return ids.map((rid) => { const g = guestOf(rid); const s = world.raw.situations.find((x) => x.refs.reservationResourceIds.includes(rid)); return { ...g, lastName: world.reservationById.get(rid).guest.lastName, situation: s?.id, situationTitle: s?.title }; });
}

// ---------------------------------------------------------------- sessions (demo only, no security)
const sessions = new Map();
const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]));
const sessionOf = (req) => sessions.get(cookieOf(req).sid) || null;

// ---------------------------------------------------------------- http
const send = (res, code, body, headers = {}) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } }); });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (!p.startsWith('/api/')) {
      const file = join(UI, p === '/' ? 'index.html' : p.replace(/\.\.+/g, ''));
      if (existsSync(file) && !file.endsWith('/')) { res.writeHead(200, { 'content-type': MIME[extname(file)] || 'text/plain', 'cache-control': 'no-store' }); return res.end(readFileSync(file)); }
      res.writeHead(200, { 'content-type': MIME['.html'] });
      return res.end(readFileSync(join(UI, 'index.html')));
    }
    const sess = sessionOf(req);
    const body = req.method === 'POST' ? await readBody(req) : {};

    // ---- auth
    if (p === '/api/demo-guests') return send(res, 200, demoGuests());
    if (p === '/api/login' && req.method === 'POST') {
      let user;
      if (body.role === 'agent') user = { role: 'agent', name: body.name || 'Arbio supervisor', email: body.email || 'supervisor@arbio.demo', team: body.team || 'all' };
      else {
        const booking = String(body.booking || '').trim();
        const last = String(body.lastName || '').trim().toLowerCase();
        const r = world.raw.reservations.find((x) => (String(x.channelReservationId) === booking || String(x.externalId) === booking) && x.guest.lastName.toLowerCase() === last);
        if (!r) return send(res, 401, { error: "We couldn't find that booking. Check the booking number and last name." });
        user = { role: 'guest', reservationId: r.resourceId, name: r.guest.fullName };
      }
      const sid = randomUUID();
      sessions.set(sid, user);
      return send(res, 200, user, { 'set-cookie': `sid=${sid}; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (p === '/api/logout') { sessions.delete(cookieOf(req).sid); return send(res, 200, { ok: true }, { 'set-cookie': 'sid=; Path=/; Max-Age=0' }); }
    if (p === '/api/me') return send(res, 200, sess || { role: null });
    if (p === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(`event: update\ndata: ${JSON.stringify({ status: app.status })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (!sess) return send(res, 401, { error: 'Not signed in' });

    // ---- guest
    if (sess.role === 'guest') {
      if (p === '/api/guest') return send(res, 200, guestState(sess.reservationId));
      if (p === '/api/chat' && req.method === 'POST') return send(res, 200, await chat(sess.reservationId, body.text));
      return send(res, 403, { error: 'Not available for guests' });
    }

    // ---- agent
    if (p === '/api/team' && req.method === 'POST') { sess.team = body.team || 'all'; return send(res, 200, sess); }
    if (p === '/api/state') return send(res, 200, agentState());
    if (p.startsWith('/api/case/')) { const d = caseDetail(p.split('/').pop()); return d ? send(res, 200, d) : send(res, 404, { error: 'Unknown case' }); }
    if (p === '/api/bookings') return send(res, 200, demoGuests());
    if (p.startsWith('/api/guest/')) return send(res, 200, guestState(p.split('/').pop()));
    if (p === '/api/chat' && req.method === 'POST') return send(res, 200, await chat(body.reservationId, body.text));
    if (p.startsWith('/api/replay/') && req.method === 'POST') {
      const action = p.split('/').pop();
      if (action === 'play') { if (!app.playing && app.status === 'ready') { app.playing = true; playLoop(); } }
      else if (action === 'pause') app.playing = false;
      else if (action === 'step') { app.playing = false; await run(stepOnce); }
      else if (action === 'speed') app.speed = Math.min(8, Math.max(0.5, Number(body.speed) || 1));
      else if (action === 'reset') { app.playing = false; await run(boot); }
      else if (action === 'jump') {
        app.playing = false;
        const target = app.events.findIndex((e, i) => i >= app.index && e.situationId === body.situationId);
        if (target >= 0) await run(async () => { while (app.index < target) await stepOnce(); await stepOnce(); });
      }
      broadcast();
      return send(res, 200, { ok: true, replay: agentState().replay });
    }
    if (p.match(/^\/api\/tickets\/[^/]+\/resolve$/) && req.method === 'POST') {
      const id = p.split('/')[3];
      const out = await run(() => app.network.completeByHuman(id, body));
      broadcast();
      return send(res, 200, { ok: true, learned: out?.learning?.learned?.map((l) => ({ kind: l.kind, id: l.item?.id, status: l.item?.status, note: l.note })) || [] });
    }
    if (p.match(/^\/api\/learning\/[^/]+\/(approve|reject)$/) && req.method === 'POST') {
      const [, , , id, action] = p.split('/');
      const L = app.network.learner;
      if (action === 'approve') L.approve(id);
      else for (const k of ['answers', 'skills', 'rules']) { const it = L.state[k].find((x) => x.id === id); if (it) { it.status = 'rejected'; L.save(); } }
      app.network.syncLearnedRules();
      broadcast();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: e.message });
  }
});

/** A guest message from the app (guest login or agent "chat as guest"). Runs through the same pipeline. */
async function chat(reservationId, text) {
  if (!text?.trim()) return { error: 'Write a message first' };
  if (!world.reservationById.get(reservationId)) return { error: 'Unknown booking' };
  const before = guestState(reservationId).conversation.length;
  await run(async () => {
    const e = app.engine;
    const at = new Date(new Date(e.now).getTime() + 60000).toISOString();
    const r = await ingestSmart(e, { at, kind: 'guest_message', by: 'guest', text: text.trim(), refs: { reservationResourceId: reservationId } });
    r.main.signal.fromApp = true;
    await app.network.process();
  });
  broadcast();
  const st = guestState(reservationId);
  return { ...st, newMessages: st.conversation.slice(before) };
}

server.listen(PORT, () => {
  console.log(`arbio router UI → http://localhost:${PORT}  (${live ? `live LLM: ${llmConfig().modelId}` : 'offline fallback'})`);
  run(boot).then(() => console.log(`ready: ${app.engine.incidents.length} cases after the 10:00 snapshot, ${app.events.length} timed events to replay`));
});
