// Human queue: only what needs a person, with the brief. Resolve with a reply / handoff / job and teach the network.
import { api, esc, $, $$, toast, prioDot, caseIcon } from '../lib.js';
import { store, route, go } from '../app.js';

const drafts = {};

function card(t, s) {
  const inc = s.incidents.find((i) => i.id === t.incidentId);
  const node = s.nodes[t.team];
  const d = drafts[t.id] || {};
  const targets = (node?.edges || []).filter((n) => s.nodes[n]);
  const skillOpts = (n) => (s.nodes[n]?.skillList || []).map((k) => `<option value="${k}" ${d.key === k ? 'selected' : ''}>${k.replace(/_/g, ' ')}</option>`).join('');
  return `<div class="qcard" data-id="${t.id}">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <span class="chip accent">${esc(t.teamName)}</span>${prioDot(t.priority)}<span class="faint" style="font-size:12.5px">${esc(t.priority)}</span>
      <a href="#/cases/${t.incidentId}" class="chip outline" style="margin-left:auto">${caseIcon(inc?.caseType)} ${esc(inc?.label || t.incidentId)}</a>
    </div>
    <div><h2 style="font-size:15px">${esc(t.title)}</h2><div class="muted" style="font-size:12.5px;margin-top:2px">${esc((inc?.guests || []).join(', '))}${inc?.units?.[0] ? ` · ${esc(inc.units[0])}` : ''}</div></div>
    <div class="reason"><i class="ti ti-info-circle"></i>${esc(t.humanReasonText || t.humanReason || '')}</div>
    <div class="brief">${esc(t.brief || 'No brief.')}</div>
    ${t.actions?.length ? `<div class="faint" style="font-size:12px">Already done: ${t.actions.map(esc).join(' · ')}</div>` : ''}
    <form class="qform">
      <div><label class="label">Reply to the guest <span class="faint">(optional)</span></label><textarea class="textarea" name="reply" rows="2" placeholder="Hi Anna, the technician comes today at 16:00…">${esc(d.reply || '')}</textarea></div>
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
  const team = arg && s.nodes[arg] ? arg : store.team;
  if ($('.qform :focus', el)) return; // don't re-render under the user's cursor
  const tickets = s.tickets.filter((t) => t.status === 'needs_human' && (team === 'all' || t.team === team));
  const order = { urgent: 0, high: 1, medium: 2, low: 3 };
  tickets.sort((a, b) => order[a.priority] - order[b.priority]);
  el.innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
      <h1>Needs a person</h1><span class="chip human">${tickets.length}</span>
      <span class="muted" style="font-size:13px">${team === 'all' ? 'All teams' : esc(s.teams[team])} · everything else is handled by the network</span>
      ${arg ? '<a class="btn ghost sm" href="#/queue" style="margin-left:auto">Show all</a>' : ''}
    </div>
    ${tickets.length ? `<div class="queue">${tickets.map((t) => card(t, s)).join('')}</div>` : `<div class="card empty"><i class="ti ti-circle-check"></i><h2>Nothing needs a person right now</h2><p>The network is handling everything${team !== 'all' ? ' for this team' : ''}.</p></div>`}`;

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
