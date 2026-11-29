// Cases: list + timeline of one case (signals → rules fired and why → team tickets → guest messages, facts used).
import { api, esc, $, toast, prioDot, caseChip, scopeChip, caseIcon, render, append } from '../lib.js';
import { store, route, go } from '../app.js';

let filter = 'all';
let query = ''; // search by guest name, flat or kind of case
let detailCache = { id: null, key: null, html: '' };

export function renderCases(el) {
  const s = store.state;
  const { arg } = route();
  if (!$('#cs-list', el)) {
    render(el, `<div class="split">
      <div class="card"><div class="card-h"><h2>Cases</h2><span class="faint" id="cs-count" style="font-size:12.5px"></span></div>
        <div style="padding:0 16px 8px"><input class="input" id="cs-search" placeholder="Search guest, flat or case…" style="height:34px" /></div>
        <div class="filters" id="cs-filters">${['open', 'person', 'proactive', 'closed', 'all'].map((f) => `<button data-f="${f}">${{ open: 'Open', person: 'Needs a person', proactive: 'Caught early', closed: 'Closed', all: 'All' }[f]}</button>`).join('')}</div>
        <div class="list" id="cs-list"></div></div>
      <div class="card" id="cs-detail"></div></div>`);
    $('#cs-search', el).oninput = (e) => { query = e.target.value.trim().toLowerCase(); renderCases(el); };
    $('#cs-filters', el).onclick = (e) => { if (e.target.dataset.f) { filter = e.target.dataset.f; renderCases(el); } };
    $('#cs-list', el).onclick = (e) => { const r = e.target.closest('.row'); if (r) go(`#/cases/${r.dataset.id}`); };
    $('#cs-detail', el).onclick = partnerReply;
  }
  [...$('#cs-filters', el).children].forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  const list = s.incidents
    .filter((i) => (filter === 'open' ? i.status !== 'closed' : filter === 'closed' ? i.status === 'closed' : filter === 'person' ? i.tickets.human > 0 : filter === 'proactive' ? i.proactive : true))
    .filter((i) => store.team === 'all' || s.tickets.some((t) => t.incidentId === i.id && t.team === store.team))
    .filter((i) => !query || [i.label, i.id, ...(i.guests || []), ...(i.units || [])].join(' ').toLowerCase().includes(query))
    .sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || order[a.priority] - order[b.priority] || (a.openedAt < b.openedAt ? 1 : -1));
  $('#cs-count', el).textContent = `${list.length} shown`;
  render($('#cs-list', el), list.map((i) => `
    <div class="row ${arg === i.id ? 'sel' : ''}" data-id="${i.id}">
      ${prioDot(i.priority)}
      <div style="min-width:0"><div class="title">${caseIcon(i.caseType)} ${esc(i.label)} ${i.proactive ? '<span class="chip accent" style="margin-left:4px">caught early</span>' : ''}</div>
        <div class="meta">${esc(i.guests.join(', ') || '—')} · ${esc(i.units[0] || '')}${i.situationIds.length ? ` · ${esc(i.situationIds.join(', '))}` : ''}</div></div>
      <div style="display:flex;gap:6px;align-items:center">${scopeChip(i.scope)}${caseChip(i)}</div>
    </div>`).join('') || '<div class="empty">No cases here.</div>');
  const target = arg || list[0]?.id;
  if (target) renderDetail($('#cs-detail', el), target);
  else render($('#cs-detail', el), '<div class="empty">No cases yet. Sign in as a guest and send a message — the case appears here.</div>');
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
// Order: what happened in one line → the 4-step story → conversation → what each team did → why (rules) → details on demand.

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
const RES = { email: 'email', guest: 'guest', guest_message: 'Guest' };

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

function oneLine(d) {
  const auto = d.tickets.filter((t) => t.resolution === 'auto').length;
  const human = d.tickets.filter((t) => t.status === 'needs_human').length;
  const teams = new Set(d.tickets.map((t) => t.teamName)).size;
  const who = d.guests[0] ? d.guests[0].split(' ')[0] : 'A guest';
  const what = d.proactive ? 'The network spotted this before any guest noticed' : `${who} wrote in`;
  const did = `${d.tickets.length} task${d.tickets.length === 1 ? '' : 's'} went to ${teams} team${teams === 1 ? '' : 's'}`;
  const how = human ? `${auto} handled automatically, ${human} need${human === 1 ? 's' : ''} a person` : auto === d.tickets.length && auto ? 'all handled automatically' : `${auto} handled automatically`;
  return `${what}. ${did} — ${how}${d.guestInformed ? ', and the guest got a reply' : ''}.`;
}

