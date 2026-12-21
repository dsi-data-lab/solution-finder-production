import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readPublic = name => readFileSync(new URL('../public/' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const mcp = readPublic('mcp.html');
const sources = readPublic('sources.html');
const navOf = html => html.match(/<nav id="global-nav">[\s\S]*?<\/nav>/)?.[0] ?? '';

test('the MCP page shares the site navigation, sign-in gate and title format', () => {
  assert.match(mcp, /<title>MCP 串接｜ConsulGent<\/title>/);
  assert.ok(navOf(mcp), 'navigation not found');
  assert.equal(navOf(mcp), navOf(sources).replace(/ aria-current="page"/g, ''));
  assert.doesNotMatch(navOf(mcp), /aria-current/);
  for (const script of sources.match(/<script src="\/auth-gate\.js"[^>]*><\/script>/g) ?? []) assert.ok(mcp.includes(script), script);
  assert.match(mcp, /<script src="\/global-nav\.js"><\/script>\n<\/body>\n<\/html>\n$/);
  assert.match(mcp, /<h1>MCP 串接<span class="mcp-badge">院內試行・唯讀<\/span><\/h1>/);
});

test('the MCP page lists the read-only tools and keeps connection details off the page', () => {
  const main = mcp.match(/<main>[\s\S]*<\/main>/)?.[0] ?? '';
  assert.ok(main, 'main not found');
  for (const tool of ['search_solutions', 'count_solutions', 'get_solution', 'get_solutions', 'search_companies', 'data_status', 'describe_data', 'whoami']) {
    assert.ok(main.includes('<code>' + tool + '</code>'), tool);
  }
  assert.match(main, /連接器「ConsulGent」/);
  assert.doesNotMatch(main, /SF資料庫/);
  assert.match(main, /連線網址與帳號只在核准後個別提供，不公開在本頁。/);
  assert.doesNotMatch(main, /https?:\/\//);
  assert.doesNotMatch(main, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  assert.match(main, /<a href="\/" class="home-link">← 回首頁<\/a>/);
});

test('the MCP pillar on the home page links to the MCP page', () => {
  const html = readPublic('index.html');
  assert.match(html, /\{ id: "mcp", name: "MCP", title: "你的 Agent", value: "唯讀上線", text: "AI 助理可透過 MCP 直接查詢資料庫，不能寫入。", link: \{ href: "\/mcp\.html", label: "MCP 串接說明" \} \},/);
});
