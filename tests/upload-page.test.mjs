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

// ---- 小修一（2026-12-28）----
test('upload page confirms inside the page, never with browser dialogs', () => {
  assert.doesNotMatch(script, /window\.(confirm|alert|prompt)\(|\bconfirm\(/);
  assert.match(script, /const ARM_MS = 3000;/);
  assert.match(script, /const DOUBLE_MS = 400;/);
  for (const text of ['再按一次確認排除', '再按一次確認送出 ', '再按一次確認捨棄', '再按一次放棄修改並重設']) {
    assert.ok(script.includes("armedText: '" + text), text);
  }
  assert.match(script, /needConfirm: \(\) => dirty\.size > 0, action: resetAll/);
  assert.match(html, /<div class="err" id="mineMsg" role="alert"><\/div>/);
  assert.match(script, /openDocument\(d\.document_id, \{ msgEl: \$\('mineMsg'\) \}\)/);
});

// 把 twoStep 拿出來，用假的按鈕和時鐘實際按按看
function loadTwoStep() {
  const src = script.match(/function twoStep\([\s\S]*?\n {4}\}\n/)?.[0];
  assert.ok(src, 'twoStep found');
  const clock = { now: 0, timers: [] };
  const fn = new Function('performance', 'setTimeout', 'clearTimeout', 'ARM_MS', 'DOUBLE_MS', src + '\nreturn twoStep;')(
    { now: () => clock.now },
    (f, ms) => { const t = { f, at: clock.now + ms, live: true }; clock.timers.push(t); return t; },
    t => { if (t) t.live = false; },
    3000, 400);
  const tick = ms => {
    clock.now += ms;
    for (const t of clock.timers) if (t.live && t.at <= clock.now) { t.live = false; t.f(); }
  };
  const button = label => {
    const classes = new Set();
    let handler;
    return { textContent: label, classList: { add: c => classes.add(c), remove: c => classes.delete(c) },
      addEventListener: (_, f) => { handler = f; }, click: () => handler(), armed: () => classes.has('armed') };
  };
  return { twoStep: fn, tick, button };
}

test('two-step confirm runs only on a second, deliberate click within 3 seconds', async () => {
  const { twoStep, tick, button } = loadTwoStep();
  const btn = button('捨棄整份');
  let runs = 0;
  twoStep(btn, { armedText: '再按一次確認捨棄', action: async () => { runs += 1; } });

  await btn.click();
  assert.equal(runs, 0, 'first click only arms');
  assert.equal(btn.textContent, '再按一次確認捨棄');
  assert.ok(btn.armed());

  tick(100);
  await btn.click();
  assert.equal(runs, 0, 'a fast double-click counts as one click');

  tick(500);
  await btn.click();
  assert.equal(runs, 1, 'second deliberate click runs');
  assert.equal(btn.textContent, '捨棄整份');
  assert.ok(!btn.armed());

  await btn.click();
  tick(3100);
  assert.equal(btn.textContent, '捨棄整份', 'disarms after 3 seconds');
  await btn.click();
  assert.equal(runs, 1, 'click after timeout arms again instead of running');
});

test('two-step confirm checks inputs first and skips confirming when nothing would be lost', async () => {
  const { twoStep, button } = loadTwoStep();
  const submit = button('送出審核（2 筆）');
  let ok = false;
  let runs = 0;
  twoStep(submit, { armedText: '再按一次確認送出 2 筆', precheck: () => ok, action: async () => { runs += 1; } });
  await submit.click();
  assert.ok(!submit.armed(), 'failed precheck does not arm');
  ok = true;
  await submit.click();
  assert.ok(submit.armed());

  const reset = button('全部重設');
  let dirty = 0;
  twoStep(reset, { armedText: 'x', needConfirm: () => dirty > 0, action: async () => { runs += 1; } });
  await reset.click();
  assert.equal(runs, 1, 'no unsaved edits: reset runs at once');
  dirty = 1;
  await reset.click();
  assert.equal(runs, 1, 'unsaved edits: reset needs a second click');
});

test('upload page clears the last result when the input changes', () => {
  const fn = script.match(/function clearOutcome\(\) \{[\s\S]*?\n {4}\}/)?.[0] || '';
  for (const line of ["showErr('');", "$('again').hidden = true;", 'prevId = null;', "$('stsec').hidden = true;", 'resetSteps();']) {
    assert.ok(fn.includes(line), line);
  }
  assert.match(fn, /if \(running\) return;/);
  assert.match(script, /r\.addEventListener\('change', \(\) => \{ syncMode\(\); clearOutcome\(\); \}\)/);
  assert.match(script, /input\[name=quick\]'\)\) r\.addEventListener\('change', clearOutcome\)/);
  assert.match(script, /pickFile\(e\.target\.files\[0\]\); clearOutcome\(\);/);
  assert.match(script, /\$\('url'\)\.addEventListener\('input', \(\) => \{ syncSource\(\); clearOutcome\(\); \}\)/);
  assert.match(script, /\$\('paste'\)\.addEventListener\('input', \(\) => \{ syncSource\(\); clearOutcome\(\); \}\)/);
  assert.match(script, /clearOutcome\(\);\n\s+if \(e\.dataTransfer\.files\.length > 1\) showErr/);
});

test('upload page labels an image as 圖片 without 檔', () => {
  assert.match(script, /FK\[kind\] \+ \(kind === 'image' \? '' : ' 檔'\) \+ '，'/);
});

// ---- 小修二（2026-12-30）----
test('upload page shows reviewer edits and a finished-review summary', () => {
  assert.match(script, /\{ \.\.\.it, payload: \{ \.\.\.\(it\.payload \|\| \{\}\), \.\.\.it\.review_payload \} \}/);
  assert.match(script, /else if \(d\.status === 'submitted'\) parts\.push\(reviewSummary\(items\)\);/);
  const fn = script.match(/function reviewSummary\(items\) \{[\s\S]*?\n {4}\}/)?.[0] || '';
  const reviewSummary = new Function('h', fn + '\nreturn reviewSummary;')((tag, attrs) => attrs.text);
  assert.equal(reviewSummary([{ status: 'pending' }, { status: 'approved' }]), '已送審，等待管理者審核（還有 1 筆）。審核結果會顯示在每一筆上。');
  assert.equal(reviewSummary([{ status: 'approved' }, { status: 'approved' }, { status: 'rejected' }, { status: 'withdrawn' }]),
    '審核完成：核准 2 筆、退回 1 筆。核准的資料每天由批次寫進資料庫，之後就能在網站上查到。');
  assert.equal(reviewSummary([{ status: 'rejected' }]), '審核完成：退回 1 筆。');
});
