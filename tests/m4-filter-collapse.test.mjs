import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start + ' must precede ' + end);
  return source.slice(from, to);
}

const card = between(html, '{/* Filters */}', '{/* Result count + sort */}');
const toolbar = between(card, '{/* Filters */}', '{/* Active filter chips */}');
const chips = between(card, '{/* Active filter chips */}', '<div id="results-filter-panel"');
const filters = between(card, '<div id="results-filter-panel"', '<div id="results-ask-panel"');
const ask = card.slice(card.indexOf('<div id="results-ask-panel"'));

test('M4 starts collapsed, resets on home and toggles a single panel', () => {
  assert.match(html, /const \[openPanel, setOpenPanel\] = useState\(null\);/);
  assert.match(html, /if \(activePage === "home"\) setOpenPanel\(null\);\s*}, \[activePage\]\);/);
  assert.equal(toolbar.match(/setOpenPanel\(/g)?.length, 2);
  assert.doesNotMatch(between(html, 'const clearAll =', 'const hasActiveFilters ='), /setOpenPanel/);
});

for (const [key, id, title, expanded] of [
  ['filters', 'results-filter-panel', '篩選條件', "openPanel === 'filters'"],
  ['ask', 'results-ask-panel', '詢問 AI', 'askPanelOpen'],
]) {
  test('M4 ' + title + ' uses a native toggle with its own panel and expanded state', () => {
    const buttons = toolbar.match(/<button\b[\s\S]*?<\/button>/g);
    const button = buttons.find(source => source.includes('aria-controls="' + id + '"'));
    assert.ok(button?.includes(title));
    assert.match(button, /<button type="button"/);
    assert.ok(button.includes('aria-expanded={' + expanded + '}'));
    assert.ok(button.includes("setOpenPanel(prev => prev === '" + key + "' ? null : '" + key + "')"));
    assert.equal(html.split('id="' + id + '"').length, 2);
  });
}

test('M4 keeps clear-all and its help in the toolbar outside both panel conditions', () => {
  assert.match(toolbar, /\{hasActiveFilters && \(\s*<div[^>]*>\s*<button type="button"\s+onClick=\{clearAll\}[^>]*>\s*清除全部\s*<\/button>\s*<FloatingHelp label="清除全部說明"/);
  assert.doesNotMatch(toolbar, /\{(?:openPanel[^}]*|askPanelOpen) && \(/);
  assert.doesNotMatch(chips + filters + ask, /onClick=\{clearAll\}/);
});

test('M4 已套用 stays above the panels with all chip removal actions and a matching count', () => {
  assert.match(chips, /^\{\/\* Active filter chips \*\/\}\s*\{hasActiveFilters && \(/);
  assert.match(chips, /<span [^>]*>已套用<\/span>/);
  assert.doesNotMatch(chips, /openPanel|askPanelOpen|canAsk/);
  assert.doesNotMatch(filters + ask, /fa-xmark|已套用/);
  assert.match(toolbar, /篩選條件\{activeFilterCount > 0 && <span [^>]*>\{activeFilterCount\}<\/span>/);
  const keys = [...chips.matchAll(/fa-xmark[^>]*?onClick=\{\(\) => toggleFilter\("(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(keys, ['region', 'isAI', 'isStartup', 'category', 'program', 'industry_vertical',
    'isGov', 'pricingModel', 'keyword', 'industryKeyword', 'maxPrice']);
  const count = html.match(/const activeFilterCount = ([^;]+);/)[1];
  assert.deepEqual([...count.matchAll(/filters\.(\w+)/g)].map(m => m[1]).sort(), keys.sort());
});

test('M4 only renders the filter help and five groups when filters are open', () => {
  assert.match(filters, /^<div id="results-filter-panel" hidden=\{openPanel !== 'filters'\}>\s*\{openPanel === 'filters' && \(/);
  assert.match(filters, /openPanel === 'filters' && \(\s*<div[^>]*>\s*<p className="text-xs text-slate-600">同類條件可複選（符合任一即可）；不同類條件要同時符合。<\/p>\s*\{\/\* Region \*\/\}/);
  assert.doesNotMatch(html, /filter-help-wrap|showFilterTip|setShowFilterTip/);
  assert.deepEqual([...filters.matchAll(/<span [^>]*>(區域|特質|來源|領域|類別)<\/span>/g)].map(m => m[1]),
    ['區域', '特質', '來源', '領域', '類別']);
  assert.match(filters, /CATEGORIES\.map[\s\S]*?\)\}\s*<\/div>\s*<\/div>\s*\)\}\s*<\/div>\s*$/);
});

test('M4 marks only the 資策會產業調查 button and always shows its source note', () => {
  const sources = between(filters, '{/* Program */}', '{/* Industry Vertical */}');
  const note = '＊資策會產業調查：源自資策會產業調查專案，非政府計畫審核名單；收錄不代表推薦或認證。';
  assert.doesNotMatch(sources, /FloatingHelp|inline-flex/);
  assert.match(sources, /PROGRAMS\.map\(p => \(\s*<button key=\{p\} onClick=\{\(\) => toggleFilter\("program", p\)\}/);
  assert.match(sources, /filters\.program\.includes\(p\)/);
  assert.match(sources, /\{p === "資策會產業調查" \? "資策會產業調查＊" : p\}\s*<\/button>\s*\)\)\}/);
  assert.match(chips, /來源：\{p\}\s*<i/);
  assert.match(sources, /\{\/\* Program \*\/\}\s*<div>\s*<div className="flex flex-wrap items-center gap-2">/);
  const footnote = sources.match(/\)\)\}\s*<\/div>\s*<p className="mt-1\.5 pl-14 text-xs text-slate-600 leading-relaxed">([^<]+)<\/p>\s*<\/div>\s*$/);
  assert.equal(footnote?.[1], note);
});

test('M4 only renders AI for an open, available panel and signals a saved answer when closed', () => {
  assert.match(html, /const canAsk = !loading && allData\.length > 0 && filteredResults\.length > 0;/);
  assert.match(html, /const askPanelOpen = openPanel === 'ask' && canAsk;/);
  assert.match(toolbar, /aria-controls="results-ask-panel"\s+disabled=\{!canAsk\}/);
  assert.match(toolbar, /askAnswer && !askPanelOpen \? "詢問 AI（已有回答）" : "詢問 AI"/);
  assert.match(ask, /^<div id="results-ask-panel" hidden=\{!askPanelOpen\}>\s*\{askPanelOpen && \(/);
  assert.match(ask, /針對目前 \{filteredResults\.length\} 筆搜尋結果提問/);
  assert.match(ask, /value=\{askQuestion\}/);
  assert.match(ask, /onClick=\{handleAsk\}/);
  for (const state of ['askError', 'askAnswer', 'askTruncated']) {
    assert.ok(ask.includes('{' + state + ' &&'), state);
  }
  assert.match(ask, /筆方案分析<\/p>\s*<\/div>\s*\)\}\s*<\/div>\s*\)\}\s*<\/div>\s*<\/div>\s*$/);
  assert.doesNotMatch(card, /setAsk(?:Answer|Loading|Truncated|Error)\(|setAskQuestion\(""\)/);
  assert.match(html, /const handleAsk = async \(\) => \{[\s\S]*?setAskLoading\(true\);\s*setAskQuestion\(""\);/);
});

test('M4 preserves the original Babel script tag', () => {
  assert.deepEqual(html.match(/<script\b[^>]*type="text\/babel"[^>]*>/g), ['<script type="text/babel">']);
});
