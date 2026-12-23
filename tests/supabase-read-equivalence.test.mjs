import assert from 'node:assert/strict';
import { readBaseline } from './fixtures/baselines/index.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fixture } from './fixtures/supabase-read.fixture.mjs';

// Pin the actual main revision containing merged PR #204; no network or SQL is used.
// 2026-11-18 歷史重寫：原 a64548b → 531d0cb（PR #204）
const MAIN_REVISION = '531d0cb9a9765ca7d0277ee8098bdbfad8415e1f';
const root = new URL('../', import.meta.url);
const authUrl = new URL('./fixtures/iam-v1-auth.mjs', import.meta.url).href;
const apis = ['solutions', 'cases', 'stats', 'companies'];
const originals = {}, current = {};
for (const api of apis) {
  const source = readBaseline(MAIN_REVISION, `api/${api}.js`, 'utf8');
  // PR 3 changes only companies' cache policy; all bodies, requests and other headers retain parity.
  const imported = (api === 'companies' ? source.replace("'s-maxage=300'", "'private, no-store'") : source)
    .replace("'../_lib/auth.js'", JSON.stringify(authUrl));
  originals[api] = (await import(`data:text/javascript;base64,${Buffer.from(imported).toString('base64')}`)).default;
  current[api] = (await import(new URL(`../api/${api}.js`, import.meta.url))).default;
}

function project(row, columns) {
  return Object.fromEntries(columns.split(',').map(key => [key, row[key] ?? null]));
}

