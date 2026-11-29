// Team-node network (orchestrator). Every Arbio team is a Node with its own skills and state variables.
// The engine creates tickets → the network routes each to its team's node inbox → the node runs a skill:
//   auto     → ticket done
//   handoff  → ticket done + sub-tickets on neighbour nodes (only along edges in nodes.json)
//   wait     → ticket waiting_external until the external party answers (a signal), or the deadline passes
//   human    → ticket needs_human with a reason from nodes.json → humanRequired and a ready brief
// All state lives in the shared store (core/state.mjs): nodes.<id>.{inbox, waiting, humanQueue, counters, lastAction}.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Node } from './node.mjs';
import { directory } from './directory.mjs';
import { local } from './engine.mjs';
import { Learner } from './learning.mjs';
import { deliver } from './roles/common.mjs';
import { role as guestComm } from './roles/guest_comm.mjs';
import { role as propertyManagement } from './roles/property_management.mjs';
import { guestExperience, centralOps, finops, cleaning } from './roles/back_office.mjs';
import { technician, buildingMgmt, owner } from './roles/external.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const loadNetworkConfig = () => JSON.parse(readFileSync(join(here, 'nodes.json'), 'utf8'));

/** Skill modules per node id. Adding a team = a nodes.json entry + a module here. */
export const ROLE_MODULES = { guest_comm: guestComm, pm: propertyManagement, guest_experience: guestExperience, central_ops: centralOps, finops, cleaning, technician, building_mgmt: buildingMgmt, owner };

const OPEN_STATES = ['open', 'needs_human', 'blocked', 'waiting_external'];

export class Network {
  constructor(engine, cfg = loadNetworkConfig(), { useLlm = false, learner, persistLearning = true } = {}) {
    this.engine = engine;
    this.store = engine.store;
    this.cfg = cfg;
    this.useLlm = useLlm;
    this.dir = directory(engine.world, engine.facts);
    this.nodes = Object.fromEntries(Object.entries(cfg.nodes).map(([id, conf]) => [id, new Node(id, conf, ROLE_MODULES[id], this.store)]));
    this.seenSignals = 0;
    // Learning: what people did before becomes answers, skills and rules. Active learned rules join the rulebook.
    this.learner = learner || new Learner(this.store, cfg, { persist: persistLearning });
    this.syncLearnedRules();
    engine.on((e) => {
      if (e.type === 'ticket' && e.ticket.status === 'open') this.enqueue(e.ticket);
    });
  }

  get messages() { return this.store.state.bus; }

  enqueue(ticket) {
    const node = this.nodes[ticket.team];
    if (node && !node.state.inbox.includes(ticket.id)) node.state.inbox.push(ticket.id);
  }

  ticket(id) { return this.engine.tickets.find((t) => t.id === id); }

  ctx(ticket) {
    const inc = this.engine.incidents.find((i) => i.id === ticket.incidentId);
    const u = this.engine.world.resolveUnit(inc?.unitIds[0]);
    const scope = new Set([inc?.unitIds[0], u?.buildingId, u?.propertyId, u?.cityId, ...(inc?.reservationIds || [])]);
    return {
      world: this.engine.world,
      engine: this.engine,
      store: this.store,
      dir: this.dir,
      incident: inc,
      facts: this.engine.facts.filter((f) => scope.has(f.appliesTo?.id)),
      allFacts: this.engine.facts,
      signals: this.engine.signals,
      now: this.engine.now,
      cfg: this.cfg,
      useLlm: this.useLlm,
      learner: this.learner,
      runLearnedSkill: (learned, t, c, humanResult) => this.runLearnedSkill(learned, t, c, humanResult),
    };
  }

