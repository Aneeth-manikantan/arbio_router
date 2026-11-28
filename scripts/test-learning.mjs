// Learning loop demo: people resolve escalated tickets, the network learns answers, skills and rules,
// and handles the next similar case on its own. New messages, not from the data pack.
// Usage: node scripts/test-learning.mjs [--no-llm] [--persist]   (--persist writes learned/learned.json)
import { loadWorld } from '../core/world.mjs';
import { Engine, local } from '../core/engine.mjs';
import { Network } from '../core/network.mjs';
import { ingestSmart } from '../core/understand.mjs';
import { buildFacts } from '../core/facts.mjs';
import { llmAvailable } from '../core/llm.mjs';

const args = process.argv.slice(2);
if (args.includes('--no-llm')) process.env.LLM_OFF = '1';
const world = loadWorld();
const engine = new Engine(world, { facts: buildFacts(world), now: '2026-11-28T09:00:00+01:00' });
const net = new Network(engine, undefined, { useLlm: llmAvailable(), persistLearning: args.includes('--persist') });
const L = net.learner;

const hr = (t) => console.log(`\n${'━'.repeat(100)}\n${t}`);
const guest = (rsv, at, text) => ({ at, kind: 'guest_message', by: 'guest', text, refs: { reservationResourceId: rsv } });
const humanTickets = () => engine.tickets.filter((t) => t.status === 'needs_human');
const show = (label) => {
  const open = humanTickets();
  console.log(`  ${label}: ${open.length ? open.map((t) => `👤 [${t.teamName}] ${t.title} — ${t.humanReason}`).join('\n            ') : 'no human needed'}`);
};
const lastMsg = (rsv) => engine.incidents.filter((i) => i.reservationIds.includes(rsv)).flatMap((i) => i.guestMessages).filter((m) => m.status === 'sent_auto').pop();
async function step(sig) {
  await ingestSmart(engine, sig);
  await net.process();
}
async function resolve(ticket, resolution) {
  const r = await net.completeByHuman(ticket.id, resolution);
  console.log(`  ✋ person resolved ${ticket.id} (${ticket.key})${resolution.teach ? ' and marked it "do this automatically next time"' : ''}`);
  for (const l of r.learning.learned) console.log(`     → ${l.kind === 'pending' ? l.note : `learned ${l.kind} ${l.item.id} [${l.item.status}]${l.item.template ? `: "${l.item.template.slice(0, 90)}…"` : ''}${l.item.because ? ` — ${l.item.because}` : ''}`}`);
}

// ─── A. Learned ANSWER (needs 2 examples) ─────────────────────────────────────────────
hr('A. A question no data source answers → people answer twice → the network answers the third time');
await step(guest('rsv-c3c3c18f9dec', '2026-11-28T09:10:00+01:00', 'Is there a gym nearby? I would like to work out before my calls.'));
show('Henrik asks about a gym');
await resolve(humanTickets().find((t) => t.key === 'answer_guest'), { actions: [{ type: 'message', text: 'Hi Henrik, the closest gym is FitHaus on Sonnenallee, about 6 minutes on foot, open from 06:00. Day passes are 12 EUR.' }] });

await step(guest('rsv-7d4f21c4d58c', '2026-11-28T15:40:00+01:00', 'Hola! Do you know a gym or fitness studio close to the apartment?'));
show('Carlos asks the same thing, worded differently');
await resolve(humanTickets().find((t) => t.key === 'answer_guest'), { actions: [{ type: 'message', text: 'Hi Carlos, the closest gym is FitHaus on Sonnenallee, about 6 minutes on foot, open from 06:00. Day passes are 12 EUR.' }] });

const sameProp = world.raw.reservations.find((r) => r.unitResourceId === 'unt-467bd4d4d64f' && r.arrivalDate >= '2026-12-03' && world.isActive(r));
await step(guest(sameProp.resourceId, '2026-12-03T19:00:00+01:00', 'Any fitness gym around here where I can work out?'));
show(`${sameProp.guest.fullName} (same building) asks`);
console.log(`  💬 ${lastMsg(sameProp.resourceId)?.via}: ${lastMsg(sameProp.resourceId)?.text}`);