async function invoke(handler, options = {}) {
  const env = {
    SUPABASE_URL: 'https://synthetic-supabase.invalid', SUPABASE_ANON_KEY: 'synthetic-anon',
    API_KEYS_ALLOWLIST: 'synthetic-auth',
    DB_SOURCE_SOLUTIONS: options.legacyFlag || 'supabase',
    DB_SOURCE_COMPANIES: options.legacyFlag || 'supabase',
    DB_SOURCE_CASES: options.legacyFlag || 'supabase',
  };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const oldFetch = globalThis.fetch, oldDate = globalThis.Date, oldLog = console.log, oldError = console.error, oldWarn = console.warn;
  const requests = [], logs = [];
  class FixedDate extends oldDate {
    constructor(...args) { super(...(args.length ? args : ['2026-10-13T04:00:00Z'])); }
    static now() { return new oldDate('2026-10-13T04:00:00Z').getTime(); }
  }
  try {
    Object.assign(process.env, env);
    if (options.missing) delete process.env[options.missing];
    if (options.legacyFlag === 'unset') {
      for (const key of ['DB_SOURCE_SOLUTIONS', 'DB_SOURCE_COMPANIES', 'DB_SOURCE_CASES']) delete process.env[key];
    }
    globalThis.Date = FixedDate;
    const capture = (...args) => logs.push(args.map(arg => arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg)).join(' '));
    console.log = console.error = console.warn = capture;
    globalThis.fetch = async (input, request = {}) => {
      const url = new URL(input);
      assert.equal(url.origin, env.SUPABASE_URL);
      requests.push({ url: url.href, ...request });
      const table = url.pathname.split('/').at(-1);
      assert.ok(Object.hasOwn(fixture, table) || table === 'solution_images', `Unexpected Supabase request ${table}`);
      const failure = options.failure;
      if (failure && (table === failure || failure === 'all'
        || failure === 'optional-data-source' && url.searchParams.get('select') === 'solution_id,data_source'
        || failure === 'optional-record-status' && url.searchParams.get('select') === 'solution_id,record_status')) {
        if (options.networkError) throw new Error('Synthetic network failure');
        return { ok: false, status: options.failureStatus || 500, text: async () => 'Synthetic upstream failure' };
      }
      let rows = structuredClone(table === 'solution_images' ? (options.imageRows || []) : fixture[table]);
      if (table === 'solutions' && options.pageSizeFixture) {
        rows = Array.from({ length: options.pageSizeFixture }, (_, i) => ({ ...rows[0], solution_id: `PAGE-${String(i).padStart(5, '0')}` }));
      }
      if (table === 'companies_with_counts' && options.largeCompanyFixture) {
        rows = Array.from({ length: 205 }, (_, i) => ({ ...rows[0], company_id: String(10000000 + i), company_name: `Synthetic ${i}` }));
      }
      for (const [key, filter] of url.searchParams) {
        if (key === 'or') {
          assert.equal(filter, '(record_status.is.null,record_status.not.like.已下架*)');
          rows = rows.filter(row => !String(row.record_status || '').startsWith('已下架'));
        } else if (key === 'company_status') {
          assert.equal(filter, 'neq.暫停營業');
          rows = rows.filter(row => row.company_status != null && row.company_status !== '暫停營業');
        } else if (key === 'is_real') {
          assert.equal(filter, 'eq.true');
          rows = rows.filter(row => row.is_real === true);
        } else if (key === 'provider_linked_company_id') {
          assert.equal(filter, 'not.is.null');
          rows = rows.filter(row => row.provider_linked_company_id != null);
        } else if (key === 'status') {
          assert.equal(filter, 'eq.active');
          rows = rows.filter(row => row.status === 'active');
        }
      }
      const order = url.searchParams.get('order');
      if (order) {
        const [key, direction] = order.split('.');
        rows.sort((a, b) => String(a[key] ?? '').localeCompare(String(b[key] ?? '')) * (direction === 'desc' ? -1 : 1));
      }
      if (request.headers?.Range) {
        const [start, end] = request.headers.Range.split('-').map(Number);
        // The existing companies helper expects an empty page; the other helpers accept 416.
        if (start >= rows.length && rows.length && order) return { ok: false, status: 416 };
        rows = rows.slice(start, end + 1);
      }
      const select = url.searchParams.get('select');
      if (select && select !== '*') {
        // PR #8: project the two sides of the left join separately, including missing links.
        const embed = table === 'solutions' && select.match(/^([^()]+),companies\(([^()]+)\)$/);
        if (embed) {
          const [, solutionColumns, companyColumns] = embed;
          rows = rows.map(row => {
            const company = row.company_id && fixture.companies.find(co => co.company_id === row.company_id);
            return { ...project(row, solutionColumns), companies: company ? project(company, companyColumns) : null };
          });
        } else {
          rows = rows.map(row => project(row, select));
        }
      }
      return { ok: true, status: 200, json: async () => rows };
    };
    const res = {
      statusCode: null, headers: {}, body: null,
      setHeader(key, value) { this.headers[key] = value; },
      status(value) { this.statusCode = value; return this; },
      json(value) { this.body = value; return this; },
    };
    await handler({ method: options.method || 'GET', headers: options.noAuth ? {} : { 'x-api-key': env.API_KEYS_ALLOWLIST },
      cookies: {}, query: options.query || {}, url: '/api/synthetic-test' }, res);
    return { res: { statusCode: res.statusCode, headers: res.headers, body: res.body }, requests, logs };
  } finally {
    globalThis.fetch = oldFetch; globalThis.Date = oldDate;
    console.log = oldLog; console.error = oldError; console.warn = oldWarn;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

// PR #8: adjust only the baseline requests and their corresponding standalone company logs.
function withCompanyEmbed(api, before) {
  const columns = api === 'solutions'
    ? 'company_id,company_name,region,is_startup,city,tech_tags,industry_vertical,logo_url,it_code_rank,tax_primary_name'
    : 'company_id,company_name,region,city,company_status,created_at';
  const requests = before.requests.flatMap(request => {
    const url = new URL(request.url);
    if (url.pathname === '/rest/v1/companies') return [];
    const select = url.searchParams.get('select');
    if (url.pathname !== '/rest/v1/solutions') return [request];
    // 2026-12-23: solutions without a company are hidden; this is the only added query condition.
    url.searchParams.set('company_id', 'not.is.null');
    if (select === 'solution_id,data_source') return [{ ...request, url: url.href }];
    url.searchParams.set('select', `${select},companies(${columns})`);
    return [{ ...request, url: url.href }];
  });
  const removedFetch = api === 'solutions'
    ? '[Supabase] fetched table=companies count=4'
    : '[Supabase] stats fetched table=companies count=3';
  const removedError = api === 'solutions'
    ? '[Supabase Error] status=500 table=companies time=2026-10-13T04:00:00.000Z message=Synthetic upstream failure'
    : '[Supabase Error] status=500 endpoint=/api/synthetic-test table=companies time=2026-10-13T04:00:00.000Z message=Synthetic upstream failure';
  const logs = before.logs.filter(log => log !== removedFetch && log !== removedError);
  return { ...before, requests, logs };
}

// Validate the added status query without weakening any historical API assertions.
function assertSolutionsParity(before, after, options) {
  const statusSelect = 'solution_id,record_status';
  const isStatus = request => new URL(request.url).searchParams.get('select') === statusSelect;
  const isImage = request => new URL(request.url).pathname === '/rest/v1/solution_images';
  const statusRequests = after.requests.filter(isStatus);
  const mainRequests = before.requests.filter(request => {
    const url = new URL(request.url);
    return url.pathname === '/rest/v1/solutions'
      && url.searchParams.get('select') !== 'solution_id,data_source';
  });
  assert.equal(statusRequests.length, mainRequests.length, 'One complete status pagination alongside main pagination');
  statusRequests.forEach((request, index) => {
    const main = mainRequests[index], expectedURL = new URL(main.url);
    expectedURL.searchParams.set('select', statusSelect);
    const url = new URL(request.url);
    assert.equal(url.pathname, '/rest/v1/solutions');
    assert.equal(url.searchParams.get('select'), statusSelect);
    assert.equal(url.searchParams.get('order'), 'solution_id.asc');
    assert.equal(url.searchParams.get('or'), '(record_status.is.null,record_status.not.like.已下架*)');
    assert.equal(url.searchParams.get('or'), new URL(main.url).searchParams.get('or'));
    assert.equal(request.headers.Range, `${index * 1000}-${index * 1000 + 999}`);
    assert.deepEqual(request, { ...main, url: expectedURL.href }, 'Exact status URL, filters, order and headers');
  });
  const imageRequests = after.requests.filter(isImage);
  assert.equal(imageRequests.length, mainRequests.length ? 1 : 0);
  if (imageRequests.length) {
    const expectedURL = new URL('/rest/v1/solution_images', mainRequests[0].url);
    expectedURL.search = new URLSearchParams({ select: 'solution_id,image_url', order: 'solution_id.asc', status: 'eq.active' });
    assert.deepEqual(imageRequests[0], { ...mainRequests[0], url: expectedURL.href });
  }
  const unchangedRequests = after.requests.filter(request => !isStatus(request) && !isImage(request));
  assert.deepEqual(unchangedRequests, before.requests, 'Query/select/filter/order/pagination/header parity');
  const imageFailed = ['all', 'solution_images'].includes(options.failure);
  const activeImages = (options.imageRows || []).filter(row => row.status === 'active');
  const body = Array.isArray(after.res.body) ? after.res.body.map(row => {
    assert.ok(Object.hasOwn(row, 'sid'));
    assert.ok(Object.hasOwn(row, 'rs'));
    assert.equal(typeof row.sid, 'string');
    assert.equal(typeof row.rs, 'string');
    const { sid, rs, img, ...historical } = row;
    assert.equal(img, imageFailed ? '' : activeImages.find(image => image.solution_id === sid)?.image_url || '');
    return historical;
  }) : after.res.body;
  assert.deepEqual({ ...after.res, body }, before.res);
  assert.equal(JSON.stringify(body), JSON.stringify(before.res.body), 'JSON field/order parity');

  const addedLogs = [];
  if (statusRequests.length) {
    const failed = options.failure === 'all' || options.failure === 'solutions'
      || options.failure === 'optional-record-status';
    if (failed) {
      const detail = options.networkError ? 'Synthetic network failure'
        : 'Supabase solutions error: 500 - Synthetic upstream failure';
      if (!options.networkError) addedLogs.push(
        '[Supabase Error] status=500 table=solutions time=2026-10-13T04:00:00.000Z message=Synthetic upstream failure'
      );
      addedLogs.push(
        `[Supabase Optional Column] table=solutions column=record_status time=2026-10-13T04:00:00.000Z message=${detail}`
      );
    } else {
      // The existing helper logs once after ALL pages, including a terminal 416.
      addedLogs.push(`[Supabase] fetched table=solutions count=${after.res.body.length}`);
    }
  }
  const isImageLog = log => log.includes('table=solution_images ');
  const expectedImageLogs = [];
  if (imageRequests.length && imageFailed) {
    const status = options.failureStatus || 500;
    const detail = options.networkError ? 'Synthetic network failure'
      : `Supabase solution_images error: ${status} - Synthetic upstream failure`;
    if (!options.networkError) expectedImageLogs.push(
      `[Supabase Error] status=${status} table=solution_images time=2026-10-13T04:00:00.000Z message=Synthetic upstream failure`
    );
    expectedImageLogs.push(
      `[Supabase Optional Column] table=solution_images column=image_url time=2026-10-13T04:00:00.000Z message=${detail}`
    );
  } else if (imageRequests.length) {
    expectedImageLogs.push(`[Supabase] fetched table=solution_images count=${activeImages.length}`);
  }
  assert.deepEqual(after.logs.filter(isImageLog), expectedImageLogs);
  assertExactLogInterleaving(after.logs.filter(log => !isImageLog(log)), before.logs, addedLogs);
}

// Exact shuffle of two fully specified arrays. Original lines keep their order;
// every additional line must equal the next expected status log in full.
// Multiple paths handle identical successful fetch messages without discarding
// lines, sorting, substring matching, regex matching or accepting extra logs.
function assertExactLogInterleaving(actual, historical, added) {
  assert.equal(actual.length, historical.length + added.length, 'Exact added log count');
  let positions = new Set([0]);
  for (let index = 0; index < actual.length; index++) {
    const next = new Set();
    for (const used of positions) {
      const extra = index - used;
      if (used < historical.length && actual[index] === historical[used]) next.add(used + 1);
      if (extra < added.length && actual[index] === added[extra]) next.add(used);
    }
    assert.ok(next.size > 0, `Unexpected log at ${index}: ${JSON.stringify(actual[index])}`);
    positions = next;
  }
  assert.ok(positions.has(historical.length), 'Every historical and expected new log consumed in order');
}

async function parity(api, options = {}, candidateOptions = options) {
  const original = await invoke(originals[api], options);
  const before = api === 'solutions' || api === 'stats' ? withCompanyEmbed(api, original) : original;
  const after = await invoke(current[api], candidateOptions);
  if (api === 'solutions') {
    assertSolutionsParity(before, after, candidateOptions);
    return after;
  }
  let expected = before.res;
  if (api === 'stats' && before.res.statusCode === 200) {
    // The no-ID company is unlinked. Paged fixtures repeat S01, so only Alpha remains.
    const providers = options.pageSizeFixture
      ? { companyTotal: 1, byRegion: { 北部: 1 }, byCity: { 台北市: 1 } }
      : { companyTotal: 2 };
    expected = { ...before.res, body: { ...before.res.body, ...providers } };
  }
  assert.deepEqual(after.res, expected);
  assert.equal(JSON.stringify(after.res.body), JSON.stringify(expected.body), 'JSON field/order parity');
  assert.deepEqual(after.requests, before.requests, 'Query/select/filter/order/pagination/header parity');
  assert.deepEqual(after.logs, before.logs, 'Existing log message parity');
  return after;
}

for (const api of apis) {
  test(`${api}: same fixture produces deep-equal JSON, requests and logs`, async () => {
    const { res } = await parity(api);
    assert.equal(res.statusCode, 200);
    if (api === 'solutions') {
      assert.equal(res.body[0].id, 'rec-solution-01');
      assert.ok(res.body.some(row => row.id === 'S02'));
      assert.equal(res.body.find(row => row.id === 'S02').d, '');
      assert.equal(res.body.some(row => row.id === 'rec-retired'), false);
      assert.equal(res.body[0].pgc, 2);
    } else if (api === 'companies') {
      assert.ok(res.body.some(row => row.id === 'rec-company-01' && row.solution_count === 2));
    } else if (api === 'cases') {
      assert.equal(res.body[0].industry_code, 'C25 金屬製品製造業');
      assert.equal(res.body.some(row => Object.hasOwn(row, 'source_doc')), false);
    } else {
      assert.equal(res.body.total, 5);
      assert.equal(res.body.companyTotal, 2);
      assert.equal(res.body.maintenance.totals.solutions, 3);
    }
  });
  for (const missing of ['SUPABASE_URL', 'SUPABASE_ANON_KEY']) {
    test(`${api}: missing ${missing} preserves 500 response`, async () => {
      const { res, requests } = await parity(api, { missing });
      assert.equal(res.statusCode, 500); assert.equal(requests.length, 0);
    });
  }
  for (const networkError of [false, true]) {
    test(`${api}: ${networkError ? 'network failure' : 'HTTP 500'} preserves error handling`, async () => {
      await parity(api, { failure: 'all', networkError });
    });
  }
  for (const legacyFlag of ['airtable', 'unset', 'invalid-value']) {
    test(`${api}: ignored legacy source flag ${legacyFlag} still reads Supabase`, async () => {
      await parity(api, {}, { legacyFlag });
    });
  }
  test(`${api}: authentication behavior remains unchanged`, async () => { await parity(api, { noAuth: true }); });
}

for (const filter of ['startup', 'award', 'large', 'ai', 'erp', 'sec', 'unknown']) {
  test(`companies: filter=${filter} output remains identical`, async () => { await parity('companies', { query: { filter } }); });
}
test('companies: default 200-item limit remains identical', async () => {
  const { res } = await parity('companies', { largeCompanyFixture: true });
  assert.equal(res.body.length, 200);
});
test('cases: non-GET still returns 405', async () => { await parity('cases', { method: 'POST' }); });
test('cases: industry-code lookup failure retains raw codes', async () => {
  const { res } = await parity('cases', { failure: 'industry_codes' });
  assert.equal(res.body[0].industry_code, 'C25');
});
test('stats: maintenance failure remains null without failing other statistics', async () => {
  const { res } = await parity('stats', { failure: 'maintenance_activity' });
  assert.equal(res.statusCode, 200); assert.equal(res.body.maintenance, null);
});
test('solutions: optional data_source failure remains graceful', async () => {
  const { res } = await parity('solutions', { failure: 'optional-data-source' });
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.every(row => row.src === ''));
});
for (const networkError of [false, true]) {
  test(`solutions: optional record_status ${networkError ? 'network' : 'HTTP'} failure preserves historical response`, async () => {
    const { res } = await parity('solutions', { failure: 'optional-record-status', networkError });
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.length > 0);
    assert.ok(res.body.every(row => row.rs === ''));
    assert.deepEqual(res.body.map(row => row.sid), ['S01', 'S02', 'S04', 'S05', 'S06']);
  });
}
test('solutions: loaded status retains suspected status and normalizes null to normal', async () => {
  const { res } = await parity('solutions');
  assert.equal(res.body.find(row => row.sid === 'S01').rs, '正常');
  assert.equal(res.body.find(row => row.sid === 'S02').rs, '疑似已下架');
  assert.equal(res.body.find(row => row.sid === 'S04').rs, '正常');
});

