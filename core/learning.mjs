// Learning loop: the network learns from what people do.
//
// 1. A person resolves a needs_human ticket with a structured resolution:
//      { note, actions: [{type:'message', text} | {type:'handoff', node, key, title} | {type:'job', text}
//                        | {type:'set_priority', priority}], teach: true|false }
// 2. The learner records it (state.learning.resolutions + learned/learned.json) and generalises it:
//      - values from the case (guest name, flat, city, wifi, dates…) become template variables,
//      - leftover specific values (numbers, codes) narrow the scope to that flat,
//      - conditions are the cues/fact tags shared by all examples.
// 3. When the same pattern was resolved the same way `minExamples` times (or once with teach:true) it becomes:
//      - a learned ANSWER   (guest question nobody could answer → reusable reply),
//      - a learned SKILL    (a node escalated a ticket key → the steps people took, run automatically next time),
//      - a learned RULE     (people kept adding the same follow-up work to a kind of case → a new rule in the rulebook).
// 4. Low-risk items activate immediately; anything touching money, owners, safety or public statements stays
//    "proposed" until a person approves it (nodes.json → learning).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { structured, llmAvailable } from './llm.mjs';
import { LEARNER, ANSWER_MATCH } from './prompts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const STOP = new Set('the and for you are can any our its this that with have from your there their what when where which would could should about into just will them they also been were please thanks thank hello hallo hola ciao some more than very here does doesn know like around near close want need tell is'.split(' '));
export const keywords = (text) => [...new Set((text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-zäöüß]{3,}/g) || [])].filter((w) => !STOP.has(w));

export class Learner {
  constructor(store, cfg, { path, persist = true } = {}) {
    this.store = store;
    this.cfg = cfg.learning;
    this.risk = cfg.learning.neverAutoActivate;
    this.path = path || join(here, '..', this.cfg.store);
    this.persist = persist;
    const loaded = this.load();
    store.set('learning', loaded, 'learning store loaded');
    this.seq = Math.max(0, ...[...loaded.answers, ...loaded.skills, ...loaded.rules].map((x) => Number(String(x.id).split('-').pop()) || 0));
  }

  get state() { return this.store.state.learning; }

  load() {
    const empty = { resolutions: [], answers: [], skills: [], rules: [] };
    // Persisting runs (the UI server) continue from what people taught; test runs start from the empty seed.
    const file = this.persist && existsSync(this.path) ? this.path : join(dirname(this.path), 'learned.seed.json');
    if (!existsSync(file)) return empty;
    try { return { ...empty, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { return empty; }
  }

  save() {
    if (!this.persist) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.state, null, 2));
  }

  id(prefix) { return `${prefix}-${String(++this.seq).padStart(3, '0')}`; }

  // ---------------- generalisation ----------------

  /** Values of this case that should become variables in a reusable template (longest first). */
  variablesFor(world, incident) {
    const r = world.reservationById.get(incident.originReservationId || incident.reservationIds[0]);
    const u = world.resolveUnit(incident.unitIds[0]);
    const v = {
      guestName: r?.guest.fullName, firstName: r?.guest.firstName, unitName: u?.name,
      propertyName: u?.property?.profile?.name, city: u?.cityName,
      wifiName: u?.wifi?.ssid, wifiPassword: u?.wifi?.password,
      arrivalDate: r?.arrivalDate, departureDate: r?.departureDate,
    };
    return Object.fromEntries(Object.entries(v).filter(([, val]) => val && String(val).length >= 3));
  }

