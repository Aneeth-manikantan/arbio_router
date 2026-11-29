// Support skills: first-line answers for guests, grounded in the flat's own data.
// Each answer cites its sources. Works offline (intent playbooks) and upgrades to the LLM when .env is set.
import { factsFor } from './facts.mjs';
import { SUPPORT_ANSWER } from './prompts.mjs';
import { structured, llmAvailable } from './llm.mjs';
import { partners, webSearch } from './partners.mjs';

const lc = (s) => (s || '').toLowerCase();
const nowText = (at) => (at ? new Date(at).toLocaleString('en-GB', { timeZone: 'Europe/Berlin', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : null);

/** Everything a support agent may use for this flat, newest-wins ordering, each with an id. */
export function gatherSources(world, facts, unitId, at) {
  const u = world.resolveUnit(unitId);
  if (!u) return [];
  const src = [];
  const push = (id, kind, text, date) => text && src.push({ id, kind, text: String(text).replace(/\s+/g, ' ').trim(), date });
  // Where the flat is (neighbourhood + address), so questions about the area can be searched precisely.
  const prop = world.layerById.get(u.propertyId)?.profile;
  const addr = prop?.address && Object.values(prop.address).filter((v) => typeof v === 'string' && v).join(', ');
  push('location', 'location', prop && `${prop.name}: ${prop.headline || ''}. City: ${u.cityName}.${addr ? ` Address: ${addr}.` : ''}`);
    push('unit.wifi', 'unit', u.wifi && `Wifi network "${u.wifi.ssid}", password "${u.wifi.password}". Router: ${u.wifi.routerLocation}. ${u.wifi.instructions || ''}`);
  push('unit.heating', 'unit', `Heating: ${u.technical.heating}. Hot water: ${u.technical.boiler || '—'}. Fuses: ${u.technical.electrical || '—'}`);
  for (const a of u.amenities) push(`amenity.${a.name}`, 'unit', `${a.name}: ${a.status}${a.isOnDemand ? ' (on request)' : ''}${a.location ? `, ${a.location}` : ''}${a.statusNote ? ` — ${a.statusNote}` : ''}${a.instructions?.length ? ` — ${a.instructions.join(' ')}` : ''}`);
  for (const other of world.unitsByBuilding.get(u.buildingId) || []) {
    if (other.resourceId === unitId) continue;
    for (const a of (other.equipmentAndAmenities || []).filter((x) => x.isOnDemand && x.status === 'operational')) push(`building.${a.resourceId}`, 'building', `${a.name}: available on request from Arbio's storage in this building — brought to the flat before arrival.`);
  }
  for (const f of u.unit.operationalInfo?.faqs || []) push(`faq.${f.title}`, 'unit', `${f.title}: ${f.description}`);
  for (const n of u.notes) push(`notes.${n.layer}`, 'notes', n.text);
  if (u.houseRules) push('houseRules', 'property', `Check-out ${u.houseRules.checkOutTime}. ${(u.houseRules.checkOutInstructions || []).join(' ')} ${u.houseRules.garbageDisposal || ''}`);
  if (u.parking) push('parking', 'property', u.parking.instructions);
  push('checkIn', 'unit', u.checkInSteps.map((s) => `${s.order}. ${s.accessPoint}: ${(s.accessMethods || []).map((m) => m.instructions).join(' / ')}`).join(' '));
  for (const k of world.knowledgeForUnit(unitId).filter((k) => k.aiEligible !== false)) push(k.resourceId, 'knowledge', `${k.latestRevision.title}: ${k.latestRevision.bodyMarkdown}`, k.latestRevision.createdAt.slice(0, 10));
  for (const j of (world.jobsByUnit.get(unitId) || []).filter((j) => j.department === 'maintenance' && j.finishedAt)) push(`job.${j.jobId}`, 'repair', `${j.name}: ${j.notes || ''}`, j.finishedAt.slice(0, 10));
  for (const f of factsFor(world, facts, { unitId, at })) push(f.id, 'fact', `${f.text}${f.validFrom || f.validUntil ? ` (valid ${f.validFrom ? `from ${f.validFrom}` : ''}${f.validUntil ? ` until ${f.validUntil}` : ''})` : ''}`);
  return src;
}

// ---------------- offline playbooks ----------------
// Each: match(question) → answer(sources, ctx) → { canAnswer, answer, sourceIds, outdatedSources?, actions? }
const find = (src, pred) => src.find(pred);
/** Only the sentences of a source that are about the topic — plain text, no markdown, no unrelated sections. */
export function excerpt(text, re, max = 3) {
  const plain = String(text || '').replace(/^[^:]{0,80}:\s*/, '').replace(/#+\s*/g, '').replace(/\*\*/g, '').replace(/(^|\n)\s*[-*]\s+/g, '$1');
  const parts = plain.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
  const hits = parts.filter((x) => re.test(x));
  return (hits.length ? hits : parts).slice(0, max).join(' ');
}
const PLAYBOOKS = [
  {
    intent: 'amenity_question',
    match: /(does|do|is there|has).*(washing machine|dryer|dishwasher|iron|hair ?dryer|coffee|nespresso|bathtub|desk|monitor|air ?con)/i,
    answer: (src, q) => {
      const item = q.match(/washing machine|dryer|dishwasher|iron|hair ?dryer|coffee|nespresso|bathtub|desk|monitor|air ?con/i)[0].toLowerCase();
      const a = src.find((s) => s.id.startsWith('amenity.') && s.text.toLowerCase().includes(item.replace(/ +/g, ' ')));
      if (!a) return { canAnswer: true, answer: `There is no ${item} in this flat.`, sourceIds: ['unit.amenities'] };
      const broken = /out_of_order|maintenance|not_available|to_be_replaced/.test(a.text);
      return { canAnswer: true, answer: broken ? `There is a ${item}, but it is out of order right now (${a.text.split('—')[1]?.trim() || 'repair pending'}). We'll tell you the nearest alternative.` : `Yes — ${a.text}`, sourceIds: [a.id] };
    },
  },
  {
    intent: 'wifi',
    match: /wi-?fi|wlan|internet|password|router|network/i,
    answer: (src) => {
      const wifi = find(src, (s) => s.id === 'unit.wifi');
      const router = [...src].reverse().find((s) => s.kind === 'repair' && /router|modem/i.test(s.text));
      const kb = find(src, (s) => s.kind === 'knowledge' && /internet|wlan|wifi/i.test(s.text));
      const outdated = kb && router && router.date > kb.date ? [kb.id] : [];
      if (!wifi) return null;
      const model = router?.text.match(/replaced by (?:a |an )?([^.]+?)(?:\.|$)/i)?.[1]?.trim();
      return {
        canAnswer: true,
        answer: `${wifi.text}${model ? ` The router is a ${model}.` : ''} If it is down: unplug the router for 30 seconds and wait 5 minutes. If the internet light stays off, tell us — we check the line with the provider.`,
        sourceIds: ['unit.wifi', router?.id].filter(Boolean),
        outdatedSources: outdated,
      };
    },
  },
  {
    intent: 'checkout_time',
    match: /check-?out (time|is)|what time.*(leave|check.?out)|when.*check.?out/i,
    answer: (src) => { const h = find(src, (s) => s.id === 'houseRules'); return h && { canAnswer: true, answer: h.text, sourceIds: ['houseRules'] }; },
  },
  {
    intent: 'late_arrival',
    match: /late arrival|arrive (late|around (2[2-3]|0[0-2])|at (2[2-3]|0[0-2]))|arriveremo verso l'una|ritardo|delayed|verspät/i,
    answer: (src) => { const c = find(src, (s) => s.id === 'checkIn'); return c && { canAnswer: true, answer: `Late arrival is no problem — check-in is self check-in, any time. Steps: ${c.text}. The night line is staffed if anything does not work.`, sourceIds: ['checkIn'] }; },
  },
  {
    intent: 'parking',
    match: /parking|garage|park the car|parcheggi|parken|remote/i,
    answer: (src) => {
      const p = find(src, (s) => s.id === 'parking');
      const g = find(src, (s) => s.kind === 'knowledge' && /garage/i.test(s.text));
      if (!p && !g) return { canAnswer: false, missing: 'No parking information for this building', answer: '', sourceIds: [] };
      return { canAnswer: true, answer: [p?.text, g && excerpt(g.text, /garage|remote|entry|press|space/i, 4)].filter(Boolean).join(' '), sourceIds: [p?.id, g?.id].filter(Boolean) };
    },
  },
  {
    intent: 'keys',
    match: /get the keys|how do we (get in|enter)|key pickup|schlüssel|chiavi|check-?in (work|instructions)/i,
    answer: (src) => {
      const c = find(src, (s) => s.id === 'checkIn');
      const k = find(src, (s) => s.kind === 'knowledge' && /keys? (are|is) (in|at)|pickup code|locker|key ?box/i.test(s.text));
      return { canAnswer: true, answer: `${k ? excerpt(k.text, /key|code|pickup|locker|check-in/i) : 'It is self check-in, any time from check-in time.'} Your personal codes and the step-by-step guide arrive automatically two days before arrival.${c && !k ? ` Steps: ${c.text.replace(/\d{4,}#?/g, '••••')}` : ''}`, sourceIds: [k?.id, c?.id].filter(Boolean) };
    },
  },
  {
    intent: 'luggage',
    match: /luggage|bags|gepäck|suitcase.*(leave|store)|leave our bags/i,
    answer: (src) => {
      const k = find(src, (s) => s.kind === 'knowledge' && /luggage/i.test(s.text));
      if (k) return { canAnswer: true, answer: `${excerpt(k.text, /luggage|locker|bags?|storage/i, 2)} As soon as the flat is cleaned on your arrival day, you get a message that you can come in early.`, sourceIds: [k.id] };
      return { canAnswer: true, answer: 'We cannot promise a bag drop yet: the flat is cleaned on the arrival day. As soon as the cleaner finishes you get an automatic message that you can come in early. Until then the luggage lockers at the main station are the safest option.', sourceIds: ['HOW_WE_WORK#2'] };
    },
  },
  {
    intent: 'shops',
    match: /supermarket|shop|groceries|sunday|sonntag|einkaufen/i,
    answer: (src) => { const k = find(src, (s) => s.kind === 'knowledge' && /sunday|sonntag/i.test(s.text)); return k && { canAnswer: true, answer: excerpt(k.text, /sunday|sonntag|closed|open|supermarket/i), sourceIds: [k.id] }; },
  },
  {
    intent: 'boiler_reset',
    match: /f\.?28|boiler.*(error|reset)|gastherme/i,
    answer: (src) => { const k = find(src, (s) => s.kind === 'knowledge' && /F\.28/i.test(s.text)); return k && { canAnswer: true, answer: excerpt(k.text, /F\.28|reset|button|wait|technician/i, 4), sourceIds: [k.id] }; },
  },
  {
    intent: 'hot_water_slow',
    match: /water (is )?(cold|takes)|warm water|hot water takes/i,
    answer: (src) => { const f = find(src, (s) => s.kind === 'unit' && /hot water takes long|takes about 1 minute/i.test(s.text)) || find(src, (s) => s.kind === 'knowledge' && /takes about 1 minute/i.test(s.text)); return f && { canAnswer: true, answer: 'In this building the pipes are long — let the hot water run for about one minute. If it is still cold after 5 minutes, tell us and we check right away.', sourceIds: [f.id] }; },
  },
  {
    intent: 'keypad',
    match: /keypad|blinks red|code (does not|doesn't) work|door (does not|won't) open/i,
    answer: (src) => {
      const k = find(src, (s) => s.kind === 'knowledge' && /keypad/i.test(s.text));
      const backup = src.map((s) => s.text).join(' ').match(/[Bb]ackup key ?box[^.]*\.?/)?.[0];
      return { canAnswer: true, answer: `${k ? excerpt(k.text, /keypad|red|lock|battery/i, 2) : 'If the keypad blinks red the lock is not reached.'} ${backup ? `Backup: ${backup}` : ''} We stay with you until you are inside.`, sourceIds: [k?.id].filter(Boolean) };
    },
  },
  {
    intent: 'smoke_detector',
    match: /smoke detector|rauchmelder|beep/i,
    answer: (src) => { const k = find(src, (s) => s.kind === 'knowledge' && /smoke detector/i.test(s.text)); return k && { canAnswer: true, answer: 'The detector has reached the end of its life. You may twist it off the ceiling mount to stop the beep — we replace it today and put the new one back up.', sourceIds: [k.id] }; },
  },
  {
    intent: 'pets',
    match: /\bdog\b|hund|\bpet\b|haustier|\bcat\b/i,
    answer: (src) => {
      const no = find(src, (s) => /no pets/i.test(s.text));
      if (no) return { canAnswer: true, answer: 'Unfortunately pets are not allowed in this building (owner rule, also in the lease). You can cancel free of charge, or we find you a dog-friendly flat.', sourceIds: [no.id] };
      const yes = find(src, (s) => /dogs?: 1 dog allowed|pet fee/i.test(s.text));
      return yes ? { canAnswer: true, answer: excerpt(yes.text, /dog|pet|fee/i), sourceIds: [yes.id] } : null;
    },
  },
];

/** Items a guest can ask for: in this flat, or on request from another flat of the same building. */
export function findItem(world, unitId, wanted) {
  const u = world.resolveUnit(unitId);
  const re = new RegExp(wanted, 'i');
  const here = u.amenities.find((a) => re.test(a.name));
  if (here && here.status === 'operational') return { where: 'this flat', unit: u, amenity: here };
  for (const other of world.unitsByBuilding.get(u.buildingId) || []) {
    const a = (other.equipmentAndAmenities || []).find((x) => re.test(x.name) && x.status === 'operational' && x.isOnDemand);
    if (a && other.resourceId !== unitId) return { where: `storage of ${other.profile.name} (same building)`, unit: world.resolveUnit(other.resourceId), amenity: a };
  }
  return null;
}

const ITEM_WORDS = [
  ['cot|lettino|crib|baby bed|kinderbett', 'cot'],
  ['high ?chair|seggiolone|hochstuhl', 'high chair'],
  ['towel|handtuch|asciugaman', 'towels'],
  ['iron|bügeleisen', 'iron'],
  ['hair ?dryer|föhn', 'hair dryer'],
];

export function requestedItems(text) {
  return ITEM_WORDS.filter(([re]) => new RegExp(re, 'i').test(text)).map(([re, name]) => ({ re: re.split('|')[0], name }));
}

/** Answer a guest question for a flat. Tries the LLM (grounded on sources), falls back to playbooks. */
/** Repair-log dates are internal: replace any date taken from repair records with "recently". */
const RECENTLY = { en: 'recently', de: 'kürzlich', it: 'di recente', fr: 'récemment', es: 'recientemente' };
export function scrubInternalDates(text, sources, lang = 'en') {
  const word = RECENTLY[lang] || RECENTLY.en;
  const dates = new Set();
  for (const src of sources.filter((x) => x.kind === 'repair' || x.kind === 'notes' || (x.kind === 'knowledge' && /history|repair|treated|painter/i.test(x.text)))) {
    for (const d of src.text.match(/\b\d{1,2}\.\d{1,2}\.(?:\d{4})?|\b\d{4}-\d{2}-\d{2}\b|\b\d{2}\/\d{4}\b/g) || []) dates.add(d.replace(/\.$/, ''));
    if (src.date) {
      const [y, m, d] = src.date.split('-');
      dates.add(src.date); dates.add(`${d}.${m}.${y}`); dates.add(`${+d}.${+m}.${y}`); dates.add(`${d}.${m}.`); dates.add(`${d}/${m}/${y}`);
    }
  }
  let out = text;
  for (const d of [...dates].sort((a, b) => b.length - a.length)) {
    const esc = d.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    out = out.replace(new RegExp(`\\s*(?:on|since|in|from|am|seit|dal|del|el|le|il)?\\s*${esc}\\.?(?:\\d{2,4})?`, 'gi'), ` ${word}`);
  }
  // Say "recently" once per sentence.
  const wre = new RegExp(`\\s*${word}`, 'g');
  out = out.split(/(?<=[.!?])\s+/).map((sent) => { let seen = false; return sent.replace(wre, (m) => (seen ? '' : ((seen = true), m))); }).join(' ');
  return out.replace(/\s+([,.])/g, '$1');
}

/** What the network will actually do for each requested item — used as a source so answers match the plan. */
export function itemPlan(world, unitId, question) {
  return requestedItems(question).map((it) => {
    const hit = findItem(world, unitId, it.re);
    if (hit?.where === 'this flat') {
      const n = hit.amenity.name;
      return { name: it.name, plan: `${n}: already in the flat${hit.amenity.location ? ` (${hit.amenity.location.toLowerCase()})` : ''}`, source: hit.amenity.resourceId, inFlat: `${n} ${/s$/i.test(n) ? 'are' : 'is'} in the flat${hit.amenity.location ? ` (${hit.amenity.location.toLowerCase()})` : ''}.` };
    }
    if (hit) return { name: it.name, plan: `${it.name}: will be brought from the building storage and set up before arrival`, source: hit.amenity.resourceId };
    return { name: it.name, plan: `${it.name}: not in the building yet — the team is organising one for the arrival`, needsWork: true };
  });
}

export async function answerQuestion(world, facts, { unitId, question, guest = {}, at, thread = [], useLlm = llmAvailable() }) {
  const sources = gatherSources(world, facts, unitId, at);
  const plan = itemPlan(world, unitId, question);
  plan.forEach((p, i) => sources.push({ id: `plan.item${i + 1}`, kind: 'plan', text: p.plan }));
  const needsWork = plan.filter((p) => p.needsWork).map((p) => p.name);
  if (useLlm) {
    try {
      const r = await structured({ system: SUPPORT_ANSWER.system, schema: SUPPORT_ANSWER.schema, user: SUPPORT_ANSWER.user({ question, thread, now: nowText(at), guest: { firstName: guest.firstName || 'there', language: guest.language || 'en' }, sources }) });
      // A question about the outside world (webQuery set) goes to the web even if the flat's data has a vague answer.
      const webOk = r.data.about === 'public_place_outside' && r.data.webQuery?.trim() && partners.tavily();
      if (r.data.canAnswer && !webOk) return { ...r.data, answer: scrubInternalDates(r.data.answer, sources, guest.language), needsWork, via: 'llm', ms: r.ms };
      if (process.env.DEBUG_SUPPORT) console.log("support:", JSON.stringify(r.data));
      var llmMissing = r.data.missing; // second chance: web search, then deterministic playbooks below
      // Tavily: our data has nothing, but the question is about the outside world → search the web and answer from that.
      if (webOk) {
        const web = await webSearch(r.data.webQuery.trim());
        const webSources = web.results.map((x, i) => ({ id: `web.${i + 1}`, kind: 'web', text: `${x.title} — ${x.content} (${x.url})` }));
        if (web.answer) webSources.unshift({ id: 'web.summary', kind: 'web', text: web.answer });
        if (webSources.length) {
          const r2 = await structured({ system: SUPPORT_ANSWER.system, schema: SUPPORT_ANSWER.schema, user: SUPPORT_ANSWER.user({ question, thread, now: nowText(at), guest: { firstName: guest.firstName || 'there', language: guest.language || 'en' }, sources: [...sources, ...webSources] }) });
          if (process.env.DEBUG_SUPPORT) console.log("web:", JSON.stringify(webSources).slice(0, 900), "\nsupport2:", JSON.stringify(r2.data));
          const used = web.results.filter((x, i) => r2.data.sourceIds.includes(`web.${i + 1}`)).map((x) => x.url);
          if (r2.data.canAnswer) return { ...r2.data, answer: scrubInternalDates(r2.data.answer, sources, guest.language), needsWork, via: 'web', webQuery: r.data.webQuery.trim(), webUrls: used.length ? used : web.results.slice(0, 2).map((x) => x.url), ms: r.ms + r2.ms + web.ms };
        }
      }

    } catch (e) {
      // fall through to playbooks, keep the error for the log
      var llmError = e.message; if (process.env.DEBUG_SUPPORT) console.log("support error:", e.message);
    }
  }
  // Combine every playbook that matches (guests often ask several things in one message).
  const parts = plan.map((p, i) => ({
    canAnswer: true,
    intent: 'item',
    answer: p.inFlat ? p.inFlat : p.needsWork ? `We are organising a ${p.name} for your arrival.` : `Yes, a ${p.name} will be set up before you arrive.`,
    sourceIds: [p.source || `plan.item${i + 1}`],
    needsWork: p.needsWork ? p.name : null,
  }));
  for (const pb of PLAYBOOKS) {
    if (!pb.match.test(question)) continue;
    const a = pb.answer(sources, question);
    if (a) parts.push({ outdatedSources: [], ...a, intent: pb.intent });
  }
  const ok = parts.filter((p) => p.canAnswer);
  const missing = parts.filter((p) => !p.canAnswer).map((p) => p.missing);
  if (ok.length) {
    return {
      canAnswer: true,
      answer: ok.map((p) => p.answer).join(' ') + (missing.length ? ' For the rest of your question a colleague gets back to you today.' : ''),
      sourceIds: [...new Set(ok.flatMap((p) => p.sourceIds))],
      outdatedSources: [...new Set(ok.flatMap((p) => p.outdatedSources || []))],
      intents: ok.map((p) => p.intent),
      partialMissing: missing,
      needsWork: ok.filter((p) => p.needsWork).map((p) => p.needsWork),
      missing: missing.join('; '),
      via: 'playbook',
      llmError,
    };
  }
  return { canAnswer: false, answer: '', sourceIds: [], outdatedSources: [], missing: [llmMissing, ...missing].filter(Boolean).join('; ') || 'No playbook or source answers this question', via: 'playbook', llmError };
}

export { PLAYBOOKS };
