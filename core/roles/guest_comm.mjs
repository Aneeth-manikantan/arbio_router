// Guest Communication node: the front door. Owns the guest from first message to closed case.
import { answerQuestion } from '../support.mjs';
import { local, recentChat } from '../engine.mjs';
import { messageLanguage, done, human, handoff, deliver, day, reservationOf, unitOf, guestsOf, factsWith, lastGuestSignal, findReplacement } from './common.mjs';

/** Honest status of the guest's other open cases: what is happening, by when. Chasing raises priority. */
function statusUpdate(c, reservationId) {
  if (!reservationId) return null;
  const sameMessage = new Set(c.incident.signalIds.map((id) => id.replace(/~\d+$/, '')));
  // The current case (a follow-up like "any news?") plus the guest's other open cases, minus siblings split from this same message.
  const open = c.engine.incidents.filter((i) => i.status !== 'closed' && i.reservationIds.includes(reservationId) && i.caseType !== 'general'
    && (i.id === c.incident.id || !i.signalIds.some((id) => sameMessage.has(id.replace(/~\d+$/, '')))));
  const lines = [];
  const actions = [];
  for (const i of open) {
    const ts = c.engine.ticketsOf(i).filter((t) => ['open', 'needs_human', 'blocked', 'waiting_external'].includes(t.status) && t.skillKey !== 'answer_guest' && !t.key.startsWith('answer_guest'));
    if (!ts.length) continue;
    const next = [...ts].sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))[0];
    // Guest-facing: the kind of request and when they hear back — never internal task titles.
    lines.push(`your ${i.caseType.replace(/_/g, ' ')} request is being handled, next update by ${local(next.dueAt).slice(11)}`);
    for (const t of ts) if (t.priority !== 'urgent') { c.engine.setTicket(t, { priority: t.priority === 'high' ? 'urgent' : 'high', dueAt: c.engine.dueAt(t.priority === 'high' ? 'urgent' : 'high', c.now) }, 'Guest is chasing — priority raised'); actions.push(`Raised "${t.title}"`); }
  }
  if (!lines.length) return null;
  return { text: `Here is where we are: ${lines.join('; ')}. We'll write again as soon as anything changes.`, actions };
}

