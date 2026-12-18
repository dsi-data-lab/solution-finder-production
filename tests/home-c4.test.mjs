import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const html = readPublic('index.html');
const renderHome = html.match(/const renderHome = \(\) => \{[\s\S]*?\n      const renderThemeDetail/)?.[0] ?? '';
const sectionOf = id => renderHome.match(new RegExp(`<section[^>]*aria-labelledby="${id}"[\\s\\S]*?\\n          </section>`))?.[0] ?? '';

test('the featured solution and case blocks are gone together with their helpers and the public cases request', () => {
  assert.ok(renderHome, 'renderHome block not found');
  for (const removed of ['home-solutions-title', 'home-cases-title', 'homeFeaturedSolutions', 'homeFeaturedCases',
    'pickHomeSolutions', 'pickHomeCases', 'HOME_FEATURED_PROGRAMS', 'homeDayIndex', 'pickDailyWindow', 'homeCases', 'setHomeCases',
    '/api/cases?scope=public', '>精選方案<', '不同產業的輔導案例']) {
    assert.equal(html.includes(removed), false, removed);
  }
});

test('the consultant story shows one illustration, the agreed headline, three steps and the two search entry points', () => {
  const story = sectionOf('home-story-title');
  assert.ok(story, 'story section not found');
  assert.match(story, /<span className="inline-block whitespace-nowrap">你說問題，<\/span><wbr \/><span className="inline-block whitespace-nowrap text-brand-700">我給答案<\/span>/);
  const images = [...story.matchAll(/<img\b[^>]*>/g)].map(match => match[0]);
  assert.equal(images.length, 1);
  assert.match(images[0], /src="\/home\/consultant-scene\.svg"/);
  assert.match(images[0], /alt="[^"]*示意圖[^"]*"/);
  assert.match(images[0], /width="1600" height="1200"/);
  assert.match(images[0], /loading="lazy"/);
  assert.match(story, /<figcaption[^>]*>示意圖<\/figcaption>/);
  assert.match(story, /\{HOME_STORY_STEPS\.map\(/);
  const steps = html.match(/const HOME_STORY_STEPS = \[[\s\S]*?\n    \];/)?.[0] ?? '';
  assert.deepEqual([...steps.matchAll(/title: "([^"]+)"/g)].map(([, title]) => title), ['你說問題', '我找方案', '你來判斷']);
  assert.match(story, /<a href="\/" onClick=\{homeLinkClick\(openHomeSolution\)\}[\s\S]*?找方案<\/a>/);
  assert.match(story, /<a href="\/\?tab=company" onClick=\{homeLinkClick\(openHomeCompany\)\}[\s\S]*?找公司<\/a>/);
  assert.equal(/manufacturing\.html|開始 AI 分析/.test(story), false);
  assert.equal(/\d{2,}\s*(筆|則|家)/.test(story + steps), false);
});

test('the MCP block links to the MCP page and keeps connection details off the home page', () => {
  const mcp = sectionOf('home-mcp-title');
  assert.ok(mcp, 'MCP section not found');
  assert.match(mcp, /<span className="inline-block whitespace-nowrap">AI 帶路，<\/span><wbr \/><span className="inline-block whitespace-nowrap text-\[var\(--sf-hero-kicker\)\]">暢行無阻<\/span>/);
  assert.match(mcp, />不用開瀏覽器，不用寫 SQL。在 Claude 對話裡直接說需求，AI 幫你查顧問智援資料庫。</);
  assert.match(mcp, /\{HOME_MCP_POINTS\.map\(/);
  const hrefs = [...mcp.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs, ['/mcp.html', '/mcp.html#mcp-start-title']);
  assert.match(readPublic('mcp.html'), /id="mcp-start-title"/);
  for (const tool of ['search_solutions', 'data_status']) assert.ok(mcp.includes(tool), tool);
  assert.match(mcp, />示意</);
  const points = html.match(/const HOME_MCP_POINTS = \[[\s\S]*?\n    \];/)?.[0] ?? '';
  for (const text of [mcp, points]) {
    assert.doesNotMatch(text, /https?:\/\//);
    assert.doesNotMatch(text, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    assert.doesNotMatch(text, /SF資料庫/);
  }
});

test('the placeholder illustration is a self-contained SVG without text, scripts or external references', () => {
  const svg = readPublic('home/consultant-scene.svg');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1600 1200"/);
  assert.doesNotMatch(svg, /<text|<script|<image|<foreignObject|href=|url\(/);
  assert.ok(Buffer.byteLength(svg) < 4096);
});
