// The shared state (blackboard). ONE tree that every part of the system reads and writes:
// the engine, every team node, the replay clock, scripts and (later) the UI/API.
//
//   store.get('nodes.pm.humanQueue')          → read any variable by path
//   store.select((s) => s.tickets.filter(...)) → read with a function
//   store.subscribe('nodes.', (change) => …)    → react to changes under a path prefix
//   store.set('clock.now', iso, 'replay tick')  → change a variable (logged, broadcast)
//   store.snapshot()                            → plain JSON for an API / UI / debugging
//
// Collections (signals, incidents, tickets, history, alerts, bus) are arrays inside the tree;
// views (guests, units, buildings, metrics) are derived from them by refreshViews() so they are always consistent.

const getPath = (obj, path) => (path ? path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj) : obj);

export class Store {
  constructor({ world, facts, now }) {
    this.world = world; // read-only reference data (units, reservations, people…)
    this.state = {
      clock: { now: now || world.snapshotAt, snapshotAt: world.snapshotAt, timezone: world.meta.timezone },
      facts: facts || [],
      signals: [],
      incidents: [],
      tickets: [],
      history: [],
      alerts: [],
      bus: [], // node → node messages (handoffs)
      nodes: {}, // per-node state variables, see registerNode
      views: { guests: {}, units: {}, buildings: {} },
      metrics: {},
    };
    this.listeners = [];
  }

  get(path) { return getPath(this.state, path); }
  select(fn) { return fn(this.state); }

  set(path, value, reason = '') {
    const keys = path.split('.');
    const last = keys.pop();
    const parent = keys.reduce((o, k) => (o[k] ??= {}), this.state);
    const before = parent[last];
    parent[last] = value;
    this.emit({ path, value, before, reason });
    return value;
  }

  /** Merge fields into an object at path (e.g. a node's state). */
  patch(path, fields, reason = '') {
    const obj = this.get(path) || this.set(path, {});
    Object.assign(obj, fields);
    this.emit({ path, value: obj, fields, reason });
    return obj;
  }

  push(path, item, reason = '') {
    const arr = this.get(path) || this.set(path, []);
    arr.push(item);
    this.emit({ path, value: item, op: 'push', reason });
    return item;
  }

  subscribe(prefix, fn) {
    const l = { prefix, fn };
    this.listeners.push(l);
    return () => (this.listeners = this.listeners.filter((x) => x !== l));
  }

  emit(change) {
    for (const l of this.listeners) if (!l.prefix || change.path?.startsWith(l.prefix)) l.fn(change);
  }

  // ---------- nodes ----------
  /** Every node has the same state variables, so anything can inspect any node the same way. */
  registerNode(id, { name, role, edges = [], skills = [], external = false, limits = {}, hours = '' }) {
    return this.set(`nodes.${id}`, {
      id, name, role, edges, skills, external, limits, hours,
      status: 'idle', // idle | working
      inbox: [], // ticket ids queued for this node
      waiting: [], // ticket ids waiting on an external party
      humanQueue: [], // ticket ids that need a person in this team
      counters: { auto: 0, handoff: 0, human: 0, waiting: 0 },
      lastAction: null, // { at, ticketId, outcome, text }
    }, 'node registered');
  }

  // ---------- derived views ----------
  /** Recompute per-guest / per-unit / per-building views and metrics from the collections. */
  refreshViews() {
    const s = this.state;
    const w = this.world;
    const open = s.incidents.filter((i) => i.status !== 'closed' && !i.mergedInto);
    const ticketsOf = (i) => s.tickets.filter((t) => t.incidentId === i.id);
    const guests = {};
    const units = {};
    const buildings = {};
    for (const inc of s.incidents.filter((i) => !i.mergedInto)) {
      for (const rid of inc.reservationIds) {
        const r = w.reservationById.get(rid);
        if (!r) continue;
        const g = (guests[rid] ||= { reservationId: rid, name: r.guest.fullName, language: r.guest.preferredLanguage, unitId: r.unitResourceId, stage: r.lifecycleState, openIncidents: [], closedIncidents: [], messagesSent: 0, lastMessageAt: null, waitingSince: null });
        (inc.status === 'closed' ? g.closedIncidents : g.openIncidents).push(inc.id);
        const msgs = inc.guestMessages.filter((m) => m.reservationId === rid || !m.reservationId);
        g.messagesSent += msgs.filter((m) => m.status !== 'draft').length;
        const last = msgs.filter((m) => m.status !== 'draft').map((m) => m.at).sort().pop();
        if (last && (!g.lastMessageAt || last > g.lastMessageAt)) g.lastMessageAt = last;
      }
      for (const uid of inc.unitIds) {
        const u = (units[uid] ||= { unitId: uid, name: w.resolveUnit(uid)?.name, openIncidents: [], flags: [] });
        if (inc.status !== 'closed') u.openIncidents.push(inc.id);
      }
      if (inc.scope === 'building') {
        const b = (buildings[inc.scopeId] ||= { buildingId: inc.scopeId, openIncidents: [] });
        if (inc.status !== 'closed') b.openIncidents.push(inc.id);
      }
    }
    for (const f of s.facts) {
      const id = f.appliesTo?.id;
      if (f.appliesTo?.scope === 'unit' && id) (units[id] ||= { unitId: id, name: w.resolveUnit(id)?.name, openIncidents: [], flags: [] }).flags.push(...(f.tags || []));
    }
    s.views = { guests, units, buildings };
    const resolved = s.tickets.filter((t) => t.resolution);
    const auto = resolved.filter((t) => t.resolution === 'auto').length;
    s.metrics = {
      incidentsOpen: open.length,
      incidentsClosed: s.incidents.filter((i) => i.status === 'closed' && !i.mergedInto).length,
      tickets: s.tickets.length,
      ticketsAuto: auto,
      ticketsHuman: resolved.filter((t) => t.resolution === 'human').length,
      ticketsWaitingExternal: s.tickets.filter((t) => t.status === 'waiting_external').length,
      autoRate: resolved.length ? auto / resolved.length : 0,
      handoffs: s.bus.length,
      humanQueue: Object.fromEntries(Object.entries(s.nodes).map(([k, n]) => [k, n.humanQueue.length]).filter(([, v]) => v)),
      openByPriority: open.reduce((m, i) => ((m[i.priority] = (m[i.priority] || 0) + 1), m), {}),
      openTicketsByNode: s.tickets.filter((t) => ['open', 'needs_human', 'blocked', 'waiting_external'].includes(t.status)).reduce((m, t) => ((m[t.team] = (m[t.team] || 0) + 1), m), {}),
    };
    this.emit({ path: 'views', value: s.views, reason: 'views refreshed' });
    return s.views;
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.state));
  }
}
