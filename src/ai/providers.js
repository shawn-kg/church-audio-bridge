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
    res = await fetch(url, body === undefined
      ? { method: 'GET', headers, signal }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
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
    const err = new ProviderError(`${who}: ${why}. ${detail}`.trim(), { status: res.status, retryable: res.status === 429 || res.status >= 500 });
    err.detail = String(detail || '');
    throw err;
  }
  if (!json) throw new ProviderError(`${who} sent back something that isn't JSON.`);
  return json;
}

const parseArgs = raw => {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || '{}'); } catch { return { __unreadable: String(raw).slice(0, 200) }; }
};

/* ---------- models that come and go ---------- */
//
// Google and Groq retire models every few months, and a retired name answers 404 (or 400 saying
// "deprecated"/"not found"). Rather than break until someone edits Settings, the bridge asks the
// provider which models it has now, picks the best fit, retries once, and reports the switch so the
// server can save it. The name the error itself suggests ("use models/gemini-x") is tried first.

/** Whether an error says the model itself is gone, rather than the key, the limit or the network. */
export function modelGone(e) {
  if (!(e instanceof ProviderError)) return false;
  const d = `${e.detail || e.message}`.toLowerCase();
  if (e.status === 404) return true;
  return e.status === 400 && /\bmodels?\b/.test(d) && /(deprecat|not found|does not exist|no longer|not supported|decommission|retired|update your code)/.test(d);
}

const version = id => (id.match(/(\d+(?:\.\d+)?)/) || [0, '0'])[1].split('.').map(Number);
const newer = (a, b) => { const x = version(a); const y = version(b); return (y[0] - x[0]) || ((y[1] || 0) - (x[1] || 0)); };

/**
 * The best model from a provider's list for tool calling, or null.
 * @param {'gemini'|'groq'} id
 * @param {string[]} names  model ids, without "models/"
 * @param {string} [hint]   a name the provider's error suggested
 */
export function pickModel(id, names, hint) {
  const have = new Set(names);
  if (hint && have.has(hint) && !/lite|nano|8b|instant/.test(hint)) return hint;
  if (id === 'gemini') {
    // A plain "gemini-N-flash", newest first; then Google's moving alias; then any flash; then the hint.
    const plain = names.filter(n => /^gemini-\d+(?:\.\d+)?-flash$/.test(n)).sort(newer);
    if (plain.length) return plain[0];
    if (have.has('gemini-flash-latest')) return 'gemini-flash-latest';
    const flash = names.filter(n => /^gemini-[\d.]+-flash(?!.*(?:image|tts|audio|live|embedding|thinking-exp))/.test(n)).sort(newer);
    return flash[0] || (hint && have.has(hint) ? hint : null);
  }
  const prefer = [/^openai\/gpt-oss-120b$/, /gpt-oss-120b/, /^meta-llama\/llama-4-maverick/, /^meta-llama\/llama-4/, /^qwen\/qwen3/, /^moonshotai\/kimi-k2/, /^llama-3\.3-70b/, /gpt-oss-20b/];
  const usable = names.filter(n => !/whisper|guard|tts|playai|orpheus|prompt-guard|compound|allam|distil/.test(n));
  for (const re of prefer) { const m = usable.find(n => re.test(n)); if (m) return m; }
  return (hint && have.has(hint) ? hint : null) || usable[0] || null;
}

