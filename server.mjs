// UI server: zero dependencies (node:http). One engine + network + learner in memory; the browser reads the shared
// state through JSON endpoints and gets "update" pushes over SSE whenever the store changes.
// Usage: node server.mjs [--offline] [--port=3000]
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
if (args.includes('--offline')) process.env.LLM_OFF = '1';
const PORT = Number(args.find((a) => a.startsWith('--port='))?.split('=')[1] || process.env.PORT || 3000);

const { loadWorld, senderKind } = await import('./core/world.mjs');
const { Engine, local } = await import('./core/engine.mjs');
const { Network, loadNetworkConfig } = await import('./core/network.mjs');
const { ingestSmart } = await import('./core/understand.mjs');
const { buildFacts } = await import('./core/facts.mjs');
const { llmAvailable, llmConfig } = await import('./core/llm.mjs');
const { readPhoto, withPhoto } = await import('./core/photos.mjs');
const { structured } = await import('./core/llm.mjs');
const { PARTNER_UPDATE } = await import('./core/prompts.mjs');
const { messageLanguage } = await import('./core/roles/common.mjs');
const PARTY_NAME = { technician: 'technician', building_mgmt: 'building management', owner: 'owner', cleaning: 'cleaning partner' };
const { partners, speak, transcribe, guessLanguage } = await import('./core/partners.mjs');

const here = dirname(fileURLToPath(import.meta.url));
const UI = join(here, 'ui');
const world = loadWorld();
const cfg = loadNetworkConfig();
const live = llmAvailable();

// ---------------------------------------------------------------- app state
const app = { engine: null, network: null, status: 'booting', bootError: null, unsubscribe: null, startedAt: Date.now() };
const sseClients = new Set();
let chain = Promise.resolve();
const run = (fn) => (chain = chain.then(fn).catch((e) => console.error('[run]', e)));

/**
 * Start empty: no replay, no pre-processed cases. The team console only shows what guests actually send.
 * The clock starts at the data snapshot (Sat 28 Nov 10:00) and runs in real time, so due times stay meaningful.
 */
async function boot() {
  app.status = 'booting';
  app.unsubscribe?.();
  app.startedAt = Date.now();
  app.proactiveScheduled = false;
  const engine = new Engine(world, { facts: buildFacts(world), now: world.snapshotAt });
  const network = new Network(engine, cfg, { useLlm: live });
  app.engine = engine;
  app.network = network;
  app.unsubscribe = engine.store.subscribe('', scheduleBroadcast);
  app.status = 'ready';
  broadcast();
}

/** Snapshot time + real time elapsed since the server started. */
function clockNow() {
  return new Date(new Date(world.snapshotAt).getTime() + (Date.now() - app.startedAt)).toISOString();
}

// ---------------------------------------------------------------- broadcasting
let pending = null;
function scheduleBroadcast() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; broadcast(); }, 180);
}
function broadcast() {
  const payload = `event: update\ndata: ${JSON.stringify({ at: app.engine?.now, status: app.status })}\n\n`;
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
    // What the person resolving it needs first: the guest's latest words (and what Gemini saw), or what was spotted in the data.
    guestSaid: guestSaid(i),
    spotted: i.proactive ? (app.engine.history.find((h) => h.incidentId === i.id && h.change === 'proactive')?.reason || null) : null,
  };
}

function guestSaid(i) {
  const sig = [...i.signalIds].reverse().map((id) => app.engine.signals.find((x) => x.id === id)).find((x) => x?.kind === 'guest_message');
  if (!sig) return null;
  return { who: guestOf(sig.reservationId)?.name || 'Guest', text: sig.shownText ?? sig.text, local: local(sig.at), photo: sig.photo?.reading ? { description: sig.photo.reading.description, severity: sig.photo.reading.severity, healthOrSafety: sig.photo.reading.healthOrSafety } : null };
}

function ticketView(t) {
  return { id: t.id, incidentId: t.incidentId, key: t.key, team: t.team, teamName: t.teamName || teamName(t.team), title: t.title, priority: t.priority, status: t.status, resolution: t.resolution || null, dueAt: t.dueAt, dueLocal: t.dueAt ? local(t.dueAt) : null, createdAt: t.createdAt, updatedAt: t.updatedAt, actions: t.actions || [], humanReason: t.humanReason || null, humanReasonText: t.humanReason ? cfg.humanRequired[t.humanReason] : null, brief: t.brief || null, waitingParty: t.waitingParty || null, ruleId: t.ruleId || null };
}

