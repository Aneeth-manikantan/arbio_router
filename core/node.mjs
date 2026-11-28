// A team node: config (nodes.json) + a skill module (core/roles/*) + its state variables in the shared store.
export class Node {
  constructor(id, config, roleModule, store) {
    this.id = id;
    this.config = config;
    this.skills = roleModule?.skills || {};
    this.store = store;
    store.registerNode(id, { ...config, skills: Object.keys(this.skills) });
  }

  get state() { return this.store.state.nodes[this.id]; }

  /** Find the skill for a ticket key (exact, or by prefix for keys like warn_arrival_<reservation>). */
  skillFor(key) {
    if (this.skills[key]) return this.skills[key];
    const prefix = Object.keys(this.skills).find((k) => key.startsWith(`${k}_`));
    return prefix ? this.skills[prefix] : null;
  }

  canHandOffTo(nodeId) { return (this.config.edges || []).includes(nodeId); }

  async handle(ticket, ctx) {
    const skill = this.skillFor(ticket.key);
    this.store.patch(`nodes.${this.id}`, { status: 'working' });
    let result;
    try {
      result = skill
        ? await skill(ticket, ctx)
        : { outcome: 'human', reason: 'no_skill', brief: `The ${this.config.name} node has no skill for "${ticket.key}" yet — handle it and consider adding a skill.`, actions: [] };
    } catch (e) {
      result = { outcome: 'human', reason: 'skill_error', brief: `Skill "${ticket.key}" failed: ${e.message}`, actions: [] };
    }
    // Learned from people: if this node would escalate but colleagues already showed how to do it, do that instead.
    if (result.outcome === 'human' && ctx.learner && ctx.runLearnedSkill) {
      const learned = ctx.learner.matchSkill(ctx.world, ticket, ctx.incident);
      if (learned) result = await ctx.runLearnedSkill(learned, ticket, ctx, result);
    }
    for (const h of result.handoffs || []) if (!this.canHandOffTo(h.node)) throw new Error(`Node ${this.id} has no edge to ${h.node} (nodes.json)`);
    const s = this.state;
    s.counters[result.outcome === 'wait' ? 'waiting' : result.outcome === 'handoff' ? 'handoff' : result.outcome === 'human' ? 'human' : 'auto']++;
    s.lastAction = { at: ctx.now, ticketId: ticket.id, outcome: result.outcome, text: (result.actions || []).join(' · ') || result.brief || '' };
    s.status = 'idle';
    this.store.emit({ path: `nodes.${this.id}`, value: s, reason: `${ticket.key} → ${result.outcome}` });
    return result;
  }
}
