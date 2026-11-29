// Cases: list + timeline of one case (signals → rules fired and why → team tickets → guest messages, facts used).
import { api, esc, $, toast, prioDot, caseChip, scopeChip, caseIcon, render, append, help } from '../lib.js';
import { store, route, go } from '../app.js';

let filter = 'all';
let query = ''; // search by guest name, flat or kind of case
let detailCache = { id: null, key: null, html: '' };

export function renderCases(el) {
  const s = store.state;
  const { arg } = route();
  if (!$('#cs-list', el)) {
    render(el, `<div class="split">
      <div class="card"><div class="card-h"><h2>Cases${help('One case is one guest problem (or one building problem), with tasks for one or more teams. Click a case to see what happened, what needs a person, the reasoning and the progress. The eye marks cases caught before any guest wrote.')}</h2><span class="faint" id="cs-count" style="font-size:12.5px"></span></div>
        <div style="padding:0 16px 8px"><input class="input" id="cs-search" placeholder="Search guest, flat or case…" style="height:34px" /></div>
        <div class="filters" id="cs-filters">${['open', 'person', 'proactive', 'closed', 'all'].map((f) => `<button data-f="${f}">${{ open: 'Open', person: 'Needs a person', proactive: 'Caught early', closed: 'Closed', all: 'All' }[f]}</button>`).join('')}</div>
        <div class="list" id="cs-list"></div></div>
      <div class="card" id="cs-detail"></div></div>`);
    $('#cs-search', el).oninput = (e) => { query = e.target.value.trim().toLowerCase(); renderCases(el); };
    $('#cs-filters', el).onclick = (e) => { if (e.target.dataset.f) { filter = e.target.dataset.f; renderCases(el); } };
    $('#cs-list', el).onclick = (e) => { const r = e.target.closest('.row'); if (r) go(`#/cases/${r.dataset.id}`); };
    $('#cs-detail', el).onclick = (e) => { if (e.target.closest('[data-close]')) go('#/cases'); else partnerReply(e); };
  }
  [...$('#cs-filters', el).children].forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  const list = s.incidents
    .filter((i) => (filter === 'open' ? i.status !== 'closed' : filter === 'closed' ? i.status === 'closed' : filter === 'person' ? i.tickets.human > 0 : filter === 'proactive' ? i.proactive : true))
    .filter((i) => store.team === 'all' || s.tickets.some((t) => t.incidentId === i.id && t.team === store.team))
    .filter((i) => !query || [i.label, i.id, ...(i.guests || []), ...(i.units || [])].join(' ').toLowerCase().includes(query))
    .sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || order[a.priority] - order[b.priority] || (a.openedAt < b.openedAt ? 1 : -1));
  $('#cs-count', el).textContent = `${list.length} shown`;
  const PR = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };
  const status = (i) => (i.status === 'closed' ? ['auto', 'Closed'] : i.tickets.human ? ['human', 'Needs a person'] : ['accent', 'In progress']);
  render($('#cs-list', el), list.length ? `<table class="cs-table"><thead><tr><th>ID</th><th>Case</th><th>Guest</th><th>Priority</th><th>Status</th></tr></thead><tbody>${list.map((i) => {
    const [sc, st] = status(i);
    return `<tr class="row ${arg === i.id ? 'sel' : ''}" data-id="${i.id}">
      <td><span class="cs-id">${esc(i.id)}</span></td>
      <td><div class="cs-case">${caseIcon(i.caseType)}<span>${esc(i.label)}</span>${i.proactive ? '<i class="ti ti-eye cs-early" title="Caught early"></i>' : ''}</div></td>
      <td><div class="cs-guest">${esc(i.guests[0] || '—')}${i.guests.length > 1 ? ` <span class="faint">+${i.guests.length - 1}</span>` : ''}</div><div class="cs-flat">${esc(i.units[0] || '')}</div></td>
      <td><span class="cs-prio">${prioDot(i.priority)}${PR[i.priority] || esc(i.priority)}</span></td>
      <td><span class="cs-st ${sc}">${st}</span></td></tr>`;
  }).join('')}</tbody></table>` : '<div class="empty">No cases here.</div>');
  const split = $('.split', el);
  split.classList.toggle('one', !arg);
  if (arg) renderDetail($('#cs-detail', el), arg);
  else { render($('#cs-detail', el), ''); detailCache = { id: null, key: null }; }
}

