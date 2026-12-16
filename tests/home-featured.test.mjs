import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';
const helperSource = html.match(/    const homeDayIndex = [\s\S]*?\n    const PAGE_SIZE = 20;/)?.[0] ?? '';
// 區塊不存在時讓各測試各自失敗，不要整檔載入失敗。
const helpers = helperSource
  ? vm.runInNewContext(helperSource + '\n({ homeDayIndex, pickDailyWindow, pickHomeSolutions, pickHomeCases })')
  : new Proxy({}, { get() { throw new Error('home featured helper block not found'); } });

test('daily window is stable within a day, advances by the window size and wraps', () => {
  assert.ok(helperSource, 'helper block not found');
  const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  assert.deepEqual([...helpers.pickDailyWindow(list, 3, 0)], ['a', 'b', 'c']);
  assert.deepEqual([...helpers.pickDailyWindow(list, 3, 0)], ['a', 'b', 'c']);
  assert.deepEqual([...helpers.pickDailyWindow(list, 3, 1)], ['d', 'e', 'f']);
  assert.deepEqual([...helpers.pickDailyWindow(list, 3, 2)], ['g', 'a', 'b']);
  assert.deepEqual([...helpers.pickDailyWindow(['a', 'b'], 3, 5)], ['a', 'b']);
  assert.deepEqual([...helpers.pickDailyWindow([], 3, 5)], []);
});

test('the day index follows the Taipei calendar date', () => {
  const beforeMidnight = Date.UTC(2026, 11, 15, 15, 59, 59);   // 12/15 23:59:59 台北
  const afterMidnight = Date.UTC(2026, 11, 15, 16, 0, 0);      // 12/16 00:00:00 台北
  assert.equal(helpers.homeDayIndex(afterMidnight) - helpers.homeDayIndex(beforeMidnight), 1);
  assert.equal(helpers.homeDayIndex(Date.UTC(2026, 11, 15, 16, 0, 0)), helpers.homeDayIndex(Date.UTC(2026, 11, 16, 15, 59, 59)));
});

test('featured solutions only take normal-status solutions from government programme sources', () => {
  const row = (id, extra = {}) => ({ id, s: id, p: '新創嚴選網', rs: '正常', img: null, ...extra });
  const rows = [
    row('SOL-0003', { p: '臺灣雲市集' }), row('SOL-0001'), row('SOL-0002', { img: 'https://example.invalid/2.png' }),
    row('SOL-0004', { p: '資策會產業調查' }),
    row('SOL-0005', { p: '' }),
    row('SOL-0006', { rs: '疑似已下架_平台停止服務未逐筆驗證' }),
    row('SOL-0007', { rs: null }),
    row('SOL-0008', { p: 'SME AI平台' }),
    row('SOL-0009', { p: '案例反推補建' }),
    row('SOL-0010', { p: '智慧雨林擴散案（廠商官網）' }),
    row('SOL-0011', { p: '自有方案' }),
    row('SOL-0012', { p: '新北產業AI化輔導計畫' }),
  ];
  assert.deepEqual(Array.from(helpers.pickHomeSolutions(rows, 0), item => item.id), ['SOL-0001', 'SOL-0002', 'SOL-0003']);
  assert.deepEqual(Array.from(helpers.pickHomeSolutions(rows, 1), item => item.id), ['SOL-0008', 'SOL-0012', 'SOL-0001']);
  assert.deepEqual(Array.from(helpers.pickHomeSolutions(rows.slice(0, 2), 0), item => item.id), ['SOL-0001', 'SOL-0003']);
});

