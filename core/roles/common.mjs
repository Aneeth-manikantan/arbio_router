// Shared helpers for role skills. A skill returns one outcome:
//   auto     — done by the node itself
//   handoff  — done, plus sub-task(s) for neighbour node(s)
//   wait     — request sent to an external party; the task waits for their answer (a later signal completes it)
//   human    — a person is needed, for one of the reasons in nodes.json → humanRequired, with a ready brief
import { local, recentChat } from '../engine.mjs';
import { structured } from '../llm.mjs';
import { GUEST_REPLY } from '../prompts.mjs';

export const done = (...actions) => ({ outcome: 'auto', actions: actions.filter(Boolean) });
export const human = (reason, brief, actions = []) => ({ outcome: 'human', reason, brief, actions });
export const handoff = (handoffs, ...actions) => ({ outcome: 'handoff', handoffs, actions: actions.filter(Boolean) });
export const wait = (party, ...actions) => ({ outcome: 'wait', party, actions: actions.filter(Boolean) });
/** Wait for a party until a known moment (e.g. the guest's checkout) instead of the default chase time. */
export const waitUntil = (party, until, ...actions) => ({ outcome: 'wait', party, until, actions: actions.filter(Boolean) });

/** Reply in the language the guest wrote in (detected by the classifier); fall back to the booking profile. */
// The language of the guest's own message; English when they haven't written (e.g. proactive messages).
export const messageLanguage = (sig, r) => (sig?.classified?.language && sig.classified.language !== 'other' ? sig.classified.language : 'en');

export const day = (iso) => local(iso).slice(0, 10);
export const nights = (r) => Math.max(1, Math.round((new Date(r.departureDate) - new Date(r.arrivalDate)) / 86400000));
export const nightlyRate = (r) => r?.pricing?.nightlyRate || (r ? r.totalPrice / nights(r) : 0);

export const reservationOf = (c) => c.world.reservationById.get(c.incident.originReservationId || c.incident.reservationIds[0]);
export const unitOf = (c) => c.world.resolveUnit(c.incident.unitIds[0]);
export const guestsOf = (c) => c.incident.reservationIds.map((id) => c.world.reservationById.get(id)).filter(Boolean);
export const factsWith = (c, tag) => c.facts.filter((f) => (f.tags || []).includes(tag));

export function lastGuestSignal(c) {
  const sigs = c.incident.signalIds.map((id) => c.signals.find((s) => s.id === id)).filter((s) => s && s.kind === 'guest_message');
  return sigs[sigs.length - 1];
}

/** Opening hours from free text like "Mon to Fri 07:00 to 16:00", "Every day 10:00 to 18:00", "Weekdays". */
export function isOpen(availability = '', at) {
  if (!availability) return true;
  const d = new Date(new Date(at).getTime() + 3600000);
  const dow = d.getUTCDay(); // 0 Sun
  const hm = d.getUTCHours() + d.getUTCMinutes() / 60;
  const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
  const segments = availability.split(/[.,;]/);
  let any = false;
  for (const seg of segments) {
    const s = seg.toLowerCase();
    let days = null;
    const range = s.match(/(mon|tue|wed|thu|fri|sat|sun)\w* to (mon|tue|wed|thu|fri|sat|sun)/);
    if (range) { const a = DAYS[range[1]], b = DAYS[range[2]]; days = []; for (let i = a; ; i = (i + 1) % 7) { days.push(i); if (i === b) break; } }
    else if (/every day|daily/.test(s)) days = [0, 1, 2, 3, 4, 5, 6];
    else if (/weekdays/.test(s)) days = [1, 2, 3, 4, 5];
    else if (/weekends?/.test(s)) days = [0, 6];
    else { const single = s.match(/\b(mon|tue|wed|thu|fri|sat|sun)\b/); if (single) days = [DAYS[single[1]]]; }
    if (!days) continue;
    any = true;
    const t = s.match(/(\d{1,2}):(\d{2}) to (\d{1,2}):(\d{2})/);
    const inDay = days.includes(dow);
    const inHours = !t || (hm >= +t[1] + t[2] / 60 && hm < +t[3] + t[4] / 60);
    if (inDay && inHours) return true;
  }
  return !any; // unknown format → assume reachable
}

/**
 * Deliver a guest message. The engine drafts it from a template; if the LLM is on, the GUEST_REPLY prompt rewrites it
 * in the guest's language using the decision + facts. The message is recorded on the incident (state).
 */