function agentState() {
  const s = app.engine.store.state;
  app.engine.store.refreshViews();
  const nodes = Object.fromEntries(Object.entries(s.nodes).map(([k, n]) => [k, { id: k, name: n.name, role: n.role, edges: n.edges, external: !!n.external, inbox: n.inbox.length, waiting: n.waiting.length, humanQueue: n.humanQueue.length, counters: n.counters, lastAction: n.lastAction, skills: n.skills.length, skillList: n.skills }]));
  return {
    status: app.status, bootError: app.bootError,
    mode: live ? `Live · ${llmConfig().modelId.split(':')[0]}` : 'Offline fallback',
    clock: { now: s.clock.now, local: local(s.clock.now), snapshotAt: s.clock.snapshotAt },
    metrics: s.metrics,
    nodes,
    incidents: s.incidents.filter((i) => !i.mergedInto).map(incidentSummary),
    tickets: s.tickets.map(ticketView),
    bus: s.bus.slice(-60),
    feed: s.history.slice(-120).map((h) => ({ ...h, local: local(h.at) })),
    alerts: s.alerts,
    learning: { answers: s.learning?.answers || [], skills: s.learning?.skills || [], rules: s.learning?.rules || [], resolutions: (s.learning?.resolutions || []).length },
    humanReasons: cfg.humanRequired,
    timeSaved: cfg.timeSaved || { minutesPerAutoTask: 8 },
    teams: Object.fromEntries(Object.entries(cfg.nodes).map(([k, n]) => [k, n.name])),
  };
}