test('solutions: image URLs join by solution_id and include only active rows', async () => {
  const imageRows = [
    { solution_id: 'S01', image_url: 'https://mock.invalid/active.svg', status: 'active' },
    { solution_id: 'S02', image_url: 'https://mock.invalid/broken.svg', status: 'broken' },
    { solution_id: 'S04', image_url: 'https://mock.invalid/removed.svg', status: 'removed' },
  ];
  const { res } = await parity('solutions', {}, { imageRows });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body[0].id, 'rec-solution-01');
  assert.equal(res.body[0].img, imageRows[0].image_url);
});

for (const options of [{ failureStatus: 404 }, { failureStatus: 403 }, { networkError: true }]) {
  test(`solutions: image lookup ${options.failureStatus || 'network failure'} retains HTTP 200`, async () => {
    const { res } = await parity('solutions', {}, { failure: 'solution_images', ...options });
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.every(row => row.img === ''));
  });
}

for (const api of ['solutions', 'stats', 'companies']) {
  test(`${api}: multi-page requests remain identical`, async () => { await parity(api, { pageSizeFixture: 1001 }); });
}
for (const api of ['solutions', 'stats']) {
  test(`${api}: exact-page 416 handling remains identical`, async () => { await parity(api, { pageSizeFixture: 1000 }); });
}

test('four read APIs and public assets contain no live Airtable/source-switch references', () => {
  const forbidden = /api\.airtable\.com|AIRTABLE_TOKEN|DB_SOURCE_|fetchAirtableWithRetry/;
  const inspect = url => {
    for (const item of readdirSync(url, { withFileTypes: true })) {
      const child = new URL(item.name + (item.isDirectory() ? '/' : ''), url);
      if (item.isDirectory()) inspect(child);
      else assert.doesNotMatch(readFileSync(child, 'utf8'), forbidden, child.pathname);
    }
  };
  for (const api of apis) assert.doesNotMatch(readFileSync(new URL(`../api/${api}.js`, import.meta.url), 'utf8'), forbidden);
  inspect(new URL('../public/', import.meta.url));
});
