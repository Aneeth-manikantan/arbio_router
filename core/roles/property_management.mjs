// Property Management node: everything physical — technicians, building management, owners, visits.
// Contacts, limits and on-call people come from the directory (data), never from skill code.
import { local } from '../engine.mjs';
import { done, human, handoff, wait, isOpen, unitOf, factsWith, reservationOf } from './common.mjs';

const isUrgent = (t) => t.priority === 'urgent';

export const role = {
  id: 'pm',
  skills: {
    /**
     * Book a technician (params.specialty from the rule). Reachable + not urgent → request by email and wait.
     * Urgent outside the technician's normal hours → a person phones the emergency service.
     */
    book_technician: (t, c) => {
      const u = unitOf(c);
      const tech = c.dir.technicianFor(u.id, t.params?.specialty);
      if (!tech) return human('no_option_found', `No ${t.params?.specialty || ''} technician on file for ${u.cityName}. Find one and add them to people data.`);
      const limit = c.dir.ownerLimitFor(u.id);
      const quote = factsWith(c, 'repair_quote')[0];
      const context = [
        `${u.name}: ${c.incident.caseType.replace(/_/g, ' ')}`,
        c.incident.flags.includes('repeat_issue') ? 'repeat failure' : null,
        limit != null ? `owner wants a call before repairs over ${limit} EUR` : null,
        quote ? `existing quote: ${quote.text}` : null,
      ].filter(Boolean).join('; ');
      if (!isUrgent(t) && isOpen(tech.availability, c.now)) {
        return handoff([{ node: 'technician', key: 'technician_visit', title: `${tech.name}: visit ${u.name}`, data: { technician: tech.name } }], `Requested ${tech.name} by email (${context})`);
      }
      return human('phone_call_external', `Call ${tech.name} (${tech.availability}). ${context}. Agree a time; technicians must not promise guests dates or money.`, [`On call: ${c.dir.onCall(c.dir.pmTeamFor(u.id), u.id) || 'PM on duty'}`]);
    },

    /** Building management runs central systems. Not urgent → written request + wait; urgent → phone their emergency line. */
    contact_building_mgmt: (t, c) => {
      const u = unitOf(c);
      const bm = c.dir.buildingManagementFor(u.id);
      if (!bm) return human('no_option_found', `No building management contact for ${u.name} — find it and add it to the property contacts.`);
      const known = factsWith(c, 'planned_maintenance')[0];
      if (!isUrgent(t)) return handoff([{ node: 'building_mgmt', key: 'building_mgmt_request', title: `Ask ${bm.name.split(',')[0]} for ETA / plan`, data: { contact: bm.name } }], `Emailed building management (${bm.name})${known ? ` referencing: ${known.text}` : ''}`);
      return human('phone_call_external', `Call building management ${bm.name}${bm.emergency ? ` — ${bm.emergency}` : ''}. Ask for ETA and an emergency plan; log every call. No plan within 60 min → PM lead decides on spending or a move.`);
    },

    /** Emergency: a person calls the guest right away; contacts are pre-filled so nobody has to look them up. */
    emergency_response: (t, c) => {
      const u = unitOf(c);
      const r = c.world.reservationById.get(c.incident.originReservationId || c.incident.reservationIds[0]);
      const bm = c.dir.buildingManagementFor(u.id);
      const owner = c.dir.ownerFor(u.id);
      return human('safety', `Call ${r?.guest.fullName || 'the guest'} now${r?.guest.phone ? ` (${r.guest.phone})` : ''}: make sure everyone is safe and 112 has been called. Then alert ${bm ? `building management ${bm.name}${bm.emergency ? ` — ${bm.emergency}` : ''}` : 'building management'} and ${owner ? `the owner ${owner.name || owner}` : 'the owner'}.`, ['Safety message with 112 already sent to the guest', `On call: ${c.dir.onCall(c.dir.pmTeamFor(u.id), u.id) || 'PM on duty'}`]);
    },

    /** Physical jobs that need a person on site (battery swap, safety device, inspection). Pre-fills who is on call. */
    replace_lock_battery: (t, c) => {
      const u = unitOf(c);
      const next = c.world.nextArrival(u.id, local(c.now).slice(0, 10));
      return human('physical_presence', `Replace the smart-lock batteries in ${u.name}${next ? ` before ${next.guest.fullName} arrives (${next.arrivalDate} ${next.checkInTime || ''})` : ''}.`, [`On call: ${c.dir.onCall(c.dir.pmTeamFor(u.id), u.id) || 'PM on duty'}`]);
    },
    replace_safety_device: (t, c) => {
      const u = unitOf(c);
      const spare = c.dir.spareFor(u.id, /detector|smoke/i);
      return human('physical_presence', `Replace the ${t.params?.device || 'safety device'} in ${u.name} before the next guest (legal requirement).${spare ? ` Spare: ${spare}` : ' No spare on file — buy one.'}`, [`On call: ${c.dir.onCall(c.dir.pmTeamFor(u.id), u.id) || 'PM on duty'}`]);
    },
    site_inspection: (t, c) => {
      const u = unitOf(c);
      return human('physical_presence', `Visit ${u.name}: document ${t.params?.what || c.incident.caseType.replace(/_/g, ' ')} with photos for the repair decision and the owner conversation.`);
    },

    /** Evidence pack for owner talks: history facts + repair jobs + guest photos — compiled automatically. */
    compile_evidence: (t, c) => {
      const u = unitOf(c);
      const history = c.facts.filter((f) => /history|repeat|mould|complaint/.test((f.tags || []).join())).map((f) => f.text);
      const jobs = (c.world.jobsByUnit.get(u.id) || []).filter((j) => j.department === 'maintenance').map((j) => `${j.scheduledDate} ${j.name}`);
      return done(`Evidence pack for ${u.name}: ${history.length} history fact(s), ${jobs.length} repair job(s), guest photos attached`);
    },

    /** Owner consent (written) — drafted and sent automatically; the owner node waits for the reply. */
    owner_consent: (t, c) => {
      const u = unitOf(c);
      const owner = c.dir.ownerFor(u.id);
      const quote = factsWith(c, 'repair_quote')[0];
      if (!owner) return human('no_option_found', `No owner contact on file for ${u.name}.`);
      return handoff([{ node: 'owner', key: 'owner_request', title: `Written consent from ${owner.name.split(',')[0]}${quote?.amountEUR ? ` for ${quote.amountEUR} EUR` : ''}`, data: { owner: owner.name } }],
        `Sent written consent request to ${owner.name.split(',')[0]}${quote ? ` (quote: ${quote.text})` : ''}, with repair history and guest impact`);
    },
    tell_owner: (t, c) => {
      const owner = c.dir.ownerFor(unitOf(c).id);
      return owner ? handoff([{ node: 'owner', key: 'owner_request', title: `Inform ${owner.name.split(',')[0]} before anyone enters`, data: { owner: owner.name } }], `Informed the owner (${owner.name.split(',')[0]}) in writing`) : human('no_option_found', 'No owner contact on file.');
    },
    /** Statements to third parties are drafted automatically; sending a statement on Arbio's behalf needs a person. */
    statement_building_mgmt: (t, c) => human('public_statement', `Review and send the drafted statement to building management and the owner. Draft covers: what happened, guest warned in writing, damage check booked at checkout.`, ['Drafted statement']),

    /** Standard repair job (HOW_WE_WORK §7): closest type, description, priority, due date; technician by specialty from data. */
    repair_job: (t, c) => {
      const u = unitOf(c);
      const sig = c.signals.filter((x) => c.incident.signalIds.includes(x.id) && x.kind === 'guest_message').pop();
      const text = (sig?.text || '').toLowerCase();
      const specialty = /tv|light|socket|power|electric|strom/.test(text) ? 'electric' : /wash|dish|fridge|oven|dryer|machine/.test(text) ? 'appliance' : /water|leak|tap|toilet|drain|shower/.test(text) ? 'plumbing' : 'appliance';
      const tech = c.dir.technicianFor(u.id, specialty);
      const urgent = ['urgent', 'high'].includes(t.priority);
      return done(`Repair job created for ${u.name}: "${sig?.text?.slice(0, 80) || c.incident.caseType}" (${specialty}, ${urgent ? 'next day' : 'after the guest leaves unless the guest needs it'})`, tech ? `Suggested technician: ${tech.name}` : 'No technician on file for this specialty');
    },
    wifi_repair: (t, c) => {
      if (c.incident.cues.providerOutage) return done('Provider outage — no repair job needed');
      return done('Checked the provider status page; created repair job "check line and router" for the next working day');
    },
    buy_item: (t, c) => done(`Ordered for delivery before arrival (petty cash): ${t.title.replace(/^Buy\/borrow /, '')}`),

    /** Technician reported back → verify with the guest before the repair job is closed. */
    verify_repair: (t, c) => handoff([{ node: 'guest_comm', key: 'confirm_close', title: 'Ask the guest to confirm the fix' }], 'Repair reported done — asked Guest Communication to confirm with the guest before closing'),
  },
};
