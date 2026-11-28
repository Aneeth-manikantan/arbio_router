// Headless replay: bootstrap from the 10:00 snapshot, replay all timed events, print the log, assert hero transitions.
// Usage: node scripts/replay-hero.mjs [--quiet] [--only=S04,S02] [--live]   (--live: LLM understanding, support answers and replies via Bedrock)
import { loadWorld } from '../core/world.mjs';
import { Engine, local } from '../core/engine.mjs';
import { timeline, replay, replayWith } from '../core/replay.mjs';
import { ingestSmart } from '../core/understand.mjs';
import { llmAvailable, llmConfig } from '../core/llm.mjs';
import { Network } from '../core/network.mjs';

const args = process.argv.slice(2);
const quiet = args.includes('--quiet');
const live = args.includes('--live');
const only = args.find((a) => a.startsWith('--only'))?.split('=')[1]?.split(',');

const world = loadWorld();
const engine = new Engine(world);
if (live && !llmAvailable()) { console.error('--live needs BEDROCK_LLM_MODEL_ID and AWS_BEARER_TOKEN_BEDROCK in .env'); process.exit(2); }
const network = new Network(engine, undefined, { useLlm: live, persistLearning: false });
const t0 = Date.now();
let llmCalls = 0;
const smart = async (sig, opts) => { const r = await ingestSmart(engine, sig, opts); if (r.classified.by === 'llm') llmCalls++; return r; };
console.log(`Mode: ${live ? `LIVE (${llmConfig().modelId})` : 'offline (keywords + playbooks)'}`);
const situations = only ? world.raw.situations.filter((s) => only.includes(s.id)) : world.raw.situations;

engine.on((e) => {
  if (quiet || e.type !== 'history') return;
  const h = e.entry;
  console.log(`  ${local(h.at)}  ${(h.incidentId || '').padEnd(8)} ${h.ticketId ? h.ticketId.padEnd(8) : '        '} ${h.change}${h.reason ? `\n${' '.repeat(36)}↳ ${h.reason}` : ''}`);
});

console.log('== Bootstrap from snapshot (10:00) ==');
if (live) await engine.bootstrapWith(smart, situations); else engine.bootstrap(situations);
await network.process();
console.log('\n== Replay ==');
const printEv = (ev) => { if (!quiet) console.log(`\n▶ ${local(ev.signal.at)} ${ev.situationId} ${ev.signal.kind} — ${ev.signal.text.slice(0, 100)}`); };
if (live) {
  await replayWith(engine, timeline(world, { situations }), smart, async (ev) => { await network.process(); printEv(ev); });
} else {
  for (const step of replay(engine, timeline(world, { situations }))) {
    await network.process();
    if (step.type === 'event') printEv(step.event);
  }
}
console.log(`\nRuntime: ${Math.round((Date.now() - t0) / 1000)} s${live ? `, ${llmCalls} LLM classifications` : ''}`);

const inc = engine.incidents.filter((i) => i.status !== 'closed' || !i.mergedInto);
console.log(`\n== Summary: ${engine.incidents.length} incidents (${engine.incidents.filter((i) => i.mergedInto).length} merged), ${engine.tickets.length} tickets, ${engine.alerts.length} alerts ==`);
for (const i of inc.filter((i) => !i.mergedInto)) {
  const names = i.reservationIds.map((r) => world.reservationById.get(r)?.guest.fullName).join(', ');
  console.log(`${i.id} ${i.caseType.padEnd(18)} ${i.scope.padEnd(11)} ${i.priority.padEnd(7)} ${i.status.padEnd(9)} ${i.situationIds.join(',').padEnd(8)} ${names}${i.flags.length ? `  [${i.flags.join(', ')}]` : ''}${i.proactive ? '  (proactive)' : ''}`);
}
for (const a of engine.alerts) console.log(`ALERT ${a.kind}: ${a.text.slice(0, 120)}`);

const m = network.metrics();
console.log(`\n== Team-node network ==`);
console.log(`${m.tasks} tasks handled by nodes: ${m.auto} automatic (${Math.round(m.autoRate * 100)}%), ${m.human} need a human; ${m.handoffs} node→node handoffs; ${m.incidentsClosed} incidents fully closed`);
for (const [n, v] of Object.entries(m.byNode)) console.log(`  ${network.cfg.nodes[n]?.name.padEnd(32)} auto ${String(v.auto).padStart(3)}   human ${String(v.human).padStart(3)}`);
console.log('  Human needed because:', Object.entries(m.byReason).map(([k, v]) => `${k} ×${v}`).join(', '));
console.log('\n== Human queue (what people actually do) ==');
for (const t of engine.tickets.filter((t) => t.status === 'needs_human')) console.log(`  [${t.teamName}] ${t.title}\n      → ${t.humanReason}: ${t.brief}`);

// Assertions on hero transitions
let fails = 0;
const check = (cond, msg) => { console.log(`${cond ? '✓' : '✗'} ${msg}`); if (!cond) fails++; };
const find = (pred) => engine.incidents.find((i) => !i.mergedInto && pred(i));
console.log('\n== Hero checks ==');
if (!only || only.includes('S04')) {
  const b = find((i) => i.caseType === 'heating_hot_water' && i.scope === 'building');
  check(!!b, 'S04: heating becomes a BUILDING incident');
  check(b && b.reservationIds.includes('rsv-198d6c3f0eda'), 'S04+S02: Daniel (Studio 11) is part of the building incident');
  check(b && !engine.tickets.some((t) => t.incidentId === b.id && t.waitingOn.team === 'technician'), 'S04: no technician sent');
}
if (!only || only.includes('S01')) {
  const i = find((i) => i.reservationIds.includes('rsv-3eeb36b503f1') && i.caseType === 'heating_hot_water');
  check(i?.priority === 'urgent', 'S01: urgent (child + cold)');
  check(i?.flags.includes('repeat_issue') && i?.flags.includes('owner_consent_required'), 'S01: repeat issue + owner consent required');
  check(i?.offers.includes('move_option'), 'S01: move option offered');
}
if (!only || only.includes('S09')) {
  const i = find((i) => i.reservationIds.includes('rsv-c3c3c18f9dec') && i.caseType === 'wifi');
  check(i?.flags.includes('knowledge_outdated'), 'S09: knowledge flagged outdated');
  check(i?.fixConfirmed, 'S09: fix confirmed when guest says "It is back"');
}
if (!only || only.includes('S05')) {
  const i = find((i) => i.reservationIds.includes('rsv-7d4f21c4d58c') && i.caseType === 'amenity_broken');
  check(i && i.flags.includes('knowledge_outdated') && i.guestMessages.some((m) => m.key === 'correct_promise') && new Date(i.openedAt) < new Date('2026-11-28T15:00:00+01:00'),
    'S05: wrong washing-machine promise caught + correction drafted before the 15:00 arrival');
}
if (!only || only.includes('S08')) {
  check(!!find((i) => i.caseType === 'double_booking'), 'S08: double booking Kanalblick 1.2 detected');
  check(!!find((i) => i.caseType === 'door_code_change'), 'S08/S05: door code change handled');
}
console.log(fails ? `\n${fails} hero check(s) failed` : '\nAll hero checks passed');
process.exit(fails ? 1 : 0);