function steps(d) {
  const sig = d.signals[0];
  const cls = sig?.classified;
  const human = d.tickets.filter((t) => t.status === 'needs_human').length;
  const auto = d.tickets.filter((t) => t.resolution === 'auto').length;
  const teams = [...new Set(d.tickets.map((t) => t.teamName))];
  const st = statusOf(d);
  const items = [
    { icon: d.proactive ? 'ti-eye' : 'ti-message', title: d.proactive ? 'Spotted early' : 'Guest wrote', sub: sig ? `${time(sig.local)} · ${d.proactive ? 'from the data' : esc(d.guests[0] || 'guest')}` : '', state: 'done' },
    { icon: 'ti-brain', title: `Understood: ${esc(d.label)}`, sub: `${PRIO[d.priority] || d.priority} priority${cls?.by ? ` · by ${cls.by === 'llm' ? 'the model' : 'keywords'}` : ''}`, state: 'done' },
    { icon: 'ti-route', title: `Routed to ${teams.length} team${teams.length === 1 ? '' : 's'}`, sub: esc(teams.join(', ') || '—'), state: 'done' },
    { icon: st.icon, title: human ? `${human} for a person` : d.status === 'closed' ? 'Resolved' : 'In progress', sub: `${auto} of ${d.tickets.length} automatic${d.guestInformed ? ' · guest replied' : ''}`, state: human ? 'human' : d.status === 'closed' ? 'done' : 'active' },
  ];
  return `<div class="cd-steps">${items.map((x) => `<div class="cd-step ${x.state}"><div class="cd-dot"><i class="ti ${x.icon}"></i></div><div class="cd-st">${x.title}</div><div class="cd-ss">${x.sub}</div></div>`).join('')}</div>`;
}

function conversation(d) {
  const ins = d.signals.filter((s) => s.kind === 'guest_message').map((s) => ({ at: s.at, local: s.local, from: 'guest', who: s.from, text: s.text, photo: s.photo }));
  const outs = d.messages.filter((m) => m.status === 'sent_auto').map((m) => ({ at: m.sentAt || m.at, local: m.local, from: 'arbio', to: m.to, text: m.text, via: m.via }));
  const all = [...ins, ...outs].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.from === 'guest' ? -1 : 1));
  if (!all.length) return '';
  return `<div class="section"><h3><i class="ti ti-messages"></i>Conversation</h3><div class="cd-chat">${all.map((m) => `
    <div class="cd-b ${m.from}"><div class="cd-bm">${m.from === 'guest' ? esc(m.who || 'Guest') : `Arbio${m.to && d.guests.length > 1 ? ` → ${esc(m.to.split(' ')[0])}` : ''}${m.via?.startsWith('learned') ? ' · learned answer' : m.via === 'llm' ? '' : ''}`} · ${time(m.local)}</div>${esc(m.text)}${m.photo ? photoBlock(m.photo) : ''}</div>`).join('')}</div></div>`;
}

/** A guest photo and what Gemini saw in it (that reading is what the network routed on). */
function photoBlock(p) {
  const r = p.reading;
  const sev = r ? { none: '', minor: 'minor', serious: 'serious', urgent: 'urgent' }[r.severity] : '';
  return `<div class="cd-photo"><img src="${esc(p.dataUrl)}" alt="Photo from the guest" />
    <div class="seen">${r ? `<b style="font-weight:500"><i class="ti ti-eye"></i> Gemini saw:</b> ${esc(r.description)}${r.visibleText ? `<div class="faint">Display: "${esc(r.visibleText)}"</div>` : ''}
      <div style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap">${r.kind !== 'none' ? `<span class="chip">${esc(r.kind.replace(/_/g, ' '))}</span>` : ''}${sev ? `<span class="chip ${sev === 'urgent' ? 'human' : ''}">${sev}</span>` : ''}${r.healthOrSafety ? '<span class="chip human"><i class="ti ti-alert-triangle"></i>health or safety</span>' : ''}</div>`
      : `<span class="faint">${esc(p.note || 'Photo not read')}</span>`}</div></div>`;
}

/** Proactive cases: no guest wrote, so show what in the data made the network open it. */
function caughtEarly(d) {
  if (!d.proactive) return '';
  const reasons = [...new Set(d.history.filter((h) => h.change === 'proactive' && h.reason).map((h) => h.reason))];
  return `<div class="cd-early"><div class="cd-early-h"><i class="ti ti-eye"></i>Caught before any guest noticed — why</div>
    ${reasons.map((r) => `<div class="cd-early-r">${esc(r)}</div>`).join('') || '<div class="cd-early-r">Found by the proactive check of the data.</div>'}
    <div class="faint" style="font-size:12px;margin-top:6px">Found by comparing Arbio's data (locks, equipment, messages, emails, bookings). No guest message was needed.</div></div>`;
}