async function renderDetail(box, id) {
  const d = await api(`case/${id}`).catch(() => null);
  if (!d) { render(box, '<div class="empty">Case not found.</div>'); return; }
  const key = JSON.stringify([d.status, d.priority, d.tickets.map((t) => t.status + t.priority), d.history.length, d.messages.length]);
  if (detailCache.id === id && detailCache.key === key) return;
  const open = detailCache.id === id ? [...box.querySelectorAll('details[open]')].map((x) => x.dataset.k) : [];
  detailCache = { id, key };
  render(box, detailHtml(d));
  for (const k of open) box.querySelector(`details[data-k="${k}"]`)?.setAttribute('open', '');
}

// ---------------------------------------------------------------- case detail, written for a supervisor
// Order: what happened → what needs a person → reasoning, progress (with partner answers) and timeline on demand.

const time = (local) => (local || '').slice(11, 16);
// One-click answers per partner for the demo.
const QUICK = {
  cleaning: [{ label: '<i class="ti ti-check"></i>No damage', text: 'Checkout done, photos taken: no damage found.', cls: 'accent' }, { label: '<i class="ti ti-alert-triangle"></i>Damage found', text: 'Checkout photos show damage: broken chair and a stain on the sofa.', cls: '' }],
  default: [{ label: '<i class="ti ti-check"></i>Fixed', text: 'Repaired, it works again.', cls: 'accent' }],
};
const PARTY = { technician: 'technician', owner: 'owner', building_mgmt: 'building management', cleaning: 'cleaning partner' };

/** Demo control: send what the outside partner answered; it enters the network as that partner's message. */
async function partnerReply(e) {
  const b = e.target.closest('[data-pr]');
  if (!b) return;
  const box = b.closest('.cd-partner');
  const input = box.querySelector('input');
  const text = b.dataset.pr === 'quick' ? b.dataset.text : input.value.trim();
  if (!text) { input.focus(); return; }
  box.querySelectorAll('button').forEach((x) => (x.disabled = true));
  try {
    const r = await api(`tickets/${box.dataset.tid}/partner-reply`, { text });
    toast(r.status === 'done' ? 'Partner reply received: task done.' : 'Partner reply received.');
    detailCache.key = null;
  } catch (x) { toast(x.message); box.querySelectorAll('button').forEach((y) => (y.disabled = false)); }
}

const PRIO = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };

/** "Answered (llm, sources: a, b): "…"" → "Answered: "…"" — internal ids stay out of the admin view. */
const cleanAction = (a) => String(a).replace(/\s*\((?:llm|keywords|offline)[^)]*\)/i, '').replace(/\b(?:kne|unt|rsv|job)-[\w.-]+/g, '').replace(/\(\s*\)|sources?:\s*,?/g, '').replace(/\s{2,}/g, ' ').trim();

function statusOf(d) {
  const human = d.tickets.filter((t) => t.status === 'needs_human').length;
  const waiting = d.tickets.filter((t) => t.status === 'waiting_external').length;
  if (d.status === 'closed') return { cls: 'auto', icon: 'ti-circle-check', text: 'Closed' };
  if (human) return { cls: 'human', icon: 'ti-user', text: `Needs a person (${human})` };
  if (waiting) return { cls: 'wait', icon: 'ti-hourglass', text: 'Waiting on a partner' };
  return { cls: 'accent', icon: 'ti-loader-2', text: 'In progress' };
}

/** Proactive cases: no guest wrote, so show what in the data made the network open it. */
function caughtEarly(d) {
  if (!d.proactive) return '';
  const reasons = [...new Set(d.history.filter((h) => h.change === 'proactive' && h.reason).map((h) => h.reason))];
  return `<div class="cd-early"><div class="cd-early-h"><i class="ti ti-eye"></i>Caught before any guest noticed — why</div>
    ${reasons.map((r) => `<div class="cd-early-r">${esc(r)}</div>`).join('') || '<div class="cd-early-r">Found by the proactive check of the data.</div>'}
</div>`;
}

