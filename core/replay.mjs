// Replay clock: turns situations[].whatCanStillHappen into a time-ordered signal stream.
// "If …" events only happen when a condition holds; by default we include them (demo shows the branch),
// and a predicate can drop them.

export function timeline(world, { situations = world.raw.situations, includeConditional = true, until } = {}) {
  const events = [];
  for (const s of situations) {
    s.whatCanStillHappen.forEach((e, i) => {
      const conditional = /^if\b/i.test(e.text);
      if (conditional && !includeConditional) return;
      if (until && e.at > until) return;
      events.push({
        id: `${s.id}-E${String(i + 1).padStart(2, '0')}`,
        situationId: s.id,
        conditional,
        signal: { id: `${s.id}-E${String(i + 1).padStart(2, '0')}`, at: e.at, kind: e.kind, by: e.by, text: e.text, refs: e.refs || {} },
        fallback: { unitId: s.refs.unitResourceIds[0], reservationId: s.refs.reservationResourceIds[0] },
      });
    });
  }
  return events.sort((a, b) => new Date(a.signal.at) - new Date(b.signal.at));
}

/** Step the engine through the timeline; proactive scan runs at every hour boundary crossed. */
export function* replay(engine, events) {
  let lastHour = null;
  for (const ev of events) {
    const hour = ev.signal.at.slice(0, 13);
    if (hour !== lastHour) {
      const opened = engine.scan(ev.signal.at);
      if (opened.length) yield { type: 'scan', at: ev.signal.at, opened };
      lastHour = hour;
    }
    const result = engine.ingest(ev.signal, { situationId: ev.situationId, fallback: ev.fallback });
    yield { type: 'event', event: ev, result };
  }
}

/** Async replay through any ingest function (e.g. LLM understanding). Same scan cadence as replay(). */
export async function replayWith(engine, events, ingestFn, afterEach = async () => {}) {
  let lastHour = null;
  for (const ev of events) {
    const hour = ev.signal.at.slice(0, 13);
    if (hour !== lastHour) { engine.scan(ev.signal.at); lastHour = hour; }
    await ingestFn(ev.signal, { situationId: ev.situationId, fallback: ev.fallback });
    await afterEach(ev);
  }
}
