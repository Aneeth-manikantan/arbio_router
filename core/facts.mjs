// Facts: everything the system "knows" beyond the raw records, each linked to a unit/building/property.
// Two kinds:
//   1. extracted — from free text (emails, knowledge, notes). Cached in facts.extracted.json (LLM output shape).
//   2. derived   — computed from structured data: broken amenities, weak lock batteries, double bookings,
//                  repeat repairs, and contradictions between knowledge / auto-replies and the real state.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { senderKind } from './world.mjs';

const here = dirname(fileURLToPath(import.meta.url));

const LOW_BATTERY = 20;
const STALE_DAYS = 365;

const daysBetween = (a, b) => (new Date(b) - new Date(a)) / 86400000;
const words = (s) => new Set((s || '').toLowerCase().match(/[a-zäöüß!]{4,}/g) || []);

export function buildFacts(world) {
  const extracted = JSON.parse(readFileSync(join(here, 'facts.extracted.json'), 'utf8')).facts;
  const derived = [];
  const add = (f) => derived.push({ source: 'derived', confidence: 1, ...f });

  // Broken equipment from unit data.
  for (const u of world.raw.units) {
    for (const a of u.equipmentAndAmenities || []) {
      if (a.status !== 'operational') {
        add({
          id: `f-amenity-${a.resourceId}`,
          sourceId: a.resourceId,
          text: `${a.name} in ${u.profile.name} is ${a.status.replace(/_/g, ' ')}: ${a.statusNote || ''}`.trim(),
          appliesTo: { scope: 'unit', id: u.resourceId },
          tags: ['amenity_unavailable', `amenity:${a.name.toLowerCase()}`],
          amenity: a.name,
        });
      }
    }
  }

  // Weak smart-lock batteries.
  for (const d of world.raw.locks.devices) {
    if (d.batteryLevel != null && d.batteryLevel <= LOW_BATTERY) {
      const unit = world.raw.units.find((u) => (u.accessInfo?.checkInSteps || []).some((s) => s.lock?.smartLockResourceId === d.resourceId));
      add({
        id: `f-battery-${d.resourceId}`,
        sourceId: d.resourceId,
        text: `Smart lock "${d.name}" battery at ${d.batteryLevel}%. Keypad may lose connection to the lock.`,
        appliesTo: { scope: 'unit', id: unit?.resourceId },
        tags: ['low_lock_battery'],
        batteryLevel: d.batteryLevel,
      });
    }
  }

  // Double bookings: two active, paid reservations overlapping in one unit.
  for (const [unitId, list] of world.reservationsByUnit) {
    const active = list.filter(world.isActive);
    for (let i = 0; i < active.length; i++)
      for (let j = i + 1; j < active.length; j++) {
        const a = active[i], b = active[j];
        if (b.arrivalDate < a.departureDate && a.arrivalDate < b.departureDate) {
          add({
            id: `f-double-${a.resourceId}-${b.resourceId}`,
            text: `Double booking in ${world.resolveUnit(unitId).name}: ${a.guest.fullName} (${a.arrivalDate}→${a.departureDate}, ${a.channelName}) overlaps ${b.guest.fullName} (${b.arrivalDate}→${b.departureDate}, ${b.channelName}).`,
            appliesTo: { scope: 'unit', id: unitId },
            tags: ['double_booking'],
            reservations: [a.resourceId, b.resourceId],
            validFrom: `${b.arrivalDate > a.arrivalDate ? b.arrivalDate : a.arrivalDate}T00:00:00+01:00`,
          });
        }
      }
  }

  // Repeat repairs: more than one maintenance job in the same unit in the last 60 days with a shared topic.
  for (const [unitId, jobs] of world.jobsByUnit) {
    const recent = jobs.filter((j) => j.department === 'maintenance' && j.scheduledDate && daysBetween(j.scheduledDate, world.snapshotAt) <= 60);
    const topics = { heating: /heat|boiler|therme|f\.28/i, mould: /mould/i, wifi: /router|wifi|internet/i };
    for (const [topic, re] of Object.entries(topics)) {
      const hits = recent.filter((j) => re.test(`${j.name} ${j.notes || ''}`));
      if (hits.length) {
        add({
          id: `f-history-${topic}-${unitId}`,
          text: `${world.resolveUnit(unitId).name}: ${hits.length} ${topic} job(s) in the last 60 days — ${hits.map((h) => `${h.scheduledDate} "${h.name}"`).join('; ')}`,
          appliesTo: { scope: 'unit', id: unitId },
          tags: [`history:${topic}`, ...(topic === 'heating' ? ['repeat_issue'] : [])],
          jobIds: hits.map((h) => h.jobId),
        });
      }
    }
  }

  // Knowledge that a later repair job made outdated (e.g. router replaced after the wifi article was written).
  for (const k of world.raw.knowledge) {
    const rev = k.latestRevision;
    for (const link of k.links || []) {
      if (link.resourceType !== 'unit') continue;
      for (const j of world.jobsByUnit.get(link.resourceId) || []) {
        if (j.department !== 'maintenance' || j.status !== 'finished' || !j.finishedAt) continue;
        if (new Date(j.finishedAt) <= new Date(rev.createdAt)) continue;
        if (!/replac|new |neu/i.test(j.notes || '')) continue;
        const overlap = [...words(`${j.name} ${j.notes}`)].filter((w) => words(rev.bodyMarkdown).has(w));
        if (overlap.length >= 2) {
          add({
            id: `f-stale-${k.resourceId}`,
            sourceId: k.resourceId,
            text: `Knowledge "${rev.title}" (last edited ${rev.createdAt.slice(0, 10)}) is outdated: repair on ${j.finishedAt.slice(0, 10)} says "${j.notes}"`,
            appliesTo: { scope: 'unit', id: link.resourceId },
            tags: ['kb_outdated'],
            knowledgeId: k.resourceId,
            jobId: j.jobId,
            overlap,
          });
        }
      }
    }
    if (daysBetween(rev.createdAt, world.snapshotAt) > STALE_DAYS && (k.links || []).length) {
      add({
        id: `f-old-${k.resourceId}`,
        sourceId: k.resourceId,
        text: `Knowledge "${rev.title}" was last edited ${rev.createdAt.slice(0, 10)} (over a year ago) — review.`,
        appliesTo: { scope: k.links[0].resourceType, id: k.links[0].resourceId },
        tags: ['kb_old'],
        knowledgeId: k.resourceId,
        confidence: 0.6,
      });
    }
  }

  const all = [...extracted, ...derived];

  // Auto-replies that promised something the facts say is broken (e.g. "yes, there is a washing machine").
  for (const conv of world.raw.conversations) {
    const rsv = world.reservationById.get(conv.reservationResourceId);
    for (const m of conv.messages) {
      if (senderKind(m) !== 'auto_reply') continue;
      for (const f of all.filter((f) => f.amenity && f.appliesTo.id === rsv.unitResourceId)) {
        const name = f.amenity.toLowerCase();
        if (m.body.toLowerCase().includes(name) && !/not|defekt|broken|out of order/i.test(m.body)) {
          all.push({
            id: `f-promise-${m.id}`,
            source: 'derived',
            confidence: 0.9,
            text: `Auto-reply on ${m.date.slice(0, 16)} told ${rsv.guest.fullName} the ${name} works, but it is out of order.`,
            appliesTo: { scope: 'reservation', id: rsv.resourceId, unitId: rsv.unitResourceId },
            tags: ['wrong_promise', 'contradiction'],
            contradicts: [f.id],
            messageId: m.id,
          });
        }
      }
    }
  }

  // Facts that replace an older one (e.g. December door code supersedes November code).
  for (const f of all) if (f.supersedes) {
    const old = all.find((x) => x.id === f.supersedes);
    if (old) old.supersededBy = f.id;
  }
  return all;
}

/** Facts relevant to a unit at a moment: unit + building + property + city scope, valid at `at`. */
export function factsFor(world, facts, { unitId, reservationId, at }) {
  const r = world.resolveUnit(unitId);
  const scopeIds = new Set([unitId, r?.buildingId, r?.propertyId, r?.cityId, reservationId].filter(Boolean));
  const t = at ? new Date(at) : null;
  return facts.filter((f) => {
    if (!scopeIds.has(f.appliesTo?.id)) return false;
    if (t && f.validUntil && new Date(f.validUntil) < t) return false;
    return true;
  });
}

export const hasTag = (facts, tag) => facts.some((f) => f.tags?.includes(tag));
