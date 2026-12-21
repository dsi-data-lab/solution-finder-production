import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const readPublic = file => readFileSync(new URL('../public/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pages = ['index', 'sources', 'dashboard', 'manufacturing', 'compare', 'strategy-guide', 'mcp'];
const files = [...pages.map(page => page + '.html'), 'feedback.html', 'platform-overview.html', 'auth-gate.js', 'global-nav.js', 'brand/logo-mark.svg', 'favicon.svg'];
const oldNames = ['顧問智援', 'Solution Finder', 'SOLUTION FINDER', 'ConsulAgent', '產業策略智庫', '策略智庫', 'SF資料庫'];

test('the site uses ConsulGent as its only name and drops the old names', () => {
  for (const file of files) {
    const text = readPublic(file);
    for (const old of oldNames) assert.equal(text.includes(old), false, file + ': ' + old);
  }
  for (const page of pages) {
    const html = readPublic(page + '.html');
    assert.match(html, /<title>[^<]*ConsulGent[^<]*<\/title>/, page);
    assert.match(html, /<div (?:class|className)="global-nav-title">ConsulGent<\/div>/, page);
  }
  assert.match(readPublic('brand/logo-mark.svg'), /aria-label="ConsulGent"/);
  assert.match(readPublic('auth-gate.js'), /請輸入共用密碼以使用 ConsulGent。/);
  const feedback = readPublic('feedback.html');
  assert.match(feedback, /<title>內部測試回饋｜ConsulGent<\/title>/);
  assert.match(feedback, /<p class="kicker">CONSULGENT<\/p>/);
  const strategy = readPublic('strategy-guide.html');
  assert.match(strategy, /<h1>產業策略 2026<\/h1>/);
  assert.match(strategy, /ConsulGent 2026 · 共用資料庫與 Vercel API · iii 內部顧問工具/);
});

test('the assessment page is called AI 評估 everywhere and no longer AI 分析', () => {
  for (const page of pages) {
    const html = readPublic(page + '.html');
    for (const old of ['開始 AI 分析', 'AI 方案分析']) assert.equal(html.includes(old), false, page + ': ' + old);
    assert.match(html, /<a (?:class|className)="global-nav-cta" href="\/manufacturing\.html"[^>]*>AI 評估<\/a>/, page);
    assert.match(html, /<a (?:class|className)="global-nav-link" href="\/manufacturing\.html"[^>]*>AI 評估<\/a>/, page);
  }
  const manufacturing = readPublic('manufacturing.html');
  assert.match(manufacturing, /<title>AI 評估｜ConsulGent<\/title>/);
  assert.match(manufacturing, />AI 評估，幫你找出適合方案<\/h1>/);
  assert.match(readPublic('index.html'), /href="\/manufacturing\.html">AI 評估<\/a><\/li>/);
});

test('consultant diagnosis-report wording on the assessment page is left as it is', () => {
  const manufacturing = readPublic('manufacturing.html');
  assert.match(manufacturing, /診斷報告上傳/);
  assert.match(manufacturing, /顧問診斷結論/);
});