export async function deliver(c, { text, key, to, rid } = {}) {
  const draft = text ? { key: key || 'message', text, at: c.now, status: 'draft' } : c.incident.guestMessages.filter((m) => m.status === 'draft').pop();
  if (!draft) return null;
  if (!c.incident.guestMessages.includes(draft)) c.incident.guestMessages.push(draft);
  const r = rid ? c.world.reservationById.get(rid) : reservationOf(c);
  if (rid) draft.reservationId = rid;
  if (c.useLlm && r) {
    const template = draft.text;
    try {
      // Only this recipient's own message counts (never answer guest A's words in a message to guest B).
      const last = lastGuestSignal(c);
      const sig = last && last.reservationId === r.resourceId ? last : null;
      const thread = recentChat(c.engine, r.resourceId, c.now);
      if (sig && !thread.some((m) => m.from === 'guest' && m.text === sig.text.slice(0, 300))) thread.push({ at: local(sig.at), from: 'guest', text: sig.text });
      const ts = c.engine.ticketsOf(c.incident);
      const doneList = ts.filter((t) => t.status === 'done').flatMap((t) => t.actions || [t.title]).filter((a) => !/^Sent/.test(a));
      // Only work that is really moving is "in progress". A task where no option was found is not mentioned at all.
      const inProgress = ts.filter((t) => ['open', 'waiting_external', 'blocked'].includes(t.status) || (t.status === 'needs_human' && t.humanReason !== 'no_option_found'))
        .map((t) => (t.status === 'needs_human' ? `a colleague is taking care of: ${t.title.toLowerCase()}` : t.title));
      const offers = (c.incident.offers || []).map((o) => o.replace(/_/g, ' '));
      const res = await structured({
        system: GUEST_REPLY.system,
        schema: GUEST_REPLY.schema,
        user: GUEST_REPLY.user({
          guest: { firstName: r.guest.firstName, language: messageLanguage(sig, r), channel: r.channelName, stay: `${r.arrivalDate}→${r.departureDate}` },
          facts: (c.incident.decision?.facts || []).map((f) => f.text).slice(0, 8),
          thread, template, doneList, inProgress, offers,
        }),
      });
      const guard = checkPromises(res.data, { template, doneList, offers });
      if (guard.ok) { draft.text = res.data.message; draft.via = 'llm'; }
      else { draft.text = template; draft.guardRejected = guard.reason; }
    } catch (e) {
      draft.text = template;
      draft.llmError = e.message;
    }
  }
  // A newer message replaces any older unsent draft on this incident (no stale drafts left behind).
  for (const m of c.incident.guestMessages) if (m !== draft && m.status === 'draft') { m.status = 'superseded'; m.supersededBy = draft.key; }
  draft.status = 'sent_auto';
  draft.sentAt = c.now;
  draft.reservationId ||= r?.resourceId;
  c.incident.guestInformed = true;
  return `Sent to ${to || r?.guest.firstName || 'guest'}${draft.via ? ' (LLM-written)' : draft.guardRejected ? ' (template; LLM draft rejected: ' + draft.guardRejected + ')' : ''}: "${draft.text.slice(0, 100)}${draft.text.length > 100 ? '…' : ''}"`;
}

/**
 * Guard: every time, number or amount the LLM put into the message must exist in the approved material.
 * Anything else is an invented commitment → reject and send the template instead.
 */
export function checkPromises(out, { template, doneList, offers }) {
  const approved = `${template} ${doneList.join(' ')} ${offers.join(' ')}`.toLowerCase();
  const tokens = (str) => (str.match(/\b\d{1,2}[:.]\d{2}\b|\b\d+(?:[.,]\d+)?\s?(?:eur|€|%|days?|weeks?|hours?|minutes?|tage|wochen|giorni|días)\b/gi) || []).map((x) => x.toLowerCase().replace(',', '.'));
  const invented = tokens(`${out.message} ${(out.promises || []).join(' ')}`).filter((tok) => !approved.includes(tok) && !approved.includes(tok.replace('.', ':')));
  if (invented.length) return { ok: false, reason: `invented ${[...new Set(invented)].join(', ')}` };
  if (/\bfinal\b|nothing more|no further|endgültig|definitiv/i.test(out.message) && !/final/i.test(approved)) return { ok: false, reason: 'claims a final decision' };
  return { ok: true };
}

/** Free flats for given nights, ranked: same building, same property, same city; fits the party. */
export function findReplacement(world, r, fromDay, toDay) {
  const home = world.resolveUnit(r.unitResourceId);
  const party = (r.guest.composition?.adults || 1) + (r.guest.composition?.children || 0);
  const free = (u) => !(world.reservationsByUnit.get(u.resourceId) || []).some((x) => world.isActive(x) && x.resourceId !== r.resourceId && x.arrivalDate < toDay && fromDay < x.departureDate);
  return world.raw.units
    .filter((u) => u.resourceId !== r.unitResourceId && (u.maxOccupancy || 0) >= party && free(u))
    .map((u) => world.resolveUnit(u.resourceId))
    .filter((u) => u.cityId === home.cityId)
    .map((u) => ({ unit: u, rank: u.buildingId === home.buildingId ? 0 : u.propertyId === home.propertyId ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank)[0] || null;
}

/** Compensation from config: share of nightly rate × affected nights, by severity of the (past) case. */
export function compensation(c) {
  const cfg = c.cfg.compensation;
  const inc = c.incident;
  const r = reservationOf(c);
  if (!r) return { amount: 0, basis: 'no booking' };
  const caseKey = inc.cues.pastIssue || (inc.caseType === 'compensation' ? inc.cues.aboutCase : inc.caseType) || inc.caseType;
  const sev = cfg.byCase[caseKey] || 'medium';
  const rate = nightlyRate(r);
  if (sev === 'full_refund_remaining') {
    const left = Math.max(1, Math.round((new Date(r.departureDate) - new Date(day(c.now))) / 86400000));
    return { amount: Math.round(rate * left), basis: `${left} remaining night(s) × ${Math.round(rate)} EUR` };
  }
  if (sev === 'full_extra') {
    const extra = (r.pricing?.extras || []).find((e) => /park|garage/i.test(JSON.stringify(e)));
    const amt = extra ? Number(extra.amount ?? extra.price ?? extra.total ?? 0) : 0;
    return { amount: Math.round(amt), basis: extra ? 'booked extra refunded' : 'no paid extra found' };
  }
  const pct = cfg.pctPerNight[sev];
  const affected = Math.max(1, inc.cues.affectedNights || 1);
  return { amount: Math.round(rate * pct * affected), basis: `${affected} night(s) × ${Math.round(rate)} EUR × ${Math.round(pct * 100)}% (${sev})` };
}
