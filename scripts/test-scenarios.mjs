// Sample scenarios that are NOT in the data pack: new guest messages against real bookings,
// some as multi-step threads, to see the network react dynamically.
// Usage: node scripts/test-scenarios.mjs [--no-llm] [--only=3,4]
import { loadWorld } from '../core/world.mjs';
import { Engine, local } from '../core/engine.mjs';
import { Network } from '../core/network.mjs';
import { ingestSmart } from '../core/understand.mjs';
import { buildFacts } from '../core/facts.mjs';
import { llmAvailable, llmConfig } from '../core/llm.mjs';

const args = process.argv.slice(2);
if (args.includes('--no-llm')) process.env.LLM_OFF = '1';
const only = args.find((a) => a.startsWith('--only'))?.split('=')[1]?.split(',').map(Number);
const useLlm = llmAvailable();

const world = loadWorld();
const facts = buildFacts(world);

const g = (text, at, rsv) => ({ at, kind: 'guest_message', by: 'guest', text, refs: { reservationResourceId: rsv } });
const SCENARIOS = [
  {
    title: 'Simple question → answered from data, outdated knowledge flagged',
    steps: [g('Hey, what is the wifi password again? My laptop does not find "Kanalblick-12".', '2026-11-28T10:05:00+01:00', 'rsv-c3c3c18f9dec')],
  },
  {
    title: 'One message, three problems → split into three cases across nodes',
    steps: [g('We just arrived. Only 3 towels for 5 people, the washing machine has a paper saying defekt, and where is the garage remote? We are still in the car outside.', '2026-11-28T15:20:00+01:00', 'rsv-7d4f21c4d58c')],
  },
  {
    title: 'Thread that changes: boiler fails → technician report → fixed',
    steps: [
      g('The boiler shows F.28 again. It is 15 degrees in here and our toddler is freezing. The reset did not help this time.', '2026-11-28T10:10:00+01:00', 'rsv-3eeb36b503f1'),
      { at: '2026-11-28T16:45:00+01:00', kind: 'technician_note', by: 'Haustechnik Kowalczyk', text: 'Ignition electrode broken, part arrives Monday. No safe temporary fix.', refs: { reservationResourceId: 'rsv-3eeb36b503f1' } },
      g('So we stay cold until Monday?? We want to move or get money back.', '2026-11-28T17:10:00+01:00', 'rsv-3eeb36b503f1'),
      g('Update: the heating works again now, a neighbour helped. Thank you.', '2026-11-29T09:00:00+01:00', 'rsv-3eeb36b503f1'),
    ],
  },
  {
    title: 'Night lock-out → backup code sent automatically, root cause linked',
    steps: [g('I am standing in the staircase, the keypad of the apartment blinks red and the door does not open. It is almost midnight.', '2026-11-28T23:50:00+01:00', 'rsv-198d6c3f0eda')],
  },
  {
    title: 'Italian family asks for a cot and a high chair',
    steps: [g('Buongiorno! Avete un lettino da campeggio e un seggiolone per la nostra bambina di 8 mesi? Grazie mille!', '2026-11-28T11:00:00+01:00', 'rsv-0a334b7e3d49')],
  },
  {
    title: 'Dog request in a no-pets building (German)',
    steps: [g('Hallo, darf ich meinen kleinen Hund (6 kg, sehr ruhig) mitbringen? Auf Booking stand Haustiere auf Anfrage.', '2026-11-28T09:30:00+01:00', 'rsv-972e641d2606')],
  },
  {
    title: 'Cold shower in the front building → building incident, no technician',
    steps: [g('The shower is ice cold and the radiators are cold too. I let the water run for 5 minutes.', '2026-11-28T10:30:00+01:00', 'rsv-03585cf0370c')],
  },
  {
    title: 'Past guest asks for money back → compensation decided and paid by nodes',
    steps: [g('Two weeks ago I was promised compensation for the night without heating. Nobody contacted me. I want 40% back, I write my review tonight.', '2026-11-28T10:20:00+01:00', 'rsv-4008fed7aa7f')],
  },
];

