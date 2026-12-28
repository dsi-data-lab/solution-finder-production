import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const links = [
  ['/', '首頁搜尋'],
  ['/sources.html', '資料來源'],
  ['/dashboard.html', '知識庫'],
  ['/manufacturing.html', 'AI 評估'],
];
const barLinks = [
  ['/', '找方案'],
  ['/?tab=company', '找公司'],
  ['/dashboard.html', '知識庫'],
  ['/sources.html', '資料來源'],
];
const titles = {
  index: 'ConsulGent｜資服產業資料庫',
  sources: '資料來源說明｜ConsulGent',
  dashboard: '知識庫｜ConsulGent',
  manufacturing: 'AI 評估｜ConsulGent',
  compare: '方案比較｜ConsulGent',
  'strategy-guide': '產業策略｜ConsulGent',
  upload: '資料上傳｜ConsulGent',
  review: '審核同仁上傳｜ConsulGent',
};
const pages = [
  ['index', false],
  ['sources', true],
  ['dashboard', true],
  ['manufacturing', true],
  ['compare', false],
  ['strategy-guide', false],
  ['upload', false],
  ['review', false],
];

for (const [page, isDestination] of pages) {
  test(page + ' renders the shared disclosure navigation', () => {
    const html = readFileSync(new URL('../public/' + page + '.html', import.meta.url), 'utf8');
    const nav = html.match(/<nav id="global-nav">([\s\S]*?)<\/nav>/)?.[1];
    assert.ok(nav);
    const buttonMarkup = nav.match(/<button\b((?:\{[^{}]*\}|[^>{])*)>([\s\S]*?)<\/button>/);
    const button = buttonMarkup?.[1];
    assert.ok(button);
    assert.match(button, /\baria-label="選單"/);
    assert.doesNotMatch(buttonMarkup[0], /更多功能/);
    assert.match(buttonMarkup[2], /<svg\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>/);
    assert.match(buttonMarkup[2], /<span (?:class|className)="global-nav-avatar" data-sf-account-avatar><\/span>/);
    assert.match(button, /\btype="button"/);
    assert.match(button, /\baria-expanded=(?:"false"|\{open\})/);
    assert.match(button, /\baria-controls="global-nav-menu"/);

    const menu = nav.match(/<div id="global-nav-menu"[^>]*\bhidden(?:=\{!open\})?>([\s\S]*?<div (?:class|className)="global-nav-account-actions" data-sf-account-actions><\/div>)\s*<\/div>/);
    assert.ok(menu, 'links must be inside a disclosure panel that starts hidden');
    assert.match(menu[1], /^\s*<div (?:class|className)="global-nav-account" data-sf-account-identity><\/div>/);
    assert.match(menu[1], /<p (?:class|className)="global-nav-section">功能<\/p>/);
    assert.match(menu[1], /<div (?:class|className)="global-nav-account-actions" data-sf-account-actions><\/div>$/);
    assert.doesNotMatch(nav.replace(menu[0], ''), /global-nav-link/);
    assert.doesNotMatch(nav, /global-nav-link active/);

    const anchors = Array.from(menu[1].matchAll(/<a\b([^>]+)>([^<]+)<\/a>/g));
    assert.deepEqual(anchors.map(([, attrs, text]) => [attrs.match(/href="([^"]+)"/)[1], text]), links);
    for (const [, attrs] of anchors) {
      const isCurrent = isDestination && attrs.includes('href="/' + page + '.html"');
      assert.equal(attrs.includes('aria-current="page"'), isCurrent);
    }
    assert.equal(/<script src="\/global-nav\.js"><\/script>/.test(html), page !== 'index');
  });

  test(page + ' shows the top bar entries, main action and unified title', () => {
    const html = readFileSync(new URL('../public/' + page + '.html', import.meta.url), 'utf8');
    const nav = html.match(/<nav id="global-nav">([\s\S]*?)<\/nav>/)[1];
    const bar = nav.match(/<div (?:class|className)="global-nav-bar">([\s\S]*?)<\/div>/);
    assert.ok(bar, 'top bar must sit inside the navigation');
    assert.ok(nav.indexOf(bar[0]) < nav.indexOf('global-nav-actions'), 'top bar comes before the actions');
    const anchors = Array.from(bar[1].matchAll(/<a\b([^>]+)>([^<]+)<\/a>/g));
    assert.deepEqual(anchors.map(([, attrs, text]) => [attrs.match(/href="([^"]+)"/)[1], text]), barLinks);
    for (const [, attrs] of anchors) {
      assert.match(attrs, /(?:class|className)="global-nav-bar-link"/);
      const isCurrent = isDestination && attrs.includes('href="/' + page + '.html"');
      assert.equal(attrs.includes('aria-current="page"'), isCurrent);
    }
    const actions = nav.slice(nav.indexOf('global-nav-actions'));
    const cta = actions.match(/<a (?:class|className)="global-nav-cta" href="\/manufacturing\.html"([^>]*)>AI 評估<\/a>/);
    assert.ok(cta, 'main action links to the AI analysis page');
    assert.ok(actions.indexOf(cta[0]) < actions.indexOf('global-nav-more'), 'main action comes before the menu');
    assert.equal(cta[1].includes('aria-current="page"'), page === 'manufacturing');
    assert.equal(html.match(/<title>([^<]*)<\/title>/)[1], titles[page]);
  });
}

test('homepage opens the company tab from ?tab=company and switches tabs in place', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /const \[homeTab, setHomeTab\] = useState\(\(\) => new URLSearchParams\(window\.location\.search\)\.get\("tab"\) === "company" \? "company" : "solution"\);/);
  assert.match(html, /<GlobalNav onHome=\{resetToHome\} onHomeTab=\{goHomeTab\} \/>/);
  const nav = html.slice(html.indexOf('function GlobalNav('), html.indexOf('function App('));
  assert.match(nav, /if \(event\.button !== 0 \|\| event\.metaKey \|\| event\.ctrlKey \|\| event\.shiftKey \|\| event\.altKey\) return;/);
  assert.match(nav, /href="\/" onClick=\{switchHomeTab\("solution"\)\}>找方案/);
  assert.match(nav, /href="\/\?tab=company" onClick=\{switchHomeTab\("company"\)\}>找公司/);
  const goHomeTab = html.slice(html.indexOf('const goHomeTab = tab => {'), html.indexOf('const renderHome = () =>'));
  assert.match(goHomeTab, /resetToHome\(\);\s*if \(tab === "company"\) \{\s*openHomeCompany\(\);\s*return;\s*\}\s*setHomeTab\("solution"\);/);
});

test('knowledge base heading and sources title use the new name without emoji', () => {
  const dashboard = readFileSync(new URL('../public/dashboard.html', import.meta.url), 'utf8');
  assert.match(dashboard, /<h1>ConsulGent｜知識庫<\/h1>/);
  assert.doesNotMatch(dashboard, /資服產業資料庫｜知識庫/);
  const sources = readFileSync(new URL('../public/sources.html', import.meta.url), 'utf8');
  assert.doesNotMatch(sources.match(/<title>([^<]*)<\/title>/)[1], /\p{Extended_Pictographic}/u);
});
