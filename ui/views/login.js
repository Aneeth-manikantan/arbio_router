import { api, esc, $, SIDE, render, append } from '../lib.js';

let mode = SIDE || localStorage.getItem('loginMode') || 'guest';

const heroGraph = `
<svg viewBox="0 0 420 260" class="hero-graph" aria-hidden="true">
  <g class="hg-edges">
    <path d="M70 130 L200 130"/><path d="M200 130 L330 60"/><path d="M200 130 L330 200"/><path d="M200 130 L200 40"/><path d="M200 130 L200 222"/><path d="M330 60 L330 200"/>
  </g>
  <circle class="hg-dot d1" r="5"><animateMotion dur="3.2s" repeatCount="indefinite" path="M70 130 L200 130 L330 60"/></circle>
  <circle class="hg-dot d2" r="5"><animateMotion dur="3.8s" begin="1.1s" repeatCount="indefinite" path="M70 130 L200 130 L330 200"/></circle>
  <circle class="hg-dot d3" r="5"><animateMotion dur="4.4s" begin="2s" repeatCount="indefinite" path="M200 130 L200 222"/></circle>
  <g class="hg-node dark"><rect x="22" y="112" width="96" height="36" rx="10"/><text x="70" y="135">Guest</text></g>
  <g class="hg-node"><rect x="142" y="112" width="116" height="36" rx="10"/><text x="200" y="135">Guest Comm</text></g>
  <g class="hg-node"><rect x="268" y="42" width="124" height="36" rx="10"/><text x="330" y="65">Property Mgmt</text></g>
  <g class="hg-node"><rect x="276" y="182" width="108" height="36" rx="10"/><text x="330" y="205">Cleaning</text></g>
  <g class="hg-node"><rect x="150" y="22" width="100" height="36" rx="10"/><text x="200" y="45">Central Ops</text></g>
  <g class="hg-node amber"><rect x="146" y="204" width="108" height="36" rx="10"/><text x="200" y="227">A person</text></g>
</svg>`;

