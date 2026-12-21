import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readPublic('index.html');
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';

test('home sections appear in order: hero, entry cards, story, demo, pillars, MCP, filters, footer', () => {
  assert.ok(renderHome, 'renderHome block not found');
  const order = [
    'aria-labelledby="home-title"',
    'id="home-entry-cards"',
    'aria-labelledby="home-story-title"',
    'aria-labelledby="home-demo-title"',
    'aria-labelledby="home-pillars-title"',
    'aria-labelledby="home-mcp-title"',
    '熱門篩選',
    '依主題區瀏覽',
    'id="home-footer"',
  ].map(marker => renderHome.indexOf(marker));
  assert.ok(order.every(index => index >= 0), JSON.stringify(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('entry cards link to solution search, company search and the case library', () => {
  const entries = renderHome.match(/const homeEntries = \[[\s\S]*?\n        \];/)?.[0] ?? '';
  const rows = [...entries.matchAll(/\{ id: "(\w+)",[^\n]*?href: "([^"]+)"(?:, onClick: (homeLinkClick\(\w+\)))? \}/g)]
    .map(([, id, href, onClick]) => [id, href, onClick ?? null]);
  assert.deepEqual(rows, [
    ['solution', '/', 'homeLinkClick(openHomeSolution)'],
    ['company', '/?tab=company', 'homeLinkClick(openHomeCompany)'],
    ['cases', '/dashboard.html#cases', null],
  ]);
  assert.match(renderHome, /<a key=\{entry\.id\} href=\{entry\.href\} onClick=\{entry\.onClick\}/);
});

test('home link clicks only switch in place for a plain left click', () => {
  const source = html.match(/const homeLinkClick = open => event => \{[\s\S]*?\n      \};/)?.[0];
  assert.ok(source, 'homeLinkClick not found');
  const context = vm.createContext({});
  vm.runInContext(source.replace('const homeLinkClick', 'globalThis.homeLinkClick'), context);
  const run = overrides => {
    let opened = 0, prevented = 0;
    const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: () => { prevented += 1; }, ...overrides };
    context.homeLinkClick(() => { opened += 1; })(event);
    return [opened, prevented];
  };
  assert.deepEqual(run({}), [1, 1]);
  for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) assert.deepEqual(run({ [key]: true }), [0, 0], key);
  assert.deepEqual(run({ button: 1 }), [0, 0]);
});

test('pillars show AI, GOV, CASE and MCP and keep the queryable count expression', () => {
  const pillars = renderHome.match(/const homePillars = \[[\s\S]*?\n        \];/)?.[0] ?? '';
  assert.deepEqual([...pillars.matchAll(/name: "(\w+)"/g)].map(([, name]) => name), ['AI', 'GOV', 'CASE', 'MCP']);
  assert.match(pillars, /href: "\/sources\.html"/);
  assert.match(pillars, /href: "\/dashboard\.html#cases"/);
  assert.match(renderHome, /<dd id="home-queryable-count"[^>]*>\{homeStats \? homeStats\.solution_total\.toLocaleString\(\) : \(loading \|\| error \? "—" : allData\.length\.toLocaleString\(\)\)\}<\/dd>/);
  assert.doesNotMatch(renderHome, /aria-label="資料庫規模"/);
  assert.match(renderHome, /className="block text-\[28px\][^"]*">\{pillar\.name\}<span className="text-brand-400">\+<\/span>/);
  assert.match(renderHome, /border-t-2 border-brand-700/);
});

test('home numbers come from stats.json, loaded data or /api/stats, never fixed literals', () => {
  // stats.json (homeStats) first; the original loaded-data and /api/stats expressions remain the fallback.
  assert.match(renderHome, /const homeAiCount = homeStats \? homeStats\.ai_solution_total\.toLocaleString\(\) : homeCount\(allData\.filter\(item => item\.ai\)\.length\);/);
  assert.match(renderHome, /const homeSourceCount = homeStats \? homeStats\.source_total\.toLocaleString\(\) : homeCount\(new Set\(allData\.map\(item => item\.p\)\.filter\(Boolean\)\)\.size\);/);
  assert.match(renderHome, /const homeCaseCount = homeStats \? homeStats\.case_total\.toLocaleString\(\) : \(databaseStats\?\.caseTotal\?\.toLocaleString\(\) \?\? "—"\);/);
  assert.match(html, /const caseTotal = data\?\.caseTotal == null \? null : Number\(data\.caseTotal\);/);
  assert.match(html, /caseTotal: Number\.isFinite\(caseTotal\) \? caseTotal : null \}\);/);
  const entriesAndPillars = (renderHome.match(/const homeEntries = \[[\s\S]*?const homePillars = \[[\s\S]*?\n        \];/)?.[0] ?? '');
  assert.doesNotMatch(entriesAndPillars, /\d{1,3},\d{3}|\b\d{3,}\b/);
});

test('home footer uses the dark theme and links only to existing pages', () => {
  const footer = renderHome.match(/<footer id="home-footer"[\s\S]*?<\/footer>/)?.[0];
  assert.ok(footer, 'footer not found');
  assert.match(footer, /^<footer id="home-footer" className="bg-\[var\(--sf-hero-bg\)\]/);
  const hrefs = [...footer.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs, ['/', '/?tab=company', '/manufacturing.html', '/dashboard.html', '/sources.html', '/dashboard.html#cases']);
  assert.match(footer, /href="\/" onClick=\{homeLinkClick\(openHomeSolution\)\}/);
  assert.match(footer, /href="\/\?tab=company" onClick=\{homeLinkClick\(openHomeCompany\)\}/);
  assert.match(readPublic('dashboard.html'), /id="cases"/);
});

test('sources page heading has no emoji', () => {
  const sources = readPublic('sources.html');
  assert.match(sources, /<h1>資料來源說明<\/h1>/);
  assert.doesNotMatch(sources.match(/<h1>[^<]*<\/h1>/)[0], /\p{Extended_Pictographic}/u);
});