  /** Drain all node inboxes (handoffs keep feeding them), then check external replies and deadlines. */
  async process() {
    this.collectExternalReplies();
    this.watchDeadlines();
    let guard = 0;
    for (;;) {
      const node = Object.values(this.nodes).find((n) => n.state.inbox.length);
      if (!node || guard++ > 500) break;
      const ticket = this.ticket(node.state.inbox.shift());
      if (!ticket || ticket.status !== 'open') continue;
      const c = this.ctx(ticket);
      const r = await node.handle(ticket, c);
      ticket.handledBy = node.id;
      ticket.actions = [...(ticket.actions || []), ...(r.actions || [])];
      const name = node.config.name;
      if (r.outcome === 'auto' || r.outcome === 'handoff') {
        this.engine.setTicket(ticket, { status: 'done', resolution: 'auto' }, `${name} node: ${(r.actions || []).join(' · ')}`);
        this.unblock(ticket);
        for (const h of r.handoffs || []) {
          const sub = this.engine.upsertTicket(c.incident, { key: h.key, team: h.node, title: h.title, priority: ticket.priority, data: h.data }, `Handoff ${node.id} → ${h.node}`, null);
          sub.parentTicketId = ticket.id;
          this.store.push('bus', { at: this.engine.now, from: node.id, to: h.node, ticketId: sub.id, title: h.title }, 'handoff');
        }
      } else if (r.outcome === 'wait') {
        const waitMin = this.cfg.externalWaitMinutes?.[r.party] ?? 120;
        const dueAt = r.until && r.until > this.engine.now ? r.until : new Date(new Date(this.engine.now).getTime() + waitMin * 60000).toISOString();
        this.engine.setTicket(ticket, { status: 'waiting_external', waitingParty: r.party, dueAt }, `${name} node: ${(r.actions || []).join(' · ')} (${r.until ? `until ${local(dueAt)}` : `chase after ${waitMin} min`})`);
        node.state.waiting.push(ticket.id);
      } else {
        this.engine.setTicket(ticket, { status: 'needs_human', resolution: 'human', humanReason: r.reason, brief: r.brief }, `${this.cfg.humanRequired[r.reason] || r.reason}: ${r.brief}`);
        node.state.humanQueue.push(ticket.id);
      }
    }
    await this.ensureReplies();
    this.closeFinished();
    this.store.refreshViews();
  }

  /**
   * Reply guarantee: every guest message that arrived after the snapshot gets an answer. If no skill replied, compose one
   * from what the teams did (DONE) and what is still moving (IN PROGRESS); the LLM words it, the promise guard checks it.
   */
  async ensureReplies() {
    this.replied ||= new Set();
    const e = this.engine;
    for (const sig of e.signals.filter((x) => x.kind === 'guest_message' && !x.id.startsWith('MSG-') && !this.replied.has(x.id.replace(/~\d+$/, '')))) {
      const base = sig.id.replace(/~\d+$/, '');
      const incs = e.incidents.filter((i) => i.signalIds.some((id) => id.replace(/~\d+$/, '') === base));
      if (!incs.length) continue;
      const t0 = new Date(sig.at).getTime();
      const answered = incs.some((i) => i.guestMessages.some((m) => m.status === 'sent_auto' && new Date(m.sentAt || m.at).getTime() >= t0 && (!m.reservationId || m.reservationId === sig.reservationId)));
      this.replied.add(base);
      if (answered) continue;
      const inc = incs[0];
      const ts = incs.flatMap((i) => e.ticketsOf(i));
      const moving = ts.filter((t) => ['open', 'waiting_external', 'needs_human', 'blocked'].includes(t.status)).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
      const doneNow = ts.filter((t) => t.status === 'done' && new Date(t.updatedAt || t.createdAt).getTime() >= t0);
      const r = e.world.reservationById.get(sig.reservationId);
      const upcoming = moving.find((t) => t.dueAt > e.now);
      const next = local(upcoming ? upcoming.dueAt : e.dueAt('high', e.now)).slice(5);
      const text = `Hi ${r?.guest.firstName || 'there'}, thanks for letting us know — we're on it. ${doneNow.length ? "We've already arranged the first steps. " : ''}We'll update you by ${next}.`;
      const ticket = ts[0] || { incidentId: inc.id };
      const c = this.ctx(ticket);
      const msg = await deliver(c, { key: 'reply_guarantee', text });
      e.log({ incidentId: inc.id, change: 'guest_message_sent_auto', reason: `Reply guarantee: no skill replied to "${sig.text.slice(0, 60)}" — ${msg}` });
    }
  }

