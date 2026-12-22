import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import test from 'node:test';
import feedbackHandler from '../api/feedback.js';
import { resetAuthCacheForTests } from '../_lib/auth.js';

// D8（2026-12-22）：Vercel Hobby 最多 12 個函式；csp-report 併入 feedback，空出 1 個名額給上傳 API
const root = new URL('../', import.meta.url);
const env = { SUPABASE_URL: 'https://synthetic-supabase.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-role',
  SESSION_SECRET: 'synthetic-session-secret', API_KEYS_ALLOWLIST: 'synthetic-api-key' };
const report = { 'csp-report': { 'document-uri': 'https://example.invalid/page', 'violated-directive': 'script-src',
  'blocked-uri': 'https://blocked.invalid/x.js', 'original-policy': 'ignored' } };
let ipCounter = 0;

async function invoke({ method = 'POST', action = 'csp-report', body, parsedBody, bodyGetterThrows = false, headers = {} } = {}) {
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch, originalError = console.error;
  const calls = [], resHeaders = {};
  let req;
  if (bodyGetterThrows) {
    req = { readableEnded: true };
    Object.defineProperty(req, 'body', { get() { throw new Error('synthetic platform parse failure'); } });
  } else if (parsedBody !== undefined) {
    req = { readableEnded: true, body: parsedBody };
  } else {
    req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  }
  Object.assign(req, { method, url: '/api/csp-report', query: action ? { action } : {}, cookies: {},
    headers: { 'x-forwarded-for': `198.51.100.${++ipCounter}`, ...headers }, socket: {} });
  const res = { statusCode: undefined, body: undefined, ended: false,
    setHeader(key, value) { resHeaders[key] = value; }, status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; }, end() { this.ended = true; return this; } };
  try {
    Object.assign(process.env, env);
    resetAuthCacheForTests();
    console.error = () => {};
    globalThis.fetch = async (input, init = {}) => {
      calls.push({ url: String(input), ...init });
      return { ok: true, status: 201, text: async () => '', json: async () => [] };
    };
    await feedbackHandler(req, res);
  } finally {
    globalThis.fetch = originalFetch; console.error = originalError;
    for (const [key, value] of Object.entries(old)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  }
  return { res, calls, resHeaders };
}

test('api/ has at most 12 functions and csp-report.js is no longer one of them', () => {
  const files = readdirSync(new URL('api/', root)).filter(file => file.endsWith('.js')).sort();
  assert.ok(files.length <= 12, 'Vercel Hobby 上限 12 個函式');
  assert.equal(files.includes('csp-report.js'), false);
  assert.ok(files.includes('feedback.js'));
});

test('vercel.json keeps /api/csp-report as the CSP report-uri and rewrites it to feedback', () => {
  const config = JSON.parse(readFileSync(new URL('vercel.json', root), 'utf8'));
  assert.deepEqual(config.rewrites.filter(row => row.source === '/api/csp-report'),
    [{ source: '/api/csp-report', destination: '/api/feedback?action=csp-report' }]);
  const csp = config.headers.flatMap(rule => rule.headers).find(header => header.key === 'Content-Security-Policy').value;
  assert.match(csp, /report-uri \/api\/csp-report$/);
});

test('csp-report action stores a normalized report without requiring login', async () => {
  const { res, calls, resHeaders } = await invoke({ body: report });
  assert.equal(res.statusCode, 204);
  assert.equal(resHeaders['Access-Control-Allow-Origin'], '*');
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, '/rest/v1/csp_violations');
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), [{ blocked_uri: 'https://blocked.invalid/x.js',
    violated_directive: 'script-src', document_uri: 'https://example.invalid/page' }]);
});

test('csp-report action also works when the platform has already parsed the body', async () => {
  for (const parsedBody of [report, JSON.stringify(report), Buffer.from(JSON.stringify(report))]) {
    const { res, calls } = await invoke({ parsedBody });
    assert.equal(res.statusCode, 204);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].body)[0].violated_directive, 'script-src');
  }
  const empty = await invoke({ parsedBody: null });
  assert.equal(empty.res.statusCode, 204); assert.equal(empty.calls.length, 0);
  const failed = await invoke({ bodyGetterThrows: true });
  assert.equal(failed.res.statusCode, 400, 'platform JSON parse failure is still a 400');
  assert.equal(failed.calls.length, 0);
  const big = await invoke({ parsedBody: 'x'.repeat(64 * 1024 + 1) });
  assert.equal(big.res.statusCode, 413);
});

test('csp-report action keeps the original responses for empty, invalid, oversized and wrong-method requests', async () => {
  let r = await invoke({ body: { foo: 1 } });
  assert.equal(r.res.statusCode, 204); assert.equal(r.calls.length, 0);
  r = await invoke({ body: '' });
  assert.equal(r.res.statusCode, 204); assert.equal(r.calls.length, 0);
  r = await invoke({ body: '{not json' });
  assert.equal(r.res.statusCode, 400); assert.deepEqual(r.res.body, { error: 'Invalid JSON report' });
  r = await invoke({ body: 'x'.repeat(10), headers: { 'content-length': String(64 * 1024 + 1) } });
  assert.equal(r.res.statusCode, 413);
  r = await invoke({ body: { 'csp-report': { ...report['csp-report'], 'document-uri': 'x'.repeat(70 * 1024) } } });
  assert.equal(r.res.statusCode, 413); assert.equal(r.calls.length, 0);
  r = await invoke({ method: 'GET' });
  assert.equal(r.res.statusCode, 405); assert.equal(r.calls.length, 0);
  r = await invoke({ method: 'OPTIONS' });
  assert.equal(r.res.statusCode, 204);
});

test('feedback without the csp-report action still requires POST and login, and never writes CSP rows', async () => {
  let r = await invoke({ action: null, method: 'GET' });
  assert.equal(r.res.statusCode, 405);
  r = await invoke({ action: null, body: { name: 'x', milestone: '其他回饋', detail: 'y' } });
  assert.equal(r.res.statusCode, 401);
  assert.equal(r.calls.some(call => call.url.includes('csp_violations')), false);
  r = await invoke({ action: 'other', body: report });
  assert.equal(r.res.statusCode, 401);
});
