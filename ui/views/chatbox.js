// Shared chat + "your requests" panel, used by the guest app and the agent's guest-chat tab.
import { esc, $, toast, render, append } from '../lib.js';

// Shown at once while the network works, so the guest knows the message arrived (replaced by the real reply).
const ACK = { en: 'Got it, looking into this now…', de: 'Danke, wir kümmern uns gerade darum…', it: 'Ricevuto, ce ne stiamo occupando…', fr: 'Bien reçu, nous regardons cela…', es: 'Recibido, lo estamos revisando…', pt: 'Recebido, estamos a tratar disso…' };
let lang = 'en';
/** Rough guess of the language the guest is typing in (only for the instant acknowledgement). */
function typedLanguage(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  const score = { de: / (und|ich|nicht|der|die|das|ist|wir|bitte|danke|kann|darf|mein) /g, it: / (il|che|non|una|per|sono|grazie|avete|posso|ciao) /g,
    fr: / (et|je|nous|vous|est|le|les|pas|merci|bonjour|peut|une) /g, es: / (y|el|los|las|una|está|gracias|hola|puedo|tienen|por) /g,
    pt: / (não|você|obrigad[oa]|olá|uma|posso|vocês) /g, en: / (the|is|you|we|my|can|please|thanks|hi|a|i|it|do) /g };
  let best = 'en', top = 0;
  for (const [l, re] of Object.entries(score)) { const n = (t.match(re) || []).length; if (n > top) { top = n; best = l; } }
  return best;
}
const LANG_HINT = { en: 'Write a message…', de: 'Nachricht schreiben…', it: 'Scrivi un messaggio…', fr: 'Écrire un message…', es: 'Escribe un mensaje…' };

export function chatLayout() {
  return `<div class="guest-grid">
    <div class="card chat"><div class="chat-log" id="ch-log"></div>
      <div class="attach-preview" id="ch-attach" hidden></div>
      <form class="composer" id="ch-form">
        <input type="file" id="ch-file" accept="image/*" hidden />
        <button class="btn icon" type="button" id="ch-photo" title="Send a photo" aria-label="Send a photo"><i class="ti ti-photo"></i></button>
        <button class="btn icon" type="button" id="ch-mic" title="Speak your message" aria-label="Record a voice message"><i class="ti ti-microphone"></i></button>
        <textarea class="textarea" id="ch-text" rows="1"></textarea>
        <button class="btn primary" type="submit" id="ch-send"><i class="ti ti-send"></i>Send</button></form></div>
    <div class="card"><div class="card-h"><h2>Requests</h2><span class="faint" id="ch-now" style="font-size:12.5px"></span></div><div class="card-b" id="ch-req"></div></div>
  </div>`;
}

let lastKey = null;
let lastCount = 0;
export function renderConversation(root, st, { sending = false, showVia = true } = {}) {
  const log = $('#ch-log', root);
  if (!log) return;
  const key = st.guest?.reservationId;
  const prev = key === lastKey ? lastCount : st.conversation.length;
  lastKey = key; lastCount = st.conversation.length;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  render(log, st.conversation.map((m, i) => `<div class="bubble ${m.from}${i >= prev ? ' new' : ''}">${m.photo ? `<img class="bubble-photo" src="${esc(m.photo)}" alt="Photo from the guest" />` : ''}${esc(m.text)}${m.from === 'arbio' ? `<button class="speak" data-say="${i}" title="Read aloud" aria-label="Read aloud"><i class="ti ti-volume"></i></button>` : ''}<div class="meta">${esc(m.local?.slice(5) || '')}${showVia && m.from === 'arbio' && m.via && !['automation', 'auto_reply', 'staff', 'arbio'].includes(m.via) ? ` · ${esc(String(m.via).replace('learned:', 'learned answer '))}` : ''}</div></div>`).join('') + (sending ? '<div class="typing"><span></span><span></span><span></span></div>' : ''));
  if (atBottom || sending) log.scrollTop = log.scrollHeight;
  log.onclick = (e) => { const b = e.target.closest('[data-say]'); if (b) say(st.conversation[+b.dataset.say]?.text, b); };
  lang = st.guest?.language || 'en';
  $('#ch-text', root).placeholder = LANG_HINT[lang] || LANG_HINT.en;
  $('#ch-now', root).textContent = '';
  render($('#ch-req', root), st.requests.length
    ? st.requests.map((r) => `<div class="req"><div class="ic ${r.done ? 'done' : ''}"><i class="ti ${r.done ? 'ti-check' : 'ti-loader-2'}"></i></div><div><div style="font-weight:500">${esc(r.label)}</div><div class="muted" style="font-size:12.5px">${esc(r.stage)}${r.nextUpdate && !r.done ? ` · next update by ${esc(r.nextUpdate)}` : ''}</div></div></div>`).join('')
    : '<div class="muted" style="font-size:13px">No open requests. Ask anything about your stay.</div>');
}

