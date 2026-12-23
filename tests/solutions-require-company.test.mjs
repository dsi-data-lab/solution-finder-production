import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import solutions from '../api/solutions.js';
import stats from '../api/stats.js';

const company = {
  company_id: '01234567', company_name: '甲公司', region: '北部', city: '臺北市',
  company_status: '正常營業', created_at: '2026-01-01T00:00:00Z',
};
const rows = [
  { solution_id: 'S1', solution_name: '有公司', company_id: '01234567', program_type: '雲市集工業館', record_status: '正常', companies: company },
  { solution_id: 'S2', solution_name: '沒有公司', company_id: null, program_type: '雲市集工業館', record_status: '正常', companies: null },
];

async function invoke(t, handler, data) {
  const env = { SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'test-anon', API_KEYS_ALLOWLIST: 'test-auth' };
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  Object.assign(process.env, env);
  const queries = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.pathname !== '/rest/v1/solutions') return Response.json([]);
    queries.push(url);
    const needsCompany = url.searchParams.get('company_id') === 'not.is.null';
    return Response.json(data.filter(row => !needsCompany || row.company_id !== null));
  });
  const res = { setHeader() {}, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; } };
  await handler({ method: 'GET', headers: { 'x-api-key': env.API_KEYS_ALLOWLIST } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(queries.length > 0);
  for (const url of queries) {
    assert.equal(url.searchParams.get('company_id'), 'not.is.null', url.searchParams.get('select'));
    assert.equal(url.searchParams.get('or'), '(record_status.is.null,record_status.not.like.已下架*)');
  }
  return res.body;
}

test('the solution list hides rows without a company in every query it sends', async t => {
  const body = await invoke(t, solutions, rows);
  assert.deepEqual(body.map(row => [row.sid, row.cid, row.c]), [['S1', '01234567', '甲公司']]);
});

test('the statistics count only rows with a company, so they match the list', async t => {
  const body = await invoke(t, stats, rows);
  assert.equal(body.total, 1);
  assert.deepEqual(body.byProgramType, { 雲市集工業館: 1 });
  assert.equal(body.companyTotal, 1);
});

test('a row appears on its own once its company is filled in', async t => {
  const filled = rows.map(row => ({ ...row, company_id: '01234567', companies: company }));
  assert.deepEqual((await invoke(t, solutions, filled)).map(row => row.sid), ['S1', 'S2']);
});

test('the database guide states the same visibility rule', () => {
  const guide = readFileSync(new URL('../docs/db/AI_DB_GUIDE.md', import.meta.url), 'utf8');
  assert.match(guide, /前台可見範圍是 `\(record_status is null or record_status not like '已下架%'\) and company_id is not null`/);
});
