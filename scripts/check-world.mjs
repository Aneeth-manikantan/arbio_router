// Smoke check: loader counts match _meta.json, all joins resolve, inheritance works.
import { loadWorld } from '../core/world.mjs';

const w = loadWorld();
let fails = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? '✓' : '✗'} ${msg}`);
  if (!cond) fails++;
};

const c = w.meta.counts;
ok(w.raw.units.length === c['units.json'], `units: ${w.raw.units.length}`);
ok(w.raw.reservations.length === c['reservations.json'], `reservations: ${w.raw.reservations.length}`);
ok(w.raw.conversations.length === c['conversations.json'], `conversations: ${w.raw.conversations.length}`);
ok(w.raw.locks.devices.length === c['smart_locks.json'].devices, `lock devices: ${w.raw.locks.devices.length}`);
ok(w.raw.situations.length === c['situations.json'], `situations: ${w.raw.situations.length}`);

ok(w.raw.reservations.every((r) => w.unitById.has(r.unitResourceId)), 'every reservation → unit');
ok(w.raw.conversations.every((cv) => w.reservationById.has(cv.reservationResourceId)), 'every conversation → reservation');
const badCodes = w.raw.locks.accessCodes.filter((a) => !w.deviceById.has(a.smartLockResourceId));
ok(badCodes.length === 0, `every access code → device (${badCodes.length} bad)`);
ok(w.raw.units.every((u) => w.resolveUnit(u.resourceId)?.cityId), 'every unit resolves to a city');

const studio11 = w.resolveUnit('unt-04d1cfc2733a');
const orders = studio11.checkInSteps.map((s) => s.order);
ok(orders.join(',') === '1,2,3,4', `Lindenhof Studio 11 check-in steps combine 1..4 (got ${orders})`);
ok(studio11.heatingIsCentral === true, 'Studio 11 heating is central (building)');
ok(w.resolveUnit('unt-a80ad179fd0b').heatingIsCentral === false, 'Loft 31 has its own gas boiler');
ok(studio11.buildingId === w.resolveUnit('unt-6afae923ccc8').buildingId, 'Studio 11 and Balcony 21 share the front building');
const locks = w.locksForUnit('unt-04d1cfc2733a').map((d) => `${d.name}:${d.batteryLevel ?? '-'}`);
ok(locks.some((l) => l === 'Lindenhof 11:9'), `Studio 11 locks: ${locks.join(', ')}`);

for (const s of w.raw.situations) {
  const missing = [...s.refs.unitResourceIds.filter((id) => !w.unitById.has(id)), ...s.refs.reservationResourceIds.filter((id) => !w.reservationById.has(id))];
  ok(missing.length === 0, `${s.id} refs resolve`);
}

console.log(fails ? `\n${fails} check(s) failed` : '\nAll checks passed');
process.exit(fails ? 1 : 0);
