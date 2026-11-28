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
const ruleIds = rules.rules.map((r) => r.id);
ok(new Set(ruleIds).size === ruleIds.length, 'duplicate rule ids');
const skills = Object.values(ROLE_MODULES).reduce((n, m) => n + Object.keys(m.skills).length, 0);
console.log(fails ? `\n${fails} config problem(s)` : `Config OK: ${Object.keys(cfg.nodes).length} nodes, ${skills} skills, ${rules.rules.length} rules, ${Object.keys(rules.guestMessages).length} message templates`);
process.exit(fails ? 1 : 0);