function caseDetail(id) {
  const e = app.engine;
  const inc = e.incidents.find((i) => i.id === id);
  if (!inc) return null;
  const signals = inc.signalIds.map((sid) => e.signals.find((s) => s.id === sid)).filter(Boolean).map((s) => ({ id: s.id, at: s.at, local: local(s.at), kind: s.kind, by: s.by, text: s.shownText ?? s.text, from: s.kind === 'guest_message' ? guestOf(s.reservationId)?.name || null : null, photo: s.photo ? { dataUrl: s.photo.dataUrl, reading: s.photo.reading, note: s.photo.note } : null, classified: s.classified ? { caseType: s.classified.caseType, by: s.classified.by, cues: Object.keys(s.classified.cues || {}).filter((k) => s.classified.cues[k] === true) } : null }));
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
  // Only messages sent in this app — the dataset's historical conversations are not shown.
  for (const s of e.signals.filter((s) => s.kind === 'guest_message' && s.reservationId === rid && s.fromApp)) msgs.push({ at: s.at, local: local(s.at), from: 'guest', text: s.shownText ?? s.text, photo: s.photo?.dataUrl || null });
  for (const s of e.signals.filter((s) => s.kind === 'guest_message' && s.reservationId === rid && !s.fromApp && !(conv?.messages || []).some((m) => m.body === s.text))) msgs.push({ at: s.at, local: local(s.at), from: 'guest', text: s.text });
  for (const inc of e.incidents) for (const m of inc.guestMessages) if (m.reservationId === rid && m.status === 'sent_auto') msgs.push({ at: m.sentAt || m.at, local: local(m.sentAt || m.at), from: 'arbio', text: m.text, via: m.key === 'human_reply' ? 'person' : m.via || 'arbio' });
  for (const m of msgs) m.ts = new Date(m.at).getTime();
  const startTs = e.chatStart?.[rid] ? new Date(e.chatStart[rid]).getTime() : 0;
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].ts < startTs) msgs.splice(i, 1);
  msgs.sort((a, b) => a.ts - b.ts || (a.from === 'guest' ? -1 : 1));
  const seen = new Set();
  const conversation = msgs.filter((m) => { const k = `${m.from}|${m.text}|${m.photo ? m.at : ""}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const requests = e.incidents.filter((i) => !i.mergedInto && i.reservationIds.includes(rid) && !i.proactive).map((i) => {
    const open = e.ticketsOf(i).filter((t) => ['open', 'waiting_external', 'needs_human', 'blocked'].includes(t.status)).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
    const upcoming = open.find((t) => t.dueAt > e.now);
    const stage = i.status === 'closed' ? 'Resolved' : i.fixConfirmed ? 'Fixed — confirming with you' : open.some((t) => t.status === 'waiting_external') ? 'Waiting for a partner' : open.length ? 'In progress' : 'Handled';
    // When this guest last wrote about it — the guest app shows only the request their latest message is about.
    const lastAt = i.signalIds.map((id) => e.signals.find((x) => x.id === id)).filter((x) => x?.kind === 'guest_message' && x.reservationId === rid).map((x) => x.at).sort().pop() || i.openedAt;
    return { id: i.id, label: CASE_LABEL(i.caseType), stage, nextUpdate: upcoming ? local(upcoming.dueAt).slice(11) : null, done: i.status === 'closed', lastAt };
  });
  return { guest: g, now: local(e.now), conversation, requests, mode: live ? 'live' : 'offline' };
}

function demoGuests() {
  const ids = [...new Set(world.raw.situations.flatMap((s) => s.refs.reservationResourceIds))];
  return ids.map((rid) => { const g = guestOf(rid); const s = world.raw.situations.find((x) => x.refs.reservationResourceIds.includes(rid)); // The guest's first real message in the data becomes the demo question for their chip.
    // Prefer a message that asks or reports something (a question, or the longest one), not a plain "thanks".
    const mine = (world.conversationByRsv.get(rid)?.messages || []).filter((m) => senderKind(m) === 'guest' && m.body?.trim());
    const first = mine.find((m) => m.body.includes('?') && m.body.length > 25) || [...mine].sort((a, b) => b.body.length - a.body.length)[0];
    return { ...g, lastName: world.reservationById.get(rid).guest.lastName, situation: s?.id, situationTitle: s?.title, question: first?.body.trim().slice(0, 400) || null }; });
}

// ---------------------------------------------------------------- sessions (demo only, no security)
const sessions = new Map();
const cookieOf = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]));
// Guest and team each have their own cookie, so /guest and /team can be open side by side in one browser.
const sideOf = (req, url) => ((req.headers['x-as'] || url.searchParams.get('as')) === 'guest' ? 'guest' : 'agent');
const sessionOf = (req, url) => sessions.get(cookieOf(req)[`sid_${sideOf(req, url)}`]) || null;

// ---------------------------------------------------------------- http
// Security headers on every response. The CSP only allows our own scripts (no inline scripts), the font and icon CDNs,
// and data:/blob: for guest photos and voice playback.
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net",
    "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net", "img-src 'self' data: blob:", "media-src 'self' blob:",
    "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
};
const send = (res, code, body, headers = {}) => { res.writeHead(code, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(body)); };
const MAX_BODY = 12 * 1024 * 1024; // photos and voice notes; anything bigger is refused
const readRaw = (req) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(Object.assign(new Error('Upload too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const readBody = async (req) => { const b = await readRaw(req); try { return b.length ? JSON.parse(b.toString('utf8')) : {}; } catch { return {}; } };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (!p.startsWith('/api/')) {
      // Static files: the resolved path must stay inside ui/ (no ../ tricks); anything else gets the app shell.
      const file = resolve(UI, '.' + decodeURIComponent(p === '/' ? '/index.html' : p));
      const inside = file.startsWith(resolve(UI) + sep);
      if (inside && MIME[extname(file)] && existsSync(file)) { res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': MIME[extname(file)], 'cache-control': 'no-store' }); return res.end(readFileSync(file)); }
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': MIME['.html'] });
      return res.end(readFileSync(join(UI, 'index.html')));
    }
    const sess = sessionOf(req, url);
    // ---- voice (Gradium): a recorded voice note (WAV) → text. Raw audio body, so it is read before the JSON body.
    if (p === '/api/voice/stt' && req.method === 'POST') {
      if (!sess) return send(res, 401, { error: 'Not signed in' });
      if (!partners.gradium()) return send(res, 503, { error: 'Voice is not configured' });
      const wav = await readRaw(req);
      const text = await transcribe(wav, url.searchParams.get('lang') || 'any');
      return send(res, 200, { text });
    }
    const body = req.method === 'POST' ? await readBody(req) : {};
    // ---- voice (Gradium): text → speech, in the language the text is written in.
    if (p === '/api/voice/tts' && req.method === 'POST') {
      if (!sess) return send(res, 401, { error: 'Not signed in' });
      if (!partners.gradium()) return send(res, 503, { error: 'Voice is not configured' });
      if (!String(body.text || '').trim()) return send(res, 400, { error: 'No text' });
      const wav = await speak(String(body.text), guessLanguage(body.text));
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'audio/wav', 'cache-control': 'no-store' });
      return res.end(wav);
    }
    if (p === '/api/features') return send(res, 200, { photos: partners.gemini(), voice: partners.gradium(), webSearch: partners.tavily() });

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
        // A demo chip starts a fresh chat: earlier app messages for this booking are hidden from the chat and from its context.
        if (body.fresh) { app.engine.chatStart ||= {}; app.engine.chatStart[r.resourceId] = new Date(Math.max(clockNow() > app.engine.now ? new Date(clockNow()).getTime() : new Date(app.engine.now).getTime() + 1)).toISOString(); }
      }
      const sid = randomUUID();
      sessions.set(sid, user);
      return send(res, 200, user, { 'set-cookie': `sid_${user.role}=${sid}; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (p === '/api/logout') { const k = `sid_${sideOf(req, url)}`; sessions.delete(cookieOf(req)[k]); return send(res, 200, { ok: true }, { 'set-cookie': `${k}=; Path=/; Max-Age=0` }); }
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
      if (p === '/api/chat' && req.method === 'POST') return send(res, 200, await chat(sess.reservationId, body.text, body.image));
      return send(res, 403, { error: 'Not available for guests' });
    }

    // ---- agent
    if (p === '/api/team' && req.method === 'POST') { sess.team = body.team || 'all'; return send(res, 200, sess); }
    if (p === '/api/state') { scheduleProactiveCheck(); return send(res, 200, agentState()); }
    if (p.startsWith('/api/case/')) { const d = caseDetail(p.split('/').pop()); return d ? send(res, 200, d) : send(res, 404, { error: 'Unknown case' }); }
    // Guest chat (team): only guests who have actually written in the app since the server started, most recent first.
    if (p === '/api/bookings') {
      const seen = new Map();
      for (const sg of app.engine.signals) if (sg.kind === 'guest_message' && sg.fromApp && sg.reservationId) seen.set(sg.reservationId, sg.at);
      return send(res, 200, [...seen.entries()].sort((a, b) => (a[1] < b[1] ? 1 : -1)).map(([rid]) => guestOf(rid)).filter(Boolean));
    }
    if (p.startsWith('/api/guest/')) return send(res, 200, guestState(p.split('/').pop()));
    if (p === '/api/chat' && req.method === 'POST') return send(res, 200, await chat(body.reservationId, body.text, body.image));
    if (p === '/api/reset' && req.method === 'POST') { await run(boot); return send(res, 200, { ok: true }); }
    // Demo only: the team types what an outside partner (technician, owner, building management) answered.
    // It enters as a normal signal from that party, so the network handles it exactly like a real reply.
    if (p.match(/^\/api\/tickets\/[^/]+\/partner-reply$/) && req.method === 'POST') {
      const id = p.split('/')[3];
      const text = String(body.text || '').trim();
      if (!text) return send(res, 400, { error: 'Write what the partner said' });
      const out = await run(async () => {
        const e = app.engine;
        const t = e.tickets.find((x) => x.id === id);
        if (!t || t.status !== 'waiting_external') return { error: 'This task is not waiting for a partner' };
        const inc = e.incidents.find((i) => i.id === t.incidentId);
        const owner = world.raw.people.find((x) => x.type === 'Owner');
        const as = { technician: { kind: 'technician_note', by: 'Technician' }, building_mgmt: { kind: 'email', by: 'Building management' }, owner: { kind: 'email', by: owner?.name || 'Owner' }, cleaning: { kind: 'partner_note', by: 'Cleaning partner' } }[t.waitingParty] || { kind: 'email', by: t.waitingParty };
        const at = clockNow() > e.now ? clockNow() : new Date(new Date(e.now).getTime() + 1000).toISOString();
        e.now = at;
        // Recorded as that partner's message on this case; it completes the waiting task and does not open a new case.
        e.signals.push({ id: e.id('SIG'), at, kind: as.kind, by: as.by, text, refs: {}, reservationId: inc?.reservationIds?.[0], unitId: inc?.unitIds?.[0], partnerReply: true });
        inc?.signalIds.push(e.signals[e.signals.length - 1].id);
        await app.network.process();
        // Guest Communication tells every guest of this case what the partner's answer means for them.
        // (Internal partners like the cleaning partner report to the team only; the guest is not messaged about it.)
        if (live && inc && t.waitingParty !== 'cleaning') for (const rid of inc.reservationIds) {
          const r = world.reservationById.get(rid);
          const first = inc.signalIds.map((sid) => e.signals.find((x) => x.id === sid)).find((x) => x?.kind === 'guest_message');
          if (!r) continue;
          try {
            const u = await structured({ system: PARTNER_UPDATE.system, schema: PARTNER_UPDATE.schema, user: PARTNER_UPDATE.user({ guest: { firstName: r.guest.firstName, language: messageLanguage(first, r) }, problem: first?.shownText || first?.text || inc.caseType, party: PARTY_NAME[t.waitingParty] || 'partner', reply: text }) });
            if (u.data.send && u.data.message.trim()) {
              inc.guestMessages.push({ key: 'partner_update', text: u.data.message.trim(), at: e.now, status: 'sent_auto', reservationId: rid, via: 'partner_update' });
              e.log({ incidentId: inc.id, change: 'guest_message_sent_auto', reason: `Update after the ${PARTY_NAME[t.waitingParty] || 'partner'} answered` });
            }
          } catch (x) { console.error('partner update:', x.message); }
        }
        return { ok: true, party: t.waitingParty, status: e.tickets.find((x) => x.id === id)?.status };

      });
      broadcast();
      return send(res, out.error ? 400 : 200, out);
    }
    // A person moves a task to another priority column in the human queue.
    if (p.match(/^\/api\/tickets\/[^/]+\/priority$/) && req.method === 'POST') {
      const id = p.split('/')[3];
      if (!['urgent', 'high', 'medium', 'low'].includes(body.priority)) return send(res, 400, { error: 'Unknown priority' });
      const out = await run(() => {
        const t = app.engine.tickets.find((x) => x.id === id);
        if (!t) return { error: 'Unknown task' };
        if (t.priority !== body.priority) app.engine.setTicket(t, { priority: body.priority }, `Priority set to ${body.priority} by a person in the human queue`);
        return { ok: true, priority: t.priority };
      });
      broadcast();
      return send(res, out.error ? 400 : 200, out);
    }
    if (p.match(/^\/api\/tickets\/[^/]+\/resolve$/) && req.method === 'POST') {
      const id = p.split('/')[3];
      const out = await run(() => { if (clockNow() > app.engine.now) app.engine.now = clockNow(); return app.network.completeByHuman(id, body); });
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
    if (!e.status) console.error(e);
    return send(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server' });
  }
});

