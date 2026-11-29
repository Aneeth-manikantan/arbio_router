// Human queue: only what needs a person, with the brief. Resolve with a reply / handoff / job and teach the network.
import { api, esc, $, $$, toast, prioDot, caseIcon, render, append, initials } from '../lib.js';
import { store, route, go } from '../app.js';

const drafts = {};
let focusId = null; // card opened from a case (highlighted and scrolled to)
let scrolledTo = null;
let openId = null; // the task opened in the detail window
const manual = {}; // order the person chose per column (by dragging): column key → task ids
let dragging = null; // id of the card being dragged
const filt = { priority: '', caseType: '' }; // queue filters: urgency and kind of case

// The queue's three columns, most urgent first.
const COLS = [{ key: 'urgent', label: 'Urgent', prios: ['urgent'] }, { key: 'high', label: 'High', prios: ['high'] }, { key: 'normal', label: 'Medium & low', prios: ['medium', 'low'] }];
const PRIO = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };

/** One task for a person: who, what they said, what you need to do, and a reply. Everything else is under "More options". */
function card(t, s) {
  const inc = s.incidents.find((i) => i.id === t.incidentId);
  const node = s.nodes[t.team];
  const d = drafts[t.id] || {};
  const targets = (node?.edges || []).filter((n) => s.nodes[n]);
  const skillOpts = (n) => (s.nodes[n]?.skillList || []).map((k) => `<option value="${k}" ${d.key === k ? 'selected' : ''}>${k.replace(/_/g, ' ')}</option>`).join('');
  const said = inc?.guestSaid;
  const guest = said?.who || inc?.guests?.[0] || '';
  const first = guest.split(' ')[0];
  const open = d.more ? 'open' : '';
  return `<div class="qcard${t.id === focusId ? ' focus' : ''}" data-id="${t.id}">
    <div class="q-top">
      <span class="q-prio ${esc(t.priority)}">${PRIO[t.priority] || esc(t.priority)}</span>
      ${t.dueLocal ? `<span class="faint">Reply by ${esc(t.dueLocal.slice(11, 16))}</span>` : ''}
      <span class="faint">· ${esc(t.teamName)}</span>
      <a href="#/cases/${t.incidentId}" class="q-case">${caseIcon(inc?.caseType)} ${esc(inc?.label || 'Case')} <i class="ti ti-chevron-right"></i></a>
    </div>
    <div class="q-who">${esc(guest || 'No guest')}<span>${esc(inc?.units?.[0] || '')}</span></div>
    ${said ? `<blockquote class="q-said">“${esc(said.text)}”${said.photo ? `<div class="q-photo"><i class="ti ti-photo"></i> Photo: ${esc(said.photo.description)}${said.photo.healthOrSafety ? ' <b>Health or safety risk.</b>' : ''}</div>` : ''}</blockquote>`
      : inc?.spotted ? `<blockquote class="q-said spotted"><i class="ti ti-eye"></i> Spotted in the data: ${esc(inc.spotted)}</blockquote>` : ''}
    <div class="q-task"><div class="q-task-h">What you need to do</div><div>${esc(t.brief || t.title)}</div>
      <div class="q-why">Why a person: ${esc((t.humanReasonText || t.humanReason || '').replace(/\s*\(.*\)$/, ''))}</div></div>
    <form class="qform">
      <textarea class="textarea" name="reply" rows="2" placeholder="${esc(first ? `Reply to ${first} (optional)…` : 'Reply to the guest (optional)…')}">${esc(d.reply || '')}</textarea>
      <details class="q-more" ${open}><summary>More options</summary>
        <div class="two">
          <div><label class="label">Hand off to</label><select class="select" name="node"><option value="">No handoff</option>${targets.map((n) => `<option value="${n}" ${d.node === n ? 'selected' : ''}>${esc(s.nodes[n].name)}</option>`).join('')}</select></div>
          <div><label class="label">Task</label><select class="select" name="key" ${d.node ? '' : 'disabled'}>${d.node ? skillOpts(d.node) : '<option>pick a team first</option>'}</select></div>
        </div>
        <div ${d.node ? '' : 'hidden'} class="handoff-title"><input class="input" name="title" placeholder="What should they do?" value="${esc(d.title || '')}" /></div>
        <div><label class="label">Done outside the system</label><input class="input" name="job" placeholder="e.g. Called the technician, coming 16:00" value="${esc(d.job || '')}" /></div>
        <button class="btn ghost sm" type="button" data-act="done">Close without action</button>
      </details>
      <div class="q-actions">
        <label class="q-teach"><input type="checkbox" name="teach" ${d.teach === false ? '' : 'checked'}/> Do this automatically next time</label>
        <button class="btn primary" type="submit"><i class="ti ti-check"></i>Resolve</button>
      </div>
      <div class="error" hidden></div>
    </form></div>`;
}

