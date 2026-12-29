import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const constants = html.match(/(    const HOME_STATS_URL = [\s\S]*?\n    };\n)/)[1];
const context = vm.createContext({});
vm.runInContext(`${constants}\nthis.HOME_STATS_URL = HOME_STATS_URL; this.parseHomeStats = parseHomeStats;`, context);
const { parseHomeStats, HOME_STATS_URL } = context;

const valid = () => ({
  version: 1,
  generated_at: '2026-12-21T08:14:39Z',
  solution_total: 2247,
  ai_solution_total: 960,
  new_solutions_30d: 4,
  company_total: 733,
  case_total: 85,
  source_total: 11,
  sources: [{ name: '臺灣雲市集', count: 1031 }],
});

test('stats.json URL points at the public-stats bucket', () => {
  assert.equal(HOME_STATS_URL, 'https://apdbvjruevjprslhhvlx.supabase.co/storage/v1/object/public/public-stats/home/stats.json');
});

test('valid JSON returns only the six counters and generated_at', () => {
  assert.deepEqual({ ...parseHomeStats(valid()) }, {
    generated_at: '2026-12-21T08:14:39Z',
    solution_total: 2247,
    ai_solution_total: 960,
    new_solutions_30d: 4,
    company_total: 733,
    case_total: 85,
    source_total: 11,
  });
});

test('zero is a valid count', () => {
  assert.equal(parseHomeStats({ ...valid(), new_solutions_30d: 0 }).new_solutions_30d, 0);
});

test('unsupported version is rejected', () => {
  assert.equal(parseHomeStats({ ...valid(), version: 2 }), null);
  assert.equal(parseHomeStats({ ...valid(), version: '1' }), null);
});

test('old and future generated_at values remain valid', () => {
  const now = Date.now();
  for (const days of [-3650, -30, 30]) {
    const generated_at = new Date(now + days * 86400000).toISOString();
    const stats = parseHomeStats({ ...valid(), generated_at });
    assert.notEqual(stats, null);
    assert.equal(stats.generated_at, generated_at);
  }
});

test('unparseable or missing generated_at is rejected', () => {
  assert.equal(parseHomeStats({ ...valid(), generated_at: 'not a date' }), null);
  assert.equal(parseHomeStats({ ...valid(), generated_at: undefined }), null);
});

test('missing, negative, fractional or string counters are rejected', () => {
  for (const field of ['solution_total', 'ai_solution_total', 'new_solutions_30d', 'company_total', 'case_total', 'source_total']) {
    const missing = valid();
    delete missing[field];
    assert.equal(parseHomeStats(missing), null, `${field} missing`);
    assert.equal(parseHomeStats({ ...valid(), [field]: -1 }), null, `${field} negative`);
    assert.equal(parseHomeStats({ ...valid(), [field]: 1.5 }), null, `${field} fractional`);
    assert.equal(parseHomeStats({ ...valid(), [field]: '2247' }), null, `${field} string`);
  }
});

test('non-object payloads are rejected', () => {
  assert.equal(parseHomeStats(null), null);
  assert.equal(parseHomeStats([]), null);
  assert.equal(parseHomeStats('stats'), null);
});

test('homepage reads stats.json in its own effect and keeps the fallbacks', () => {
  assert.match(html, /const \[homeStats, setHomeStats\] = useState\(null\);/);
  assert.match(html, /const res = await fetch\(HOME_STATS_URL\);/);
  assert.match(html, /const stats = parseHomeStats\(await res\.json\(\)\);/);
  assert.match(html, /const homeNewCount = homeStats \? homeStats\.new_solutions_30d\.toLocaleString\(\) : \(databaseStats\?\.newThisMonth\?\.toLocaleString\(\) \?\? "—"\);/);
  assert.match(html, /const homeCompanyCount = homeStats \? homeStats\.company_total\.toLocaleString\(\) : \(databaseStats\?\.companyTotal\?\.toLocaleString\(\) \?\? "—"\);/);
});

test('the demo answer still counts the loaded solution list', () => {
  assert.match(html, /前台可查詢的方案共 \{loading \? "—" : allData\.length\.toLocaleString\(\)\} 筆。/);
});
