// Run the day, then read any state variable by path — the same way a UI, API or another node would.
// Usage: node scripts/inspect-state.mjs [path ...]   e.g. nodes.pm  views.guests  metrics  clock.now
//        node scripts/inspect-state.mjs --json > state.json   (full snapshot)
import { loadWorld } from '../core/world.mjs';
import { Engine } from '../core/engine.mjs';
import { Network } from '../core/network.mjs';
import { timeline, replay } from '../core/replay.mjs';

const args = process.argv.slice(2);
const world = loadWorld();
const engine = new Engine(world);
const network = new Network(engine);
const store = engine.store;

engine.bootstrap();
await network.process();
for (const _ of replay(engine, timeline(world))) await network.process();

if (args.includes('--json')) {
  process.stdout.write(JSON.stringify(store.snapshot(), null, 2));
  process.exit(0);
}
const paths = args.length ? args : ['clock.now', 'metrics', 'nodes.pm', 'nodes.guest_comm.counters'];
for (const p of paths) {
  const v = store.get(p);
  console.log(`\n${p} =`);
  console.log(JSON.stringify(v, (k, val) => (Array.isArray(val) && val.length > 12 ? [...val.slice(0, 12), `…(${val.length - 12} more)`] : val), 2));
}
console.log('\nTop-level state keys:', Object.keys(store.state).join(', '));
console.log('Node ids:', Object.keys(store.state.nodes).join(', '));
