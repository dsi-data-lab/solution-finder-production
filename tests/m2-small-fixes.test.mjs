import test from 'node:test';
import assert from 'node:assert/strict';
import ask from '../api/ask.js';
import { buildPDF, fileName, paginateRows, queryMeta } from '../public/export-results-panel.mjs';

for (const [stopReason, truncated] of [['max_tokens', true], ['end_turn', false]]) {
  test(`ask requests 2000 tokens and reports truncated=${truncated} for ${stopReason}`, async t => {
    const env = { ...process.env };
    t.after(() => { process.env = env; });
    Object.assign(process.env, {
      ANTHROPIC_API_KEY: 'mock-ai', API_KEYS_ALLOWLIST: 'mock-key', LOG_HASH_SALT: 'mock-salt',
      SUPABASE_URL: 'https://mock.invalid', SUPABASE_SERVICE_ROLE_KEY: 'mock-service',
    });
    let payload;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (new URL(url).hostname === 'mock.invalid') return new Response(null, { status: 201 });
      assert.equal(url, 'https://api.anthropic.com/v1/messages');
      payload = JSON.parse(options.body);
      return Response.json({ stop_reason: stopReason, content: [{ type: 'text', text: '推薦方案' }] });
    });
    const res = {
      setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; },
    };
    await ask({
      method: 'POST', headers: { 'x-api-key': 'mock-key' },
      body: { question: '餐飲 POS', solutions: [{ s: '示範方案' }] },
    }, res);
    assert.equal(res.code, 200);
    assert.equal(payload.max_tokens, 2000);
    assert.match(payload.system, /1\. 先從方案資料中推薦可用方案，最多 5 個/);
    assert.deepEqual(res.body, { answer: '推薦方案', truncated });
  });
}

const layout = { pageHeight: 100, headHeight: 10, firstExtra: 20, footHeight: 10 };
test('an exact fit stays on one page, including more than 20 short rows', () => {
  assert.deepEqual(paginateRows(Array(30).fill(2), layout), [{ start: 0, end: 30 }]);
});

test('only page one reserves the intro and each row appears exactly once in order', () => {
  const rows = [30, 30, 40, 25, 15, 1];
  const pages = paginateRows(rows, layout);
  assert.deepEqual(pages, [{ start: 0, end: 2 }, { start: 2, end: 5 }, { start: 5, end: 6 }]);
  assert.deepEqual(pages.flatMap(({ start, end }) => rows.slice(start, end)), rows);
});

test('an oversized row gets its own page between normal pages', () => {
  assert.deepEqual(paginateRows([20, 101, 50, 30], layout),
    [{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 4 }]);
});

test('missing or invalid measurements fall back to 20 rows throughout the document', () => {
  const fallback = [{ start: 0, end: 20 }, { start: 20, end: 40 }, { start: 40, end: 41 }];
  const rows = Array(41).fill(1);
  for (const value of [0, undefined, NaN, Infinity]) {
    assert.deepEqual(paginateRows(rows.with(34, value), layout), fallback);
    assert.deepEqual(paginateRows(rows, { ...layout, headHeight: value }), fallback);
    assert.deepEqual(paginateRows(rows, { ...layout, footHeight: value }), fallback);
  }
  assert.deepEqual(paginateRows(rows, { ...layout, firstExtra: undefined }), fallback);
  assert.deepEqual(paginateRows(rows, { ...layout, firstExtra: 0 }), [{ start: 0, end: 41 }]);
});

test('PDF uses measured rows, full width, continuous page numbers and one oversized exception', async t => {
  const heights = Array.from({ length: 105 }, (_, i) => i === 11 ? 900 : 100);
  const box = height => ({ getBoundingClientRect: () => ({ height }) });
  const host = {
    style: {}, setAttribute() {}, remove() {},
    querySelectorAll: selector => selector === 'tbody tr' ? heights.map(box) : [],
    querySelector: selector => selector === 'thead' ? box(30) : null,
    firstElementChild: box(90), lastElementChild: box(14),
  };
  const pages = [], images = [], progress = [];
  class PDF {
    internal = { pageSize: { getWidth: () => 842, getHeight: () => 595 } };
    addPage() {}
    addImage(image, type, x, y, width, height) { images.push({ width, height }); }
    output() { return new Blob(); }
  }
  const previous = { window: globalThis.window, document: globalThis.document };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
  globalThis.document = { createElement: () => host, body: { append() {} } };
  globalThis.window = {
    jspdf: { jsPDF: PDF },
    html2canvas: async node => {
      const html = node.innerHTML;
      const ids = Array.from(html.matchAll(/>row-(\d+)<\/td>/g), match => Number(match[1]));
      const height = 91 + (pages.length ? 0 : 104) + ids.reduce((sum, id) => sum + heights[id], 0);
      pages.push({ html, ids });
      return {
        width: 2240, height: 2 * height,
        toDataURL: () => 'data:image/jpeg,' + 'x'.repeat(1000),
        getContext: () => ({ getImageData: () => ({ data: new Uint8Array(4 * 97 * 8).fill(1) }) }),
      };
    },
  };
  await buildPDF(heights.map((_, i) => ({ s: `row-${i}` })), [{ key: 's', label: '方案' }],
    ['查詢說明'], (page, total) => progress.push([page, total]));
  assert.deepEqual(pages.map(p => p.ids.length), [5, 6, 1, ...Array(15).fill(6), 3]);
  assert.deepEqual(pages.flatMap(p => p.ids), heights.map((_, i) => i));
  assert.equal(images.length, pages.length);
  assert.equal(progress.length, pages.length);
  pages.forEach(({ html, ids }, i) => {
    assert.deepEqual(progress[i], [i + 1, pages.length]);
    assert.ok(html.endsWith(`第 ${i + 1}／${pages.length} 頁</div>`));
    assert.ok(html.includes('<thead>'));
    assert.equal(html.includes('ConsulGent 資服產業資料庫 查詢結果'), i === 0);
    if (ids.includes(11)) {
      assert.deepEqual(ids, [11]);
      assert.ok(images[i].width < 794);
      assert.ok(Math.abs(images[i].height - 547) < 1e-9);
    } else {
      assert.equal(images[i].width, 794);
      assert.ok(images[i].height <= 547);
    }
  });
});

test('ConsulGent is used in all filenames and both source descriptions', () => {
  for (const ext of ['csv', 'docx', 'pdf']) {
    assert.equal(fileName('POS', ext, new Date(2026, 11, 31)), `ConsulGent查詢結果_POS_20261231.${ext}`);
  }
  for (const merge of [true, false]) {
    assert.ok(queryMeta({}, 'relevance', 1, 1, merge, false)[2].startsWith('資料來源：ConsulGent 資服產業資料庫（'));
  }
});