export async function renderLogin(root, onLogin) {
  const guests = await api('demo-guests').catch(() => []);
  render(root, `
  <div class="lp">
    <div class="lp-bg" aria-hidden="true"><span class="blob b1"></span><span class="blob b2"></span><span class="blob b3"></span><span class="grid"></span></div>
    <header class="lp-bar">
      <div class="brand"><div class="brand-mark"><i class="ti ti-route"></i></div>Arbio Router</div>
      <div class="spacer"></div>
      <div class="lp-switch" role="tablist" aria-label="Sign in as">
        <button role="tab" data-m="guest"><i class="ti ti-luggage"></i>Guest</button>
        <button role="tab" data-m="agent"><i class="ti ti-shield-check"></i>Arbio team</button>
      </div>
    </header>
    <main class="lp-main">
      <section class="lp-hero">
        <span class="lp-eyebrow"><span class="live"></span>Big Berlin Hack · Arbio track</span>
        <h1>Guests ask.<br/><span class="grad">Teams solve it.</span></h1>
        <p class="lp-lead">Every Arbio team is a node. A guest's message is understood, routed and solved across the teams automatically. A person steps in only when it truly needs one.</p>
        <div class="lp-stage">
          ${heroGraph}
          <div class="lp-float f1"><span class="who">Guest · 23:48</span>The door code doesn't work, we're outside</div>
          <div class="lp-float f2"><i class="ti ti-bolt"></i><span><b>Solved in 9 s</b><br/>backup key box sent</span></div>
        </div>
        <div class="lp-stats">
          <div><b>88%</b><span>solved without a person</span></div>
          <div><b>6</b><span>teams as nodes</span></div>
          <div><b>5+</b><span>guest languages</span></div>
        </div>
        <div class="lp-points">
          <div><i class="ti ti-bolt"></i><span>Most requests solved without a person</span></div>
          <div><i class="ti ti-language"></i><span>Replies in the guest's own language</span></div>
          <div><i class="ti ti-school"></i><span>Learns from every case a person resolves</span></div>
        </div>
      </section>
      <section class="lp-card card" id="lp-card"></section>
    </main>
    <p class="note">Demo sign-in for the hackathon. No real accounts or passwords.</p>
  </div>`);

  const paint = () => {
    root.querySelectorAll('.lp-switch button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    const card = $('#lp-card');
    if (mode === 'guest') {
      render(card, `
        <div class="lp-card-h"><div class="ic"><i class="ti ti-luggage"></i></div><div><h2>Your stay</h2><p class="muted">Chat with Arbio and follow your requests.</p></div></div>
        <form id="guest-form">
          <div class="field"><label class="label" for="booking">Booking number</label><input class="input" id="booking" placeholder="5147351108" autocomplete="off" /></div>
          <div class="field"><label class="label" for="last">Last name</label><input class="input" id="last" placeholder="Zielińska" autocomplete="off" /></div>
          <button class="btn primary lp-submit" type="submit">Open my stay<i class="ti ti-arrow-right"></i></button>
          <div class="error" id="guest-err" hidden></div>
        </form>
        <div class="lp-demo"><span class="label">Try a demo guest <span class="faint">(sends their question)</span></span>
          <div class="demo-guests">${guests.map((g) => `<button type="button" data-b="${esc(g.booking)}" data-l="${esc(g.lastName)}" data-q="${esc(g.question || '')}" title="${esc(g.question || g.situationTitle)}">${esc(g.name)}<span>${esc(g.situation)}</span></button>`).join('')}</div>
        </div>`);
      card.querySelector('.demo-guests').onclick = (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        // Fresh chat for this guest, then the guest view sends their demo question through the full flow.
        api('login', { role: 'guest', booking: b.dataset.b, lastName: b.dataset.l, fresh: true })
          .then((me) => { if (b.dataset.q) sessionStorage.setItem('demoQuestion', b.dataset.q); onLogin(me); })
          .catch((x) => { const err = $('#guest-err'); err.textContent = x.message; err.hidden = false; });
      };
      $('#guest-form').onsubmit = async (e) => {
        e.preventDefault();
        const err = $('#guest-err');
        err.hidden = true;
        if (!$('#booking').value.trim() || !$('#last').value.trim()) { err.textContent = 'Enter your booking number and last name.'; err.hidden = false; return; }
        try { onLogin(await api('login', { role: 'guest', booking: $('#booking').value, lastName: $('#last').value })); }
        catch (x) { err.textContent = x.message; err.hidden = false; }
      };
    } else {
      render(card, `
        <div class="lp-card-h"><div class="ic dark"><i class="ti ti-shield-check"></i></div><div><h2>Arbio team</h2><p class="muted">Supervise the network, resolve what needs a person, approve what it learned.</p></div></div>
        <form id="agent-form">
          <div class="field"><label class="label" for="email">Email</label><input class="input" id="email" value="supervisor@arbio.demo" /></div>
          <div class="field"><label class="label" for="pw">Password</label><input class="input" id="pw" type="password" value="demo" /></div>
          <div class="field"><label class="label" for="team">My team</label>
            <select class="select" id="team">
              <option value="all">All teams (supervisor)</option>
              <option value="guest_comm">Guest Communication</option><option value="pm">Property Management</option>
              <option value="guest_experience">Guest Experience</option><option value="central_ops">Central Ops</option>
              <option value="finops">FinOps</option><option value="cleaning">Cleaning partner</option>
            </select></div>
          <button class="btn accent lp-submit" type="submit">Sign in<i class="ti ti-arrow-right"></i></button>
        </form>
        <div class="lp-demo"><span class="label">What you'll see</span>
          <div class="lp-list"><div><i class="ti ti-topology-star-3"></i>Live team network as guests write in</div><div><i class="ti ti-user-check"></i>Only the tasks that need a person, with a brief</div><div><i class="ti ti-school"></i>Lessons the network learned, to approve</div></div>
        </div>`);
      $('#agent-form').onsubmit = async (e) => {
        e.preventDefault();
        onLogin(await api('login', { role: 'agent', email: $('#email').value, name: 'Arbio supervisor', team: $('#team').value }));
      };
    }
  };

  root.querySelector('.lp-switch').onclick = (e) => {
    const b = e.target.closest('button');
    if (!b || b.dataset.m === mode) return;
    if (SIDE) { location.href = b.dataset.m === 'guest' ? '/guest' : '/team'; return; } // each side has its own URL
    mode = b.dataset.m;
    localStorage.setItem('loginMode', mode);
    paint();
  };
  paint();
}