/** The compact card in the list: just enough to pick the next task. Click opens the full card in a window. */
function mini(t, s) {
  const inc = s.incidents.find((i) => i.id === t.incidentId);
  const guest = inc?.guestSaid?.who || inc?.guests?.[0] || '';
  return `<button class="qmini" data-id="${t.id}" draggable="true">
    <div class="q-top"><span class="q-prio ${esc(t.priority)}">${PRIO[t.priority] || esc(t.priority)}</span><span class="q-case">${caseIcon(inc?.caseType)} ${esc(inc?.label || '')}</span></div>
    <div class="qmini-who"><span class="qmini-av">${guest ? esc(initials(guest)) : '<i class="ti ti-eye"></i>'}</span><div><div class="qmini-name">${esc(guest || 'No guest')}</div><div class="qmini-team">${esc(t.teamName)}</div></div></div>
    <div class="qmini-t">${esc(t.title)}</div></button>`;
}

/** Cards in the order the person dragged them into; new cards go to the end. */
function ordered(col, ts) {
  const ids = manual[col] || [];
  const rank = (t) => { const k = ids.indexOf(t.id); return k < 0 ? 1e6 : k; };
  return [...ts].sort((a, b) => rank(a) - rank(b));
}

/** Drag a card up or down in its column, or into another column to change its priority. */
function bindDrag(el) {
  let drop = null; // { col, before } where the card would land
  const marker = document.createElement('div');
  marker.className = 'q-drop';
  for (const m of $$('.qmini', el)) {
    m.ondragstart = (e) => { dragging = m.dataset.id; m.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragging); };
    m.ondragend = () => { m.classList.remove('dragging'); marker.remove(); dragging = null; drop = null; $$('.q-col', el).forEach((c) => c.classList.remove('over')); };
  }
  for (const col of $$('.q-col', el)) {
    col.ondragover = (e) => {
      if (!dragging) return;
      e.preventDefault();
      $$('.q-col', el).forEach((c) => c.classList.toggle('over', c === col));
      const cards = [...col.querySelectorAll('.qmini:not(.dragging)')];
      const before = cards.find((c) => e.clientY < c.getBoundingClientRect().top + c.offsetHeight / 2);
      drop = { col: col.dataset.col, before: before?.dataset.id || null };
      if (before) col.insertBefore(marker, before); else col.append(marker);
    };
    col.ondrop = async (e) => {
      e.preventDefault();
      if (!dragging || !drop) return;
      const id = dragging, target = COLS.find((c) => c.key === drop.col);
      const ids = $$('.qmini', col).map((c) => c.dataset.id).filter((x) => x !== id);
      const at = drop.before ? ids.indexOf(drop.before) : ids.length;
      ids.splice(at < 0 ? ids.length : at, 0, id);
      manual[drop.col] = ids;
      const t = store.state.tickets.find((x) => x.id === id);
      dragging = null;
      if (t && !target.prios.includes(t.priority)) {
        try { await api(`tickets/${id}/priority`, { priority: target.prios[0] }); toast(`Moved to ${target.label}.`); } catch (x) { toast(x.message); }
      }
      renderQueue(el, { force: true });
    };
  }
}

