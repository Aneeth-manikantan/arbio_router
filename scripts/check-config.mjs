// Config lint: every ticket a rule can create has a skill on its team's node; every node has a skill module;
// edges point to existing nodes; guest-message templates referenced by rules exist. Run after editing rules/nodes.
import { loadRulebook } from '../core/rules.mjs';
import { loadNetworkConfig, ROLE_MODULES } from '../core/network.mjs';

const rules = loadRulebook();
const cfg = loadNetworkConfig();
let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.log(`✗ ${msg}`); fails++; } };

for (const [id, n] of Object.entries(cfg.nodes)) {
  ok(ROLE_MODULES[id], `node "${id}" has no skill module in ROLE_MODULES (core/network.mjs)`);
  for (const e of n.edges || []) ok(cfg.nodes[e], `node "${id}" has an edge to unknown node "${e}"`);
}
const skillOf = (team, key) => {
  const skills = ROLE_MODULES[team]?.skills || {};
  return skills[key] || Object.keys(skills).find((k) => key.startsWith(`${k}_`));
};
for (const r of rules.rules) {
  for (const t of r.then.tickets || []) {
    ok(cfg.nodes[t.team], `${r.id}: ticket "${t.key}" goes to unknown team "${t.team}"`);
    ok(skillOf(t.team, t.key), `${r.id}: team "${t.team}" has no skill "${t.key}" (it would always go to a person)`);
  }
  if (r.then.guestMessage) ok(rules.guestMessages[r.then.guestMessage], `${r.id}: guest message template "${r.then.guestMessage}" missing`);
  ok(r.because, `${r.id}: missing "because" (every decision must be explainable)`);
}
// Learned items (from people) must also point at real nodes and skills.
const learnedPath = new URL('../learned/learned.json', import.meta.url);
const { existsSync, readFileSync } = await import('node:fs');
if (existsSync(learnedPath)) {
  const learned = JSON.parse(readFileSync(learnedPath, 'utf8'));
  for (const r of learned.rules || []) for (const t of r.then.tickets) ok(skillOf(t.team, t.key), `learned ${r.id}: team "${t.team}" has no skill "${t.key}"`);
  for (const k of learned.skills || []) for (const st of k.steps.filter((x) => x.type === 'handoff')) ok((cfg.nodes[k.team].edges || []).includes(st.node), `learned ${k.id}: ${k.team} has no edge to ${st.node}`);
  console.log(`Learned: ${learned.answers?.length || 0} answers, ${learned.skills?.length || 0} skills, ${learned.rules?.length || 0} rules`);
}
const ruleIds = rules.rules.map((r) => r.id);
ok(new Set(ruleIds).size === ruleIds.length, 'duplicate rule ids');
const skills = Object.values(ROLE_MODULES).reduce((n, m) => n + Object.keys(m.skills).length, 0);
console.log(fails ? `\n${fails} config problem(s)` : `Config OK: ${Object.keys(cfg.nodes).length} nodes, ${skills} skills, ${rules.rules.length} rules, ${Object.keys(rules.guestMessages).length} message templates`);
process.exit(fails ? 1 : 0);
