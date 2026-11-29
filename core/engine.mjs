// Event engine: signal → understand → decide → act.
// Keeps incidents (the problem) and tickets (the work per team). Every change is logged with a reason.
import { buildFacts, factsFor } from './facts.mjs';
import { classifySignal } from './classify.mjs';
import { loadRulebook, decide, maxPriority, priorityRank, renderMessage } from './rules.mjs';
import { senderKind } from './world.mjs';
import { Store } from './state.mjs';

const OFFSET_MS = 60 * 60 * 1000; // all data is Europe/Berlin|Vienna winter time (+01:00)
export const local = (iso) => new Date(new Date(iso).getTime() + OFFSET_MS).toISOString().slice(0, 16).replace('T', ' ');
const localDay = (iso) => local(iso).slice(0, 10);
const localHour = (iso) => Number(local(iso).slice(11, 13));
const addMin = (iso, m) => new Date(new Date(iso).getTime() + m * 60000).toISOString();
const isWeekend = (iso) => [0, 6].includes(new Date(new Date(iso).getTime() + OFFSET_MS).getUTCDay());

const PER_MESSAGE_KEYS = new Set(['answer_guest']);
const REPAIR_KEYS = new Set(['book_technician', 'technician_visit', 'wifi_repair', 'contact_building_mgmt', 'building_mgmt_request', 'remote_open_or_backup', 'replace_lock_battery']);

export class Engine {
  constructor(world, { facts, rulebook, now, store } = {}) {
    this.world = world;
    this.rulebook = rulebook || loadRulebook();
    // All mutable state lives in the shared store; the engine works on references into it.
    this.store = store || new Store({ world, facts: facts || buildFacts(world), now: now || world.snapshotAt });
    const s = this.store.state;
    this.facts = s.facts;
    this.incidents = s.incidents;
    this.tickets = s.tickets;
    this.history = s.history; // {at, incidentId, ticketId?, change, reason}
    this.signals = s.signals;
    this.alerts = s.alerts;
    this.listeners = new Set();
    this.seq = 0;
  }

