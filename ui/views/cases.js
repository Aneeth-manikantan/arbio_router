// Cases: list + timeline of one case (signals → rules fired and why → team tickets → guest messages, facts used).
import { api, esc, $, prioDot, caseChip, scopeChip, ticketChip, caseIcon } from '../lib.js';
import { store, route, go } from '../app.js';

let filter = 'all';
let detailCache = { id: null, key: null, html: '' };

export function renderCases(el) {
  const s = store.state;
  const { arg } = route();
  if (!$('#cs-list', el)) {
    el.innerHTML = `<div class="split">
      <div class="card"><div class="card-h"><h2>Cases</h2><span class="faint" id="cs-count" style="font-size:12.5px"></span></div>
        <div class="filters" id="cs-filters">${['open', 'person', 'proactive', 'closed', 'all'].map((f) => `<button data-f="${f}">${{ open: 'Open', person: 'Needs a person', proactive: 'Caught early', closed: 'Closed', all: 'All' }[f]}</button>`).join('')}</div>
        <div class="list" id="cs-list"></div></div>
      <div class="card" id="cs-detail"></div></div>`;
    $('#cs-filters', el).onclick = (e) => { if (e.target.dataset.f) { filter = e.target.dataset.f; renderCases(el); } };
    $('#cs-list', el).onclick = (e) => { const r = e.target.closest('.row'); if (r) go(`#/cases/${r.dataset.id}`); };
  }
  [...$('#cs-filters', el).children].forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  const list = s.incidents
    .filter((i) => (filter === 'open' ? i.status !== 'closed' : filter === 'closed' ? i.status === 'closed' : filter === 'person' ? i.tickets.human > 0 : filter === 'proactive' ? i.proactive : true))
    .filter((i) => store.team === 'all' || s.tickets.some((t) => t.incidentId === i.id && t.team === store.team))
    .sort((a, b) => (a.status === 'closed') - (b.status === 'closed') || order[a.priority] - order[b.priority] || (a.openedAt < b.openedAt ? 1 : -1));
  $('#cs-count', el).textContent = `${list.length} shown`;
  $('#cs-list', el).innerHTML = list.map((i) => `
    <div class="row ${arg === i.id ? 'sel' : ''}" data-id="${i.id}">
      ${prioDot(i.priority)}
      <div style="min-width:0"><div class="title">${caseIcon(i.caseType)} ${esc(i.label)} ${i.proactive ? '<span class="chip accent" style="margin-left:4px">caught early</span>' : ''}</div>
        <div class="meta">${esc(i.guests.join(', ') || '—')} · ${esc(i.units[0] || '')}${i.situationIds.length ? ` · ${esc(i.situationIds.join(', '))}` : ''}</div></div>
      <div style="display:flex;gap:6px;align-items:center">${scopeChip(i.scope)}${caseChip(i)}</div>
    </div>`).join('') || '<div class="empty">No cases here.</div>';
  const target = arg || list[0]?.id;
  if (target) renderDetail($('#cs-detail', el), target);
  else $('#cs-detail', el).innerHTML = '<div class="empty">No cases yet. Sign in as a guest and send a message — the case appears here.</div>';
}

