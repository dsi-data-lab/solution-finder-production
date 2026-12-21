import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import solutions from '../api/solutions.js';
import stats from '../api/stats.js';

const embeds = {
  solutions: 'companies(company_id,company_name,region,is_startup,city,tech_tags,industry_vertical,logo_url,it_code_rank,tax_primary_name)',
  stats: 'companies(company_id,company_name,region,city,company_status,created_at)',
};

for (const api of Object.keys(embeds)) {
  test(`${api} does not fetch the companies table separately`, () => {
    const source = readFileSync(new URL(`../api/${api}.js`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /fetchAllSupabasePaged\(\s*[^,]+,\s*[^,]+,\s*['"`]companies['"`]/);
  });
}

async function invoke(t, handler, embed, rows) {
  const env = {
    SUPABASE_URL: 'https://supabase.invalid',
    SUPABASE_ANON_KEY: 'test-anon',
    API_KEYS_ALLOWLIST: 'test-auth',
  };
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  Object.assign(process.env, env);

  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(url);
    const main = url.pathname === '/rest/v1/solutions' && url.searchParams.get('select').includes('solution_name');
    return Response.json(main ? rows : []);
  });
  const res = {
    setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
  await handler({ method: 'GET', headers: { 'x-api-key': env.API_KEYS_ALLOWLIST } }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(!requests.some(url => url.pathname === '/rest/v1/companies'));
  const queries = requests.filter(url => url.pathname === '/rest/v1/solutions');
  const main = queries.find(url => url.searchParams.get('select').includes('solution_name'));
  assert.ok(main);
  assert.ok(main.searchParams.get('select').endsWith(',' + embed));
  assert.equal(main.searchParams.get('order'), 'solution_id.asc');
  assert.equal(main.searchParams.get('or'), '(record_status.is.null,record_status.not.like.已下架*)');
  for (const url of queries) assert.doesNotMatch(url.searchParams.get('select'), /!inner/);
  return res.body;
}

function solution(id, company) {
  return { solution_id: id, company_id: company?.company_id ?? null, companies: company };
}

test('solutions preserves order, company fields and rows without a company', async t => {
  const rows = await invoke(t, solutions, embeds.solutions, [
    solution('S1', {
      company_id: '01234567', company_name: '甲公司', region: '北部',
      logo_url: 'https://example.invalid/a.svg', tax_primary_name: '系統整合',
    }),
    solution('S2', null),
    solution('S3', {
      company_id: '87654321', company_name: '乙公司', region: '南部',
      logo_url: 'https://example.invalid/b.svg', tax_primary_name: '軟體設計',
    }),
  ]);
  assert.deepEqual(rows.map(({ sid, cid, c, r, logo, tax }) => [sid, cid, c, r, logo, tax]), [
    ['S1', '01234567', '甲公司', '北部', 'https://example.invalid/a.svg', '系統整合'],
    ['S2', '', '', '', '', ''],
    ['S3', '87654321', '乙公司', '南部', 'https://example.invalid/b.svg', '軟體設計'],
  ]);
  assert.ok(rows.every(row => !Object.hasOwn(row, 'companies')));
});

test('stats counts each active provider once and keeps all solutions in latest5', async t => {
  const active = {
    company_id: '01234567', company_name: '甲公司', region: '北部', city: '臺北市',
    company_status: '正常營業', created_at: new Date().toISOString(),
  };
  const suspended = { ...active, company_id: '87654321', company_name: '乙公司', company_status: '暫停營業' };
  const rows = [active, active, suspended, null].map((company, i) => ({
    ...solution('S' + i, company), created_at: new Date(2026, 0, 4 - i).toISOString(),
  }));
  const result = await invoke(t, stats, embeds.stats, rows);
  assert.equal(result.total, 4);
  assert.equal(result.companyTotal, 1);
  assert.equal(result.newCompaniesThisWeek, 1);
  assert.deepEqual(result.byRegion, { 北部: 1 });
  assert.deepEqual(result.byCity, { 台北市: 1 });
  assert.deepEqual(result.latest5.map(item => item.company), ['甲公司', '甲公司', '', '']);
});
