// LLM understanding layer: classify a signal with Bedrock (CLASSIFIER prompt), map it to the engine's shape,
// split multi-problem messages into separate cases, and fall back to keywords if the LLM is off or fails.
import { CLASSIFIER } from './prompts.mjs';
import { structured, llmAvailable } from './llm.mjs';
import { classifySignal } from './classify.mjs';
import { senderKind } from './world.mjs';
import { local, recentChat } from './engine.mjs';

export async function classifyWithLlm(engine, signal, fallback = {}) {
  const kw = classifySignal(signal);
  const kwOthers = (kw.otherCases || []).map((c) => ({ caseType: c, cues: {}, confidence: kw.confidence, by: 'keywords' }));
  if (!llmAvailable() || signal.kind !== 'guest_message') return { primary: kw, others: signal.kind === 'guest_message' ? kwOthers : [] };
  const w = engine.world;
  const { unitId, reservationId } = engine.resolveRefs(signal, fallback);
  const u = w.resolveUnit(unitId);
  const r = reservationId && w.reservationById.get(reservationId);
  // Earlier messages in this chat, without the current one: lets the model read short follow-ups in context.
  const recent = recentChat(engine, reservationId, signal.at).filter((m) => !(m.from === 'guest' && m.text === signal.text.slice(0, 300)));
  const openCases = engine.incidents.filter((i) => i.status !== 'closed' && reservationId && i.reservationIds.includes(reservationId)).map((i) => i.caseType);
  try {
    const res = await structured({
      system: CLASSIFIER.system,
      schema: CLASSIFIER.schema,
      user: CLASSIFIER.user({
        signal,
        context: {
          unitName: u?.name, city: u?.cityName, heating: u?.technical.heating,
          guestName: r?.guest.fullName, stay: r && `${r.arrivalDate}→${r.departureDate}`, stage: r?.lifecycleState,
          party: r && `${r.guest.composition?.adults || 0} adults, ${r.guest.composition?.children || 0} children, ${r.guest.composition?.infants || 0} infants`,
          openCases, recent,
        },
      }),
    });
    const d = res.data;
    const cues = Object.fromEntries(Object.entries(d.cues || {}).filter(([, v]) => v));
    if (kw.cues.extensionUntil) cues.extensionUntil = kw.cues.extensionUntil; // dates come from the deterministic extractor
    const primary = { caseType: d.caseType, cues, confidence: d.confidence, by: 'llm', update: !!d.isUpdateToOpenCase, evidence: d.evidence, language: d.language, ms: res.ms };
    const others = (d.otherCases || []).filter((c) => c !== d.caseType).map((c) => ({ caseType: c, cues: {}, confidence: d.confidence, by: 'llm', evidence: d.evidence }));
    return { primary, others, ms: res.ms };
  } catch (e) {
    return { primary: { ...kw, llmError: e.message }, others: kwOthers };
  }
}

/** Classify (LLM or keywords) and ingest; extra problems in the same message become their own cases. */
export async function ingestSmart(engine, signal, opts = {}) {
  const { primary, others } = await classifyWithLlm(engine, signal, opts.fallback);
  const main = engine.ingest(signal, { ...opts, classified: primary });
  const extra = others.map((cls, i) => engine.ingest({ ...signal, id: `${main.signal.id}~${i + 2}` }, { ...opts, classified: cls }));
  return { main, extra, classified: primary, others };
}