  generalise(text, vars) {
    let out = text;
    for (const [k, val] of Object.entries(vars).sort((a, b) => String(b[1]).length - String(a[1]).length)) {
      out = out.split(String(val)).join(`{${k}}`);
    }
    // Codes (4+ digits, or digits with #) left in the text only hold for this flat → narrow the scope to the flat.
    // Times, prices and durations are fine to reuse within the scope.
    const specific = (out.replace(/\{\w+\}/g, '').match(/\b\d{4,}#?\b|\b\d+#/g) || []).filter((x) => !/^20\d\d$/.test(x));
    return { template: out, specific };
  }

  render(template, vars) {
    return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
  }

  scopeFor(world, incident, specific) {
    const u = world.resolveUnit(incident.unitIds[0]);
    if (specific.length) return { level: 'unit', id: u?.id };
    return { level: 'property', id: u?.propertyId };
  }

  inScope(world, scope, unitId) {
    const u = world.resolveUnit(unitId);
    if (!scope || scope.level === 'global') return true;
    return { unit: u?.id, building: u?.buildingId, property: u?.propertyId, city: u?.cityId }[scope.level] === scope.id;
  }

  /** Narrowest place all examples share: one flat → that flat (if codes) / its property; else property; else city. */
  widestScope(examples) {
    const w = this.store.world;
    if (examples.some((e) => e.scope.level === 'unit') && new Set(examples.map((e) => e.unitId)).size === 1) return examples[0].scope;
    const units = examples.map((e) => w.resolveUnit(e.unitId));
    if (new Set(units.map((u) => u?.propertyId)).size === 1) return { level: 'property', id: units[0]?.propertyId };
    if (new Set(units.map((u) => u?.cityId)).size === 1) return { level: 'city', id: units[0]?.cityId };
    return { level: 'global' };
  }

  isRisky({ node, reason, steps }) {
    return this.risk.reasons.includes(reason) || this.risk.nodes.includes(node)
      || steps.some((s) => !this.cfg.autoActivateStepTypes.includes(s.type) || (s.type === 'handoff' && this.risk.nodes.includes(s.node)));
  }

  // ---------------- record + learn ----------------

  /** Called when a person resolves a ticket. Returns what was learned (if anything). */
  async record({ world, ticket, incident, signals, resolution, now, useLlm = llmAvailable() }) {
    const vars = this.variablesFor(world, incident);
    const sig = [...incident.signalIds].reverse().map((id) => signals.find((s) => s.id === id)).find((s) => s?.kind === 'guest_message');
    const steps = (resolution.actions || []).map((a) => {
      if (a.type === 'message' || a.type === 'job') {
        const g = this.generalise(a.text, vars);
        return { ...a, text: g.template, specific: g.specific };
      }
      return { ...a };
    });
    const ctxFacts = (incident.decision?.facts || []).flatMap((f) => f.tags || []);
    const res = {
      id: this.id('RES'),
      at: now,
      ticketKey: ticket.skillKey || ticket.key,
      team: ticket.team,
      reason: ticket.humanReason,
      caseType: incident.caseType,
      cues: Object.keys(incident.cues).filter((k) => incident.cues[k] === true),
      factTags: [...new Set(ctxFacts)],
      question: sig?.text || null,
      questionKeywords: keywords(sig?.text),
      steps,
      teach: !!resolution.teach,
      note: resolution.note || '',
      unitId: incident.unitIds[0],
      scope: this.scopeFor(world, incident, steps.flatMap((s) => s.specific || [])),
    };
    if (useLlm && res.question && steps.some((s) => s.type === 'message')) {
      try {
        const g = await structured({ system: LEARNER.system, schema: LEARNER.schema, user: LEARNER.user({ resolution: res, variables: Object.keys(vars) }) });
        res.llm = g.data; // generalised intent + template suggestion, kept for review
        if (g.data.intentKeywords?.length) res.questionKeywords = [...new Set([...res.questionKeywords, ...g.data.intentKeywords.map((k) => k.toLowerCase())])];
      } catch (e) { res.llmError = e.message; }
    }
    this.state.resolutions.push(res);
    const learned = this.learn(res);
    this.save();
    this.store.emit({ path: 'learning', value: learned, reason: 'human resolution recorded' });
    return { resolution: res, learned };
  }

  sameSteps(a, b) {
    const sig = (steps) => steps.map((s) => (s.type === 'handoff' ? `handoff:${s.node}:${s.key}` : s.type === 'set_priority' ? `prio:${s.priority}` : `${s.type}`)).sort().join('|');
    return sig(a) === sig(b);
  }

  learn(res) {
    const out = [];
    const similar = this.state.resolutions.filter((r) => r.team === res.team && r.ticketKey === res.ticketKey && this.sameSteps(r.steps, res.steps));
    const enough = res.teach && this.cfg.teachAfterOne ? true : similar.length >= this.cfg.minExamples;
    if (!enough) return [{ kind: 'pending', note: `Seen ${similar.length}/${this.cfg.minExamples} times — will learn on repetition (or teach:true)` }];
    const examples = res.teach ? [res] : similar;
    // One example: no cue conditions (too narrow to match the next similar case). Two or more: only the cues all share.
    const sharedCues = examples.length >= 2 ? examples.map((e) => e.cues).reduce((a, b) => a.filter((x) => b.includes(x))) : [];
    // Conditions: only what ALL examples share, and never flat-specific tags; one taught example → no fact condition.
    const sharedFacts = examples.length >= 2 ? examples.map((e) => e.factTags).reduce((a, b) => a.filter((x) => b.includes(x))).filter((t) => !/^(amenity:|history:|kb_)/.test(t)) : [];
    const scope = this.widestScope(examples);
    const risky = this.isRisky({ node: res.team, reason: res.reason, steps: res.steps });
    const status = risky ? 'proposed' : 'active';

    // Learned ANSWER: a guest question the data could not answer, answered by a person with a message.
    if (res.question && res.steps.some((s) => s.type === 'message') && res.ticketKey === 'answer_guest') {
      const existing = this.state.answers.find((a) => a.template === res.steps.find((s) => s.type === 'message').text);
      if (existing) { existing.examples = [...new Set([...existing.examples, res.id])]; existing.keywords = [...new Set([...existing.keywords, ...res.questionKeywords])]; out.push({ kind: 'answer', item: existing, updated: true }); }
      else {
        const a = { id: this.id('L-ANS'), status, keywords: [...new Set(examples.flatMap((e) => e.questionKeywords))], template: res.steps.find((s) => s.type === 'message').text, scope, examples: examples.map((e) => e.id), createdAt: res.at, uses: 0 };
        this.state.answers.push(a);
        out.push({ kind: 'answer', item: a });
      }
    }
    // Learned SKILL: the node escalated this ticket key; people did the same steps → do them automatically.
    else if (res.steps.length) {
      const key = `${res.team}:${res.ticketKey}`;
      let s = this.state.skills.find((x) => `${x.team}:${x.ticketKey}` === key && this.sameSteps(x.steps, res.steps));
      if (s) { s.examples = [...new Set([...s.examples, ...examples.map((e) => e.id)])]; out.push({ kind: 'skill', item: s, updated: true }); }
      else {
        s = { id: this.id('L-SKL'), status, team: res.team, ticketKey: res.ticketKey, overridesReason: res.reason, when: { caseType: res.caseType, cues: sharedCues, factTags: sharedFacts }, steps: res.steps, scope, examples: examples.map((e) => e.id), createdAt: res.at, uses: 0 };
        this.state.skills.push(s);
        out.push({ kind: 'skill', item: s });
      }
      // Learned RULE: people handed follow-up work to another node → that work should be created up front next time.
      for (const h of res.steps.filter((st) => st.type === 'handoff')) {
        const ruleKey = `${res.caseType}:${h.node}:${h.key}`;
        let rule = this.state.rules.find((r) => r.ruleKey === ruleKey);
        if (rule) { rule.examples = [...new Set([...rule.examples, ...examples.map((e) => e.id)])]; continue; }
        const when = {};
        for (const cue of sharedCues) when[`cues.${cue}`] = true;
        if (sharedFacts.length) when.facts = { has: sharedFacts.find((t) => !/^amenity:|^history:/.test(t)) || sharedFacts[0] };
        rule = {
          id: this.id('L-RULE'), ruleKey, status: this.isRisky({ node: h.node, reason: res.reason, steps: [h] }) ? 'proposed' : 'active',
          learned: true, case: res.caseType, when,
          because: `Learned from ${examples.length} human resolution(s): for ${res.caseType.replace(/_/g, ' ')} people also ${h.title || `${h.node}:${h.key}`}`,
          then: { tickets: [{ key: h.key, team: h.node, title: h.title || h.key }] },
          examples: examples.map((e) => e.id), createdAt: res.at,
        };
        this.state.rules.push(rule);
        out.push({ kind: 'rule', item: rule });
      }
    }
    return out;
  }

  /** A person approves a proposed learned item. */
  approve(id) {
    const item = [...this.state.answers, ...this.state.skills, ...this.state.rules].find((x) => x.id === id);
    if (item) { item.status = 'active'; item.approvedAt = this.store.state.clock.now; this.save(); }
    return item;
  }

  // ---------------- use what was learned ----------------

  matchAnswer(world, question, unitId) {
    const q = keywords(question);
    if (!q.length) return null;
    let best = null;
    for (const a of this.state.answers.filter((x) => x.status === 'active' && this.inScope(world, x.scope, unitId))) {
      const shared = q.filter((w) => a.keywords.includes(w));
      const jaccard = shared.length / new Set([...q, ...a.keywords]).size;
      if (shared.length >= this.cfg.answerMatch.minSharedKeywords || jaccard >= this.cfg.answerMatch.minJaccard) {
        if (!best || shared.length > best.shared.length) best = { answer: a, shared, jaccard };
      }
    }
    return best;
  }

  /**
   * Meaning-based match (LLM): does the new question ask the same thing as a question a person already answered?
   * Used when keyword overlap is too small (different wording or language). Only learned answers in scope are offered.
   */
  async matchAnswerSemantic(world, question, unitId) {
    const cands = this.state.answers.filter((x) => x.status === 'active' && this.inScope(world, x.scope, unitId));
    if (!cands.length) return null;
    const qOf = (a) => a.examples.map((id) => this.state.resolutions.find((r) => r.id === id)?.question).filter(Boolean);
    try {
      const r = await structured({ system: ANSWER_MATCH.system, schema: ANSWER_MATCH.schema, user: ANSWER_MATCH.user({ question, candidates: cands.map((a) => ({ id: a.id, questions: qOf(a), answer: a.template })) }) });
      const hit = cands.find((a) => a.id === r.data.matchId);
      return hit && r.data.sameQuestion ? { answer: hit, shared: ['same meaning (LLM)'], jaccard: 1 } : null;
    } catch { return null; }
  }

  matchSkill(world, ticket, incident) {
    const cues = Object.keys(incident.cues).filter((k) => incident.cues[k] === true);
    const tags = (incident.decision?.facts || []).flatMap((f) => f.tags || []);
    return this.state.skills.find((s) => s.status === 'active' && s.team === ticket.team && s.ticketKey === (ticket.skillKey || ticket.key)
      && s.when.caseType === incident.caseType
      && s.when.cues.every((c) => cues.includes(c))
      && s.when.factTags.every((t) => tags.includes(t))
      && this.inScope(world, s.scope, incident.unitIds[0])) || null;
  }

  activeRules() { return this.state.rules.filter((r) => r.status === 'active'); }
}