/**
 * Proactive check: a few seconds after the team console first opens (once per server start), the engine scans the data
 * as it is now — locks, equipment, auto-replies, emails, bookings — and opens "caught early" cases before any guest writes.
 * No guest message is needed; the scan only compares data that is already there. Facts already handled are skipped.
 */
function scheduleProactiveCheck() {
  if (app.proactiveScheduled || app.status !== 'ready') return;
  app.proactiveScheduled = true;
  setTimeout(async () => {
    await run(async () => {
      const e = app.engine;
      if (clockNow() > e.now) e.now = clockNow();
      e.scan(e.now);
      await app.network.process();
    });
    broadcast();
  }, 4000);
}

/** A guest message from the app (guest login or agent "chat as guest"). Runs through the same pipeline. */
async function chat(reservationId, text, image) {
  text = String(text || '').trim();
  if (!text && !image) return { error: 'Write a message first' };
  if (!world.reservationById.get(reservationId)) return { error: 'Unknown booking' };
  const before = guestState(reservationId).conversation.length;
  await run(async () => {
    const e = app.engine;
    const at = clockNow() > e.now ? clockNow() : new Date(new Date(e.now).getTime() + 1000).toISOString();
    e.now = at;
    // Gemini reads a photo first; what it sees becomes part of the message the network routes on.
    const photo = image ? await readPhoto(image) : null;
    const full = withPhoto(text, photo?.reading) || text || '[The guest sent a photo]';
    const r = await ingestSmart(e, { at, kind: 'guest_message', by: 'guest', text: full, refs: { reservationResourceId: reservationId } });
    r.main.signal.fromApp = true;
    r.main.signal.shownText = text;
    if (image) r.main.signal.photo = { dataUrl: image, reading: photo.reading, note: photo.note };
    await app.network.process();
  });
  broadcast();
  const st = guestState(reservationId);
  return { ...st, newMessages: st.conversation.slice(before) };
}

server.listen(PORT, () => {
  console.log(`arbio router UI → http://localhost:${PORT}  (${live ? `live LLM: ${llmConfig().modelId}` : 'offline fallback'})`);
  run(boot).then(() => console.log('ready: empty — cases appear only from guest messages'));
});