const hr = () => console.log('─'.repeat(100));
console.log(`LLM: ${useLlm ? `ON (${llmConfig().modelId})` : 'OFF (keyword classifier + playbooks)'}\n`);
const totals = { auto: 0, human: 0 };

for (const [n, sc] of SCENARIOS.entries()) {
  if (only && !only.includes(n + 1)) continue;
  hr();
  console.log(`#${n + 1} ${sc.title}`);
  const engine = new Engine(world, { facts, now: '2026-11-28T09:00:00+01:00' });
  const net = new Network(engine, undefined, { useLlm });
  const seenTickets = new Set();
  const seenMsgs = new Set();
  for (const step of sc.steps) {
    const res = await ingestSmart(engine, step);
    await net.process();
    const c = res.classified;
    console.log(`\n  ▶ ${local(step.at)} ${step.kind}: "${step.text.slice(0, 110)}${step.text.length > 110 ? '…' : ''}"`);
    console.log(`    understood (${c.by}${c.ms ? `, ${c.ms}ms` : ''}): ${c.caseType}${res.others.length ? ` + ${res.others.map((o) => o.caseType).join(' + ')}` : ''}  cues: ${Object.keys(c.cues || {}).join(', ') || '—'}${c.llmError ? `  [LLM error → keywords: ${c.llmError.slice(0, 80)}]` : ''}`);
    for (const inc of engine.incidents.filter((i) => !i.mergedInto)) {
      const d = inc.decision;
      if (d && !inc._printedRules?.includes(d.firedRules.join())) {
        (inc._printedRules ||= []).push(d.firedRules.join());
        console.log(`    ${inc.id} ${inc.caseType} · scope ${inc.scope} · ${inc.priority.toUpperCase()} · ${inc.status}${inc.flags.length ? ` · flags: ${inc.flags.join(', ')}` : ''}`);
        for (const b of d.because) console.log(`       because ${b}`);
      }
      for (const t of engine.ticketsOf(inc)) {
        const key = `${t.id}:${t.status}`;
        if (seenTickets.has(key) || t.status === 'open') continue;
        seenTickets.add(key);
        const icon = { done: t.resolution === 'auto' ? '⚙ auto ' : '✓ done ', needs_human: '👤 HUMAN', cancelled: '✗ cancel', blocked: '⏸ block' }[t.status] || t.status;
        console.log(`       ${icon}  [${t.teamName}] ${t.title}`);
        if (t.status === 'needs_human') console.log(`                 reason: ${t.humanReason} — ${t.brief}`);
        else if (t.actions?.length && t.status === 'done') console.log(`                 ${t.actions.join(' · ').slice(0, 220)}`);
      }
      for (const m of inc.guestMessages) {
        const key = `${inc.id}:${m.key}:${m.at}`;
        if (seenMsgs.has(key)) continue;
        seenMsgs.add(key);
        console.log(`       💬 to guest (${m.status}${m.via ? `, ${m.via}` : ''}): ${m.text}`);
      }
    }
  }
  const handoffs = net.messages.map((m) => `${m.from}→${m.to}`);
  const mt = net.metrics();
  totals.auto += mt.auto; totals.human += mt.human;
  console.log(`\n  RESULT: ${mt.auto} auto, ${mt.human} human${handoffs.length ? ` · node path: ${handoffs.join(', ')}` : ''} · incidents closed: ${engine.incidents.filter((i) => i.status === 'closed' && !i.mergedInto).length}/${engine.incidents.filter((i) => !i.mergedInto).length}`);
}
hr();
console.log(`TOTAL: ${totals.auto} automatic, ${totals.human} human (${Math.round((100 * totals.auto) / Math.max(1, totals.auto + totals.human))}% automated)`);