/** The model name a "please use models/xyz instead" error suggests, if any. */
const suggested = e => (`${e.detail || e.message}`.match(/use (?:the )?(?:model )?["'`]?(?:models\/)?([a-z][\w.-]*\d[\w.-]*)/i) || [])[1];

/**
 * Wrap a provider so a retired model is swapped for a current one, once per call.
 * @param {object} p  the provider ({ name, model, chat, listModels })
 * @param {'gemini'|'groq'} id
 * @param {(model: string, from: string) => void} [onModel]  told when the model changes, to save it
 */
function selfHealing(p, id, onModel) {
  const chat = p.chat;
  p.chat = async args => {
    try {
      return await chat.call(p, args);
    } catch (e) {
      if (!modelGone(e)) throw e;
      let names;
      try { names = await p.listModels(args.signal); } catch { throw e; }
      const next = pickModel(id, names.filter(n => n !== p.model), suggested(e));
      if (!next) throw e;
      const from = p.model;
      p.model = next;
      p.switched = { from, to: next };
      try { onModel?.(next, from); } catch { /* saving is best effort */ }
      return chat.call(p, args);
    }
  };
  return p;
}

/* ---------- Groq (OpenAI-style chat completions) ---------- */

export const GROQ_DEFAULT = 'openai/gpt-oss-120b';

export function groq({ apiKey, model = GROQ_DEFAULT, baseUrl = 'https://api.groq.com/openai/v1', onModel } = {}) {
  if (!apiKey) throw new ProviderError('No Groq API key is set.');
  return selfHealing({
    name: 'Groq',
    model,
    async listModels(signal) {
      const json = await post(`${baseUrl}/models`, { Authorization: `Bearer ${apiKey}` }, undefined, signal, 'Groq');
      return (json.data || []).filter(m => m.active !== false).map(m => m.id);
    },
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
        model: this.model,
        messages: out,
        ...(tools.length ? {
          tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
          tool_choice: 'auto'
        } : {}),
        temperature: 0.2,
        // Room for a reasoning model's thinking as well as the answer.
        max_tokens: 4096
      }, signal, 'Groq');
      const msg = json.choices?.[0]?.message;
      if (!msg) throw new ProviderError('Groq sent back no answer.');
      return {
        text: msg.content || '',
        toolCalls: (msg.tool_calls || []).map(c => ({ id: c.id, name: c.function?.name, input: parseArgs(c.function?.arguments) }))
      };
    }
  }, 'groq', onModel);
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

// Google's moving alias for its current Flash model, so a retired version doesn't break Ask.
export const GEMINI_DEFAULT = 'gemini-flash-latest';

export function gemini({ apiKey, model = GEMINI_DEFAULT, baseUrl = 'https://generativelanguage.googleapis.com/v1beta', onModel } = {}) {
  if (!apiKey) throw new ProviderError('No Gemini API key is set.');
  let n = 0;
  return selfHealing({
    name: 'Gemini',
    model,
    async listModels(signal) {
      const json = await post(`${baseUrl}/models?pageSize=1000`, { 'x-goog-api-key': apiKey }, undefined, signal, 'Gemini');
      return (json.models || [])
        .filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''));
    },
    async chat({ system, messages, tools, signal }) {
      const contents = [];
      for (const m of messages) {
        if (m.role === 'user') contents.push({ role: 'user', parts: [{ text: m.text }] });
        else if (m.role === 'assistant') {
          // Gemini's own parts go back exactly as they came: thinking models attach a
          // thoughtSignature to each function call and refuse the next turn without it.
          if (m.raw?.gemini?.length) { contents.push({ role: 'model', parts: m.raw.gemini }); continue; }
          const parts = [];
          if (m.text) parts.push({ text: m.text });
          for (const c of m.toolCalls || []) parts.push({ functionCall: { name: c.name, args: c.input } });
          if (parts.length) contents.push({ role: 'model', parts });
        } else {
          contents.push({ role: 'user', parts: m.results.map(r => ({ functionResponse: { ...(r.id && !r.id.startsWith('bridge-') ? { id: r.id } : {}), name: r.name, response: { content: parseArgs(r.content) } } })) });
        }
      }
      const json = await post(`${baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`, { 'x-goog-api-key': apiKey }, {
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
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096 }
      }, signal, 'Gemini');
      const cand = json.candidates?.[0];
      const parts = cand?.content?.parts || [];
      if (!parts.length) throw new ProviderError(`Gemini sent back no answer${cand?.finishReason ? ` (${cand.finishReason})` : ''}.`);
      return {
        text: parts.filter(p => p.text && !p.thought).map(p => p.text).join(''),
        // Older Gemini calls have no IDs; the bridge numbers those so results can be matched up.
        toolCalls: parts.filter(p => p.functionCall).map(p => ({ id: p.functionCall.id || `bridge-${++n}`, name: p.functionCall.name, input: parseArgs(p.functionCall.args) })),
        raw: { gemini: parts }
      };
    }
  }, 'gemini', onModel);
}

export const PROVIDERS = {
  gemini: { label: 'Google Gemini', make: gemini, defaultModel: GEMINI_DEFAULT, keyUrl: 'aistudio.google.com/apikey' },
  groq: { label: 'Groq', make: groq, defaultModel: GROQ_DEFAULT, keyUrl: 'console.groq.com/keys' }
};

/** One provider from the settings, or null when it has no key. */
export function providerFor(ai, id, { fetchBase, onModel } = {}) {
  const p = PROVIDERS[id];
  if (!p || !ai?.keys?.[id]) return null;
  return p.make({ apiKey: ai.keys[id], model: ai.models?.[id] || p.defaultModel, ...(fetchBase ? { baseUrl: fetchBase } : {}), ...(onModel ? { onModel: (to, from) => onModel(id, to, from) } : {}) });
}

/** The providers to try, in order: the main one, then the backup. Empty when no AI is set up. */
export function providersFrom(ai, opts) {
  if (!ai || ai.provider === 'none') return [];
  const ids = [ai.provider, ai.backup].filter((id, i, a) => id && id !== 'none' && a.indexOf(id) === i);
  return ids.map(id => providerFor(ai, id, opts)).filter(Boolean);
}
