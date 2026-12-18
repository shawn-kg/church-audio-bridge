// Hosted AI providers for the Ask tab (phase 4.3), behind one small interface so another can be
// swapped in. Each turns the bridge's own message format into its API's and back:
//
//   provider.chat({ system, messages, tools, signal }) → { text, toolCalls: [{ id, name, input }] }
//
// messages:
//   { role: 'user', text }
//   { role: 'assistant', text, toolCalls: [{ id, name, input }] }
//   { role: 'tool', results: [{ id, name, content }] }      content is a JSON string
//
// No packages: plain fetch. What is sent is the question, the system prompt, the tool list and
// what the tools returned (console facts). PINs, the history file and snapshots never are.

export class ProviderError extends Error {
  constructor(message, { status, retryable = false } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

async function post(url, headers, body, signal, who) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw new ProviderError(`${who} took too long to answer.`, { retryable: true });
    throw new ProviderError(`Couldn't reach ${who} (no internet?).`, { retryable: true });
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const detail = json?.error?.message || text.slice(0, 200);
    const why = res.status === 401 || res.status === 403 ? 'the API key was refused'
      : res.status === 429 ? 'the free limit was reached; wait a minute'
      : `error ${res.status}`;
    throw new ProviderError(`${who}: ${why}. ${detail}`.trim(), { status: res.status, retryable: res.status === 429 || res.status >= 500 });
  }
  if (!json) throw new ProviderError(`${who} sent back something that isn't JSON.`);
  return json;
}

const parseArgs = raw => {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}'); } catch { return { __unreadable: String(raw).slice(0, 200) }; }
};

/* ---------- Groq (OpenAI-style chat completions) ---------- */

export function groq({ apiKey, model = 'llama-3.3-70b-versatile', baseUrl = 'https://api.groq.com/openai/v1' } = {}) {
  if (!apiKey) throw new ProviderError('No Groq API key is set.');
  return {
    name: 'Groq',
    model,
    async chat({ system, messages, tools, signal }) {
      const out = [{ role: 'system', content: system }];
      for (const m of messages) {
        if (m.role === 'user') out.push({ role: 'user', content: m.text });
        else if (m.role === 'assistant') {
          out.push({
            role: 'assistant',
            content: m.text || null,
            ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input) } })) } : {})
          });
        } else for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content });
      }
      const json = await post(`${baseUrl}/chat/completions`, { Authorization: `Bearer ${apiKey}` }, {
        model,
        messages: out,
        ...(tools.length ? {
          tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
          tool_choice: 'auto'
        } : {}),
        temperature: 0.2,
        max_tokens: 1024
      }, signal, 'Groq');
      const msg = json.choices?.[0]?.message;
      if (!msg) throw new ProviderError('Groq sent back no answer.');
      return {
        text: msg.content || '',
        toolCalls: (msg.tool_calls || []).map(c => ({ id: c.id, name: c.function?.name, input: parseArgs(c.function?.arguments) }))
      };
    }
  };
}

/* ---------- Gemini (generateContent) ---------- */

/** Gemini takes a subset of JSON schema: drop what it refuses. The bridge checks every input itself anyway. */
export function geminiSchema(schema) {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['additionalProperties', 'pattern', '$schema', 'minimum', 'maximum', 'maxLength'].includes(k)) continue;
    out[k] = k === 'properties' ? Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, geminiSchema(pv)])) : geminiSchema(v);
  }
  return out;
}

export function gemini({ apiKey, model = 'gemini-2.5-flash', baseUrl = 'https://generativelanguage.googleapis.com/v1beta' } = {}) {
  if (!apiKey) throw new ProviderError('No Gemini API key is set.');
  let n = 0;
  return {
    name: 'Gemini',
    model,
    async chat({ system, messages, tools, signal }) {
      const contents = [];
      for (const m of messages) {
        if (m.role === 'user') contents.push({ role: 'user', parts: [{ text: m.text }] });
        else if (m.role === 'assistant') {
          const parts = [];
          if (m.text) parts.push({ text: m.text });
          for (const c of m.toolCalls || []) parts.push({ functionCall: { name: c.name, args: c.input } });
          contents.push({ role: 'model', parts });
        } else {
          contents.push({ role: 'user', parts: m.results.map(r => ({ functionResponse: { name: r.name, response: { content: parseArgs(r.content) } } })) });
        }
      }
      const json = await post(`${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, {
        systemInstruction: { parts: [{ text: system }] },
        contents,
        ...(tools.length ? {
          tools: [{
            functionDeclarations: tools.map(t => ({
              name: t.name,
              description: t.description,
              ...(Object.keys(t.input_schema.properties || {}).length ? { parameters: geminiSchema(t.input_schema) } : {})
            }))
          }]
        } : {}),
        generationConfig: { temperature: 0.2, maxOutputTokens: 1024 }
      }, signal, 'Gemini');
      const cand = json.candidates?.[0];
      const parts = cand?.content?.parts || [];
      if (!parts.length) throw new ProviderError(`Gemini sent back no answer${cand?.finishReason ? ` (${cand.finishReason})` : ''}.`);
      return {
        text: parts.filter(p => p.text).map(p => p.text).join(''),
        // Gemini's calls have no IDs; the bridge numbers them so results can be matched up.
        toolCalls: parts.filter(p => p.functionCall).map(p => ({ id: `g${++n}`, name: p.functionCall.name, input: parseArgs(p.functionCall.args) }))
      };
    }
  };
}

export const PROVIDERS = {
  gemini: { label: 'Google Gemini', make: gemini, defaultModel: 'gemini-2.5-flash', keyUrl: 'aistudio.google.com/apikey' },
  groq: { label: 'Groq', make: groq, defaultModel: 'llama-3.3-70b-versatile', keyUrl: 'console.groq.com/keys' }
};

/** One provider from the settings, or null when it has no key. */
export function providerFor(ai, id, { fetchBase } = {}) {
  const p = PROVIDERS[id];
  if (!p || !ai?.keys?.[id]) return null;
  return p.make({ apiKey: ai.keys[id], model: ai.models?.[id] || p.defaultModel, ...(fetchBase ? { baseUrl: fetchBase } : {}) });
}

/** The providers to try, in order: the main one, then the backup. Empty when no AI is set up. */
export function providersFrom(ai, opts) {
  if (!ai || ai.provider === 'none') return [];
  const ids = [ai.provider, ai.backup].filter((id, i, a) => id && id !== 'none' && a.indexOf(id) === i);
  return ids.map(id => providerFor(ai, id, opts)).filter(Boolean);
}
