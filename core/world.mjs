// World loader: reads the Arbio data pack, resolves the city → property → building → unit
// hierarchy (units inherit, own values win) and builds lookup indexes.
// Zero dependencies — runs on plain Node 20.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Data pack: DATA_DIR if set; else the hackathon repo checked out next to this one; else the copy bundled in ./data (used when deployed).
const SIBLING = join(here, '..', '..', 'arbio-bbh-2026', 'data');
const BUNDLED = join(here, '..', 'data');
export const DEFAULT_DATA_DIR = process.env.DATA_DIR || (existsSync(join(SIBLING, '_meta.json')) ? SIBLING : BUNDLED);

const read = (dir, f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const groupBy = (arr, key) => {
  const m = new Map();
  for (const x of arr) {
    const k = typeof key === 'function' ? key(x) : x[key];
    if (k == null) continue;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
};
const byId = (arr, key = 'resourceId') => new Map(arr.map((x) => [x[key], x]));

const INACTIVE = new Set(['cancelled', 'expired', 'no_show']);

export function loadWorld(dataDir = DEFAULT_DATA_DIR) {
  const meta = read(dataDir, '_meta.json');
  const layers = read(dataDir, 'properties.json');
  const units = read(dataDir, 'units.json');
  const reservations = read(dataDir, 'reservations.json');
  const conversations = read(dataDir, 'conversations.json');
  const knowledge = read(dataDir, 'knowledge.json');
  const people = read(dataDir, 'people.json');
  const jobs = read(dataDir, 'cleaning_and_repairs.json');
  const locks = read(dataDir, 'smart_locks.json');
  const emails = read(dataDir, 'emails.json');
  const situations = read(dataDir, 'situations.json');

  const layerByPms = new Map(layers.map((l) => [l.pmsId, l]));
  const layerById = byId(layers);
  const unitById = byId(units);
  const reservationById = byId(reservations);
  const deviceById = byId(locks.devices);
  const personById = byId(people, '_id');
  const personByName = new Map(people.map((p) => [p.name, p]));

  /** Ancestors of a unit or layer, nearest first: [building, property, city]. */
  const ancestors = (node) => {
    const out = [];
    let p = node.parent ? layerByPms.get(node.parent) : null;
    while (p) {
      out.push(p);
      p = p.parent ? layerByPms.get(p.parent) : null;
    }
    return out;
  };

  const resolvedCache = new Map();
  /** A unit merged with its building/property/city. Own values win; check-in steps and notes combine. */
  function resolveUnit(unitId) {
    if (resolvedCache.has(unitId)) return resolvedCache.get(unitId);
    const u = unitById.get(unitId);
    if (!u) return null;
    const [building, property, city] = ancestors(u);
    const chain = [u, building, property, city].filter(Boolean);
    const firstDefined = (pick) => {
      for (const n of chain) {
        const v = pick(n);
        if (v != null && !(Array.isArray(v) && v.length === 0)) return v;
      }
      return null;
    };
    const checkInSteps = chain
      .flatMap((n) => (n.accessInfo?.checkInSteps || []).map((s) => ({ ...s, _from: n.layer || 'unit' })))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const notes = chain
      .map((n) => ({ layer: n.layer || 'unit', id: n.resourceId, text: n.operationalInfo?.notes }))
      .filter((n) => n.text);
    const r = {
      id: u.resourceId,
      name: u.profile?.name,
      pmsId: u.pmsId,
      idReference: u.idReference,
      unit: u,
      building,
      property,
      city,
      buildingId: building?.resourceId,
      propertyId: property?.resourceId,
      cityId: city?.resourceId,
      cityName: city?.city || city?.profile?.name,
      technical: u.profile?.technical || {},
      heatingIsCentral: /central/i.test(u.profile?.technical?.heating || '') && !/gas boiler|gastherme/i.test(u.profile?.technical?.heating || ''),
      wifi: u.profile?.wifiDetails,
      amenities: u.equipmentAndAmenities || [],
      checkInSteps,
      notes,
      houseRules: firstDefined((n) => n.houseRules),
      parking: firstDefined((n) => n.accessInfo?.parking),
      contacts: firstDefined((n) => n.pointOfContacts),
      maxOccupancy: u.maxOccupancy,
    };
    resolvedCache.set(unitId, r);
    return r;
  }

  const reservationsByUnit = groupBy(reservations, 'unitResourceId');
  for (const list of reservationsByUnit.values()) list.sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate));
  const conversationByRsv = new Map(conversations.map((c) => [c.reservationResourceId, c]));
  const jobsByUnit = groupBy(jobs, 'unitResourceId');
  const jobsByRsv = groupBy(jobs, 'reservationResourceId');
  const codesByRsv = groupBy(locks.accessCodes, 'reservationResourceId');
  const codesByDevice = groupBy(locks.accessCodes, 'smartLockResourceId');
  const unitsByBuilding = groupBy(units, (u) => layerByPms.get(u.parent)?.resourceId);
  const knowledgeByTarget = new Map();
  for (const k of knowledge) for (const l of k.links || []) {
    if (!knowledgeByTarget.has(l.resourceId)) knowledgeByTarget.set(l.resourceId, []);
    knowledgeByTarget.get(l.resourceId).push(k);
  }

  /** Knowledge entries that apply to a unit (linked to the unit, its property or its city). */
  const knowledgeForUnit = (unitId) => {
    const r = resolveUnit(unitId);
    if (!r) return [];
    return [r.id, r.buildingId, r.propertyId, r.cityId].flatMap((id) => knowledgeByTarget.get(id) || []);
  };

  /** Smart locks a unit's guests pass through, from the resolved check-in steps. */
  const locksForUnit = (unitId) =>
    (resolveUnit(unitId)?.checkInSteps || [])
      .map((s) => s.lock?.smartLockResourceId)
      .filter(Boolean)
      .map((id) => deviceById.get(id))
      .filter(Boolean);

  const isActive = (r) => !INACTIVE.has(r.lifecycleState);
  /** Reservation in the unit on a given day (YYYY-MM-DD): arrival <= day < departure. */
  const reservationOn = (unitId, day) =>
    (reservationsByUnit.get(unitId) || []).find((r) => isActive(r) && r.arrivalDate <= day && day < r.departureDate) || null;
  const arrivalsOn = (unitId, day) => (reservationsByUnit.get(unitId) || []).filter((r) => isActive(r) && r.arrivalDate === day);
  const nextArrival = (unitId, afterDay) =>
    (reservationsByUnit.get(unitId) || []).find((r) => isActive(r) && r.arrivalDate >= afterDay) || null;

  const teams = people.filter((p) => p.type === 'Team');

  return {
    meta,
    snapshotAt: meta.snapshotAt,
    raw: { layers, units, reservations, conversations, knowledge, people, jobs, locks, emails, situations },
    layerById,
    unitById,
    reservationById,
    deviceById,
    personById,
    personByName,
    teams,
    resolveUnit,
    ancestors,
    reservationsByUnit,
    conversationByRsv,
    jobsByUnit,
    jobsByRsv,
    codesByRsv,
    codesByDevice,
    unitsByBuilding,
    knowledgeForUnit,
    knowledgeByTarget,
    locksForUnit,
    isActive,
    reservationOn,
    arrivalsOn,
    nextArrival,
  };
}

/** Who sent a message: guest | auto_reply | automation | staff */
export function senderKind(m) {
  if (m.isIncoming && !m.sentBy) return 'guest';
  if (m.sentBy === 'Auto-reply') return 'auto_reply';
  if (m.sentBy === 'Arbio (automatic message)') return 'automation';
  return 'staff';
}
