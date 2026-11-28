// Rule evaluator: context + rulebook → Decision with an explainable "because" trace.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const loadRulebook = () => JSON.parse(readFileSync(join(here, 'rules.json'), 'utf8'));

const PRIORITY = ['low', 'medium', 'high', 'urgent'];
export const maxPriority = (a, b) => (PRIORITY.indexOf(a) >= PRIORITY.indexOf(b) ? a : b);
export const priorityRank = (p) => PRIORITY.indexOf(p);

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

function test(value, cond, ctx) {
  if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
    if ('in' in cond) return cond.in.includes(value);
    if ('gte' in cond) return value != null && value >= cond.gte;
    if ('lte' in cond) return value != null && value <= cond.lte;
    if ('has' in cond) return Array.isArray(value) && value.includes(cond.has);
    if ('not' in cond) return !test(value, cond.not, ctx);
    if ('exists' in cond) return (value !== undefined && value !== null && value !== false) === cond.exists;
  }
  return value === cond;
}

export function matches(when, ctx) {
  return Object.entries(when || {}).every(([path, cond]) => {
    if (path === 'any') return cond.some((sub) => matches(sub, ctx));
    if (path === 'all') return cond.every((sub) => matches(sub, ctx));
    return test(get(ctx, path), cond, ctx);
  });
}

/** Evaluate every rule for ctx.case; merge the ones that fire into one decision. */
export function decide(ctx, rulebook) {
  const d = { caseType: ctx.case, scope: null, priority: 'low', tickets: [], offers: [], flags: [], cancel: [], noTechnician: false, autoResolvable: false, guestMessage: null, because: [], firedRules: [] };
  for (const rule of rulebook.rules) {
    const caseOk = typeof rule.case === 'string' ? rule.case === ctx.case : test(ctx.case, rule.case, ctx);
    if (!caseOk || !matches(rule.when, ctx)) continue;
    const t = rule.then;
    d.firedRules.push(rule.id);
    d.because.push(`${rule.id}: ${rule.because}`);
    if (t.scope && !d.scope) d.scope = t.scope;
    if (t.priority) d.priority = maxPriority(d.priority, t.priority);
    for (const tk of t.tickets || []) if (!d.tickets.some((x) => x.key === tk.key)) d.tickets.push({ ...tk, ruleId: rule.id });
    for (const o of t.offers || []) if (!d.offers.includes(o)) d.offers.push(o);
    for (const f of t.flags || []) if (!d.flags.includes(f)) d.flags.push(f);
    d.cancel.push(...(t.cancel || []));
    if (t.noTechnician) d.noTechnician = true;
    if (t.autoResolvable) d.autoResolvable = true;
    if (t.guestMessage) d.guestMessage = t.guestMessage; // later (more specific) rules win
  }
  if (d.noTechnician) d.tickets = d.tickets.filter((t) => t.waitingOn !== 'technician');
  d.tickets = d.tickets.filter((t) => !d.cancel.includes(t.key));
  d.scope ||= 'reservation';
  return d;
}

export function renderMessage(rulebook, key, vars) {
  const tpl = rulebook.guestMessages?.[key];
  if (!tpl) return null;
  return tpl.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
}
