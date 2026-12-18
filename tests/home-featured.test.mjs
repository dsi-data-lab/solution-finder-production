import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';

// C4 起首頁不再顯示精選方案與案例卡；以下保留案例 API 的 scope 行為與比較列測試。

async function callCases(query) {
  const env = { SUPABASE_URL: 'https://synthetic-supabase.invalid', SUPABASE_ANON_KEY: 'synthetic-anon', API_KEYS_ALLOWLIST: 'synthetic-auth' };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch, oldError = console.error;
  const requests = [];
  try {
    Object.assign(process.env, env);
    console.error = () => {};
    globalThis.fetch = async input => {
      const url = new URL(input);
      assert.equal(url.origin, env.SUPABASE_URL);
      requests.push(url.pathname + url.search);
      const rows = url.pathname.endsWith('/industry_codes')
        ? [{ code: 'A01', name: '農、牧業' }]
        : [
          { case_id: 1, case_name: '合成公開案例', industry_code: 'A01', confidentiality: '公開', source_doc: 'synthetic' },
          { case_id: 2, case_name: '合成內部案例', industry_code: 'A01', confidentiality: '內部可看' },
          { case_id: 3, case_name: '合成封存案例', industry_code: 'A01', confidentiality: '封存' },
          { case_id: 4, case_name: '合成未標示案例', industry_code: 'A01', confidentiality: null },
        ];
      return { ok: true, status: 200, json: async () => rows, text: async () => '' };
    };
    const { default: handler } = await import(new URL('../api/cases.js', import.meta.url));
    const res = {
      statusCode: null, body: null,
      setHeader() {}, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; },
    };
    await handler({ method: 'GET', headers: { 'x-api-key': env.API_KEYS_ALLOWLIST }, cookies: {}, query, url: '/api/cases' }, res);
    return { res, requests };
  } finally {
    globalThis.fetch = oldFetch; console.error = oldError;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('cases API: scope=public returns public cases only; anything else keeps the default scope', async () => {
  const ids = async query => (await callCases(query)).res.body.map(row => row.case_id);
  assert.deepEqual(await ids({ scope: 'public' }), [1]);
  assert.deepEqual(await ids({}), [1, 2]);
  assert.deepEqual(await ids(undefined), [1, 2]);
  for (const scope of ['', 'PUBLIC', 'all', 'internal', '封存', ['public', 'all'], ['public']]) {
    assert.deepEqual(await ids({ scope }), [1, 2], JSON.stringify(scope));
  }
});

test('cases API: scope does not change the Supabase requests or expose private fields', async () => {
  const scoped = await callCases({ scope: 'public' });
  const plain = await callCases({});
  assert.equal(scoped.res.statusCode, 200);
  assert.deepEqual(scoped.requests, plain.requests);
  assert.equal(scoped.res.body[0].industry_code, 'A01 農、牧業');
  for (const row of [...scoped.res.body, ...plain.res.body]) {
    assert.equal(Object.hasOwn(row, 'confidentiality'), false);
    assert.equal(Object.hasOwn(row, 'source_doc'), false);
  }
});

test('the compare tray is defined once and shown on both the home page and the result list', () => {
  const tray = html.match(/      const renderCompareTray = \(\) => \([\s\S]*?\n      \);\n/)?.[0] ?? '';
  const renderList = html.match(/const renderList = \(\) => \([\s\S]*?\n      const renderCompanyCandidates/)?.[0] ?? '';
  assert.ok(tray, 'renderCompareTray not found');
  assert.ok(renderList, 'renderList not found');
  assert.equal(html.split('已選 {compareItems.length} 個方案').length - 1, 1);
  assert.match(tray, /compareItems\.length > 0 && createPortal\(/);
  assert.match(tray, /onClick=\{startCompare\}/);
  assert.match(tray, /onClick=\{startRoiEstimate\}/);
  assert.match(tray, /document\.body/);
  assert.match(renderHome, /<\/footer>\n\s*\{compareItems\.length > 0 && <div aria-hidden="true" className="h-40 bg-\[var\(--sf-hero-bg\)\] sm:h-28" \/>\}\n\s*\{renderCompareTray\(\)\}/);
  assert.match(renderList, /\{renderCompareTray\(\)\}/);
  assert.equal(/createPortal\(/.test(renderList), false);
});
