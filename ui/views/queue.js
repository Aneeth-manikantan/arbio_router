// Human queue: only what needs a person, with the brief. Resolve with a reply / handoff / job and teach the network.
import { api, esc, $, $$, toast, prioDot, caseIcon, render, append } from '../lib.js';
import { store, route, go } from '../app.js';

const drafts = {};
let focusId = null; // card opened from a case (highlighted and scrolled to)
let scrolledTo = null;
const filt = { priority: '', caseType: '' }; // queue filters: urgency and kind of case

function card(t, s) {
  const inc = s.incidents.find((i) => i.id === t.incidentId);
  const node = s.nodes[t.team];
  const d = drafts[t.id] || {};
  const targets = (node?.edges || []).filter((n) => s.nodes[n]);
  const skillOpts = (n) => (s.nodes[n]?.skillList || []).map((k) => `<option value="${k}" ${d.key === k ? 'selected' : ''}>${k.replace(/_/g, ' ')}</option>`).join('');
  return `<div class="qcard${t.id === focusId ? ' focus' : ''}" data-id="${t.id}">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="chip accent">${esc(t.teamName)}</span>${prioDot(t.priority)}<span class="faint" style="font-size:12.5px">${esc(t.priority)}</span>
      <a href="#/cases/${t.incidentId}" class="chip outline" style="margin-left:auto">${caseIcon(inc?.caseType)} ${esc(inc?.label || t.incidentId)}</a>
    </div>
    <div><h2 style="font-size:15px">${esc(t.title)}</h2><div class="muted" style="font-size:12.5px;margin-top:2px">${esc((inc?.guests || []).join(', '))}${inc?.units?.[0] ? ` · ${esc(inc.units[0])}` : ''}</div></div>
    <div class="reason"><i class="ti ti-info-circle"></i>${esc(t.humanReasonText || t.humanReason || '')}</div>
    <div class="brief">${esc(t.brief || 'No brief.')}</div>
    ${t.actions?.length ? `<div class="faint" style="font-size:12px">Already done: ${t.actions.map(esc).join(' · ')}</div>` : ''}
    <form class="qform">
      <div><label class="label">Reply to the guest <span class="faint">(optional)</span></label><textarea class="textarea" name="reply" rows="2" placeholder="${esc(inc?.guests?.[0] ? `Hi ${inc.guests[0].split(' ')[0]}, …` : 'Write a reply to the guest…')}">${esc(d.reply || '')}</textarea></div>
      <div class="two">
        <div><label class="label">Hand off to</label><select class="select" name="node"><option value="">No handoff</option>${targets.map((n) => `<option value="${n}" ${d.node === n ? 'selected' : ''}>${esc(s.nodes[n].name)}</option>`).join('')}</select></div>
        <div><label class="label">Task</label><select class="select" name="key" ${d.node ? '' : 'disabled'}>${d.node ? skillOpts(d.node) : '<option>pick a team first</option>'}</select></div>
      </div>
      <div ${d.node ? '' : 'hidden'} class="handoff-title"><input class="input" name="title" placeholder="What should they do?" value="${esc(d.title || '')}" /></div>
      <div><label class="label">Done outside the system <span class="faint">(optional)</span></label><input class="input" name="job" placeholder="Called the technician, coming 16:00" value="${esc(d.job || '')}" /></div>
      <label class="check"><input type="checkbox" name="teach" ${d.teach === false ? '' : 'checked'}/><span><b style="font-weight:500;color:var(--text)">Do this automatically next time</b><br/>The network learns these steps. Risky ones (money, owner, public statements) wait for approval.</span></label>
      <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" type="button" data-act="done">Mark done</button><button class="btn primary" type="submit">Resolve</button></div>
      <div class="error" hidden></div>
    </form></div>`;
}