async function renderDetail(box, id) {
  const d = await api(`case/${id}`).catch(() => null);
  if (!d) { box.innerHTML = '<div class="empty">Case not found.</div>'; return; }
  const key = JSON.stringify([d.status, d.priority, d.tickets.map((t) => t.status + t.priority), d.history.length, d.messages.length]);
  if (detailCache.id === id && detailCache.key === key) return;
  detailCache = { id, key };
  const tl = [
    ...d.signals.map((s) => ({ at: s.at, local: s.local, cls: 'signal', html: `<b>${esc(s.kind.replace(/_/g, ' '))}</b> <span class="muted">from ${esc(s.by || 'system')}</span><div style="margin-top:2px">"${esc(s.text)}"</div>${s.classified ? `<div class="why">understood (${esc(s.classified.by)}): ${esc(s.classified.caseType)}${s.classified.cues.length ? ` · ${esc(s.classified.cues.join(', '))}` : ''}</div>` : ''}` })),
    ...d.history.filter((h) => !/^ticket_created/.test(h.change)).map((h) => ({ at: h.at, local: h.local, cls: /needs_human/.test(h.change) ? 'human' : /→ done|closed/.test(h.change) ? 'auto' : '', html: `${esc(h.change)}${h.reason ? `<div class="why">${esc(h.reason)}</div>` : ''}` })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  box.innerHTML = `<div class="detail">
    <div class="head"><div style="width:40px;height:40px;border-radius:12px;background:var(--accent-bg);color:var(--accent);display:grid;place-items:center;font-size:20px">${caseIcon(d.caseType)}</div>
      <div style="flex:1;min-width:0"><h1 style="font-size:19px">${esc(d.label)}</h1>
        <div class="muted" style="font-size:13px">${esc(d.guests.join(', ') || 'no guest')} · ${esc(d.units.join(', '))} · opened ${esc(d.signals[0]?.local?.slice(5) || '')}</div>
        <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">${prioDot(d.priority)}<span class="chip">${esc(d.priority)}</span>${scopeChip(d.scope)}${caseChip(d)}${d.flags.map((f) => `<span class="chip human"><i class="ti ti-flag"></i>${esc(f.replace(/_/g, ' '))}</span>`).join('')}${d.offers.map((o) => `<span class="chip outline">offer: ${esc(o.replace(/_/g, ' '))}</span>`).join('')}</div>
      </div>
      <div style="text-align:right;font-size:12px" class="muted">${d.fixConfirmed ? '<div><i class="ti ti-check"></i> fix confirmed</div>' : ''}${d.guestInformed ? '<div><i class="ti ti-message-check"></i> guest informed</div>' : ''}</div></div>

    ${d.decision ? `<div class="section"><h3><i class="ti ti-scale"></i>Why the network decided this</h3><div class="because">${d.decision.because.map((b) => { const [rid, ...rest] = b.split(': '); return `<div><code>${esc(rid)}</code><span>${esc(rest.join(': '))}</span></div>`; }).join('')}</div></div>` : ''}

    <div class="section"><h3><i class="ti ti-users-group"></i>Work per team</h3>${d.tickets.map((t) => `
      <div class="ticket"><div><b style="font-weight:500">${esc(t.teamName)}</b><div class="faint" style="font-size:12px">${esc(t.priority)} · due ${esc((t.dueLocal || '').slice(5))}</div></div>
        <div><div>${esc(t.title)}</div>${t.actions.length ? `<div class="actions">${t.actions.map(esc).join(' · ')}</div>` : ''}${t.brief ? `<div class="actions" style="color:var(--human)">${esc(t.humanReasonText || '')}: ${esc(t.brief)}</div>` : ''}</div>
        <div>${ticketChip(t)}</div></div>`).join('') || '<span class="muted">No tickets.</span>'}</div>

    ${d.messages.length ? `<div class="section"><h3><i class="ti ti-message"></i>Messages to the guest</h3>${d.messages.map((m) => `<div class="msg-out"><div class="faint" style="font-size:11.5px;margin-bottom:3px">${esc(m.local?.slice(11) || '')} · to ${esc(m.to || 'guest')} · ${esc(m.status.replace('_', ' '))}${m.via ? ` · ${esc(m.via)}` : ''}</div>${esc(m.text)}</div>`).join('')}</div>` : ''}

    ${d.decision?.facts?.length ? `<div class="section"><h3><i class="ti ti-bulb"></i>Facts the decision used</h3>${d.decision.facts.slice(0, 8).map((f) => `<div class="fact">${esc(f.text)}</div>`).join('')}</div>` : ''}

    <div class="section"><h3><i class="ti ti-timeline"></i>Timeline</h3><div class="timeline">${tl.map((x) => `<div class="tl ${x.cls}"><span class="when">${esc(x.local?.slice(5) || '')}</span>${x.html}</div>`).join('')}</div></div>
  </div>`;
}
