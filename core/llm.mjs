// Bedrock client (zero dependencies): Converse API with a Bedrock API key (bearer token).
// Model + endpoint come from .env: BEDROCK_LLM_MODEL_ID, AWS_BEARER_TOKEN_BEDROCK, Runtime_endpoint.
// Structured output: we pass the JSON schema as a single tool and ask the model to call it;
// if the model answers in text instead, we parse the first JSON object from it.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function loadEnv(path = join(here, '..', '.env')) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}
loadEnv();

export const llmConfig = () => ({
  modelId: process.env.BEDROCK_LLM_MODEL_ID,
  endpoint: (process.env.Runtime_endpoint || process.env.BEDROCK_RUNTIME_ENDPOINT || 'https://bedrock-runtime.eu-central-1.amazonaws.com').replace(/\/$/, ''),
  token: process.env.AWS_BEARER_TOKEN_BEDROCK,
});
export const llmAvailable = () => !!(llmConfig().modelId && llmConfig().token) && process.env.LLM_OFF !== '1';

export class LlmError extends Error {}

async function converse({ system, user, tools, toolChoice, maxTokens = 1200, temperature = 0.1 }) {
  const { modelId, endpoint, token } = llmConfig();
  if (!modelId || !token) throw new LlmError('Missing BEDROCK_LLM_MODEL_ID or AWS_BEARER_TOKEN_BEDROCK in .env');
  const body = {
    system: [{ text: system }],
    messages: [{ role: 'user', content: [{ text: user }] }],
    inferenceConfig: { maxTokens, temperature },
  };
  if (tools) body.toolConfig = { tools, ...(toolChoice ? { toolChoice } : {}) };
  const res = await fetch(`${endpoint}/model/${encodeURIComponent(modelId)}/converse`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new LlmError(`Bedrock ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function firstJson(s) {
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

/** Ask for a JSON object matching `schema`. Returns { data, usage, ms, via }. */
export async function structured({ system, user, schema, name = 'respond', maxTokens }) {
  const t0 = Date.now();
  const tool = { toolSpec: { name, description: 'Return the answer in this exact structure.', inputSchema: { json: schema } } };
  let out, via = 'tool';
  try {
    out = await converse({ system: `${system}\n\nAlways answer by calling the tool "${name}".`, user, tools: [tool], toolChoice: { tool: { name } }, maxTokens });
  } catch (e) {
    // Some models reject forced tool choice — retry with auto, then plain JSON.
    if (!/toolChoice|tool_choice|ValidationException/i.test(e.message)) throw e;
    out = await converse({ system: `${system}\n\nAnswer ONLY with one JSON object matching this JSON schema:\n${JSON.stringify(schema)}`, user, maxTokens });
    via = 'json';
  }
  const content = out.output?.message?.content || [];
  const toolUse = content.find((c) => c.toolUse)?.toolUse;
  let data = toolUse?.input ?? null;
  if (!data) {
    data = firstJson(content.map((c) => c.text || '').join('\n'));
    via = 'json';
  }
  if (!data) throw new LlmError(`No JSON in model output: ${JSON.stringify(content).slice(0, 300)}`);
  return { data, usage: out.usage, ms: Date.now() - t0, via, stopReason: out.stopReason };
}

/** Plain text completion (used for guest replies when no schema is needed). */
export async function complete({ system, user, maxTokens = 600 }) {
  const out = await converse({ system, user, maxTokens, temperature: 0.3 });
  return (out.output?.message?.content || []).map((c) => c.text || '').join('').trim();
}