export function bindComposer(root, { send, onState }) {
  const form = $('#ch-form', root);
  const ta = $('#ch-text', root);
  let image = null; // data URL of the photo waiting to be sent
  ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } };

  // ---- photo (read by Gemini on the server)
  const preview = $('#ch-attach', root);
  const showPreview = () => {
    preview.hidden = !image;
    render(preview, image ? `<img src="${esc(image)}" alt="" /><span>Photo attached</span><button type="button" class="btn ghost sm" id="ch-unattach"><i class="ti ti-x"></i></button>` : '');
    if (image) $('#ch-unattach', root).onclick = () => { image = null; showPreview(); };
  };
  $('#ch-photo', root).onclick = () => $('#ch-file', root).click();
  $('#ch-file', root).onchange = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try { image = await shrink(f); showPreview(); ta.focus(); } catch { toast('Could not read that photo'); }
  };

  // ---- voice (Gradium speech-to-text on the server)
  const mic = $('#ch-mic', root);
  let rec = null;
  mic.onclick = async () => {
    if (rec) { // stop → transcribe → send
      const r = rec; rec = null;
      mic.classList.remove('recording'); render(mic, '<i class="ti ti-loader-2 spin-i"></i>'); mic.disabled = true;
      try {
        const wav = await r.stop();
        const res = await fetch('/api/voice/stt', { method: 'POST', headers: { 'content-type': 'audio/wav', 'x-as': location.pathname.startsWith('/guest') ? 'guest' : 'agent' }, body: wav });
        const d = await res.json();
        if (!res.ok) throw new Error(d.error || 'Voice failed');
        if (!d.text) { toast("Didn't catch that — try again"); return; }
        ta.value = d.text; form.requestSubmit();
      } catch (x) { toast(x.message); }
      finally { mic.disabled = false; render(mic, '<i class="ti ti-microphone"></i>'); }
      return;
    }
    try { rec = await startRecording(); mic.classList.add('recording'); render(mic, '<i class="ti ti-player-stop-filled"></i>'); }
    catch { toast('Microphone not available'); }
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text && !image) { ta.focus(); return; }
    const img = image;
    ta.value = ''; image = null; showPreview();
    const btn = $('#ch-send', root);
    btn.disabled = true;
    const log = $('#ch-log', root);
    append(log, `<div class="bubble guest">${img ? `<img class="bubble-photo" src="${esc(img)}" alt="" />` : ''}${esc(text)}</div><div class="bubble arbio pending">${esc(ACK[typedLanguage(text)] || ACK.en)}<div class="typing inline"><span></span><span></span><span></span></div></div>`);
    log.scrollTop = log.scrollHeight;
    try { onState(await send(text, img)); } catch (x) { toast(x.message); }
    btn.disabled = false;
    ta.focus();
  };
}

// ---------------------------------------------------------------- helpers
let playing = null;

/** Read a reply aloud with Gradium (server picks the voice for the text's language). */
async function say(text, btn) {
  if (!text) return;
  if (playing) { playing.pause(); playing = null; }
  btn?.classList.add('busy');
  try {
    const res = await fetch('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json', 'x-as': location.pathname.startsWith('/guest') ? 'guest' : 'agent' }, body: JSON.stringify({ text }) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Voice failed');
    const url = URL.createObjectURL(await res.blob());
    playing = new Audio(url);
    playing.onended = () => URL.revokeObjectURL(url);
    await playing.play();
  } catch (x) { toast(x.message); }
  finally { btn?.classList.remove('busy'); }
}

/** Photos are resized in the browser (max 1280 px, JPEG) before upload. */
function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1280 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

/** Record from the microphone as 16-bit mono WAV (what the speech-to-text endpoint accepts). */
async function startRecording() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  node.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  src.connect(node); node.connect(ctx.destination);
  return {
    async stop() {
      node.disconnect(); src.disconnect(); stream.getTracks().forEach((t) => t.stop());
      const rate = ctx.sampleRate; await ctx.close();
      const n = chunks.reduce((a, c) => a + c.length, 0);
      const buf = new ArrayBuffer(44 + n * 2); const v = new DataView(buf);
      const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
      v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      let o = 44;
      for (const c of chunks) for (let i = 0; i < c.length; i++, o += 2) { const x = Math.max(-1, Math.min(1, c[i])); v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true); }
      return new Blob([buf], { type: 'audio/wav' });
    },
  };
}
