import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readPublic('index.html');
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';
const panel = id => renderHome.match(new RegExp(`<div id="home-panel-${id}" role="tabpanel"[\\s\\S]*?\\n                  </div>\\n`))?.[0] ?? '';

test('popular filters sit in the hero solution panel, under the search input', () => {
  assert.ok(renderHome, 'renderHome block not found');
  const solution = panel('solution');
  assert.ok(solution, 'solution panel not found');
  const input = solution.indexOf('id="solution-home-query"');
  const chips = solution.indexOf('{HOME_POPULAR_FILTERS.map(');
  assert.ok(input >= 0 && chips > input, JSON.stringify({ input, chips }));
  assert.match(solution, /<div className="mt-3 flex flex-wrap items-center gap-2" aria-label="熱門篩選">\n\s*<span className="text-xs font-bold text-slate-400">熱門：<\/span>/);
  assert.match(solution, /<button\n\s*key=\{filter\.id\}\n\s*type="button"\n\s*onClick=\{\(\) => handlePopularFilter\(filter\.id\)\}/);
});

test('popular filters appear only once on the home page and not in the company panel or above the themes', () => {
  assert.equal(renderHome.split('HOME_POPULAR_FILTERS.map(').length - 1, 1);
  assert.equal(panel('company').includes('HOME_POPULAR_FILTERS'), false);
  assert.equal(renderHome.includes('>熱門篩選<'), false);
  const themes = renderHome.slice(renderHome.indexOf('aria-labelledby="home-mcp-title"'), renderHome.indexOf('依主題區瀏覽'));
  assert.equal(themes.includes('HOME_POPULAR_FILTERS'), false);
  assert.match(renderHome, /<div className="mx-auto max-w-5xl px-4 pb-12 pt-12 sm:px-6">\n\s*<section className="text-left">/);
});

test('the three popular filters keep their labels and targets', () => {
  const list = html.match(/const HOME_POPULAR_FILTERS = \[[\s\S]*?\n    \];/)?.[0] ?? '';
  assert.deepEqual([...list.matchAll(/id: "([\w-]+)", label: "([^"]+)"/g)].map(([, id, label]) => [id, label]),
    [['startup-program', '新創嚴選'], ['official-provider', '官方認證供應商'], ['free-trial', '提供試用']]);
  const handler = html.match(/const handlePopularFilter = \(filterId\) => \{[\s\S]*?\n      \};/)?.[0] ?? '';
  assert.match(handler, /filterId === "startup-program"\) nextFilters\.program = \["新創嚴選網"\]/);
  assert.match(handler, /filterId === "official-provider"\) nextFilters\.isGov = true/);
  assert.match(handler, /filterId === "free-trial"\) nextFilters\.pricingModel = "提供試用"/);
  assert.match(handler, /setActivePage\("list"\)/);
});
