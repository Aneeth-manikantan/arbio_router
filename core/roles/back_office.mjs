// Back-office nodes: Guest Experience, Central Ops, FinOps, cleaning partner.
import { done, human, handoff, deliver, day, reservationOf, compensation, findReplacement, factsWith, waitUntil } from './common.mjs';

export const guestExperience = {
  id: 'guest_experience',
  skills: {
    /** Severity × duration from config; within limit → approve and hand payment to FinOps; above → senior + Finance. */
    compensation: (t, c) => {
      const { amount, basis } = compensation(c);
      const limit = c.cfg.nodes.guest_experience.limits.compensationEUR;
      if (!amount) return done(`No compensation due (${basis})`);
      if (amount > limit) return human('money_over_limit', `Proposed ${amount} EUR (${basis}) is above the ${limit} EUR limit — needs a senior person and Finance.`);
      return handoff([{ node: 'finops', key: 'execute_refund', title: `Refund ${amount} EUR`, data: { amount, basis } }], `Approved ${amount} EUR (${basis}) within the ${limit} EUR limit`);
    },
    /** A public review reply is drafted; publishing on Arbio's behalf needs a person. */
    review_response: (t, c) => human('public_statement', 'Approve the drafted public reply to the review (facts only, no amounts, no blame).', ['Drafted review reply from the case timeline']),
  },
};

export const centralOps = {
  id: 'central_ops',
  skills: {
    block_calendar: () => done('Blocked the flat in the calendar until the issue is confirmed fixed; next arrivals queued for relocation'),
    /** Double booking: move the later booking to the best free flat; tell the moved guest via Guest Communication. */
    relocate_booking: (t, c) => {
      const f = factsWith(c, 'double_booking')[0];
      const moved = f && c.world.reservationById.get(f.reservations[1]);
      const alt = moved && findReplacement(c.world, moved, moved.arrivalDate, moved.departureDate);
      if (!alt) return human('no_option_found', `No free flat for ${moved?.guest.fullName || 'the double-booked guest'} — decide cancellation with full refund.`);
      return handoff([{ node: 'guest_comm', key: 'tell_moved_guest', title: `Tell ${moved.guest.fullName}: moved to ${alt.unit.name}` }, { node: 'cleaning', key: 'move_cleaning', title: `Fix cleanings for both flats (${alt.unit.name})` }],
        `Moved ${moved.guest.fullName} (${moved.arrivalDate}→${moved.departureDate}) to ${alt.unit.name} (${['same building', 'same property', 'same city'][alt.rank]})`);
    },
    hold_and_move: (t) => handoff([{ node: 'guest_comm', key: 'tell_moved_guest', title: 'Offer the held flat to the guest' }, { node: 'cleaning', key: 'move_cleaning', title: 'Fix cleanings for both flats' }], `Held the flat (${t.title})`),
    extend_booking: (t) => handoff([{ node: 'cleaning', key: 'move_cleaning', title: 'Move the departure cleaning to the new end date' }, { node: 'finops', key: 'send_payment_link', title: 'Payment link for the extra nights' }], `Extended the booking (${t.title}) and removed the old departure cleaning`),
    reschedule_cleaning: (t) => handoff([{ node: 'cleaning', key: 'move_cleaning', title: t.title }], 'Calendar updated'),
  },
};

export const finops = {
  id: 'finops',
  skills: {
    execute_refund: async (t, c) => {
      const r = reservationOf(c);
      const msg = await deliver(c, { key: 'refund_done', text: `Hi ${r?.guest.firstName || 'there'}, we have refunded ${t.data?.amount ?? '?'} EUR to your original payment method for the trouble during your stay. It usually shows within 5 business days.` });
      if (c.incident.caseType === 'compensation') c.incident.fixConfirmed = true;
      return done(`Refund of ${t.data?.amount ?? '?'} EUR issued via the booking channel`, msg);
    },
    send_payment_link: (t, c) => done(`Payment link sent (${t.title})`),
    /** A damage claim needs evidence: wait for the cleaning partner's checkout photos; a claim is filed only if they show damage. */
    deposit_claim: (t, c) => {
      const r = reservationOf(c);
      const until = r?.departureDate ? new Date(`${r.departureDate}T18:00:00+01:00`).toISOString() : null;
      return waitUntil('cleaning', until, `Waiting for the cleaning partner's checkout photos${r?.departureDate ? ` (checkout ${r.departureDate})` : ''} — a claim is filed only if they show damage`);
    },
  },
};

export const cleaning = {
  id: 'cleaning',
  skills: {
    backup_key_return: () => done('Added "check the backup key is back" to the next cleaning job'),
    cleaner_return: (t, c) => done(`Dispatched ${c.dir.cleaningPartnerFor(c.incident.unitIds[0])} for a quick re-clean; guest gets a time`),
    bring_item: async (t, c) => {
      const { findItem, requestedItems } = await import('../support.mjs');
      const sig = c.signals.filter((s) => c.incident.signalIds.includes(s.id) && s.kind === 'guest_message').pop();
      const items = requestedItems(sig?.text || '');
      if (!items.length) return done('Created a delivery job before arrival');
      const found = items.map((it) => ({ it, hit: findItem(c.world, c.incident.unitIds[0], it.re) }));
      const actions = found.map(({ it, hit }) => (hit ? `${it.name}: ${hit.where === 'this flat' ? 'already in the flat' : `delivery job — from ${hit.where}`}` : `${it.name}: not in the building`));
      const missing = found.filter((f) => !f.hit).map((f) => f.it.name);
      if (missing.length) return handoff([{ node: 'pm', key: 'buy_item', title: `Buy/borrow ${missing.join(', ')} for arrival` }], ...actions);
      return done(...actions);
    },
    damage_check: (t) => handoff([{ node: 'finops', key: 'deposit_claim', title: 'Damage claim if the checkout photos show damage' }], 'Added a damage checklist with photos to the checkout cleaning'),
    move_cleaning: (t) => done(`Cleaning plan updated: ${t.title}`),
    /** Generic job for the partner (used by learned skills and rules): send the instruction, it is done at the next visit. */
    partner_job: (t, c) => done(`Job sent to ${c.dir.cleaningPartnerFor(c.incident.unitIds[0])}: ${t.title}`),
  },
};
