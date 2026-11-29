// Technology partners, called over plain HTTPS (no SDKs, zero dependencies). Keys come from .env.
//   Tavily  — web search when nothing in our own data answers a guest's question about the outside world.
//   Gemini  — reads photos guests send (mould, error displays, damage) and turns them into words the network can route on.
//   Gradium — voice: speech-to-text for voice messages, text-to-speech to read replies aloud.
import { loadEnv } from './llm.mjs';

loadEnv();
const key = (name) => (process.env[name] || '').trim();
const timeout = (ms) => AbortSignal.timeout(ms);

export const partners = {
  tavily: () => !!key('TAVILY_KEY') && process.env.TAVILY_OFF !== '1',
  gemini: () => !!key('GEMINI_KEY') && process.env.GEMINI_OFF !== '1',
  gradium: () => !!key('GRADIUM_KEY') && process.env.GRADIUM_OFF !== '1',
};

// ---------------------------------------------------------------- Tavily: web search
/** Search the web. Returns a short answer plus the top results (title, url, snippet). */
export async function webSearch(query, { maxResults = 4 } = {}) {
  const t0 = Date.now();
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { authorization: `Bearer ${key('TAVILY_KEY')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, max_results: maxResults, include_answer: true, search_depth: 'basic' }),
    signal: timeout(20000),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const d = await res.json();
  return {
    answer: d.answer || '',
    results: (d.results || []).map((r) => ({ title: r.title, url: r.url, content: String(r.content || '').slice(0, 600) })),
    ms: Date.now() - t0,
  };
}

// ---------------------------------------------------------------- Gemini: photos
const GEMINI_MODEL = () => key('GEMINI_MODEL') || 'gemini-flash-latest';

/**
 * Ask Gemini about one image and get structured JSON back.
 * imageBase64: raw base64 (no data: prefix). schema: an OpenAPI-style JSON schema for the answer.
 */
export async function lookAtImage({ imageBase64, mimeType, prompt, schema }) {
  const t0 = Date.now();
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL()}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key('GEMINI_KEY'), 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: mimeType, data: imageBase64 } }, { text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2 },
    }),
    signal: timeout(45000),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const d = await res.json();
  const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  return { data: JSON.parse(text), ms: Date.now() - t0, model: GEMINI_MODEL() };
}

// ---------------------------------------------------------------- Gradium: voice
const GRADIUM = () => (key('GRADIUM_URL') || 'https://eu.api.gradium.ai/api').replace(/\/$/, '');
// One voice per language Gradium speaks (from its catalogue). Other languages fall back to English.
const VOICES = { en: 'vjFyp2BcCyTlUmYb', de: '2A2fFf8SkDEJ8nzx', fr: 'm8gFF1h4OyN25fRO', es: 'EQcQFGkYfMn5YJgx', pt: 'WjnxM1AxQlo3QnLZ' };
export const voiceLanguages = Object.keys(VOICES);

/** Text → WAV audio (Buffer). */
export async function speak(text, language = 'en') {
  const res = await fetch(`${GRADIUM()}/speech/tts`, {
    method: 'POST',
    headers: { 'x-api-key': key('GRADIUM_KEY'), 'content-type': 'application/json' },
    body: JSON.stringify({ text: text.slice(0, 1500), voice_id: VOICES[language] || VOICES.en, output_format: 'wav', only_audio: true }),
    signal: timeout(45000),
  });
  if (!res.ok) throw new Error(`Gradium TTS ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return Buffer.from(await res.arrayBuffer());
}

/** WAV audio (Buffer) → text. language: 'en' | 'de' | … or 'any' when unknown. */
export async function transcribe(wav, language = 'any') {
  const q = encodeURIComponent(JSON.stringify({ language }));
  const res = await fetch(`${GRADIUM()}/speech/asr?json_config=${q}`, {
    method: 'POST',
    headers: { 'x-api-key': key('GRADIUM_KEY'), 'content-type': 'audio/wav' },
    body: wav,
    signal: timeout(60000),
  });
  if (!res.ok) throw new Error(`Gradium STT ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const lines = (await res.text()).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const err = lines.find((m) => m.type === 'error');
  if (err) throw new Error(`Gradium STT: ${err.message || JSON.stringify(err)}`);
  return lines.filter((m) => m.type === 'text').map((m) => m.text).join(' ').replace(/\s+/g, ' ').trim();
}

/** Rough language guess for picking a voice (only the languages Gradium speaks; everything else → en). */
export function guessLanguage(text) {
  const t = ` ${String(text).toLowerCase()} `;
  const score = {
    de: / (und|ich|nicht|der|die|das|ist|wir|sie|bitte|danke|ihre|ihr) /g,
    fr: / (et|je|nous|vous|est|le|la|les|pas|merci|bonjour|une|des) /g,
    es: / (y|yo|el|los|las|una|está|gracias|hola|por|para|usted) /g,
    pt: / (e|eu|não|você|obrigad[oa]|olá|uma|para|com|está) /g,
    en: / (and|the|is|you|we|your|please|thanks|hi|with|for) /g,
  };
  let best = 'en', top = 0;
  for (const [lang, re] of Object.entries(score)) { const n = (t.match(re) || []).length; if (n > top) { top = n; best = lang; } }
  return best;
}
