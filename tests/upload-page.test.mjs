// 上傳頁（PR-U3）靜態檢查：外部程式只從 cdnjs 載入且有 SRI、不用 innerHTML、上限與 API 一致
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/upload.html', import.meta.url), 'utf8');
const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1] || '';

test('upload page uses the shared login gate, navigation and theme', () => {
  assert.match(html, /<script src="\/auth-gate\.js"><\/script>/);
  assert.match(html, /<script src="\/global-nav\.js"><\/script>\s*<\/body>/);
  assert.match(html, /<link rel="stylesheet" href="\/theme\.css">/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.ok(script.length > 1000, 'page script found');
  assert.doesNotThrow(() => new Function(script));
});

test('upload page loads outside code only from cdnjs with SRI', () => {
  const urls = Array.from(html.matchAll(/https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s'"<>)）]*/gi), m => m[0]);
  const external = urls.filter(u => !/^https:\/\/(www\.)?digitimes\.com\.tw\//.test(u));
  assert.ok(external.length >= 3);
  for (const u of external) assert.match(u, /^https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\//, u);
  const libs = Array.from(script.matchAll(/\{ src: '([^']+)', integrity: '([^']+)' \}/g));
  assert.deepEqual(libs.map(m => m[1]), [
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js',
  ]);
  for (const [, , integrity] of libs) assert.match(integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
  assert.match(script, /s\.integrity = integrity;/);
  assert.match(script, /s\.crossOrigin = 'anonymous';/);
  assert.doesNotMatch(html, /fonts\.googleapis|cdn\.jsdelivr|unpkg\.com/);
});

test('upload page never turns AI or document text into HTML', () => {
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  assert.doesNotMatch(script, /localStorage|sessionStorage/);
  assert.match(script, /else if \(k === 'text'\) e\.textContent = v;/);
});

test('upload page calls only the upload API actions', () => {
  const actions = Array.from(script.matchAll(/api\('([a-z]+)'/g), m => m[1]);
  assert.deepEqual([...new Set(actions)].sort(), ['exclude', 'extract', 'get', 'mine', 'submit', 'update', 'withdraw']);
  assert.match(script, /fetch\('\/api\/upload\?action=' \+ action/);
  assert.match(script, /credentials: 'same-origin'/);
});

test('upload page limits match the upload API', () => {
  const num = name => Number(script.match(new RegExp('const ' + name + ' = ([^;]+);'))?.[1].replace(/\s/g, '').split('*').reduce((a, b) => a * Number(b), 1));
  assert.equal(num('MAX_IMAGES'), 6);
  assert.equal(num('MAX_IMAGE_CHARS'), 700000);
  assert.equal(num('MAX_PDF_PAGES'), 20);
  assert.equal(num('MIN_TEXT'), 50);
  assert.equal(num('MAX_TEXT'), 300000);
  assert.equal(num('MAX_FILE_BYTES'), 20 * 1024 * 1024);
  const apiFile = new URL('../api/upload.js', import.meta.url);
  if (existsSync(apiFile)) {
    const api = readFileSync(apiFile, 'utf8');
    assert.match(api, /const MAX_IMAGES = 6;/);
    assert.match(api, /const MAX_IMAGE_CHARS = 700000;/);
    assert.match(api, /const MAX_SNAPSHOT_CHARS = 300000;/);
    assert.match(api, /pages > 20/);
    assert.match(api, /text\.length < 50/);
  }
});

test('upload page offers only the case relationship types opened for upload', () => {
  const line = script.match(/\['case_relationship_type'[^\n]+/)?.[0] || '';
  assert.match(line, /'媒合案例'/);
  assert.match(line, /'客戶案例'/);
  assert.doesNotMatch(line, /廠商案例/);
});

test('upload page reads PDF text without spaces between Chinese characters', () => {
  assert.match(script, /if \(typeof it\.str === 'string'\) s \+= it\.str;/);
  assert.match(script, /if \(it\.hasEOL\) s \+= '\\n';/);
  assert.match(script, /\[\\u2E80-\\u2FDF\]/);
  assert.match(script, /isEvalSupported: false/);
});

test('upload page keeps file contents in the browser', () => {
  assert.match(script, /crypto\.subtle\.digest\('SHA-256', buf\)/);
  assert.doesNotMatch(script, /FormData|readAsBinaryString/);
  assert.match(html, /原檔不會存起來/);
});
