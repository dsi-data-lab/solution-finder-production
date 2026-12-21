import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8');
const pages = ['index', 'sources', 'dashboard', 'manufacturing', 'compare', 'strategy-guide', 'feedback'];

test('ConsulAgent theme defines all approved tokens', () => {
  const declarations = Array.from(readPublic('theme.css').matchAll(/(--sf-[\w-]+):\s*(#[\da-f]{6});/gi));
  assert.deepEqual(Object.fromEntries(declarations.map(([, token, color]) => [token, color])), {
    '--sf-accent-50': '#F1F7E6',
    '--sf-accent-100': '#E4F1C8',
    '--sf-accent-200': '#CDE4A0',
    '--sf-accent-400': '#6B9841',
    '--sf-accent-500': '#D0F46B',
    '--sf-accent-600': '#BFE452',
    '--sf-accent-700': '#286751',
    '--sf-accent-800': '#163039',
    '--sf-on-accent': '#081E2A',
    '--sf-hero-bg': '#081E2A',
    '--sf-hero-kicker': '#D0F46B',
    '--sf-hero-title': '#F6FBF7',
    '--sf-hero-lead': '#BECDD0',
    '--sf-chat-user-bg': '#123440',
    '--sf-nav-bg': '#081E2A',
    '--sf-nav-text': '#F6FBF7',
    '--sf-nav-border': '#24434A',
    '--sf-nav-muted': '#BECDD0',
    '--sf-nav-pill': '#102C38',
  });
});

test('dark navigation bar uses theme tokens', () => {
  const css = readPublic('theme.css');
  assert.match(css, /#global-nav:is\(nav\) \{[^}]*background: var\(--sf-nav-bg\)/);
  assert.match(css, /#global-nav \.global-nav-title \{[^}]*color: var\(--sf-nav-text\)/);
});

test('top bar and main action use theme tokens and stay hidden on small screens', () => {
  const css = readPublic('theme.css');
  assert.match(css, /#global-nav \.global-nav-bar \{ display: none;[^}]*background: var\(--sf-nav-pill\);/);
  assert.match(css, /#global-nav \.global-nav-bar-link \{[^}]*color: var\(--sf-nav-muted\);/);
  assert.match(css, /#global-nav \.global-nav-bar-link\[aria-current="page"\] \{[^}]*color: var\(--sf-accent-500\);/);
  assert.match(css, /#global-nav \.global-nav-cta \{ display: none;[^}]*background: var\(--sf-accent-500\); color: var\(--sf-on-accent\);/);
  assert.match(css, /^@media \(min-width: 640px\) \{ #global-nav \.global-nav-cta \{ display: inline-flex; \} \}$/m);
  assert.match(css, /^@media \(min-width: 1024px\) \{ #global-nav \.global-nav-bar \{ display: flex; \} \}$/m);
});

test('login gate uses the theme colors and keeps its behavior', () => {
  const source = readPublic('auth-gate.js');
  const gate = source.match(/#sf-auth-gate \{[\s\S]*?\$\{voluntary/)[0];
  assert.match(gate, /#sf-auth-gate button \{[^}]*background: #D0F46B; color: #081E2A;/);
  assert.match(gate, /\.sf-auth-back \{[^}]*color: #286751;/);
  assert.doesNotMatch(gate, /#0b9d8d|#087c70/i);
  assert.match(source, /#sf-auth-gate \.sf-auth-cancel \{[^}]*color: #286751;/);
});

test('lime accent is never used as a thin line or text decoration on white', () => {
  for (const page of ['compare', 'dashboard', 'strategy-guide', 'sources']) {
    const html = readPublic(page + '.html');
    assert.doesNotMatch(html, /border-left:\s*\d+px solid var\(--sf-accent-500\)/, page);
    assert.doesNotMatch(html, /text-decoration-color:\s*var\(--sf-accent-500\)/, page);
  }
});

test('homepage hero is left-aligned and the chat demo sits in its own white section', () => {
  const html = readPublic('index.html');
  const hero = html.match(/<section className="bg-\[var\(--sf-hero-bg\)\][^"]*" aria-labelledby="home-title">[\s\S]*?\n          <\/section>/);
  assert.ok(hero, 'hero section not found');
  assert.doesNotMatch(hero[0], /text-center/);
  assert.doesNotMatch(hero[0], /首頁對話示範/);
  const demoIndex = html.indexOf('aria-labelledby="home-demo-title"');
  assert.ok(demoIndex > html.indexOf('aria-labelledby="home-title"'));
  assert.ok(html.indexOf('aria-label="首頁對話示範"') > demoIndex);
  assert.match(html, /<section className="bg-white [^"]*" aria-labelledby="home-demo-title">/);
  assert.match(html, /text-slate-600">示範內容依目前資料即時計算/);
  assert.match(hero[0], /<span className="inline-block whitespace-nowrap">政府計畫收錄<\/span>/);
  assert.match(hero[0], /<span>多源彙整<\/span><span className="opacity-40" aria-hidden="true">｜<\/span><span>來源可溯<\/span><span className="opacity-40" aria-hidden="true">｜<\/span><span>定期查核<\/span>/);
  assert.doesNotMatch(hero[0], /彙整多個政府計畫的方案與提供廠商/);
});

for (const page of pages) {
  test(page + ' loads the theme before local CSS and uses approved text colors', () => {
    const html = readPublic(page + '.html');
    const linkIndex = html.indexOf('<link rel="stylesheet" href="/theme.css">');
    assert.ok(linkIndex >= 0 && linkIndex < html.indexOf('<style>'));
    const classStrings = html.matchAll(/"([^"\r\n]+)"|'([^'\r\n]+)'/g);
    for (const [, doubleQuoted, singleQuoted] of classStrings) {
      const tokens = (doubleQuoted ?? singleQuoted).split(/\s+/);
      if (tokens.some(token => /(?:^|:)bg-brand-(?:500|600)$/.test(token))) {
        assert.ok(!tokens.some(token => /(?:^|:)text-white$/.test(token)), tokens.join(' '));
      }
      if (tokens.includes('bg-brand-50')) {
        assert.ok(!tokens.includes('text-brand-700'), tokens.join(' '));
      }
      if (tokens.includes('hover:bg-brand-50') && tokens.includes('text-brand-700')) {
        assert.ok(tokens.includes('hover:text-brand-800'), tokens.join(' '));
      }
    }
  });
}

test('normal solution status keeps its PR #310 colors', () => {
  assert.match(readPublic('index.html'), /const statusStyle = solution\.status === "delisted" \? "bg-slate-100 text-slate-600" : "bg-emerald-50 text-emerald-800";/);
});

test('brand name and ConsulAgent-style logo files are in place', () => {
  for (const page of ['compare', 'dashboard', 'manufacturing', 'sources', 'strategy-guide']) {
    assert.match(readPublic(page + '.html'), /<div class="global-nav-title">ConsulGent<\/div>\n\s*<div class="global-nav-kicker">CONSULTANT \+ AGENT · 資服產業資料庫<\/div>/, page);
  }
  const html = readPublic('index.html');
  assert.match(html, /<div className="global-nav-title">ConsulGent<\/div>\n\s*<div className="global-nav-kicker">CONSULTANT \+ AGENT · 資服產業資料庫<\/div>/);
  assert.match(html, /<title>ConsulGent｜資服產業資料庫<\/title>/);
  for (const file of ['favicon.svg', 'brand/logo-mark.svg']) {
    const svg = readPublic(file);
    assert.match(svg, /fill="#081E2A"/, file);
    assert.match(svg, /stroke="#D0F46B"/, file);
  }
  const png = readFileSync(new URL('../public/apple-touch-icon.png', import.meta.url));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [180, 180]);
  const ico = readFileSync(new URL('../public/favicon.ico', import.meta.url));
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 3]);
});
