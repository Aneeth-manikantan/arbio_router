// Learned: what people taught the network — answers, skills, rules — with approve / reject for proposed ones.
import { api, esc, $, toast, render, append } from '../lib.js';
import { store } from '../app.js';

const statusChip = (s) => (s === 'active' ? '<span class="chip auto">active</span>' : s === 'proposed' ? '<span class="chip human">waiting for approval</span>' : `<span class="chip">${esc(s)}</span>`);
const actions = (it) => (it.status === 'proposed' ? `<div style="display:flex;gap:6px;margin-top:8px"><button class="btn sm accent" data-ap="${it.id}"><i class="ti ti-check"></i>Approve</button><button class="btn sm" data-rj="${it.id}">Reject</button></div>` : '');
const scope = (sc) => (sc ? `<span class="chip outline">${esc(sc.level)}</span>` : '');

export function renderLearned(el) {
  const all = store.state.learning;
  const tm = store.team;
  // One team: only lessons that team uses (answers are given by Guest Communication).
  const L = tm === 'all' ? all : { ...all, answers: tm === 'guest_comm' ? all.answers : [], skills: all.skills.filter((k) => k.team === tm), rules: all.rules.filter((r) => (r.then?.tickets || []).some((t) => t.team === tm)) };
  const section = (title, icon, items, body, emptyText) => `<div class="card"><div class="card-h"><i class="ti ${icon}"></i><h2>${title}</h2><span class="chip">${items.length}</span></div>
    ${items.length ? items.map((it) => `<div class="lcard"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="mono">${esc(it.id)}</span>${statusChip(it.status)}${scope(it.scope)}<span class="faint" style="margin-left:auto;font-size:12px">${it.examples?.length || 0} example(s)${it.uses !== undefined ? ` · used ${it.uses}×` : ''}</span></div>${body(it)}${actions(it)}</div>`).join('') : `<div class="card-b muted" style="font-size:13px">${emptyText}</div>`}</div>`;
  render(el, `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px"><h1>What the network learned</h1><span class="muted" style="font-size:13px">${L.resolutions} human resolution(s) recorded</span></div>
    <p class="muted" style="margin:0 0 16px;font-size:13.5px">When a person resolves a ticket in the human queue, the network turns it into a reusable answer, skill or rule. Low-risk lessons switch on automatically; anything involving money, owners, safety or public statements waits for your approval.</p>
    <div class="learn-grid">
      ${section('Answers', 'ti-message-question', L.answers, (a) => `<div class="tpl">${esc(a.template)}</div><div class="faint" style="font-size:12px">matches: ${esc(a.keywords.slice(0, 10).join(', '))}</div>`, 'Answer a guest question in the human queue twice (or once with "do this automatically") and it appears here.')}
      ${section('Skills', 'ti-tool', L.skills, (k) => `<div style="margin-top:6px"><b style="font-weight:500">${esc(k.team)}</b> · ${esc(k.ticketKey.replace(/_/g, ' '))} <span class="faint">instead of escalating (${esc(k.overridesReason || '')})</span></div><div class="tpl">${k.steps.map((s) => (s.type === 'handoff' ? `→ ${esc(s.node)}: ${esc(s.title || s.key)}` : s.type === 'message' ? `message: ${esc(s.text)}` : `${esc(s.type)}: ${esc(s.text || s.priority || '')}`)).join('<br/>')}</div>`, 'Teach a node how to handle something it escalated.')}
      ${section('Rules', 'ti-git-branch', L.rules, (r) => `<div style="margin-top:6px">${esc(r.because)}</div><div class="tpl mono" style="font-size:11.5px">case ${esc(r.case)} · when ${esc(JSON.stringify(r.when))} → ${r.then.tickets.map((t) => `${esc(t.team)}:${esc(t.key)}`).join(', ')}</div>`, 'Follow-up work people keep adding becomes a rule.')}
    </div>`);
  el.onclick = async (e) => {
    const ap = e.target.closest('[data-ap]'); const rj = e.target.closest('[data-rj]');
    if (ap) { await api(`learning/${ap.dataset.ap}/approve`, {}); toast('Approved — the network uses it from now on.'); }
    if (rj) { await api(`learning/${rj.dataset.rj}/reject`, {}); toast('Rejected.'); }
  };
}