export function renderQueue(el) {
  const s = store.state;
  const { arg } = route();
  // /team/queue/<team> narrows to one team (from the graph); /team/queue/<ticket id> shows the queue and highlights that card.
  const focus = arg && s.tickets.some((t) => t.id === arg) ? arg : null;
  const team = arg && s.nodes[arg] ? arg : store.team;
  focusId = focus;
  const totalAll = s.tickets.filter((t) => t.status === 'needs_human' && (store.team === 'all' || t.team === store.team)).length;
  // Live updates must not re-render under the user's cursor: not while typing in a card, not while a filter is open.
  if ($('.qform :focus', el) || $('#q-prio:focus, #q-kind:focus', el)) return;
  const all = s.tickets.filter((t) => t.status === 'needs_human' && (team === 'all' || t.team === team));
  const incOf = (t) => s.incidents.find((i) => i.id === t.incidentId);
  // Filter options come from what is in the queue now, with counts.
  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  const count = (f) => all.reduce((m, t) => { const k = f(t); if (k) m[k] = (m[k] || 0) + 1; return m; }, {});
  const prios = count((t) => t.priority);
  const kinds = count((t) => incOf(t)?.label);
  if (filt.priority && !prios[filt.priority]) filt.priority = '';
  if (filt.caseType && !kinds[filt.caseType]) filt.caseType = '';
  const tickets = all.filter((t) => (!filt.priority || t.priority === filt.priority) && (!filt.caseType || incOf(t)?.label === filt.caseType));
  const filters = all.length ? `<div style="display:flex;gap:8px;align-items:center;margin-bottom:14px;flex-wrap:wrap">
      <i class="ti ti-filter faint"></i>
      <select class="select" id="q-prio" style="width:auto;height:32px;font-size:13px"><option value="">All urgencies</option>${Object.keys(prios).sort((a, b) => order[a] - order[b]).map((p) => `<option value="${p}" ${filt.priority === p ? 'selected' : ''}>${p[0].toUpperCase() + p.slice(1)} (${prios[p]})</option>`).join('')}</select>
      <select class="select" id="q-kind" style="width:auto;height:32px;font-size:13px"><option value="">All kinds of case</option>${Object.keys(kinds).sort().map((k) => `<option value="${esc(k)}" ${filt.caseType === k ? 'selected' : ''}>${esc(k)} (${kinds[k]})</option>`).join('')}</select>
      ${filt.priority || filt.caseType ? '<button class="btn ghost sm" id="q-clear">Clear</button>' : ''}
      <span class="faint" style="font-size:12.5px">${tickets.length} of ${all.length}</span></div>` : '';
  tickets.sort((a, b) => order[a.priority] - order[b.priority]);
  render(el, `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
      <h1>Needs a person</h1><span class="chip human">${all.length}</span>${all.length !== totalAll ? `<span class="faint" style="font-size:12.5px">of ${totalAll}</span>` : ''}
      <span class="muted" style="font-size:13px">${team === 'all' ? 'All teams' : esc(s.teams[team])} · everything else is handled by the network</span>
      ${arg && !focus ? `<a class="btn ghost sm" href="#/queue" style="margin-left:auto">Show all ${totalAll}</a>` : ''}
    </div>
    ${filters}
    ${tickets.length ? `<div class="queue">${tickets.map((t) => card(t, s)).join('')}</div>` : `<div class="card empty"><i class="ti ti-circle-check"></i><h2>${all.length ? 'Nothing matches these filters' : 'Nothing needs a person right now'}</h2><p>${all.length ? 'Change or clear the filters.' : `The network is handling everything${team !== 'all' ? ' for this team' : ''}.`}</p></div>`}`);
  if ($('#q-prio', el)) {
    $('#q-prio', el).onchange = (e) => { filt.priority = e.target.value; e.target.blur(); renderQueue(el); };
    $('#q-kind', el).onchange = (e) => { filt.caseType = e.target.value; e.target.blur(); renderQueue(el); };
    if ($('#q-clear', el)) $('#q-clear', el).onclick = () => { filt.priority = ''; filt.caseType = ''; renderQueue(el); };
  }

  if (focus && scrolledTo !== focus) { scrolledTo = focus; $('.qcard.focus', el)?.scrollIntoView({ block: 'center' }); }
  if (!focus) scrolledTo = null;
  for (const c of $$('.qcard', el)) {
    const id = c.dataset.id;
    const f = $('form', c);
    const save = () => { drafts[id] = { reply: f.reply.value, node: f.node.value, key: f.key.value, title: f.title.value, job: f.job.value, teach: f.teach.checked }; };
    f.oninput = save;
    f.node.onchange = () => { save(); drafts[id].key = ''; renderQueueSoon(el); };
    f.querySelector('[data-act="done"]').onclick = () => resolve(id, { note: 'Marked done', actions: [] }, f);
    f.onsubmit = (e) => {
      e.preventDefault();
      save();
      const d = drafts[id];
      const actions = [];
      if (d.reply.trim()) actions.push({ type: 'message', text: d.reply.trim() });
      if (d.node && d.key) actions.push({ type: 'handoff', node: d.node, key: d.key, title: d.title.trim() || d.key.replace(/_/g, ' ') });
      if (d.job.trim()) actions.push({ type: 'job', text: d.job.trim() });
      const err = $('.error', f);
      if (!actions.length) { err.textContent = 'Add a reply, a handoff or what you did — or use Mark done.'; err.hidden = false; return; }
      resolve(id, { actions, teach: d.teach, note: d.job || d.reply.slice(0, 80) }, f);
    };
  }
}

function renderQueueSoon(el) { setTimeout(() => { document.activeElement?.blur(); renderQueue(el); }, 0); }

async function resolve(id, body, form) {
  form.querySelectorAll('button').forEach((b) => (b.disabled = true));
  try {
    const r = await api(`tickets/${id}/resolve`, body);
    delete drafts[id];
    const learned = (r.learned || []).filter((l) => l.id);
    const pending = (r.learned || []).find((l) => l.kind === 'pending');
    toast(learned.length ? `Resolved. Learned: ${learned.map((l) => `${l.kind} ${l.id} (${l.status})`).join(', ')}` : pending ? `Resolved. ${pending.note}` : 'Resolved.', 4500);
  } catch (e) {
    toast(e.message);
    form.querySelectorAll('button').forEach((b) => (b.disabled = false));
  }
}
