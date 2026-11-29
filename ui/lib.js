export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Which side this tab is: /guest → guest, /team → Arbio team. Each side has its own session.
export const SIDE = location.pathname.startsWith('/guest') ? 'guest' : location.pathname.startsWith('/team') ? 'agent' : null;

export async function api(path, body) {
  const headers = { 'x-as': SIDE || (body?.role === 'guest' ? 'guest' : 'agent') };
  const res = await fetch(`/api/${path}`, body !== undefined ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

export function toast(text, ms = 3200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

export const initials = (name = '') => name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
export const hhmm = (local) => (local || '').slice(11, 16);
export const dayHHMM = (local) => {
  if (!local) return '';
  const d = new Date(local.replace(' ', 'T') + ':00');
  return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${local.slice(11, 16)}`;
};

export const prioDot = (p) => `<span class="dot p-${esc(p)}" title="${esc(p)} priority"></span>`;

export function ticketChip(t) {
  if (t.status === 'done' && t.resolution === 'auto') return '<span class="chip auto"><i class="ti ti-bolt"></i>auto</span>';
  if (t.status === 'done') return '<span class="chip auto"><i class="ti ti-user-check"></i>done by person</span>';
  if (t.status === 'needs_human') return '<span class="chip human"><i class="ti ti-user"></i>needs a person</span>';
  if (t.status === 'waiting_external') return `<span class="chip wait"><i class="ti ti-hourglass"></i>waiting · ${esc(t.waitingParty || '')}</span>`;
  if (t.status === 'cancelled') return '<span class="chip"><i class="ti ti-x"></i>cancelled</span>';
  if (t.status === 'blocked') return '<span class="chip"><i class="ti ti-lock"></i>blocked</span>';
  return '<span class="chip accent"><i class="ti ti-loader-2"></i>open</span>';
}

export function caseChip(c) {
  if (c.status === 'closed') return '<span class="chip auto"><i class="ti ti-check"></i>closed</span>';
  if (c.status === 'resolved') return '<span class="chip auto">fixed</span>';
  if (c.tickets?.human) return '<span class="chip human">needs a person</span>';
  return '<span class="chip accent">in progress</span>';
}

export const scopeChip = (s) => `<span class="chip outline">${s === 'building' ? '<i class="ti ti-building"></i>' : s === 'unit' ? '<i class="ti ti-door"></i>' : '<i class="ti ti-user"></i>'}${esc(s)}</span>`;

export const CASE_ICON = {
  heating_hot_water: 'ti-flame', access: 'ti-key', lock_battery: 'ti-battery-1', wifi: 'ti-wifi', health_hazard: 'ti-virus', pests: 'ti-bug',
  amenity_broken: 'ti-tool', cleaning_issue: 'ti-wash', noise: 'ti-volume', compensation: 'ti-coin-euro', stay_change: 'ti-calendar-event',
  item_request: 'ti-package', parking: 'ti-parking', pet_request: 'ti-paw', smoke_detector: 'ti-alarm-smoke', emergency: 'ti-flame', double_booking: 'ti-copy',
  door_code_change: 'ti-lock-password', general: 'ti-message-circle',
};
export const caseIcon = (t) => `<i class="ti ${CASE_ICON[t] || 'ti-circle-dot'}"></i>`;

// ---------------------------------------------------------------- safe rendering
// All UI markup goes through these two helpers instead of innerHTML / insertAdjacentHTML.
// Values are escaped with esc() when the markup is built; on top of that, every fragment is parsed in the target's
// context (so SVG stays SVG) and sanitized before it touches the page: no <script>, <iframe>, <object>, <embed>,
// no inline event handlers (on…=), and no javascript: / non-image data: URLs. Event handlers are bound in JS only.
const BLOCKED = new Set(['SCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'BASE', 'META', 'LINK', 'STYLE']);
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction']);
function sanitize(frag) {
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_ELEMENT);
  const drop = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (BLOCKED.has(n.tagName.toUpperCase())) { drop.push(n); continue; }
    for (const a of [...n.attributes]) {
      const name = a.name.toLowerCase();
      const v = a.value.replace(/[\s\u0000-\u001f]/g, '').toLowerCase();
      if (name.startsWith('on')) n.removeAttribute(a.name);
      else if (URL_ATTRS.has(name) && (v.startsWith('javascript:') || v.startsWith('vbscript:') || (v.startsWith('data:') && !v.startsWith('data:image/')))) n.removeAttribute(a.name);
    }
  }
  drop.forEach((n) => n.remove());
  return frag;
}
function fragment(el, markup) {
  const range = document.createRange();
  range.selectNodeContents(el);
  return sanitize(range.createContextualFragment(String(markup ?? '')));
}
/** Replace the element's content with sanitized markup. */
export function render(el, markup) { if (el) el.replaceChildren(fragment(el, markup)); }
/** Append sanitized markup at the end of the element. */
export function append(el, markup) { if (el) el.append(fragment(el, markup)); }

/** A small "?" that shows an explanation when hovered or clicked (keeps page descriptions out of the way). */
export const help = (text) => `<span class="m-help page-help" tabindex="0" data-tip="${esc(text)}">?</span>`;