/** What happened, in one block: the guest's latest words (with what Gemini saw in a photo), or what was spotted in the data. */
function whatHappened(d) {
  if (d.proactive && !d.signals.some((x) => x.kind === 'guest_message')) return caughtEarly(d);
  const sig = [...d.signals].reverse().find((x) => x.kind === 'guest_message');
  if (!sig) return '';
  const r = sig.photo?.reading;
  return `<div class="cd-said"><div class="cd-said-h">${esc(sig.from || 'Guest')} wrote · ${esc(time(sig.local))}</div>
    <div class="cd-said-t">“${esc(sig.text)}”</div>
    ${sig.photo ? `<div class="cd-said-photo"><img src="${esc(sig.photo.dataUrl)}" alt="Photo from the guest" /><div>${r ? `<b>Gemini saw:</b> ${esc(r.description)}${r.healthOrSafety ? ' <span class="chip human"><i class="ti ti-alert-triangle"></i>health or safety</span>' : ''}` : esc(sig.photo.note || 'Photo not read')}</div></div>` : ''}
    ${d.proactive ? '<div class="faint" style="font-size:12px;margin-top:6px"><i class="ti ti-eye"></i> This case was opened early by the proactive check; the guest wrote later.</div>' : ''}</div>`;
}

/** Tasks that need a person, at the top. */
function needsYou(d) {
  const ts = d.tickets.filter((t) => t.status === 'needs_human');
  if (!ts.length) return '';
  return `<div class="cd-needs">${ts.map((t) => `<details class="cd-need" data-k="need-${esc(t.id)}"><summary><i class="ti ti-user"></i><span>Needs a person · ${esc(t.teamName)}</span>
    <a class="btn sm" href="#/queue/${esc(t.id)}">Open<i class="ti ti-arrow-right"></i></a></summary><div class="cd-need-b">${esc(t.brief || t.title)}</div></details>`).join('')}</div>`;
}

/** Every task as one clean line; details (what exactly was done) open on click. */
function teamWork(d) {
  const rows = d.tickets.filter((t) => t.status !== 'cancelled');
  if (!rows.length) return '';
  const st = (t) => (t.status === 'needs_human' ? ['human', 'ti-user', 'Needs a person'] : t.status === 'waiting_external' ? ['wait', 'ti-hourglass', `Waiting · ${PARTY[t.waitingParty] || t.waitingParty || 'partner'}`] : t.status === 'done' ? ['auto', 'ti-check', t.resolution === 'auto' ? 'Done' : 'Done by a person'] : ['accent', 'ti-loader-2', 'In progress']);
  const title = (t) => t.title.replace(/\s*\((?:support skill)\)/, '').replace(/\s*\([^)]*\)\s*$/, '');
  const doneN = rows.filter((t) => t.status === 'done').length;
  return `<details data-k="prog"><summary><i class="ti ti-list-check"></i>Progress <span class="faint">${doneN} of ${rows.length} tasks done</span></summary><div class="cd-prog" style="margin-top:10px">${rows.map((t) => {
    const [c, ic, lbl] = st(t);
    const detail = t.status !== 'needs_human' && t.actions.length ? esc(cleanAction(t.actions[0])) : '';
    const partner = t.status === 'waiting_external' ? `<div class="cd-partner" data-tid="${esc(t.id)}"><input class="input" placeholder="Demo: answer as the ${esc(PARTY[t.waitingParty] || 'partner')}…" />
      <button class="btn sm" data-pr="send">Send</button>${(QUICK[t.waitingParty] || QUICK.default).map((q) => `<button class="btn sm ${q.cls}" data-pr="quick" data-text="${esc(q.text)}">${q.label}</button>`).join('')}</div>` : '';
    return `<details class="cd-row ${c}"><summary><span class="cd-ic"><i class="ti ${ic}"></i></span><span class="cd-rt">${esc(title(t))}</span><span class="cd-team">${esc(t.teamName)}</span>${c === 'auto' ? '' : `<span class="cd-st ${c}">${esc(lbl)}</span>`}</summary>
      ${detail ? `<div class="cd-rd">${detail}</div>` : ''}${partner}</details>`;
  }).join('')}</div></details>`;
}

