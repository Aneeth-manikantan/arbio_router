// Learned: what people taught the network — answers, skills, rules — with approve / reject for proposed ones.
// Layout: the three kinds stacked on the left; click one to see its lessons on the right.
import { api, esc, $, toast, render, help } from '../lib.js';
import { store } from '../app.js';

const statusChip = (s) => (s === 'active' ? '<span class="chip auto">active</span>' : s === 'proposed' ? '<span class="chip human">waiting for approval</span>' : `<span class="chip">${esc(s)}</span>`);
const actions = (it) => (it.status === 'proposed' ? `<div style="display:flex;gap:6px;margin-top:8px"><button class="btn sm accent" data-ap="${it.id}"><i class="ti ti-check"></i>Approve</button><button class="btn sm" data-rj="${it.id}">Reject</button></div>` : '');
const scope = (sc) => (sc ? `<span class="chip outline">${esc(sc.level)}</span>` : '');

let selected = null; // 'answers' | 'skills' | 'rules' — nothing open until the person clicks one

const KINDS = [
  {
    key: 'answers', title: 'Answers', icon: 'ti-message-question',
    about: 'Replies people wrote to guest questions the data could not answer. Reused for the next guest who asks the same thing, in any wording or language.',
    empty: 'Answer a guest question in the human queue with "Do this automatically next time" ticked, and it appears here.',
    body: (a) => `<div class="tpl">${esc(a.template)}</div><div class="faint" style="font-size:12px">matches: ${esc(a.keywords.slice(0, 10).join(', '))}</div>`,
  },
  {
    key: 'skills', title: 'Skills', icon: 'ti-tool',
    about: 'Steps a person took for a task a team could not do on its own. Next time, the team does those steps itself instead of asking a person.',
    empty: 'Resolve a task in the human queue (hand off, or note what you did) with "Do this automatically next time" ticked.',
    body: (k) => `<div style="margin-top:6px"><b style="font-weight:500">${esc(k.team)}</b> · ${esc(k.ticketKey.replace(/_/g, ' '))} <span class="faint">instead of escalating (${esc(k.overridesReason || '')})</span></div><div class="tpl">${k.steps.map((s) => (s.type === 'handoff' ? `→ ${esc(s.node)}: ${esc(s.title || s.key)}` : s.type === 'message' ? `message: ${esc(s.text)}` : `${esc(s.type)}: ${esc(s.text || s.priority || '')}`)).join('<br/>')}</div>`,
  },
  {
    key: 'rules', title: 'Rules', icon: 'ti-git-branch',
    about: 'Follow-up work people kept adding to a kind of case. It is now created up front, as a rule in the rulebook.',
    empty: 'When people hand the same follow-up work to a team, it becomes a rule here.',
    body: (r) => `<div style="margin-top:6px">${esc(r.because)}</div><div class="tpl mono" style="font-size:11.5px">case ${esc(r.case)} · when ${esc(JSON.stringify(r.when))} → ${r.then.tickets.map((t) => `${esc(t.team)}:${esc(t.key)}`).join(', ')}</div>`,
  },
];

export function renderLearned(el) {
  const all = store.state.learning;
  const tm = store.team;
  // One team: only lessons that team uses (answers are given by Guest Communication).
  const L = tm === 'all' ? all : { ...all, answers: tm === 'guest_comm' ? all.answers : [], skills: all.skills.filter((k) => k.team === tm), rules: all.rules.filter((r) => (r.then?.tickets || []).some((t) => t.team === tm)) };
  // Redraw only when something on this page changed (live updates arrive constantly; redrawing made the "?" blink).
  const key = JSON.stringify([tm, selected, L.resolutions, L.answers, L.skills, L.rules]);
  if (el.dataset.k === key && el.firstElementChild) return;
  el.dataset.k = key;
  const kind = KINDS.find((k) => k.key === selected);
  const items = kind ? L[kind.key] : [];
  const waiting = (key) => L[key].filter((x) => x.status === 'proposed').length;
  render(el, `
    <div class="learn-wrap${kind ? '' : ' one'}">
      <div class="learn-nav">
        <div class="learn-nav-h">Learned${help(`What the network learned from people (${L.resolutions} human resolution(s) so far). Low-risk lessons switch on at once; anything involving money, owners, safety or public statements waits for your approval.`)}</div>
        ${KINDS.map((k) => `<button class="learn-item${selected === k.key ? ' on' : ''}" data-kind="${k.key}">
          <i class="ti ${k.icon}"></i><span class="learn-t">${k.title}</span>
          ${waiting(k.key) ? `<span class="chip human" title="Waiting for approval">${waiting(k.key)} to approve</span>` : ''}
          <span class="learn-n">${L[k.key].length}</span><i class="ti ti-chevron-right learn-go"></i></button>`).join('')}
      </div>
      ${kind ? `<div class="card learn-detail">
        <div class="card-h"><i class="ti ${kind.icon}"></i><h2>${kind.title}</h2><span class="chip">${items.length}</span>
          <button class="q-close" id="learn-close" type="button" aria-label="Close"><i class="ti ti-x"></i></button></div>
        <div class="faint learn-about">${esc(kind.about)}</div>
        ${items.length ? items.map((it) => `<div class="lcard"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="mono">${esc(it.id)}</span>${statusChip(it.status)}${scope(it.scope)}<span class="faint" style="margin-left:auto;font-size:12px">${it.examples?.length || 0} example(s)${it.uses !== undefined ? ` · used ${it.uses}×` : ''}</span></div>${kind.body(it)}${actions(it)}</div>`).join('') : `<div class="card-b muted" style="font-size:13px">${esc(kind.empty)}</div>`}
      </div>` : ''}
    </div>`);
  el.onclick = async (e) => {
    const k = e.target.closest('[data-kind]');
    if (k) { selected = selected === k.dataset.kind ? null : k.dataset.kind; renderLearned(el); return; }
    if (e.target.closest('#learn-close')) { selected = null; renderLearned(el); return; }
    const ap = e.target.closest('[data-ap]'); const rj = e.target.closest('[data-rj]');
    if (ap) { await api(`learning/${ap.dataset.ap}/approve`, {}); toast('Approved — the network uses it from now on.'); }
    if (rj) { await api(`learning/${rj.dataset.rj}/reject`, {}); toast('Rejected.'); }
  };
}