export function renderQueue(el, { force = false } = {}) {
  const s = store.state;
  const { arg } = route();
  // /team/queue/<team> narrows to one team (from the graph); /team/queue/<ticket id> shows the queue and highlights that card.
  const focus = arg && s.tickets.some((t) => t.id === arg) ? arg : null;
  const team = arg && s.nodes[arg] ? arg : store.team;
  focusId = focus;
  const totalAll = s.tickets.filter((t) => t.status === 'needs_human' && (store.team === 'all' || t.team === store.team)).length;
  // Live updates must not re-render under the user's cursor: not while typing in a card, not while a filter is open.
  if (dragging || $('.qform :focus', el) || $('#q-prio:focus, #q-kind:focus', el)) return;
  const shown = $('#q-modal-bg', el)?.dataset.id;
  if (!force && shown && shown === openId && s.tickets.some((t) => t.id === shown && t.status === 'needs_human')) return;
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
      <select class="select" id="q-kind" style="width:auto;height:32px;font-size:13px"><option value="">All kinds of case</option>${Object.keys(kinds).sort().map((k) => `<option value="${esc(k)}" ${filt.caseType === k ? 'selected' : ''}>${esc(k)} (${kinds[k]})</option>`).join('')}</select>
      ${filt.caseType ? '<button class="btn ghost sm" id="q-clear">Clear</button>' : ''}
      <span class="faint" style="font-size:12.5px">${tickets.length} of ${all.length}${team !== 'all' ? ` · ${esc(s.teams[team] || team)}` : ''}</span>
      ${arg && !focus ? `<a class="btn ghost sm" href="#/queue" style="margin-left:auto">Show all ${totalAll}</a>` : ''}</div>` : '';
  tickets.sort((a, b) => order[a.priority] - order[b.priority]);
  // A task opened from a case (/team/queue/<id>) opens straight in the window.
  if (focus && scrolledTo !== focus) { scrolledTo = focus; openId = focus; }
  if (!focus) scrolledTo = null;
  if (openId && !all.some((t) => t.id === openId)) openId = null; // resolved or gone: close the window
  const open = openId ? s.tickets.find((t) => t.id === openId) : null;
  render(el, `
    ${filters}
    ${tickets.length ? `<div class="q-cols">${COLS.map((c) => { const ts = ordered(c.key, tickets.filter((t) => c.prios.includes(t.priority))); return `<div class="q-col ${c.key}" data-col="${c.key}">
      <div class="q-col-h"><span>${c.label}</span><span class="q-count">${ts.length}</span></div>
      ${ts.map((t) => mini(t, s)).join('') || '<div class="q-col-empty">Nothing here</div>'}</div>`; }).join('')}</div>` : `<div class="card empty"><i class="ti ti-circle-check"></i><h2>${all.length ? 'Nothing matches these filters' : 'Nothing needs a person right now'}</h2><p>${all.length ? 'Change or clear the filters.' : `The network is handling everything${team !== 'all' ? ' for this team' : ''}.`}</p></div>`}
    ${open ? `<div class="q-modal-bg${shown === open.id ? ' again' : ''}" id="q-modal-bg" data-id="${open.id}"><div class="q-modal" role="dialog" aria-modal="true"><button class="q-close" id="q-close" aria-label="Close"><i class="ti ti-x"></i></button>${card(open, s)}</div></div>` : ''}`);
  for (const m of $$('.qmini', el)) m.onclick = () => { openId = m.dataset.id; renderQueue(el); };
  bindDrag(el);
  if (open) {
    const close = () => { openId = null; if (focus) go('#/queue'); else renderQueue(el); };
    $('#q-close', el).onclick = close;
    $('#q-modal-bg', el).onclick = (e) => { if (e.target.id === 'q-modal-bg') close(); };
    document.onkeydown = (e) => { if (e.key === 'Escape' && openId) close(); };
  }
  if ($('#q-kind', el)) {
    $('#q-kind', el).onchange = (e) => { filt.caseType = e.target.value; e.target.blur(); renderQueue(el); };
    if ($('#q-clear', el)) $('#q-clear', el).onclick = () => { filt.priority = ''; filt.caseType = ''; renderQueue(el); };
  }

  for (const c of $$('.qcard', el)) {
    const id = c.dataset.id;
    const f = $('form', c);
    const save = () => { drafts[id] = { reply: f.reply.value, node: f.node.value, key: f.key.value, title: f.title.value, job: f.job.value, teach: f.teach.checked, more: $('.q-more', f).open }; };
    $('.q-more', f).ontoggle = save;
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
      if (!actions.length) { err.textContent = 'Write a reply, or use More options to hand off or note what you did.'; err.hidden = false; return; }
      resolve(id, { actions, teach: d.teach, note: d.job || d.reply.slice(0, 80) }, f);
    };
  }
}

function renderQueueSoon(el) { setTimeout(() => { document.activeElement?.blur(); renderQueue(el, { force: true }); }, 0); }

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