function why(d) {
  if (!d.decision?.because?.length) return '';
  const rows = d.decision.because.map((b) => { const [rid, ...rest] = b.split(': '); return { rid, text: rest.join(': ') || rid }; });
  return `<details data-k="why"><summary><i class="ti ti-scale"></i>Reasoning <span class="faint">${rows.length} rule${rows.length === 1 ? '' : 's'}</span></summary>
    <ul class="cd-why-list" style="margin-top:10px">${rows.map((r) => `<li><span>${esc(r.text)}</span><span class="cd-rule" title="Rule in the rulebook">${esc(r.rid)}</span></li>`).join('')}</ul></details>`;
}

/** History entries in plain words; internal bookkeeping lines are left out. */
function humanize(h, d) {
  const c = h.change || '';
  const t = h.ticketId ? d.tickets.find((x) => x.id === h.ticketId) : null;
  const tt = t ? `${t.teamName}: ${t.title}` : '';
  let m;
  if (c.startsWith('incident_opened')) return ['case', 'Case opened'];
  if ((m = c.match(/^ticket_created \[(.+?)\] (.+?) \(/))) return ['', `Task for ${m[1]}: ${m[2]}`];
  if (/→ needs_human/.test(c)) return ['human', `Sent to a person · ${tt}`];
  if (/needs_human → done/.test(c)) return ['auto', `Resolved by a person · ${tt}`];
  if (/→ done/.test(c)) return ['auto', `Done automatically · ${tt}`];
  if (/→ waiting_external/.test(c)) return ['wait', `Waiting for ${t?.waitingParty || 'a partner'} · ${tt}`];
  if (/→ cancelled/.test(c)) return ['', `Not needed · ${tt}`];
  if ((m = c.match(/^priority:? (\w+) → (\w+)/))) return ['', `Priority ${m[1]} → ${m[2]}`];
  if (c.startsWith('flag')) return ['', `Flagged: ${c.replace(/^flag:? ?/, '').replace(/_/g, ' ')}`];
  if (c.startsWith('guest_message') && c.includes('sent')) return ['auto', 'Reply sent to the guest'];
  if (c === 'incident_closed') return ['auto', 'Case closed'];
  if (c.startsWith('scope_promoted')) return ['case', 'Became a building incident'];
  if (c.startsWith('learned')) return ['auto', `Learned ${c.replace('learned ', '')}`];
  return null;
}

function more(d) {
  const tl = [
    ...d.signals.map((s) => ({ at: s.at, local: s.local, cls: 'signal', text: `${s.kind === 'guest_message' ? 'Guest' : esc(s.by || 'System')}: "${esc(s.text.slice(0, 140))}${s.text.length > 140 ? '…' : ''}"` })),
    ...d.history.map((h) => { const x = humanize(h, d); return x && { at: h.at, local: h.local, cls: x[0], text: esc(x[1]) }; }).filter(Boolean),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return `<div class="section cd-more">
    ${why(d)}
    ${teamWork(d)}
    <details data-k="tl"><summary><i class="ti ti-timeline"></i>Step-by-step timeline <span class="faint">${tl.length} events</span></summary>
      <div class="timeline" style="margin-top:10px">${tl.map((x) => `<div class="tl ${x.cls}"><span class="when">${esc(time(x.local))}</span>${x.text}</div>`).join('')}</div></details>
  </div>`;
}

function detailHtml(d) {
  const st = statusOf(d);
  return `<div class="detail">
    <div class="head"><div class="cd-icon">${caseIcon(d.caseType)}</div>
      <div style="flex:1;min-width:0"><h1 style="font-size:19px">${esc(d.label)} <span class="cs-id">${esc(d.id)}</span></h1>
        <div class="muted" style="font-size:13px">${esc(d.guests.join(', ') || 'no guest')} · ${esc(d.units.join(', '))}</div></div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <button class="q-close cd-close" data-close="1" type="button" aria-label="Close the case"><i class="ti ti-x"></i></button>
        ${st.cls === 'human' ? '' : `<span class="chip ${st.cls}"><i class="ti ${st.icon}"></i>${st.text}</span>`}
        <span class="faint" style="font-size:12px">${prioDot(d.priority)} ${PRIO[d.priority] || d.priority}${d.scope === 'building' ? ' · whole building' : ''}</span></div></div>
    ${whatHappened(d)}
    ${needsYou(d)}
    ${more(d)}
  </div>`;
}