  get now() { return this.store.state.clock.now; }
  set now(v) { this.store.state.clock.now = v; }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, payload) {
    for (const fn of this.listeners) fn({ type, ...payload });
    this.store.emit({ path: `${type}s`, value: payload[type] ?? payload, reason: type });
  }
  id(prefix) { return `${prefix}-${String(++this.seq).padStart(4, '0')}`; }

  log(entry) {
    const e = { at: this.now, ...entry };
    this.history.push(e);
    this.emit('history', { entry: e });
    return e;
  }

  // ---------- understand ----------

  /** Work out unit + reservation for a signal from refs, lock, guest name or a fallback. */
  resolveRefs(signal, fallback = {}) {
    const w = this.world;
    const refs = signal.refs || {};
    let reservationId = refs.reservationResourceId || null;
    let unitId = refs.unitResourceId || null;
    if (!unitId && refs.smartLockResourceId) {
      unitId = w.raw.units.find((u) => (u.accessInfo?.checkInSteps || []).some((s) => s.lock?.smartLockResourceId === refs.smartLockResourceId))?.resourceId;
    }
    if (!reservationId) {
      const name = (signal.by || '').match(/guest \((.+)\)/)?.[1];
      if (name) {
        const cands = w.raw.reservations.filter((r) => r.guest.fullName === name && w.isActive(r));
        reservationId = cands.sort((a, b) => Math.abs(new Date(a.arrivalDate) - new Date(this.now)) - Math.abs(new Date(b.arrivalDate) - new Date(this.now)))[0]?.resourceId || null;
      }
    }
    if (reservationId && !unitId) unitId = w.reservationById.get(reservationId)?.unitResourceId;
    if (!unitId) unitId = fallback.unitId || null;
    if (!reservationId && unitId) reservationId = (fallback.unitId === unitId && fallback.reservationId) || w.reservationOn(unitId, localDay(signal.at))?.resourceId || fallback.reservationId || null;
    return { unitId, reservationId };
  }

  buildContext(caseType, unitId, reservationId, cues, at) {
    const w = this.world;
    const u = w.resolveUnit(unitId);
    const r = reservationId ? w.reservationById.get(reservationId) : null;
    const facts = factsFor(w, this.facts, { unitId, reservationId, at }).filter((f) => !f.supersededBy || new Date(at) < new Date(this.facts.find((x) => x.id === f.supersededBy)?.validFrom || 0));
    const comp = r?.guest?.composition || {};
    const arrival = r ? `${r.arrivalDate}T${r.checkInTime || '15:00'}:00+01:00` : null;
    const nights = r ? Math.round((new Date(r.departureDate) - new Date(r.arrivalDate)) / 86400000) : 0;
    return {
      case: caseType,
      unit: { id: unitId, name: u?.name, heatingIsCentral: !!u?.heatingIsCentral, buildingId: u?.buildingId, city: u?.cityName },
      guest: r ? {
        name: r.guest.fullName,
        firstName: r.guest.firstName,
        language: r.guest.preferredLanguage,
        hasChild: (comp.children || 0) + (comp.infants || 0) > 0 || !!cues.child,
        pets: comp.pets || 0,
        nights,
        stage: r.lifecycleState,
        arrivesWithinHours: arrival && new Date(arrival) >= new Date(at) ? (new Date(arrival) - new Date(at)) / 3600000 : null,
        channel: r.channelName,
      } : {},
      cues,
      facts: [...new Set(facts.flatMap((f) => f.tags || []))],
      factList: facts,
      time: { isNight: localHour(at) >= 23 || localHour(at) < 7, isWeekend: isWeekend(at) },
    };
  }

  // ---------- act ----------

  dueAt(priority, at) {
    const sla = this.rulebook.sla[priority];
    if (typeof sla === 'number') return addMin(at, sla);
    // same working day; weekends and evenings wait until next working day 12:00 (HOW_WE_WORK: most work waits until Monday)
    let d = new Date(new Date(at).getTime() + OFFSET_MS);
    if (isWeekend(at) || d.getUTCHours() >= 18) {
      do d = new Date(d.getTime() + 86400000); while ([0, 6].includes(d.getUTCDay()));
      return new Date(`${d.toISOString().slice(0, 10)}T12:00:00+01:00`).toISOString();
    }
    return new Date(`${d.toISOString().slice(0, 10)}T18:00:00+01:00`).toISOString();
  }

  findOpenIncident({ caseType, reservationId, unitId, buildingId, scope }) {
    const recentlyClosed = this.incidents.find((i) => i.status === 'closed' && !i.mergedInto && i.caseType === caseType && reservationId && i.reservationIds.includes(reservationId) && new Date(this.now) - new Date(i.closedAt || 0) < 48 * 3600000);
    if (recentlyClosed && this._reopenAllowed) {
      recentlyClosed.status = 'open';
      this.log({ incidentId: recentlyClosed.id, change: 'incident_reopened', reason: 'Same problem reported again after the case was closed' });
      return recentlyClosed;
    }
    const open = this.incidents.filter((i) => !['closed'].includes(i.status));
    if (scope === 'building' && buildingId) {
      const b = open.find((i) => i.scope === 'building' && i.scopeId === buildingId && i.caseType === caseType);
      if (b) return b;
    }
    return open.find((i) => i.caseType === caseType && (i.reservationIds.includes(reservationId) || (!reservationId && i.unitIds.includes(unitId))));
  }

  latestOpenFor(reservationId, unitId) {
    // Prefer the guest's own conversation-driven case over broadcast/proactive notices they were added to.
    const open = [...this.incidents.filter((i) => i.status !== 'closed')].reverse();
    return open.find((i) => reservationId && i.originReservationId === reservationId && !i.proactive)
      || open.find((i) => reservationId && i.originReservationId === reservationId && !i.proactive)
      || (!reservationId ? open.find((i) => unitId && i.unitIds.includes(unitId) && !i.proactive) : null);
  }

  createIncident({ caseType, unitId, reservationId, situationId, signal }) {
    const inc = {
      id: this.id('INC'),
      caseType,
      scope: 'reservation',
      scopeId: reservationId || unitId,
      unitIds: [unitId].filter(Boolean),
      reservationIds: [reservationId].filter(Boolean),
      originReservationId: reservationId,
      situationIds: [situationId].filter(Boolean),
      status: 'open',
      priority: 'low',
      cues: {},
      flags: [],
      offers: [],
      signalIds: [],
      decision: null,
      guestMessages: [],
      fixConfirmed: false,
      guestInformed: false,
      openedAt: signal.at,
    };
    this.incidents.push(inc);
    this.log({ incidentId: inc.id, change: 'incident_opened', reason: `New ${caseType.replace(/_/g, ' ')} case from ${signal.kind} (${signal.by || 'system'})` });
    return inc;
  }

  /** Main entry: process one signal. */
  ingest(signal, { situationId, fallback, classified } = {}) {
    if (signal.at && new Date(signal.at) > new Date(this.now)) this.now = signal.at;
    const sig = { id: signal.id || this.id('SIG'), ...signal };
    this.signals.push(sig);
    const cls = classified ? { ...classified, cues: { ...classified.cues } } : classifySignal(sig);
    const { unitId, reservationId } = this.resolveRefs(sig, fallback);
    // A guest who already left can't get a repair — whatever they write about is a compensation case.
    const rsvState = reservationId && this.world.reservationById.get(reservationId)?.lifecycleState;
    if (['completed', 'post_checkout'].includes(rsvState) && !['compensation', 'general'].includes(cls.caseType) && sig.kind === 'guest_message') {
      cls.cues.pastIssue = cls.caseType;
      cls.caseType = 'compensation';
    }
    sig.unitId = unitId; sig.reservationId = reservationId; sig.classified = cls;
    this.emit('signal', { signal: sig });

    if (['new_booking', 'checkin_guide'].includes(cls.caseType)) return this.handleBookkeeping(sig, cls, { unitId, reservationId, situationId });

    const u = this.world.resolveUnit(unitId);
    // Attach to an existing incident when this is an update or a follow-up on the same problem.
    this._reopenAllowed = sig.kind === 'guest_message';
    let inc = this.findOpenIncident({ caseType: cls.caseType, reservationId, unitId, buildingId: u?.buildingId, scope: 'building' });
    this._reopenAllowed = false;
    if (!inc && (cls.update || cls.caseType === 'general' || cls.cues.waiting || cls.caseType === 'arrival')) {
      inc = cls.caseType === 'arrival' ? null : this.latestOpenFor(reservationId, unitId);
      if (inc && cls.caseType !== 'general' && cls.caseType !== inc.caseType && !cls.cues.waiting && !cls.update) inc = null;
    }
    if (cls.caseType === 'arrival') return this.handleArrival(sig, { unitId, reservationId, situationId });
    if (!inc) {
      if (cls.caseType === 'general' && sig.kind !== 'guest_message') return { signal: sig, note: 'no action' };
      inc = this.createIncident({ caseType: cls.caseType === 'general' ? 'general' : cls.caseType, unitId, reservationId, situationId, signal: sig });
    }
    if (reservationId && !inc.reservationIds.includes(reservationId)) inc.reservationIds.push(reservationId);
    if (unitId && !inc.unitIds.includes(unitId)) inc.unitIds.push(unitId);
    if (situationId && !inc.situationIds.includes(situationId)) inc.situationIds.push(situationId);
    inc.signalIds.push(sig.id);
    Object.assign(inc.cues, cls.cues);

    this.applyTransitions(inc, sig, cls);
    this.reevaluate(inc, sig);
    return { signal: sig, incident: inc };
  }

  /** Deterministic state changes driven by what happened (independent of the rulebook). */
  applyTransitions(inc, sig, cls) {
    const c = cls.cues;
    if (c.resolved) {
      inc.fixConfirmed = true;
      inc.status = 'resolved';
      const notNeeded = new Set([...REPAIR_KEYS, 'find_replacement_flat', 'keep_guest_warm', 'update_guest_30min']);
      for (const t of this.ticketsOf(inc)) if (notNeeded.has(t.key) && ['open', 'blocked', 'proposed', 'needs_human', 'waiting_external'].includes(t.status)) this.setTicket(t, { status: 'cancelled' }, `No longer needed — guest confirms it works again ("${sig.text.slice(0, 40)}")`, sig);
      this.upsertTicket(inc, { key: 'confirm_close', team: 'guest_comm', title: 'Confirm with the guest and close (fix confirmed + guest told)', priority: 'medium' }, 'Fix confirmed by guest — a case closes only when the guest is told', sig);
    }
    if (c.cleaningFinished) {
      inc.cues.cleaningMarkedFinishedAt = sig.at;
      this.log({ incidentId: inc.id, change: 'cleaning_finished', reason: `Cleaner set the job to Finished at ${local(sig.at)}` });
    }
    if (inc.caseType === 'cleaning_issue' && inc.cues.cleaningMarkedFinishedAt && sig.kind === 'guest_message' && !inc.flags.includes('job_closed_problem_remains')) {
      inc.flags.push('job_closed_problem_remains');
      this.log({ incidentId: inc.id, change: 'flag', reason: `Cleaning job was closed as Finished at ${local(inc.cues.cleaningMarkedFinishedAt)} but the guest reports it is not clean — quality issue for the cleaning partner` });
    }
    if (c.badReview) {
      inc.flags.push('sla_missed');
      this.log({ incidentId: inc.id, change: 'flag', reason: 'Bad review published — promise was not kept in time' });
    }
    if (c.lockUnreachable) {
      const battery = this.facts.find((f) => f.tags.includes('low_lock_battery') && inc.unitIds.includes(f.appliesTo.id));
      if (battery) this.log({ incidentId: inc.id, change: 'root_cause', reason: `Linked to known weak battery: ${battery.text}` });
    }
  }

  ticketsOf(inc) { return this.tickets.filter((t) => t.incidentId === inc.id); }

  setTicket(t, patch, reason, sig, ruleId) {
    const before = { status: t.status, priority: t.priority };
    Object.assign(t, patch, { updatedAt: this.now });
    const change = Object.entries(patch).map(([k, v]) => `${k}: ${before[k] ?? '—'} → ${v}`).join(', ');
    this.log({ incidentId: t.incidentId, ticketId: t.id, change, reason, causeSignalId: sig?.id, ruleId });
    this.emit('ticket', { ticket: t });
  }

  upsertTicket(inc, spec, reason, sig, ruleId) {
    const existing = this.ticketsOf(inc).find((t) => t.key === spec.key);
    const priority = spec.priority || inc.priority;
    if (existing) {
      if (['cancelled', 'done'].includes(existing.status)) return existing;
      if (priorityRank(priority) > priorityRank(existing.priority)) this.setTicket(existing, { priority, dueAt: this.dueAt(priority, this.now) }, reason, sig, ruleId);
      return existing;
    }
    const t = {
      id: this.id('TKT'),
      incidentId: inc.id,
      key: spec.key,
      skillKey: spec.skillKey || spec.key,
      team: spec.team,
      teamName: this.rulebook.teams[spec.team] || spec.team,
      title: spec.title,
      priority,
      status: 'open',
      waitingOn: spec.waitingOn ? { team: spec.waitingOn } : { team: spec.team },
      blocks: spec.blocks || [],
      params: spec.params || null,
      data: spec.data || null,
      dueAt: this.dueAt(priority, this.now),
      createdAt: this.now,
      ruleId,
      source: 'rule',
    };
    this.tickets.push(t);
    this.log({ incidentId: inc.id, ticketId: t.id, change: `ticket_created [${t.teamName}] ${t.title} (${priority}, due ${local(t.dueAt)})`, reason, causeSignalId: sig?.id, ruleId });
    this.emit('ticket', { ticket: t });
    return t;
  }

  /** Re-run the rulebook for an incident and reconcile tickets with the new decision. */
  reevaluate(inc, sig) {
    const unitId = inc.unitIds[inc.unitIds.length - 1];
    const reservationId = inc.reservationIds[inc.reservationIds.length - 1];
    const ctx = this.buildContext(inc.caseType, unitId, reservationId, inc.cues, this.now);
    const d = decide(ctx, this.rulebook);
    inc.decision = { ...d, at: this.now, facts: ctx.factList.map((f) => ({ id: f.id, text: f.text, tags: f.tags })) };

    // Scope promotion: a building decision merges with (or becomes) the building incident.
    if (d.scope === 'building' && ctx.unit.buildingId && inc.scope !== 'building') {
      const target = this.incidents.find((i) => i !== inc && i.status !== 'closed' && i.scope === 'building' && i.scopeId === ctx.unit.buildingId && i.caseType === inc.caseType);
      if (target) return this.mergeInto(inc, target, sig, d);
      inc.scope = 'building';
      inc.scopeId = ctx.unit.buildingId;
      this.log({ incidentId: inc.id, change: 'scope_promoted reservation → building', reason: d.because.join(' | '), causeSignalId: sig?.id });
    }

    if (priorityRank(d.priority) > priorityRank(inc.priority)) {
      this.log({ incidentId: inc.id, change: `priority ${inc.priority} → ${d.priority}`, reason: d.because[d.because.length - 1], causeSignalId: sig?.id });
      inc.priority = d.priority;
    }
    for (const f of d.flags) if (!inc.flags.includes(f)) { inc.flags.push(f); this.log({ incidentId: inc.id, change: `flag: ${f}`, reason: d.because.find((b) => b.startsWith(d.firedRules.find((r) => this.rulebook.rules.find((x) => x.id === r)?.then.flags?.includes(f)))) || '' }); }
    for (const o of d.offers) if (!inc.offers.includes(o)) inc.offers.push(o);
    for (const spec of d.tickets) {
      const rule = this.rulebook.rules.find((r) => r.id === spec.ruleId);
      // Work that answers a guest message is per message: a new question in the same case needs its own answer.
      const perMessage = PER_MESSAGE_KEYS.has(spec.key) && sig?.kind === 'guest_message' && this.ticketsOf(inc).some((t) => t.skillKey === spec.key && t.status === 'done');
      const key = perMessage ? `${spec.key}_${sig.id.replace(/~\d+$/, '')}` : spec.key;
      this.upsertTicket(inc, { ...spec, key, skillKey: spec.key, priority: inc.priority }, `${spec.ruleId}: ${rule?.because}`, sig, spec.ruleId);
    }
    // Safety net: a guest message must never go unanswered, even when no rule covers it.
    if (sig?.kind === 'guest_message' && !this.ticketsOf(inc).some((t) => t.createdAt === this.now && t.status === 'open')) {
      const answered = this.ticketsOf(inc).some((t) => t.skillKey === 'answer_guest' && t.status === 'done');
      this.upsertTicket(inc, { key: answered ? `answer_guest_${sig.id.replace(/~\d+$/, '')}` : 'answer_guest', skillKey: 'answer_guest', team: 'guest_comm', title: 'Answer the guest (no rule covered this message)', priority: inc.priority === 'low' ? 'medium' : inc.priority }, 'Safety net: every guest message gets a reply', sig, 'SAFETY-NET');
    }
    for (const key of d.cancel) for (const t of this.ticketsOf(inc).filter((t) => t.key === key && t.status === 'open')) this.setTicket(t, { status: 'cancelled' }, d.because.find((b) => b.includes('outage')) || 'Rule cancelled this work', sig);
    // Blocking: e.g. "tell the owner" blocks pest control.
    for (const t of this.ticketsOf(inc)) for (const key of t.blocks || []) {
      const blocked = this.ticketsOf(inc).find((x) => x.key === key && x.status === 'open');
      if (blocked && t.status === 'open') this.setTicket(blocked, { status: 'blocked', blockedBy: t.id }, `Waits for: ${t.title}`, sig);
    }
    // Owner consent: repair quote over the owner's threshold blocks the replacement.
    const quote = ctx.factList.find((f) => f.amountEUR);
    const threshold = ctx.factList.find((f) => f.thresholdEUR);
    const repairCase = ['heating_hot_water', 'amenity_broken', 'health_hazard'].includes(inc.caseType);
    if (repairCase && quote && threshold && quote.amountEUR > threshold.thresholdEUR && !inc.flags.includes('owner_consent_required')) {
      inc.flags.push('owner_consent_required');
      this.log({ incidentId: inc.id, change: 'flag: owner_consent_required', reason: `Quote ${quote.amountEUR} EUR > owner limit ${threshold.thresholdEUR} EUR — written consent needed (owner only talks to Property Management)` });
    }

    // Guest message draft.
    const supportAnswers = d.tickets.some((t) => t.key === 'answer_guest');
    if (d.guestMessage && !supportAnswers && !inc.guestMessages.some((m) => m.key === d.guestMessage)) {
      const text = renderMessage(this.rulebook, d.guestMessage, this.messageVars(ctx));
      const msg = { key: d.guestMessage, text, at: this.now, status: d.autoResolvable ? 'sent_auto' : 'draft', reservationId, language: ctx.guest.language };
      inc.guestMessages.push(msg);
      if (msg.status === 'sent_auto') inc.guestInformed = true;
      this.log({ incidentId: inc.id, change: `guest_message_${msg.status}`, reason: `Template "${d.guestMessage}" for ${ctx.guest.name || 'guest'}` });
    }
    this.emit('incident', { incident: inc });
    return inc;
  }

  mergeInto(inc, target, sig, d) {
    for (const r of inc.reservationIds) if (!target.reservationIds.includes(r)) target.reservationIds.push(r);
    for (const u of inc.unitIds) if (!target.unitIds.includes(u)) target.unitIds.push(u);
    for (const s of inc.situationIds) if (!target.situationIds.includes(s)) target.situationIds.push(s);
    target.signalIds.push(...inc.signalIds);
    Object.assign(target.cues, inc.cues);
    for (const t of this.ticketsOf(inc)) t.incidentId = target.id;
    inc.status = 'closed';
    inc.mergedInto = target.id;
    this.log({ incidentId: target.id, change: `merged ${inc.id} into building incident`, reason: `Same problem, same building (${d.because[0]})`, causeSignalId: sig?.id });
    return this.reevaluate(target, sig);
  }

  /** Template variables, all taken from data (unit, house rules, knowledge, facts, repair history). */
  messageVars(ctx) {
    const w = this.world;
    const u = w.resolveUnit(ctx.unit.id);
    const r = ctx.guest?.name ? w.raw.reservations.find((x) => x.guest.fullName === ctx.guest.name && x.unitResourceId === ctx.unit.id) : null;
    const notes = u?.notes.map((n) => n.text).join('\n') || '';
    const backupStep = u?.checkInSteps.find((s) => (s.accessMethods || []).some((m) => /key_?locker|backup|key ?box/i.test(`${m.type} ${m.instructions}`)));
    const backup = notes.match(/[Bb]ackup key ?box[^.\n]*/)?.[0] || backupStep?.accessMethods?.map((m) => m.instructions).join(' ') || 'see your check-in guide';
    const routerJob = (w.jobsByUnit.get(ctx.unit.id) || []).filter((j) => /router/i.test(`${j.name} ${j.notes}`) && j.finishedAt).pop();
    const router = routerJob?.notes?.match(/replaced by (?:a |an )?([^.]+?)(?:\.|$)/i)?.[1] || 'router';
    const buildingIssue = ctx.factList.find((f) => f.tags.includes('building_issue') || f.tags.includes('planned_maintenance'));
    const amenityFact = ctx.factList.find((f) => f.amenity);
    const kbText = w.knowledgeForUnit(ctx.unit.id).map((k) => k.latestRevision.bodyMarkdown).join(' ');
    const quiet = `${kbText} ${notes}`.match(/(\d{1,2}[:.]\d{2})\s*(?:to|bis|-|–)\s*(\d{1,2}[:.]\d{2})/);
    const heater = u?.amenities.find((a) => /heater/i.test(a.name) && a.status === 'operational');
    return {
      firstName: ctx.guest.firstName || 'there',
      backup,
      router,
      routerLocation: (u?.wifi?.routerLocation || '').toLowerCase() || 'in the flat',
      eta: ctx.cues.eta || 'later today',
      nextUpdate: local(addMin(this.now, ctx.time?.isNight ? 60 : 30)).slice(11),
      buildingIssue: buildingIssue ? buildingIssue.text : 'the central system of the building is affected.',
      amenity: amenityFact?.amenity?.toLowerCase() || 'item',
      amenityNote: amenityFact?.text.split(':').slice(1).join(':').trim() || 'repair pending',
      timing: ['confirmed', 'pre_checkin', 'booked'].includes(ctx.guest.stage) ? ' before you arrive' : '',
      quietHours: quiet ? `${quiet[1]}–${quiet[2]}` : 'at night',
      maxGuests: u?.maxOccupancy ?? 'the booked number of guests',
      propertyName: u?.property?.profile?.name || u?.name || 'this building',
      backupComfort: heater ? `Meanwhile you can use the ${heater.name.toLowerCase()}${heater.location ? ` (${heater.location.toLowerCase()})` : ''}. ` : '',
    };
  }

  handleArrival(sig, { unitId, reservationId, situationId }) {
    // A guest arriving into a building with an open building incident becomes part of it.
    const u = this.world.resolveUnit(unitId);
    const b = this.incidents.find((i) => i.status !== 'closed' && i.scope === 'building' && i.scopeId === u?.buildingId);
    if (b) {
      if (reservationId && !b.reservationIds.includes(reservationId)) b.reservationIds.push(reservationId);
      if (unitId && !b.unitIds.includes(unitId)) b.unitIds.push(unitId);
      b.signalIds.push(sig.id);
      this.log({ incidentId: b.id, change: 'guest_added_to_building_incident', reason: `${sig.by} arrives in ${u.name}, same building as an open ${b.caseType.replace(/_/g, ' ')} incident` });
      this.upsertTicket(b, { key: `warn_arrival_${reservationId}`, team: 'guest_comm', title: `Warn arriving guest in ${u.name} about the building issue`, priority: b.priority, params: { reservationId } }, 'Arriving guest affected by building incident', sig);
      return { signal: sig, incident: b };
    }
    return { signal: sig, note: 'arrival logged' };
  }

  handleBookkeeping(sig, cls, { unitId, reservationId }) {
    if (cls.caseType === 'checkin_guide') {
      // Check-in guide goes out: does it carry a door code that will be valid at arrival?
      const r = this.world.raw.reservations.find((x) => x.resourceId === reservationId) ||
        this.world.raw.reservations.find((x) => x.unitResourceId === unitId && this.world.isActive(x) && x.arrivalDate > localDay(sig.at) && x.channelName === (/expedia/i.test(sig.text) ? 'expedia' : x.channelName));
      const facts = factsFor(this.world, this.facts, { unitId: r?.unitResourceId || unitId, at: sig.at });
      const change = facts.find((f) => f.tags.includes('door_code_change'));
      if (change) {
        const inc = this.findOpenIncident({ caseType: 'door_code_change', unitId, reservationId }) || this.incidents.find((i) => i.caseType === 'door_code_change' && i.status !== 'closed');
        if (inc) {
          if (r && !inc.reservationIds.includes(r.resourceId)) inc.reservationIds.push(r.resourceId);
          this.log({ incidentId: inc.id, change: 'guide_checked', reason: `Check-in guide for ${r?.guest.fullName || 'guest'} sent ${local(sig.at)} — must contain new code ${change.newCode} (valid from ${local(change.validFrom)})` });
          const upd = this.ticketsOf(inc).find((t) => t.key === 'update_guide_code');
          if (upd && upd.status === 'open') this.setTicket(upd, { priority: 'urgent' }, 'A guide is going out right now — the code must be the new one', sig);
        }
      }
      // Double booking: a second guide for the same flat while another guest is booked.
      const dbl = this.facts.find((f) => f.tags.includes('double_booking') && f.appliesTo.id === unitId);
      if (dbl) {
        const inc = this.incidents.find((i) => i.caseType === 'double_booking' && i.unitIds.includes(unitId));
        if (inc) {
          this.log({ incidentId: inc.id, change: 'escalate', reason: `Automatic check-in message went out (${sig.text}) while the double booking is unresolved` });
          for (const t of this.ticketsOf(inc).filter((t) => t.status === 'open')) this.setTicket(t, { priority: 'urgent', dueAt: this.dueAt('urgent', this.now) }, 'Both guests now have check-in details for the same flat', sig);
        }
      }
      return { signal: sig };
    }
    if (cls.caseType === 'new_booking') {
      this.log({ change: 'new_booking', reason: sig.text });
      // Re-check availability-dependent open questions (e.g. extension requests).
      for (const inc of this.incidents.filter((i) => i.caseType === 'stay_change' && i.status !== 'closed')) {
        this.log({ incidentId: inc.id, change: 'recheck', reason: `New booking may affect alternatives: ${sig.text}` });
      }
    }
    return { signal: sig };
  }

  // ---------- proactive ----------

  /** Look at facts + bookings at time `at` and open incidents before guests notice. */
  scan(at = this.now) {
    this.now = at > this.now ? at : this.now;
    const w = this.world;
    const day = localDay(at);
    const opened = [];
    this.handledFacts ||= new Set();
    let currentFact = null;
    const proactive = (caseType, unitId, reservationId, reason, cues = {}) => {
      const factKey = `${currentFact?.id}|${reservationId}`;
      if (currentFact && this.handledFacts.has(factKey)) return this.incidents.find((i) => i.factKeys?.includes(factKey));
      const existing = this.findOpenIncident({ caseType, reservationId, unitId, buildingId: w.resolveUnit(unitId)?.buildingId, scope: 'building' });
      if (existing) { if (currentFact) { this.handledFacts.add(factKey); (existing.factKeys ||= []).push(factKey); } return existing; }
      const sig = { id: this.id('SIG'), at, kind: 'clock', by: 'System', text: reason, refs: {}, unitId, reservationId };
      this.signals.push(sig);
      const inc = this.createIncident({ caseType, unitId, reservationId, signal: sig });
      inc.proactive = true;
      if (currentFact) { this.handledFacts.add(factKey); inc.factKeys = [factKey]; }
      inc.signalIds.push(sig.id);
      Object.assign(inc.cues, cues);
      this.log({ incidentId: inc.id, change: 'proactive', reason });
      this.reevaluate(inc, sig);
      opened.push(inc);
      return inc;
    };

    for (const f of this.facts) {
      currentFact = f;
      const tags = f.tags || [];
      if (tags.includes('low_lock_battery') && f.appliesTo.id) {
        const next = w.reservationOn(f.appliesTo.id, day) || w.nextArrival(f.appliesTo.id, day);
        if (next && next.arrivalDate <= localDay(addMin(at, 24 * 60))) proactive('lock_battery', f.appliesTo.id, next.resourceId, `${f.text} ${next.guest.fullName} arrives ${next.arrivalDate} — risk of a night lock-out`);
      }
      if (tags.includes('wrong_promise')) {
        const r = w.reservationById.get(f.appliesTo.id);
        if (r && r.departureDate >= day) proactive('amenity_broken', r.unitResourceId, r.resourceId, f.text);
      }
      if (tags.includes('double_booking')) proactive('double_booking', f.appliesTo.id, f.reservations[1], f.text);
      if (tags.includes('noise_complaint')) {
        const r = w.reservationOn(f.appliesTo.id, day);
        if (r) proactive('noise', f.appliesTo.id, r.resourceId, f.text);
      }
      if (tags.includes('planned_maintenance') && f.appliesTo.scope === 'building' && new Date(f.validUntil) > new Date(at)) {
        const units = w.unitsByBuilding.get(f.appliesTo.id) || [];
        for (const u of units) {
          const r = w.reservationOn(u.resourceId, day);
          if (r) proactive('heating_hot_water', u.resourceId, r.resourceId, `${f.text} Guest in-house: ${r.guest.fullName} (${u.profile.name}).`);
          for (const a of w.arrivalsOn(u.resourceId, day)) {
            const inc = this.incidents.find((i) => i.scope === 'building' && i.scopeId === f.appliesTo.id && i.status !== 'closed');
            if (inc && !inc.reservationIds.includes(a.resourceId)) {
              inc.reservationIds.push(a.resourceId); inc.unitIds.includes(u.resourceId) || inc.unitIds.push(u.resourceId);
              this.log({ incidentId: inc.id, change: 'guest_added_to_building_incident', reason: `${a.guest.fullName} arrives today in ${u.profile.name} (same building) — warn before arrival` });
              this.upsertTicket(inc, { key: `warn_arrival_${a.resourceId}`, team: 'guest_comm', title: `Warn ${a.guest.fullName} (arrives today, ${u.profile.name}) about the building issue`, priority: 'high', params: { reservationId: a.resourceId } }, 'Arriving guest affected by a building fact', null);
            }
          }
        }
      }
      if (tags.includes('door_code_change') && new Date(f.validFrom) > new Date(at) && new Date(f.validFrom) - new Date(at) < 7 * 86400000) {
        const changeDay = localDay(f.validFrom);
        const affected = w.raw.reservations.filter((r) => w.isActive(r) && w.resolveUnit(r.unitResourceId)?.propertyId === f.appliesTo.id && r.departureDate > changeDay && r.arrivalDate <= localDay(addMin(f.validFrom, 3 * 24 * 60)));
        if (affected.length) {
          const inc = proactive('door_code_change', affected[0].unitResourceId, affected[0].resourceId, `${f.text} Affected bookings: ${affected.map((r) => `${r.guest.fullName} ${r.arrivalDate}→${r.departureDate}`).join('; ')}`);
          for (const r of affected) if (!inc.reservationIds.includes(r.resourceId)) inc.reservationIds.push(r.resourceId);
        }
      }
      if ((tags.includes('kb_outdated') || tags.includes('contradiction')) && !this.alerts.some((a) => a.factId === f.id)) {
        const a = { factId: f.id, at, kind: tags.includes('kb_outdated') ? 'knowledge_outdated' : 'contradiction', text: f.text, knowledgeId: f.knowledgeId };
        this.alerts.push(a);
        this.emit('alert', { alert: a });
      }
    }
    return opened;
  }

  /** The snapshot's recent guest messages (last 24h) for the given situations, as signals in time order. */
  bootstrapSignals(situations = this.world.raw.situations) {
    const w = this.world;
    const since = addMin(w.snapshotAt, -24 * 60);
    const situationByRsv = new Map(situations.flatMap((s) => s.refs.reservationResourceIds.map((r) => [r, s.id])));
    const msgs = [];
    for (const conv of w.raw.conversations) {
      if (!situationByRsv.has(conv.reservationResourceId)) continue;
      for (const m of conv.messages) if (senderKind(m) === 'guest' && m.date >= since && m.date <= w.snapshotAt) msgs.push({ conv, m });
    }
    msgs.sort((a, b) => a.m.date.localeCompare(b.m.date));
    return msgs.map(({ conv, m }) => ({
      signal: { id: `MSG-${m.id.slice(0, 8)}`, at: m.date, kind: 'guest_message', by: 'guest', text: m.body, refs: { reservationResourceId: conv.reservationResourceId } },
      opts: { situationId: situationByRsv.get(conv.reservationResourceId) },
    }));
  }

  /** Bootstrap with the keyword classifier (sync). */
  bootstrap(situations = this.world.raw.situations) {
    for (const { signal, opts } of this.bootstrapSignals(situations)) this.ingest(signal, opts);
    this.now = this.world.snapshotAt;
    this.scan(this.world.snapshotAt);
  }

  /** Bootstrap through any (async) ingest function, e.g. the LLM understanding layer. */
  async bootstrapWith(ingestFn, situations = this.world.raw.situations) {
    for (const { signal, opts } of this.bootstrapSignals(situations)) await ingestFn(signal, opts);
    this.now = this.world.snapshotAt;
    this.scan(this.world.snapshotAt);
  }

  snapshot() {
    return { now: this.now, incidents: this.incidents, tickets: this.tickets, history: this.history, alerts: this.alerts };
  }
}

/**
 * The guest's recent chat in this app (their messages and our sent replies), oldest first, up to `at`.
 * Gives the LLM steps the context of short follow-ups ("and the wifi?", "what about tomorrow?").
 */
export function recentChat(engine, reservationId, at, n = 6) {
  if (!reservationId) return [];
  const atTs = new Date(at).getTime();
  const out = [];
  for (const s of engine.signals) if (s.kind === 'guest_message' && s.reservationId === reservationId && s.fromApp) out.push({ ts: new Date(s.at).getTime(), from: 'guest', text: s.text });
  for (const inc of engine.incidents) for (const m of inc.guestMessages) if (m.reservationId === reservationId && m.status === 'sent_auto') out.push({ ts: new Date(m.sentAt || m.at).getTime(), from: 'Arbio', text: m.text });
  const startTs = engine.chatStart?.[reservationId] ? new Date(engine.chatStart[reservationId]).getTime() : 0;
  return out.filter((m) => m.ts <= atTs && m.ts >= startTs).sort((a, b) => a.ts - b.ts).slice(-n)
    .map((m) => ({ at: local(new Date(m.ts).toISOString()), from: m.from, text: m.text.slice(0, 300) }));
}