await step(guest('rsv-42e3c5922f83', '2026-11-28T16:00:00+01:00', 'Is there a gym nearby where I can work out?'));
show('A guest in Vienna asks (different place → the learned answer does not apply)');

// ─── B. Learned SKILL + learned RULE (taught once) ────────────────────────────────────
hr('B. A node escalates → a person shows a better way once (teach) → the node does it itself from now on');
await step({ at: '2026-11-28T18:30:00+01:00', kind: 'device_event', by: 'System', text: 'Apartment smart lock Lindenhof 11: battery critical (5%).', refs: { smartLockResourceId: 'sml-a8eb8ee4c426' } });
show('Battery critical in Studio 11');
await resolve(humanTickets().find((t) => t.key === 'replace_lock_battery'), {
  note: 'No need to send PM out: the cleaner has spare AA batteries and is in the building today.',
  teach: true,
  actions: [{ type: 'handoff', node: 'cleaning', key: 'partner_job', title: 'Swap the smart-lock batteries during the next cleaning (spare AA in the cleaning kit)' }],
});

await step({ at: '2026-11-29T10:00:00+01:00', kind: 'device_event', by: 'System', text: 'Apartment smart lock Lindenhof 21: battery critical (7%).', refs: { smartLockResourceId: 'sml-8a4cbabb6d8b' } });
const inc = engine.incidents.filter((i) => i.caseType === 'lock_battery').pop();
console.log(`  Next battery alert (Balcony 21): rules fired → ${inc.decision.firedRules.join(', ')}`);
for (const t of engine.ticketsOf(inc)) console.log(`     ${t.status === 'done' ? '⚙ auto ' : t.status === 'needs_human' ? '👤 HUMAN' : t.status}  [${t.teamName}] ${t.title}${t.actions?.length ? `\n              ${t.actions.join(' · ').slice(0, 200)}` : ''}`);

// ─── C. Risky lessons stay proposed until a person approves ────────────────────────────
hr('C. A lesson that involves a public statement is NOT activated automatically');
engine.scan('2026-11-28T10:00:00+01:00');
await net.process();
const stmt = humanTickets().find((t) => t.key === 'statement_building_mgmt');
await resolve(stmt, { teach: true, note: 'Standard statement, I always send the same', actions: [{ type: 'job', text: 'Sent the standard noise statement to building management and the owner' }] });
const proposed = engine.store.get('learning').skills.find((k) => k.ticketKey === 'statement_building_mgmt');
console.log(`  status: ${proposed.status} → a person approves it: ${L.approve(proposed.id).status}`);

// ─── D. What was learned (state) ──────────────────────────────────────────────────────
hr('D. Learning state (store.get("learning")) — readable by any part of the system');
const s = engine.store.get('learning');
console.log(`  resolutions: ${s.resolutions.length}`);
for (const a of s.answers) console.log(`  ANSWER ${a.id} [${a.status}] scope=${a.scope.level} uses=${a.uses} keywords=${a.keywords.slice(0, 8).join(',')}`);
for (const k of s.skills) console.log(`  SKILL  ${k.id} [${k.status}] ${k.team}:${k.ticketKey} when ${k.when.caseType} → ${k.steps.map((x) => x.type === 'handoff' ? `${x.node}:${x.key}` : x.type).join(', ')} uses=${k.uses}`);
for (const r of s.rules) console.log(`  RULE   ${r.id} [${r.status}] case=${r.case} when=${JSON.stringify(r.when)} → ${r.then.tickets.map((t) => `${t.team}:${t.key}`).join(', ')}`);
const m = net.metrics();
console.log(`\n  Network now: ${m.auto} auto / ${m.human} human tickets`);
