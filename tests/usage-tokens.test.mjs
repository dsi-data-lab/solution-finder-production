import test from 'node:test';
import assert from 'node:assert/strict';
import { recordUsage } from '../_lib/usage.js';
import ask from '../api/ask.js';
import claude from '../api/claude.js';
import analyze from '../api/manufacturing-analyze.js';
import recommend from '../api/manufacturing-recommend.js';

const env = { ...process.env };
const realFetch = globalThis.fetch;
const req = { method: 'POST', headers: { 'x-api-key': 'synthetic-key' }, socket: { remoteAddress: '203.0.113.9' } };
const usage = { input_tokens: 1200, output_tokens: 340, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, service_tier: 'standard' };
const tokens = { input_tokens: 1200, output_tokens: 340, cache_creation_input_tokens: 0, cache_read_input_tokens: 50 };
let rows, aiReply;

test.beforeEach(() => {
  rows = [];
  Object.assign(process.env, { SUPABASE_URL: 'https://synthetic-supabase.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
    SUPABASE_ANON_KEY: 'synthetic-anon', API_KEYS_ALLOWLIST: 'synthetic-key', LOG_HASH_SALT: 'synthetic-salt',
    ANTHROPIC_API_KEY: 'synthetic-ai', CLAUDE_API_KEY: 'synthetic-ai' });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === 'api.anthropic.com') return aiReply();
    assert.equal(url.hostname, 'synthetic-supabase.invalid');
    if (url.pathname.endsWith('/usage_logs')) rows.push(JSON.parse(options.body));
    return new Response(null, { status: 201 });
  };
});
test.after(() => { process.env = env; globalThis.fetch = realFetch; });

function response() {
  return { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
}
const solution = { id: 'S1', name: '方案', s: '方案', c: '公司' };
const cases = [
  ['ask', ask, { question: '私密問題', solutions: [solution] }],
  ['claude', claude, { query: '私密問題' }],
  ['manufacturing-analyze', analyze, { fileBase64: 'JVBERi0=', mediaType: 'application/pdf', fileName: 'a.pdf' }],
  ['manufacturing-recommend', recommend, { profile: { keyword: '私密問題' }, solutions: [solution] }],
];
for (const [name, handler, body] of cases) {
  test(`${name}: records model and tokens, still answers, stores no content`, async () => {
    aiReply = () => new Response(JSON.stringify({ model: 'synthetic-model', usage, content: [{ type: 'text', text: '{"keyword":"私密回答"}' }] }));
    const res = response();
    await handler({ ...req, body }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].detail, { endpoint: name, ok: true, status: 200, model: 'synthetic-model', ...tokens });
    assert.doesNotMatch(JSON.stringify(rows), /私密/);
  });
  test(`${name}: a failed AI call is still one row, without tokens`, async () => {
    aiReply = () => new Response(JSON.stringify({ type: 'error', error: { message: '私密' } }), { status: 429 });
    await handler({ ...req, body }, response());
    assert.deepEqual(rows.map(row => row.detail), [{ endpoint: name, ok: false, status: 429 }]);
  });
}

test('malformed usage or unreadable body never loses the row', async () => {
  const auth = { method: 'user', userId: 'u1' };
  await recordUsage(req, auth, 'ai_ask', { endpoint: 'ask', ok: true, status: 200, ai: new Response('not json') });
  await recordUsage(req, auth, 'upload_extract', { endpoint: 'upload', ok: true, status: 200,
    ai: { model: 'm', usage: { input_tokens: '9', output_tokens: -1, cache_read_input_tokens: 3 } } });
  await recordUsage(req, auth, 'upload_extract', { endpoint: 'upload', ok: false, status: 0, ai: undefined });
  assert.deepEqual(rows.map(row => row.detail), [{ endpoint: 'ask', ok: true, status: 200 },
    { endpoint: 'upload', ok: true, status: 200, model: 'm', cache_read_input_tokens: 3 }, { endpoint: 'upload', ok: false, status: 0 }]);
});