  /** A signal from an external party completes the tasks waiting on that party for the same guest/flat. */
  collectExternalReplies() {
    const fresh = this.engine.signals.slice(this.seenSignals);
    this.seenSignals = this.engine.signals.length;
    const people = this.engine.world.raw.people;
    for (const sig of fresh) {
      const by = sig.by || '';
      const party = sig.kind === 'technician_note' || people.some((p) => p.type === 'Technician' && by === p.name) ? 'technician'
        : /hausverwaltung|building management|\bHV\b/i.test(`${by} ${sig.text}`) ? 'building_mgmt'
        : people.some((p) => p.type === 'Owner' && (by === p.name || by.includes(p.name))) ? 'owner'
        : /^cleaning partner$/i.test(by) ? 'cleaning' : null;
      if (!party) continue;
      for (const t of this.engine.tickets.filter((t) => t.status === 'waiting_external' && t.waitingParty === party)) {
        const inc = this.engine.incidents.find((i) => i.id === t.incidentId);
        if (!inc || !(inc.reservationIds.includes(sig.reservationId) || inc.unitIds.includes(sig.unitId))) continue;
        t.actions = [`Reply from the ${{ cleaning: "cleaning partner", building_mgmt: "building management" }[party] || party}: "${sig.text.slice(0, 160)}"`, ...(t.actions || [])];
        this.engine.setTicket(t, { status: 'done', resolution: 'auto', reply: sig.text }, `Reply from ${party}: "${sig.text.slice(0, 120)}"`, sig);
        const n = this.nodes[t.team];
        if (n) n.state.waiting = n.state.waiting.filter((id) => id !== t.id);
      }
    }
  }

  /** Waiting too long on an external party → a person takes over (phone call, chase). */
  watchDeadlines() {
    for (const t of this.engine.tickets.filter((t) => t.status === 'waiting_external' && new Date(t.dueAt) < new Date(this.engine.now))) {
      this.engine.setTicket(t, { status: 'needs_human', resolution: 'human', humanReason: 'external_no_response', brief: `No reply from ${t.waitingParty} since ${local(t.updatedAt || t.createdAt)} — call them.` }, `${this.cfg.humanRequired.external_no_response}: ${t.title}`);
      const n = this.nodes[t.team];
      if (n) { n.state.waiting = n.state.waiting.filter((id) => id !== t.id); n.state.humanQueue.push(t.id); }
    }
  }

  unblock(ticket) {
    for (const t of this.engine.tickets.filter((t) => t.blockedBy === ticket.id && t.status === 'blocked')) {
      this.engine.setTicket(t, { status: 'open', blockedBy: null }, `Unblocked: "${ticket.title}" is done`);
    }
  }

  /** Put active learned rules into the engine's rulebook (once each), so the engine decides with them from now on. */
  syncLearnedRules() {
    const rules = this.engine.rulebook.rules;
    for (const r of this.learner.activeRules()) if (!rules.some((x) => x.id === r.id)) rules.push(r);
  }

  /** Run the steps of a learned skill. Falls back to the human result if a step is not allowed for this node. */
  async runLearnedSkill(learned, ticket, c, humanResult) {
    const node = this.nodes[ticket.team];
    if (learned.steps.some((st) => st.type === 'handoff' && !node.canHandOffTo(st.node))) return humanResult;
    const vars = this.learner.variablesFor(c.world, c.incident);
    const actions = [`Learned skill ${learned.id} (from ${learned.examples.length} human resolution(s)) instead of escalating (${humanResult.reason})`];
    const handoffs = [];
    for (const st of learned.steps) {
      if (st.type === 'message') actions.push(await deliver(c, { key: `learned_${learned.id}`, text: this.learner.render(st.text, vars) }));
      else if (st.type === 'job') actions.push(`Job: ${this.learner.render(st.text, vars)}`);
      else if (st.type === 'handoff') handoffs.push({ node: st.node, key: st.key, title: st.title || st.key });
      else if (st.type === 'set_priority') { c.incident.priority = st.priority; actions.push(`Priority set to ${st.priority}`); }
    }
    learned.uses = (learned.uses || 0) + 1;
    this.learner.save();
    return handoffs.length ? { outcome: 'handoff', handoffs, actions } : { outcome: 'auto', actions };
  }