test('the featured programme allow-list uses real source names from the sources page and leaves out non-government sources', () => {
  const allowList = helperSource.match(/const HOME_FEATURED_PROGRAMS = new Set\(\[([\s\S]*?)\]\);/)?.[1] ?? '';
  assert.ok(allowList, 'HOME_FEATURED_PROGRAMS not found');
  const programs = [...allowList.matchAll(/"([^"]+)"/g)].map(match => match[1]);
  const sourcesPage = readFileSync(new URL('../public/sources.html', import.meta.url), 'utf8');
  const listed = new Set([...sourcesPage.matchAll(/data-program-types="([^"]+)"/g)].flatMap(match => match[1].split(',').map(name => name.trim())));
  assert.equal(programs.length, 9);
  assert.equal(new Set(programs).size, programs.length);
  for (const program of programs) assert.ok(listed.has(program), program + ' is not a source on the sources page');
  for (const excluded of ['資策會產業調查', '案例反推補建', '智慧雨林擴散案（廠商官網）', '自有方案']) {
    assert.equal(programs.includes(excluded), false, excluded);
  }
});

test('featured cases keep the newest case per industry section, ordered by section letter', () => {
  const rows = [
    { case_id: 5, industry_code: 'C25 金屬製品製造業' },
    { case_id: 9, industry_code: 'C08 食品及飼品製造業' },
    { case_id: 2, industry_code: 'A01 農、牧業' },
    { case_id: 7, industry_code: 'G47 零售業' },
    { case_id: 3, industry_code: 'I56 餐飲業' },
    { case_id: 8, industry_code: '' },
    { case_id: 10, industry_code: '製造' },
    { case_id: 11 },
  ];
  assert.deepEqual(Array.from(helpers.pickHomeCases(rows, 0), item => item.case_id), [2, 9, 7]);
  assert.deepEqual(Array.from(helpers.pickHomeCases(rows, 1), item => item.case_id), [3, 2, 9]);
  assert.deepEqual(Array.from(helpers.pickHomeCases(rows.slice(0, 2), 0), item => item.case_id), [9]);
});

test('home shows the two featured sections in place and only when three items exist', () => {
  const order = [
    'aria-labelledby="home-pillars-title"',
    'aria-labelledby="home-solutions-title"',
    '熱門篩選',
    '依主題區瀏覽',
    'aria-labelledby="home-cases-title"',
    'id="home-footer"',
  ].map(marker => renderHome.indexOf(marker));
  assert.ok(order.every(index => index >= 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.match(renderHome, /\{homeFeaturedSolutions\.length === 3 && \(\s*<section[^>]*aria-labelledby="home-solutions-title"/);
  assert.match(renderHome, /\{homeFeaturedCases\.length === 3 && \(\s*<section[^>]*aria-labelledby="home-cases-title"/);
  assert.match(renderHome, /const homeFeaturedSolutions = homeReady \? pickHomeSolutions\(allData, homeToday\) : \[\];/);
  assert.match(renderHome, /const homeFeaturedCases = pickHomeCases\(homeCases, homeToday\);/);
});

test('home requests public cases only and renders case text without raw industry or images', () => {
  assert.equal(html.split('fetch("/api/cases?scope=public")').length, 2);
  assert.equal(html.includes('fetch("/api/cases")'), false);
  const section = renderHome.match(/\{homeFeaturedCases\.length === 3 && \([\s\S]*?\n          \)\}/)?.[0] ?? '';
  assert.ok(section, 'cases section not found');
  assert.match(section, /\{item\.industry_code\}/);
  assert.equal(/item\.industry\b(?!_code)/.test(section), false);
  assert.equal(/<img|renderSolutionImage|case-images/.test(section), false);
  assert.match(section, /href="\/dashboard\.html#cases"/);
});

test('featured solution cards are text cards that reuse the shared name and compare helpers', () => {
  const section = renderHome.match(/\{homeFeaturedSolutions\.length === 3 && \([\s\S]*?\n          \)\}/)?.[0] ?? '';
  assert.ok(section, 'solutions section not found');
  assert.match(section, />精選方案</);
  assert.equal(/<img|renderSolutionImage|item\.img/.test(section), false);
  assert.match(section, /CATEGORY_ICON\[item\.cat\] \|\| DEFAULT_CATEGORY_ICON/);
  assert.match(section, /\{item\.p\}/);
  assert.equal(section.includes('新創嚴選'), false);
  assert.match(section, /displaySolutionName\(item\.s\)/);
  assert.match(section, /formatCurrency\(item\.pr\)/);
  assert.match(section, /isCompareSelected\(item\)/);
  assert.match(section, /toggleCompareItem\(item, !checked\)/);
  assert.match(section, /onClick=\{homeLinkClick\(openHomeSolution\)\}[^>]*>搜尋全部方案 →</);
  assert.equal(/\d{2,}\s*筆/.test(section), false);
});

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