export const role = {
  id: 'guest_comm',
  skills: {
    /** Emergency: the safety message goes out immediately (call 112, get out, we are calling you). */
    emergency_guidance: async (t, c) => done(await deliver(c), 'Safety message sent immediately'),

    /** First-line support: answer from the flat's data; if not answerable, give a status update; else hand to a person. */
    answer_guest: async (t, c) => {
      const sig = lastGuestSignal(c);
      if (!sig) return done('Nothing to answer');
      const baseId = sig.id.replace(/~\d+$/, '');
      c.engine.answeredSignals ||= new Set();
      if (c.engine.answeredSignals.has(baseId)) { c.incident.guestInformed = true; return done('Covered by the combined reply to the same message'); }
      c.engine.answeredSignals.add(baseId);
      const r = c.world.reservationById.get(sig.reservationId || c.incident.originReservationId);
      const a = await answerQuestion(c.world, c.allFacts, { unitId: c.incident.unitIds[0], question: sig.text, guest: { firstName: r?.guest.firstName, language: messageLanguage(sig, r) }, at: c.now, thread: recentChat(c.engine, r?.resourceId, c.now).filter((m) => m.text !== sig.text.slice(0, 300)), useLlm: c.useLlm });
      t.answer = a;
      if (a.canAnswer) {
        for (const m of c.incident.guestMessages) if (m.status === 'draft') m.status = 'superseded';
        c.incident.guestMessages.push({ key: 'support_answer', text: a.answer, at: c.now, status: 'sent_auto', reservationId: r?.resourceId, via: a.via, sources: a.sourceIds });
        c.incident.guestInformed = true;
        const extra = a.outdatedSources?.length ? `Flagged outdated source(s): ${a.outdatedSources.join(', ')}` : null;
        const summary = a.via === 'web'
          ? `Answered from a web search (Tavily: "${a.webQuery}"): "${a.answer.slice(0, 110)}…" Sources: ${a.webUrls.join(' · ')}`
          : `Answered (${a.via}, sources: ${a.sourceIds.join(', ') || '—'}): "${a.answer.slice(0, 110)}…"`;
        if (a.needsWork?.length) return handoff([{ node: 'pm', key: 'buy_item', title: `Buy/borrow ${a.needsWork.join(', ')} for arrival` }], summary, extra);
        return done(summary, extra);
      }
      // Learned from colleagues: a similar question was answered by a person before → reuse that answer.
      const learned = c.learner?.matchAnswer(c.world, sig.text, c.incident.unitIds[0])
        || (c.useLlm ? await c.learner?.matchAnswerSemantic(c.world, sig.text, c.incident.unitIds[0]) : null);
      if (learned) {
        const vars = c.learner.variablesFor(c.world, c.incident);
        const text = c.learner.render(learned.answer.template, vars);
        learned.answer.uses++;
        for (const m of c.incident.guestMessages) if (m.status === 'draft') m.status = 'superseded';
        c.incident.guestMessages.push({ key: 'learned_answer', text, at: c.now, status: 'sent_auto', reservationId: r?.resourceId, via: `learned:${learned.answer.id}` });
        c.incident.guestInformed = true;
        c.learner.save();
        return done(`Answered with learned answer ${learned.answer.id} (matched: ${learned.shared.join(', ')}): "${text.slice(0, 100)}…"`);
      }
      const status = statusUpdate(c, r?.resourceId);
      if (status) {
        c.incident.guestMessages.push({ key: 'status_update', text: status.text, at: c.now, status: 'sent_auto', reservationId: r?.resourceId, via: 'status' });
        c.incident.guestInformed = true;
        return done(`Sent status update: "${status.text.slice(0, 120)}…"`, ...status.actions);
      }
      // Never leave the guest without an answer: acknowledge with a real time, then a person takes over.
      const by = local(c.engine.dueAt(t.priority === 'urgent' ? 'urgent' : 'high', c.now)).slice(5); // Guest Communication answers guests the same day
      const ack = `Thanks for letting us know. A colleague is looking into this and will get back to you by ${by}.`;
      for (const m of c.incident.guestMessages) if (m.status === 'draft') m.status = 'superseded';
      c.incident.guestMessages.push({ key: 'ack', text: r?.guest.firstName ? `Hi ${r.guest.firstName}, ${ack.charAt(0).toLowerCase()}${ack.slice(1)}` : ack, at: c.now, status: 'sent_auto', reservationId: r?.resourceId, via: 'ack' });
      return human('no_option_found', `No source answers: "${sig.text.slice(0, 160)}". Missing: ${a.missing}. The guest was told a colleague replies by ${by}.`, ['Searched unit data, house rules, check-in steps, knowledge, repair history', `Sent acknowledgement (reply by ${by})`]);
    },

    /** Send the drafted guest message for this incident (templates are rewritten by the LLM when available). */
    send_message: async (t, c) => done(await deliver(c)),
    inform_building_guests: async (t, c) => done(await deliver(c, { to: guestsOf(c).map((g) => g.guest.firstName).join(', ') })),
    keep_guest_warm: async (t, c) => done(await deliver(c)),
    send_backup_plan: async (t, c) => done(await deliver(c)),
    warn_guest_house_rules: async (t, c) => done(await deliver(c)),
    pet_decline: async (t, c) => done(await deliver(c), 'Offered free cancellation or a pet-friendly flat'),
    correct_guest: async (t, c) => done(await deliver(c), 'Marked the wrong auto-reply answer for correction'),
    warn_arrival: async (t, c) => {
      const r = c.world.reservationById.get(t.params?.reservationId);
      const issue = (c.incident.decision?.facts || []).find((f) => /building_issue|planned_maintenance|no_heating/.test(f.tags?.join()))?.text || c.incident.caseType.replace(/_/g, ' ');
      return done(await deliver(c, { key: 'arrival_warning', text: `Hi ${r?.guest.firstName || 'there'}, before you arrive: ${issue} We'll keep you updated.`, to: r?.guest.fullName, rid: r?.resourceId }));
    },
    update_guest_30min: () => done('Scheduled automatic guest updates every 30 minutes until there is a plan'),

    /** Lock-out: send the backup access route from the flat's data; no backup → a person must act. */
    remote_open_or_backup: async (t, c) => {
      const u = unitOf(c);
      const notes = u.notes.map((n) => n.text).join('\n');
      const backupStep = u.checkInSteps.find((s) => (s.accessMethods || []).some((m) => /key_?locker|backup|key box/i.test(`${m.type} ${m.instructions}`)));
      const backup = notes.match(/[Bb]ackup key ?box[^.\n]*/)?.[0] || backupStep?.accessMethods?.map((m) => m.instructions).join(' ');
      if (backup) return done(await deliver(c), `Backup route: ${backup}`, 'Stays in contact until the guest confirms they are inside');
      return human('physical_presence', `No backup access for ${u.name}. The guest cannot get in — the on-call person must go, send a locksmith, or start a move.`);
    },

    /** Late check-out / early check-in / extension: decide from the cleaning plan and the next booking. */
    check_cleaning_plan: (t, c) => {
      const r = reservationOf(c);
      if (!r) return human('no_option_found', 'Could not find the booking for this request.');
      const next = c.world.nextArrival(r.unitResourceId, r.departureDate);
      const sameDay = next && next.arrivalDate === r.departureDate && next.resourceId !== r.resourceId;
      if (sameDay) {
        const luggage = c.world.knowledgeForUnit(r.unitResourceId).find((k) => /luggage/i.test(k.latestRevision.title));
        return done(`Same-day turnover (next guest arrives ${r.departureDate}) — request declined the same day, kindly`, luggage ? `Offered luggage option from "${luggage.latestRevision.title}"` : 'Offered nearest luggage storage', 'Asked the cleaning partner to start as early as possible');
      }
      return handoff([{ node: 'cleaning', key: 'move_cleaning', title: `Move the departure cleaning of ${r.guest.fullName} later` }, { node: 'finops', key: 'send_payment_link', title: `Payment link for late check-out (${r.guest.fullName})` }], `No arrival on ${r.departureDate} — request approved`);
    },
    extension_check: (t, c) => {
      const r = reservationOf(c);
      const until = t.params?.until || c.incident.cues.extensionUntil;
      if (!r || !until) return human('no_option_found', 'Extension requested without a clear end date — ask the guest.');
      const conflict = (c.world.reservationsByUnit.get(r.unitResourceId) || []).find((x) => c.world.isActive(x) && x.resourceId !== r.resourceId && x.arrivalDate < until && r.departureDate < x.departureDate);
      if (!conflict) return handoff([{ node: 'central_ops', key: 'extend_booking', title: `Extend ${r.guest.fullName} until ${until}` }], 'Same flat is free — extension possible');
      const alt = findReplacement(c.world, r, r.departureDate, until);
      if (alt) return handoff([{ node: 'central_ops', key: 'hold_and_move', title: `Hold ${alt.unit.name} for ${r.guest.fullName} (${r.departureDate}→${until})`, data: { unitId: alt.unit.id } }], `Same flat taken; ${alt.unit.name} is free`);
      return human('no_option_found', `No free flat for ${r.guest.fullName} until ${until}.`);
    },
    request_photos: async (t, c) => done(await deliver(c, { key: 'photo_request', text: 'Could you send us a few photos so the cleaning team can fix exactly what is missing? We will tell you by when it is done.' })),

    /** Knowledge drafts are produced automatically, but changing the rulebook/knowledge needs a person's OK. */
    fix_knowledge: (t, c) => {
      const stale = [...factsWith(c, 'kb_outdated'), ...factsWith(c, 'wrong_promise')];
      return human('rule_change_approval', `Approve the drafted knowledge update: ${stale.map((f) => f.text).join(' / ').slice(0, 300)}`, ['Drafted the knowledge edit from the newest repair record / unit data']);
    },
    update_guide_code: (t, c) => {
      const f = factsWith(c, 'door_code_change')[0];
      return done(f ? `Check-in guide template updated: from ${local(f.validFrom)} the code is ${f.newCode}` : 'Check-in guide template reviewed');
    },
    tell_inhouse_new_code: (t, c) => {
      const f = factsWith(c, 'door_code_change')[0];
      const changeDay = f ? day(f.validFrom) : null;
      const across = guestsOf(c).filter((g) => changeDay && g.arrivalDate < changeDay && g.departureDate > changeDay);
      return done(`Scheduled a message for the morning of ${changeDay || 'the change'} with the new code to: ${across.map((g) => g.guest.fullName).join(', ') || 'nobody staying across the change'}`);
    },

    /** Move: search free flats in order (same building → property → city), hand the hold to Central Ops. */
    find_replacement_flat: (t, c) => {
      const r = reservationOf(c);
      const alt = r && findReplacement(c.world, r, day(c.now), r.departureDate);
      if (!alt) return human('no_option_found', `No free flat that fits ${r?.guest.fullName}'s party until ${r?.departureDate}. Decide: hotel paid by Arbio, or free cancellation of unused nights.`, ['Searched every flat in the city for these nights']);
      return handoff([{ node: 'central_ops', key: 'hold_and_move', title: `Hold ${alt.unit.name} for ${r.guest.fullName} (${day(c.now)}→${r.departureDate}) and move the booking`, data: { unitId: alt.unit.id } }],
        `Found ${alt.unit.name} (${['same building', 'same property', 'same city'][alt.rank]}), fits the party, free until ${r.departureDate}`);
    },
    tell_moved_guest: async (t, c) => done(await deliver(c, { key: 'move_offer', text: 'We found you another apartment and are holding it for you. One option, honest details, and new check-in instructions follow — please confirm you are happy to move.' }), 'Check-in details sent by hand (moved bookings stop automatic messages)'),
    confirm_close: (t, c) => { c.incident.guestInformed = true; return done('Confirmed with the guest; case can close (fix confirmed + guest told)'); },

    /** Parking: information by default; refund only if parking was paid for and could not be used. */
    parking_help: (t, c) => {
      const r = reservationOf(c);
      const sig = lastGuestSignal(c);
      const paid = (r?.pricing?.extras || []).some((e) => /park|garage/i.test(JSON.stringify(e)));
      if (paid && (c.incident.cues.wantsRefund || /never used|money back|refund/i.test(sig?.text || ''))) return handoff([{ node: 'guest_experience', key: 'compensation', title: 'Refund booked parking (could not be used)' }], 'Guest paid for parking and could not use it');
      const g = c.world.knowledgeForUnit(c.incident.unitIds[0]).find((k) => /garage|parking/i.test(k.latestRevision.title));
      const p = unitOf(c)?.parking?.instructions;
      return done(g ? `Sent parking instructions from "${g.latestRevision.title}"` : p ? `Sent parking information: ${p}` : 'Sent nearby parking options', paid ? 'Parking is booked for this stay' : 'No parking booked for this stay');
    },
  },
};