  /**
   * A person finished a needs_human ticket (UI / API / replayed event).
   * resolution = { note, teach, actions: [{type:'message', text} | {type:'handoff', node, key, title} | {type:'job', text} | {type:'set_priority', priority}] }
   * The actions are executed, and the learner turns the resolution into answers / skills / rules.
   */
  async completeByHuman(ticketId, resolution = {}) {
    if (typeof resolution === 'string') resolution = { note: resolution };
    const t = this.ticket(ticketId);
    if (!t) return null;
    const inc = this.engine.incidents.find((i) => i.id === t.incidentId);
    const c = this.ctx(t);
    const done = [];
    for (const a of resolution.actions || []) {
      if (a.type === 'message') done.push(await deliver({ ...c, useLlm: false }, { key: 'human_reply', text: a.text }));
      else if (a.type === 'handoff') {
        const sub = this.engine.upsertTicket(inc, { key: a.key, team: a.node, title: a.title || a.key, priority: t.priority }, `Handoff by a person from ${t.team} → ${a.node}`, null);
        sub.parentTicketId = t.id;
        this.store.push('bus', { at: this.engine.now, from: t.team, to: a.node, ticketId: sub.id, title: a.title || a.key, byHuman: true }, 'human handoff');
        done.push(`Handed to ${a.node}: ${a.title || a.key}`);
      } else if (a.type === 'job') done.push(`Job: ${a.text}`);
      else if (a.type === 'set_priority') { inc.priority = a.priority; done.push(`Priority → ${a.priority}`); }
    }
    t.actions = [...(t.actions || []), ...done];
    this.engine.setTicket(t, { status: 'done', resolvedBy: 'human' }, `Resolved by a person: ${resolution.note || done.join(' · ') || 'done'}`);
    const n = this.nodes[t.team];
    if (n) n.state.humanQueue = n.state.humanQueue.filter((id) => id !== t.id);
    this.unblock(t);
    const learning = await this.learner.record({ world: this.engine.world, ticket: t, incident: inc, signals: this.engine.signals, resolution, now: this.engine.now, useLlm: this.useLlm });
    for (const l of learning.learned) if (l.item) this.engine.log({ incidentId: inc.id, ticketId: t.id, change: `learned ${l.kind} ${l.item.id} (${l.item.status})`, reason: l.item.because || `From ${l.item.examples.length} human resolution(s)` });
    this.syncLearnedRules();
    await this.process();
    return { ticket: t, learning };
  }

  /** An incident closes when no work is open, the fix is confirmed or nothing needed fixing, and the guest is told. */
  closeFinished() {
    for (const inc of this.engine.incidents.filter((i) => i.status !== 'closed')) {
      const ts = this.engine.ticketsOf(inc);
      if (!ts.length || ts.some((t) => OPEN_STATES.includes(t.status)) || !inc.guestInformed) continue;
      for (const m of inc.guestMessages) if (m.status === 'draft') m.status = 'superseded';
      inc.status = 'closed';
      inc.closedAt = this.engine.now;
      this.engine.log({ incidentId: inc.id, change: 'incident_closed', reason: 'All team tasks done and the guest is informed' });
    }
  }

  metrics() {
    this.store.refreshViews();
    const m = this.store.state.metrics;
    const byNode = Object.fromEntries(Object.entries(this.store.state.nodes).map(([k, n]) => [k, { auto: n.counters.auto + n.counters.handoff, human: n.counters.human, waiting: n.counters.waiting }]));
    const byReason = this.engine.tickets.filter((t) => t.resolution === 'human').reduce((acc, t) => ((acc[t.humanReason] = (acc[t.humanReason] || 0) + 1), acc), {});
    return { tasks: m.ticketsAuto + m.ticketsHuman, auto: m.ticketsAuto, human: m.ticketsHuman, autoRate: m.autoRate, handoffs: m.handoffs, incidentsClosed: m.incidentsClosed, waitingExternal: m.ticketsWaitingExternal, byNode, byReason };
  }
}
