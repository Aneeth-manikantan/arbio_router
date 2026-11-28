// Directory: who to contact for a flat, looked up from the data — never hardcoded in skills.
// Technicians by city + specialty, building management / owner / Arbio property manager from the property's
// points of contact, on-call people from availability text, owner spend limits and spares from facts.

const SPECIALTY = {
  heating: /heating|boiler|gas|plumb/i,
  plumbing: /plumb|installateur/i,
  electric: /electric/i,
  appliance: /appliance/i,
  pest: /pest|schädling/i,
  lock: /lock|schlüssel|locksmith/i,
};

export function directory(world, facts = []) {
  const people = world.raw.people;
  const city = (unitId) => world.resolveUnit(unitId)?.cityName;
  const contacts = (unitId) => world.resolveUnit(unitId)?.contacts || [];
  const fmt = (c) => (c ? `${[c.firstName, c.lastName].filter(Boolean).join(' ')}${c.phone ? `, ${c.phone}` : ''}${c.email ? `, ${c.email}` : ''}` : null);

  const unitFacts = (unitId) => {
    const u = world.resolveUnit(unitId);
    const ids = new Set([unitId, u?.buildingId, u?.propertyId, u?.cityId]);
    return facts.filter((f) => ids.has(f.appliesTo?.id));
  };

  return {
    /** Best technician for a job: same city, matching specialty; notes on the unit naming a technician win. */
    technicianFor(unitId, specialty) {
      const c = city(unitId);
      const re = SPECIALTY[specialty] || new RegExp(specialty || '.', 'i');
      const named = world.resolveUnit(unitId)?.notes.map((n) => n.text).join(' ') || '';
      const techs = people.filter((p) => p.type === 'Technician' && (!c || p.attributes?.city === c));
      const preferred = techs.find((p) => named.includes(p.name) && re.test(`${p.description}`));
      const t = preferred || techs.find((p) => re.test(`${p.name} ${p.description}`));
      return t ? { name: t.name, description: t.description, availability: t.attributes?.availability || '', languages: t.attributes?.languages || [] } : null;
    },
    buildingManagementFor(unitId) {
      const c = contacts(unitId).find((x) => x.type === 'property_manager_external');
      const phoneFact = unitFacts(unitId).find((f) => /emergency line/i.test(f.text));
      return c ? { name: fmt(c), emergency: phoneFact?.text } : null;
    },
    ownerFor(unitId) {
      const c = contacts(unitId).find((x) => x.type === 'owner');
      const person = people.find((p) => p.type === 'Owner' && c && p.name.includes(c.lastName));
      return c ? { name: fmt(c), note: person?.description || '' } : null;
    },
    propertyManagerFor(unitId) {
      const c = contacts(unitId).find((x) => x.type === 'property_manager_arbio');
      return c ? fmt(c) : null;
    },
    /** Owner's spend limit before consent is needed (from facts / notes), or null if unknown. */
    ownerLimitFor(unitId) {
      return unitFacts(unitId).find((f) => f.thresholdEUR)?.thresholdEUR ?? null;
    },
    /** Who in a team is reachable now (weekend on-call wording, shifts). */
    onCall(teamName, unitId) {
      const c = city(unitId);
      const team = people.find((p) => p.type === 'Team' && p.name === teamName);
      if (!team) return null;
      const members = people.filter((p) => p.parent === team._id && (!c || !p.attributes?.city || p.attributes.city === c || p.attributes.city === 'Remote'));
      const p = members.find((m) => /on call (sat|this weekend$|for)|on call sat/i.test(m.attributes?.availability || '')) || members.find((m) => /on call/i.test(m.attributes?.availability || '') && !/on call this weekend: /i.test(m.attributes?.availability || ''));
      return p ? `${p.name} (${p.attributes.availability})` : null;
    },
    pmTeamFor(unitId) {
      return city(unitId) === 'Wien' ? 'property_management_at' : 'property_management_de';
    },
    cleaningPartnerFor(unitId) {
      const c = city(unitId);
      return people.find((p) => p.type === 'Team' && p.attributes?.city === c && /clean|sauber/i.test(p.name))?.name || 'cleaning partner';
    },
    /** Facts that mention spares / stock for a kind of item. */
    spareFor(unitId, itemRe) {
      return unitFacts(unitId).find((f) => (f.tags || []).includes('spare_available') && itemRe.test(f.text))?.text || null;
    },
    unitFacts,
  };
}