function teamWork(d) {
  const byTeam = {};
  for (const t of d.tickets) (byTeam[t.teamName] ||= []).push(t);
  const icon = (t) => (t.status === 'needs_human' ? ['human', 'ti-user'] : t.status === 'waiting_external' ? ['wait', 'ti-hourglass'] : t.status === 'done' ? ['auto', t.resolution === 'auto' ? 'ti-bolt' : 'ti-user-check'] : t.status === 'cancelled' ? ['', 'ti-x'] : ['accent', 'ti-loader-2']);
  const label = (t) => (t.status === 'needs_human' ? 'needs a person' : t.status === 'waiting_external' ? `waiting for ${t.waitingParty || 'a partner'}` : t.status === 'done' ? (t.resolution === 'auto' ? 'done automatically' : 'done by a person') : t.status === 'cancelled' ? 'not needed' : 'in progress');
  return `<div class="section"><h3><i class="ti ti-users-group"></i>What each team did</h3>${Object.entries(byTeam).map(([team, ts]) => `
    <div class="cd-team"><div class="cd-tn">${esc(team)}</div>${ts.map((t) => { const [c, ic] = icon(t); return `
      <div class="cd-task ${c}"><span class="cd-ti"><i class="ti ${ic}"></i></span><div style="min-width:0">
        <div class="cd-tt">${esc(t.title.replace(/\s*\((?:support skill)\)/, ''))} <span class="cd-tl ${c}">${esc(label(t))}</span></div>
        ${t.actions.length && t.status !== 'needs_human' ? `<div class="cd-ta">${esc(cleanAction(t.actions[0]))}</div>` : ''}
        ${t.status === 'waiting_external' ? `<div class="cd-partner" data-tid="${esc(t.id)}"><div class="faint" style="font-size:12px;margin-bottom:6px">Demo: answer as the ${esc(PARTY[t.waitingParty] || t.waitingParty || 'partner')}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap"><input class="input" placeholder="e.g. Coming today at 16:00" style="flex:1;min-width:160px;height:34px" />
          <button class="btn sm" data-pr="send">Send</button>${(QUICK[t.waitingParty] || QUICK.default).map((q) => `<button class="btn sm ${q.cls}" data-pr="quick" data-text="${esc(q.text)}">${q.label}</button>`).join('')}</div></div>` : ''}
        ${t.status === 'needs_human' ? `<div class="cd-why"><b>Why a person:</b> ${esc(t.humanReasonText || t.humanReason || '')}<div>${esc(t.brief || '')}</div><a class="btn sm" href="#/queue/${esc(t.id)}" style="margin-top:8px"><i class="ti ti-arrow-right"></i>Open in the queue</a></div>` : ''}
      </div></div>`; }).join('')}</div>`).join('')}</div>`;
}

function why(d) {
  if (!d.decision?.because?.length) return '';
  const rows = d.decision.because.map((b) => { const [rid, ...rest] = b.split(': '); return { rid, text: rest.join(': ') || rid }; });
  return `<div class="section"><h3><i class="ti ti-scale"></i>Why the network decided this</h3>
    <ul class="cd-why-list">${rows.map((r) => `<li><span>${esc(r.text)}</span><span class="cd-rule">${esc(r.rid)}</span></li>`).join('')}</ul>
    ${d.flags.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${d.flags.map((f) => `<span class="chip human"><i class="ti ti-flag"></i>${esc(f.replace(/_/g, ' '))}</span>`).join('')}</div>` : ''}
    ${d.offers.length ? `<div class="faint" style="font-size:12.5px;margin-top:8px">May offer the guest: ${esc(d.offers.map((o) => o.replace(/_/g, ' ')).join(' · '))}</div>` : ''}</div>`;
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
  const facts = d.decision?.facts || [];
  return `<div class="section cd-more">
    <details data-k="tl"><summary><i class="ti ti-timeline"></i>Step-by-step timeline <span class="faint">${tl.length} events</span></summary>
      <div class="timeline" style="margin-top:10px">${tl.map((x) => `<div class="tl ${x.cls}"><span class="when">${esc(time(x.local))}</span>${x.text}</div>`).join('')}</div></details>
    ${facts.length ? `<details data-k="facts"><summary><i class="ti ti-database"></i>Facts the network checked <span class="faint">${facts.length}</span></summary>
      <div style="margin-top:10px">${facts.slice(0, 10).map((f) => `<div class="fact">${esc(f.text)}</div>`).join('')}</div></details>` : ''}
  </div>`;
}

function detailHtml(d) {
  const st = statusOf(d);
  return `<div class="detail">
    <div class="head"><div class="cd-icon">${caseIcon(d.caseType)}</div>
      <div style="flex:1;min-width:0"><h1 style="font-size:19px">${esc(d.label)}</h1>
        <div class="muted" style="font-size:13px">${esc(d.guests.join(', ') || 'no guest')} · ${esc(d.units.join(', '))}</div></div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
        <span class="chip ${st.cls}"><i class="ti ${st.icon}"></i>${st.text}</span>
        <span class="faint" style="font-size:12px">${prioDot(d.priority)} ${PRIO[d.priority] || d.priority}${d.scope && d.scope !== 'reservation' ? ` · ${esc(d.scope)}` : ''}</span></div></div>
    <p class="cd-summary">${esc(oneLine(d))}</p>
    ${caughtEarly(d)}
    ${steps(d)}
    ${conversation(d)}
    ${teamWork(d)}
    ${why(d)}
    ${more(d)}
  </div>`;
}
