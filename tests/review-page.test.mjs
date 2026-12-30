// 審核頁（PR-U4a）靜態檢查：共用登入與導覽、不用 innerHTML 與瀏覽器對話框、只呼叫上傳 API 的審核動作
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../public/review.html', import.meta.url), 'utf8');
const script = html.match(/<script>\n([\s\S]*?)<\/script>/)?.[1] || '';

test('review page uses the shared login gate, navigation and theme, and is not indexed', () => {
  assert.match(html, /<script src="\/auth-gate\.js"><\/script>/);
  assert.match(html, /<script src="\/global-nav\.js"><\/script>\s*<\/body>/);
  assert.match(html, /<link rel="stylesheet" href="\/theme\.css">/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.ok(script.length > 1000, 'page script found');
  assert.doesNotThrow(() => new Function(script));
});

test('review page loads no outside code and never renders content as HTML', () => {
  assert.doesNotMatch(html, /<script[^>]+src="https?:/);
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|new Function|eval\(/);
  assert.doesNotMatch(script, /window\.(confirm|alert|prompt)\(|\bconfirm\(/);
  assert.match(script, /else if \(k === 'text'\) e\.textContent = v;/);
});

test('review page calls only the upload API review actions', () => {
  const actions = Array.from(script.matchAll(/api\('([a-z_]+)'/g), m => m[1]).sort();
  assert.deepEqual([...new Set(actions)], ['approve', 'approve_all', 'get', 'reject', 'review_list']);
  assert.match(script, /fetch\('\/api\/upload\?action=' \+ action \+ query/);
  assert.match(script, /credentials: 'same-origin'/);
});

test('rejecting needs a reason and a second click; approving everything refuses unsent edits', () => {
  assert.match(script, /twoStep\(no, \{ armedText: '再按一次確認退回', precheck: \(\) => \{/);
  assert.match(script, /if \(!reason\.value\.trim\(\)\) \{ errEl\.textContent = '退回要寫原因，上傳者會看到'/);
  assert.match(script, /twoStep\(btn, \{ armedText: '再按一次核准 ' \+ left \+ ' 筆', precheck: \(\) => \{/);
  assert.match(script, /if \(dirty\.size\) \{ errEl\.textContent = '有卡片改了還沒核准/);
  assert.match(script, /api\('approve', \{ method: 'POST', body: \{ submission_id: it\.submission_id, changes \} \}\)/);
});

test('approving or rejecting one card refuses while another card has unsent edits', () => {
  assert.match(script, /function othersDirty\(it\) \{/);
  assert.equal((script.match(/const blocked = othersDirty\(it\);/g) || []).length, 2);
  assert.match(script, /有修改還沒送出：請先在那幾張按「核准這筆」，修改才會保留/);
});

test('review page tells reviewers that approval waits for the daily batch', () => {
  assert.match(html, /核准後資料先放進交接區，每天一次由批次寫進資料庫/);
  assert.match(script, /等每日批次寫進資料庫/);
  assert.match(script, /admin 不能審自己的上傳/);
});

test('review page shows the values the reviewer approved, not only the AI draft', () => {
  assert.match(script, /\{ \.\.\.it, payload: \{ \.\.\.\(it\.payload \|\| \{\}\), \.\.\.it\.review_payload \} \}/);
});
