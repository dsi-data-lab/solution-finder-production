import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import feedback from '../api/feedback.js';
import { EXPORT_FORMATS, EXPORT_SOURCES } from '../_lib/export-log.js';
import { logExport } from '../public/export-results-panel.mjs';

const env = { ...process.env }, realFetch = globalThis.fetch;
let rows;
test.beforeEach(() => {
  rows = [];
  Object.assign(process.env, { SUPABASE_URL: 'https://synthetic-supabase.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service',
    API_KEYS_ALLOWLIST: 'synthetic-key', LOG_HASH_SALT: 'synthetic-salt' });
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    assert.equal(url.hostname, 'synthetic-supabase.invalid');
    rows.push({ table: url.pathname.split('/').at(-1), row: JSON.parse(options.body) });
    return new Response(null, { status: 201 });
  };
});
test.after(() => { process.env = env; globalThis.fetch = realFetch; });

async function send(body, { method = 'POST', login = true } = {}) {
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
  await feedback({ method, query: { action: 'export-log' }, headers: login ? { 'x-api-key': 'synthetic-key' } : {},
    socket: { remoteAddress: '203.0.113.9' }, body }, res);
  return res;
}
const good = { format: 'csv', source: 'results', rows: 20 };

test('export-log writes one usage row with format, source and rows only', async () => {
  const res = await send({ ...good, keyword: '私密搜尋', filters: { region: ['北部'] }, company_id: '12345675' });
  assert.equal(res.statusCode, 200);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].table, 'usage_logs');
  assert.equal(rows[0].row.action, 'export');
  assert.deepEqual(rows[0].row.detail, { endpoint: 'export-log', ok: true, format: 'csv', source: 'results', rows: 20 });
  assert.doesNotMatch(JSON.stringify(rows), /私密搜尋|北部|12345675/);
});
test('export-log accepts every listed format and source, also as a JSON string', async () => {
  for (const format of EXPORT_FORMATS) for (const source of EXPORT_SOURCES) {
    assert.equal((await send(JSON.stringify({ format, source, rows: 1 }))).statusCode, 200);
  }
  assert.equal(rows.length, EXPORT_FORMATS.length * EXPORT_SOURCES.length);
});
test('export-log rejects bad input without writing', async () => {
  for (const patch of [{ format: 'xlsx' }, { source: 'home' }, { rows: 0 }, { rows: '20' }, { rows: 1.5 }, { rows: 100001 }]) {
    assert.equal((await send({ ...good, ...patch })).statusCode, 400);
  }
  for (const body of ['{', null, undefined, 'null']) assert.equal((await send(body)).statusCode, 400);
  assert.equal(rows.length, 0);
});
test('export-log needs login and POST', async () => {
  assert.equal((await send(good, { login: false })).statusCode, 401);
  assert.equal((await send(good, { method: 'GET' })).statusCode, 405);
  assert.equal(rows.length, 0);
});
test('export-log does not use the feedback form rate limit', async () => {
  for (let i = 0; i < 6; i++) assert.equal((await send(good)).statusCode, 200);
});
test('panel sends only format, rows and source; a failed log never throws', async () => {
  let call;
  globalThis.fetch = async (url, options) => { call = { url, options }; return new Response('{}'); };
  await logExport('docx', 12);
  assert.equal(call.url, '/api/feedback?action=export-log');
  assert.equal(call.options.method, 'POST');
  assert.deepEqual(JSON.parse(call.options.body), { format: 'docx', rows: 12, source: 'results' });
  globalThis.fetch = async () => { throw new Error('offline'); };
  await logExport('csv', 1);
  globalThis.fetch = () => { throw new Error('blocked'); };
  assert.doesNotThrow(() => logExport('csv', 1));
});
test('panel logs once, right after the file is handed to the browser', () => {
  const source = readFileSync(new URL('../public/export-results-panel.mjs', import.meta.url), 'utf8');
  assert.equal(source.match(/logExport\(/g).length, 2, 'definition and one call');
  assert.match(source, /download\(blob, fileName\(query\.keyword, state\.format\)\);\s+logExport\(state\.format, rows\.length, source\);/);
});
test('migration allows export and keeps every existing action', () => {
  const sql = readFileSync(new URL('../migrations/20261230_usage_logs_export.sql', import.meta.url), 'utf8');
  const list = sql.match(/check \(action in \(([\s\S]*?)\)\)/)[1];
  assert.deepEqual([...list.matchAll(/'([a-z_]+)'/g)].map(m => m[1]).sort(),
    ['ai_ask', 'ai_manufacturing', 'ai_search', 'contact_view', 'export', 'upload_extract', 'upload_review', 'upload_submit']);
});
