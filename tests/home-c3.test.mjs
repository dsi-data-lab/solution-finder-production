import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const helperSource = html.match(/    const animateCountUp = [\s\S]*?\n    };\n/)?.[0] ?? '';
const openSourceSource = html.match(/      const openHomeSource = \(program\) => \{[\s\S]*?\n      \};\n/)?.[0] ?? '';
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';

function countUp(finalText) {
  assert.ok(helperSource, 'animateCountUp not found');
  const queue = [];
  let clock = 0;
  const context = vm.createContext({ requestAnimationFrame: fn => queue.push(fn), performance: { now: () => clock } });
  const animateCountUp = vm.runInContext(helperSource + '\nanimateCountUp', context);
  const node = { nodeValue: finalText };
  const started = animateCountUp(node, finalText, { duration: 900, raf: fn => queue.push(fn), now: () => clock });
  const frames = [node.nodeValue];
  const tick = ms => { clock += ms; const fn = queue.shift(); if (fn) fn(); frames.push(node.nodeValue); };
  return { started, node, frames, tick, queue };
}

test('count-up animates a number from zero and always ends on the exact original text', () => {
  const run = countUp('2,253');
  assert.equal(run.started, true);
  assert.equal(run.frames[0], '0');
  for (let i = 0; i < 12 && run.queue.length; i++) run.tick(100);
  assert.equal(run.node.nodeValue, '2,253');
  const numbers = run.frames.map(value => Number(value.replace(/,/g, '')));
  assert.ok(numbers.every((value, i) => i === 0 || value >= numbers[i - 1]), 'count-up must not go backwards');
});

test('count-up leaves non-numeric values untouched and stops if the text is changed by someone else', () => {
  for (const text of ['唯讀上線', '—', '0']) {
    const run = countUp(text);
    assert.equal(run.started, false);
    assert.equal(run.node.nodeValue, text);
  }
  const run = countUp('85');
  run.tick(100);
  run.node.nodeValue = '90';
  run.tick(100);
  assert.equal(run.node.nodeValue, '90');
  assert.equal(run.queue.length, 0);
});

test('the home pillars opt in to count-up once per page load and respect reduced motion', () => {
  assert.match(html, /<dd id="home-queryable-count" data-countup="ai" className="[^"]*">\{homeStats \? homeStats\.solution_total\.toLocaleString\(\) : \(loading \|\| error \? "—" : allData\.length\.toLocaleString\(\)\)\}<\/dd>/);
  assert.match(html, /<dd data-countup=\{pillar\.id\} className="[^"]*">\{pillar\.value\}<\/dd>/);
  const effect = html.match(/const homeCountedRef = useRef\(new Set\(\)\);\n      useLayoutEffect\(\(\) => \{[\s\S]*?\n      \}\);\n/)?.[0] ?? '';
  assert.ok(effect, 'count-up effect not found');
  assert.match(effect, /activePage !== "home" \|\| loading \|\| error/);
  assert.match(effect, /window\.matchMedia\?\.\("\(prefers-reduced-motion: reduce\)"\)\.matches\) return;/);
  assert.match(effect, /homeCountedRef\.current\.has\(id\)/);
  assert.match(effect, /text\.nodeType !== 3/);
});

test('count-up resets to zero before the browser paints and runs long enough to be seen', () => {
  assert.match(html, /const \{ useState, useMemo, useEffect, useLayoutEffect, useCallback, useRef \} = React;/);
  assert.match(html, /const homeCountedRef = useRef\(new Set\(\)\);\n      useLayoutEffect\(\(\) => \{/);
  assert.doesNotMatch(html, /const homeCountedRef = useRef\(new Set\(\)\);\n      useEffect\(/);
  assert.match(helperSource, /\{ duration = 1200, raf = requestAnimationFrame/);
});

test('a home source card opens the result list filtered to that source only', () => {
  assert.ok(openSourceSource, 'openHomeSource not found');
  const calls = {};
  const context = vm.createContext({
    setFilters: value => { calls.filters = value; },
    setQuery: value => { calls.query = value; },
    setActivePage: value => { calls.page = value; },
    setSelectedItem: value => { calls.item = value; },
    setCurrentPage: value => { calls.currentPage = value; },
    setSortBy: value => { calls.sort = value; },
    pushHistoryView: value => { calls.history = value; },
  });
  vm.runInContext(openSourceSource + '\nopenHomeSource("雲市集工業館");', context);
  assert.deepEqual(Array.from(calls.filters.program), ['雲市集工業館']);
  assert.deepEqual(Array.from(calls.filters.region), []);
  assert.deepEqual(Array.from(calls.filters.category), []);
  assert.equal(calls.filters.keyword, null);
  assert.equal(calls.query, '');
  assert.equal(calls.page, 'list');
  assert.equal(calls.item, null);
  assert.equal(calls.currentPage, 1);
  assert.equal(calls.sort, 'relevance');
  assert.equal(calls.history, 'list');
});

test('home source cards are buttons once loaded and the question asks about sources', () => {
  const block = renderHome.match(/<section className="mt-6 home-demo-block" aria-label="收錄來源示範">[\s\S]*?\n                <\/section>/)?.[0] ?? '';
  assert.ok(block, 'source demo block not found');
  assert.match(block, /收錄了哪些來源的資料？/);
  assert.equal(block.includes('收錄了哪些計畫的資料？'), false);
  assert.match(block, /if \(!loading && source\) \{\n\s*return <button key=\{index\} type="button" onClick=\{\(\) => openHomeSource\(source\.name\)\}/);
  assert.match(block, /aria-label=\{`查看\$\{source\.name\}的 \$\{source\.count\.toLocaleString\(\)\} 筆方案`\}/);
  assert.match(block, /<a href="\/sources\.html" className="home-demo-source-card[^"]*">看全部來源 →<\/a>/);
});
