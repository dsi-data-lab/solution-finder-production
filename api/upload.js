// api/upload.js — 同仁上傳（PR-U2）
// 一份文件＝一個卷宗（upload_documents）；AI 抽出的每筆公司／方案／案例是一列草稿（upload_submissions）。
// 動作：extract（建卷宗＋AI 抽取）、mine（我的卷宗）、get（一個卷宗）、update（改草稿）、
//       exclude（排除一筆）、submit（整份送審）、withdraw（捨棄整份）。
// 審核（PR-U4a，super／admin）：review_list（待審卷宗）、approve（核准一筆）、reject（退回一筆）、
//       approve_all（整份依 公司 → 方案 → 案例 順序核准）。核准只寫 temp 表，正式表由每日批次寫入。
// 只收個人帳號；共用密碼與 API 金鑰不能上傳（每筆都要追得到人）。
// 原檔不存（12/23 D2 修訂）：只存讀出的文字快照。
import crypto from 'node:crypto';
import { requireAuth } from '../_lib/auth.js';
import { recordUsage } from '../_lib/usage.js';
import { rpc, sb } from '../_lib/upload-db.js';
import { EDITABLE, buildRequest, mergeDraft, normalizeEntities, readResponse } from '../_lib/upload-extract.js';
import { matchRows } from '../_lib/upload-match.js';

const ACTIONS = { extract: 'POST', mine: 'GET', get: 'GET', update: 'POST', exclude: 'POST', submit: 'POST', withdraw: 'POST',
  review_list: 'GET', approve: 'POST', reject: 'POST', approve_all: 'POST' };
const REVIEWERS = ['super', 'admin'];
// 整份核准的順序：方案要先知道公司統編、案例要先知道方案編號
const KIND_ORDER = { company: 1, solution: 2, case: 3, award: 9 };
const FILE_KINDS = ['pdf', 'docx', 'image', 'txt'];
const QUICK = ['vendor', 'adopter', 'unsure'];
const MAX_SNAPSHOT_CHARS = 300000;
const MAX_IMAGES = 6;
// Vercel 請求上限 4.5 MB：6 頁 × 700 KB（base64）≈ 4.2 MB；瀏覽器端要先壓縮（U3）
const MAX_IMAGE_CHARS = 700000;
const AI_TIMEOUT_MS = 120000;
const STALE_EXTRACTING_MS = 10 * 60_000;
const extractLimits = new Map();
const EXTRACT_WINDOW_MS = 10 * 60_000;
const EXTRACT_PER_WINDOW = 10;

const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const sha256 = text => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const ID = /^[1-9][0-9]{0,17}$/;

// Test hook: only clears the in-memory per-instance limit.
export function resetUploadLimitsForTests() {
  extractLimits.clear();
}

// 每個執行個體各自計算；資料庫另有每人 24 小時 20 份的上限
function allowExtract(userId) {
  const now = Date.now();
  for (const [key, record] of extractLimits) if (now - record.start >= EXTRACT_WINDOW_MS) extractLimits.delete(key);
  const record = extractLimits.get(userId) || { start: now, count: 0 };
  extractLimits.set(userId, record);
  record.count += 1;
  return record.count <= EXTRACT_PER_WINDOW;
}

const BLOCKED_HOST = host => host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
  || host.endsWith('.internal') || host.startsWith('[') || /^[0-9.]+$/.test(host) || !host.includes('.');

// 網址正規化：只收 http(s)、沒有帳密、不是內網或 IP；去掉 #、utm 參數；網址讀取工具上限 250 字
export function normalizeUrl(value) {
  let u;
  try { u = new URL(String(value || '').trim()); } catch { return { error: '網址格式不正確' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: '只接受 http 或 https 開頭的網址' };
  if (u.username || u.password) return { error: '網址裡不能有帳號或密碼' };
  u.hostname = u.hostname.toLowerCase();
  if (BLOCKED_HOST(u.hostname)) return { error: '這個網址無法使用，請確認是公開網站的網址' };
  u.hash = '';
  for (const key of [...u.searchParams.keys()]) if (/^utm_/i.test(key)) u.searchParams.delete(key);
  const href = u.toString();
  if (href.length > 250) return { error: '網址太長（上限 250 字），請改存成 PDF 或貼上文字' };
  return { url: href };
}

function readInput(body) {
  const b = body && typeof body === 'object' ? body : {};
  const sourceType = b.source_type;
  if (!['file', 'url', 'text'].includes(sourceType)) return { error: '來源類型錯誤' };
  if (!QUICK.includes(b.quick_pick)) return { error: '請先回答快篩題' };
  const note = typeof b.context_note === 'string' ? b.context_note.trim() : '';
  if ([...note].length > 500) return { error: '上傳說明最多 500 字' };
  const input = { sourceType, quickPick: b.quick_pick, note };
  if (sourceType === 'url') {
    const n = normalizeUrl(b.source_url);
    if (n.error) return n;
    return { ...input, mode: 'url', url: n.url, sha: sha256(n.url) };
  }
  if (sourceType === 'text') {
    const text = typeof b.snapshot_text === 'string' ? b.snapshot_text.trim() : '';
    if (text.length < 50) return { error: '貼上的文字太短（至少 50 字）' };
    if (text.length > MAX_SNAPSHOT_CHARS) return { error: '貼上的文字太長，請分成幾份上傳' };
    return { ...input, mode: 'text', text, sha: sha256(text) };
  }
  // 檔案：瀏覽器端已讀成文字或頁面圖片；伺服器收不到原檔，所以雜湊由瀏覽器算原始位元組
  if (!FILE_KINDS.includes(b.file_kind)) return { error: '只接受 PDF、Word、圖片或文字檔' };
  const fileName = typeof b.file_name === 'string' ? b.file_name.trim() : '';
  if (!fileName || [...fileName].length > 255) return { error: '缺檔名或檔名太長' };
  if (!/^[0-9a-f]{64}$/.test(b.content_sha256 || '')) return { error: '檔案雜湊格式錯誤' };
  const pages = b.page_count == null ? null : Number(b.page_count);
  if (pages !== null && (!Number.isInteger(pages) || pages < 1 || pages > 20)) return { error: 'PDF 最多 20 頁' };
  const file = { ...input, fileKind: b.file_kind, fileName, sha: b.content_sha256, pages };
  if (b.snapshot_mode === 'images') {
    const images = Array.isArray(b.page_images) ? b.page_images : [];
    if (!images.length || images.length > MAX_IMAGES) return { error: `頁面圖片需為 1～${MAX_IMAGES} 張` };
    if (images.some(img => typeof img !== 'string' || img.length > MAX_IMAGE_CHARS || !/^\/9j\/[A-Za-z0-9+/=]+$/.test(img))) {
      return { error: '頁面圖片格式錯誤（需為 JPEG）' };
    }
    return { ...file, mode: 'images', images };
  }
  if (b.snapshot_mode !== 'text') return { error: '快照類型錯誤' };
  const text = typeof b.snapshot_text === 'string' ? b.snapshot_text.trim() : '';
  if (text.length < 50) return { error: '檔案讀不到文字，請改傳掃描頁或貼上文字' };
  if (text.length > MAX_SNAPSHOT_CHARS) return { error: '檔案文字太長，請分成幾份上傳' };
  return { ...file, mode: 'text', text };
}

async function markFailed(documentId, reason, extra = {}) {
  await sb('PATCH', 'upload_documents', { query: { document_id: `eq.${documentId}` },
    body: { status: 'failed', fail_reason: reason, ...extra } });
}

async function callClaude(input) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return { error: 'config' };
  const model = process.env.UPLOAD_MODEL || 'claude-sonnet-5-5';
  const body = buildRequest({ model, mode: input.mode, text: input.text, images: input.images,
    url: input.url, note: input.note, pages: input.pages });
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[upload] anthropic status=${response.status}`);
      return { error: 'ai_status', status: response.status, model };
    }
    return { data: await response.json(), model };
  } catch (err) {
    console.error(`[upload] anthropic ${err?.name === 'TimeoutError' ? 'timeout' : 'unreachable'}`);
    return { error: err?.name === 'TimeoutError' ? 'ai_timeout' : 'ai_network', model };
  }
}

async function extract(req, res, auth) {
  const input = readInput(req.body);
  if (input.error) return fail(res, 400, input.error);
  if (!allowExtract(auth.userId)) return fail(res, 429, '上傳太頻繁，請 10 分鐘後再試');

  const created = await sb('POST', 'upload_documents', { prefer: 'return=representation', query: { select: 'document_id' }, body: {
    source_type: input.sourceType, file_kind: input.fileKind || null, file_name: input.fileName || null,
    source_url: input.url || null, content_sha256: input.sha, snapshot_mode: input.mode,
    snapshot_text: input.mode === 'text' ? input.text : null, page_count: input.pages ?? null,
    context_note: input.note || null, quick_pick: input.quickPick,
    uploaded_by: auth.userId, uploaded_email: auth.email,
  } });
  if (!created.ok) {
    if (created.code === '23505') {
      const dup = await sb('GET', 'upload_documents', { query: { select: 'document_id,uploaded_by,status,created_at',
        content_sha256: `eq.${input.sha}`, status: 'in.(extracting,draft,submitted)', limit: '1' } });
      const row = dup.ok ? dup.data?.[0] : null;
      // 處理中超過 10 分鐘＝上次被中斷（逾時或當機）：標為失敗，讓同一份內容可以重傳
      if (row?.status === 'extracting' && Date.parse(row.created_at) < Date.now() - STALE_EXTRACTING_MS) {
        await markFailed(row.document_id, '處理中斷');
        return fail(res, 409, '上次處理被中斷，已清除，請再上傳一次');
      }
      const mine = row?.uploaded_by === auth.userId;
      return fail(res, 409, mine ? '這份資料你已經上傳過了' : '這份資料已有同仁上傳，正在處理或審核中',
        mine && row ? { document_id: row.document_id } : {});
    }
    if (created.code === 'P0001' && created.message.includes('每日上限')) return fail(res, 429, created.message);
    return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');
  }
  const doc = created.data?.[0];
  if (!doc?.document_id) return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');

  const started = Date.now();
  const ai = await callClaude(input);
  const extractMs = Date.now() - started;
  await recordUsage(req, auth, 'upload_extract', { endpoint: 'upload', ok: !ai.error, status: ai.status ?? (ai.error ? 0 : 200), ai: ai.data });
  if (ai.error) {
    await markFailed(doc.document_id, ai.error === 'ai_timeout' ? 'AI 處理逾時' : 'AI 服務暫時無法使用',
      { ai_model: ai.model || null, extract_ms: extractMs });
    return fail(res, 502, 'AI 整理資料失敗，請稍後再試', { document_id: doc.document_id });
  }

  const { json, fetches } = readResponse(ai.data);
  const fetched = fetches.find(f => f.ok);
  const urlText = input.mode === 'url' && fetched?.text ? fetched.text.slice(0, MAX_SNAPSHOT_CHARS) : null;
  if (input.mode === 'url' && !fetched) {
    const code = fetches[0]?.code;
    await markFailed(doc.document_id, code ? `網址讀不到（${code}）` : '網址讀不到', { ai_model: ai.model, extract_ms: extractMs });
    return fail(res, 422, '這個網址讀不到內容（可能需要登入、付費或是動態網頁），請改存成 PDF 或貼上文字',
      { document_id: doc.document_id });
  }
  if (!json) {
    await markFailed(doc.document_id, 'AI 回答格式錯誤', { ai_model: ai.model, extract_ms: extractMs, snapshot_text: urlText });
    return fail(res, 502, 'AI 整理資料失敗，請稍後再試', { document_id: doc.document_id });
  }
  const result = normalizeEntities(json);
  if (input.mode === 'url' && !result.found) {
    await markFailed(doc.document_id, 'AI 找不到這篇文章', { ai_model: ai.model, extract_ms: extractMs, snapshot_text: urlText });
    return fail(res, 422, 'AI 找不到這篇文章，請改存成 PDF 或貼上文字', { document_id: doc.document_id });
  }
  if (!result.rows.length) {
    await markFailed(doc.document_id, '沒有找到可收錄的公司、方案或案例', { ai_model: ai.model, extract_ms: extractMs,
      ai_summary: result.summary || null, ai_warnings: result.warnings, snapshot_text: urlText });
    return fail(res, 422, '這份資料裡沒有找到可收錄的公司、方案或案例', { document_id: doc.document_id });
  }

  const matches = await matchRows(result.rows);
  const checkedAt = new Date().toISOString();
  const inserted = await sb('POST', 'upload_submissions', { prefer: 'return=representation',
    query: { select: 'submission_id,temp_ref,kind,status,payload,match_result' },
    body: result.rows.map((row, i) => ({ document_id: doc.document_id, temp_ref: row.temp_ref, kind: row.kind,
      ai_payload: row.payload, submitted_by: auth.userId, match_result: matches[i], match_checked_at: checkedAt })) });
  if (!inserted.ok) {
    await markFailed(doc.document_id, '草稿寫入失敗', { ai_model: ai.model, extract_ms: extractMs });
    return fail(res, 503, '上傳服務暫時無法使用，請稍後再試', { document_id: doc.document_id });
  }
  const ready = await sb('PATCH', 'upload_documents', { query: { document_id: `eq.${doc.document_id}` }, body: {
    status: 'draft', ai_kind: result.aiKind, ai_summary: result.summary || null, ai_warnings: result.warnings,
    ai_model: ai.model, extract_ms: extractMs, ...(urlText !== null ? { snapshot_text: urlText } : {}) } });
  if (!ready.ok) {
    await markFailed(doc.document_id, '草稿寫入失敗', { ai_model: ai.model, extract_ms: extractMs });
    return fail(res, 503, '上傳服務暫時無法使用，請稍後再試', { document_id: doc.document_id });
  }
  return res.status(200).json({ document_id: doc.document_id, status: 'draft', quick_pick: input.quickPick,
    ai_kind: result.aiKind, summary: result.summary, warnings: result.warnings, items: inserted.data || [] });
}

const DOC_FIELDS = 'document_id,source_type,file_kind,file_name,source_url,page_count,context_note,quick_pick,ai_kind,ai_summary,ai_warnings,status,fail_reason,external_use,created_at,submitted_at,withdrawn_at,uploaded_by';

async function mine(req, res, auth) {
  const docs = await sb('GET', 'upload_documents', { query: { select: DOC_FIELDS.replace(',uploaded_by', ''),
    uploaded_by: `eq.${auth.userId}`, order: 'created_at.desc', limit: '50' } });
  if (!docs.ok) return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');
  const list = Array.isArray(docs.data) ? docs.data : [];
  const counts = new Map(list.map(d => [d.document_id, {}]));
  if (list.length) {
    const items = await sb('GET', 'upload_submissions', { query: { select: 'document_id,status',
      document_id: `in.(${list.map(d => d.document_id).join(',')})` } });
    if (!items.ok) return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');
    for (const it of items.data || []) {
      const c = counts.get(it.document_id);
      if (c) c[it.status] = (c[it.status] || 0) + 1;
    }
  }
  return res.status(200).json({ documents: list.map(d => ({ ...d, item_counts: counts.get(d.document_id) || {} })) });
}

async function loadDocument(id, auth) {
  if (!ID.test(String(id || ''))) return { status: 400, error: '卷宗編號錯誤' };
  const doc = await sb('GET', 'upload_documents', { query: { select: DOC_FIELDS, document_id: `eq.${id}`, limit: '1' } });
  if (!doc.ok) return { status: 503, error: '上傳服務暫時無法使用，請稍後再試' };
  const row = doc.data?.[0];
  // 別人的卷宗：一般使用者一律回「找不到」，不透露存在與否；super／admin 可看（審核用）
  if (!row || (row.uploaded_by !== auth.userId && !['super', 'admin'].includes(auth.role))) return { status: 404, error: '找不到這個卷宗' };
  return { doc: row };
}

async function get(req, res, auth) {
  const loaded = await loadDocument(req.query?.id, auth);
  if (loaded.error) return fail(res, loaded.status, loaded.error);
  const items = await sb('GET', 'upload_submissions', { query: {
    select: 'submission_id,temp_ref,kind,status,payload,match_result,external_use,review_note,review_payload,approved_ids',
    document_id: `eq.${loaded.doc.document_id}`, order: 'submission_id.asc' } });
  if (!items.ok) return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');
  const { uploaded_by: owner, ...doc } = loaded.doc;
  return res.status(200).json({ document: { ...doc, is_mine: owner === auth.userId }, items: items.data || [] });
}

// 資料庫檢查訊息裡的狀態是英文代碼（例如「還沒核准（pending）」），給同仁看之前換成中文
const STATUS_ZH = { pending: '待審核', approved: '已核准', rejected: '已退回', withdrawn: '已排除', draft: '草稿',
  submitted: '已送審', extracting: '處理中', failed: '處理失敗' };
export const plainMessage = msg => String(msg || '').replace(/（(pending|approved|rejected|withdrawn|draft|submitted|extracting|failed)）/g,
  (_, s) => '（' + STATUS_ZH[s] + '）');

const rpcError = (res, r) => (r.code === 'P0001' && r.message
  ? fail(res, 400, plainMessage(r.message))
  : fail(res, 503, '上傳服務暫時無法使用，請稍後再試'));

async function update(req, res, auth) {
  const id = req.body?.submission_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '上傳編號錯誤');
  const current = await sb('GET', 'upload_submissions', { query: { select: 'submission_id,kind,status,payload,submitted_by',
    submission_id: `eq.${id}`, limit: '1' } });
  if (!current.ok) return fail(res, 503, '上傳服務暫時無法使用，請稍後再試');
  const row = current.data?.[0];
  if (!row || row.submitted_by !== auth.userId) return fail(res, 404, '找不到這筆草稿');
  const merged = mergeDraft(row.kind, row.payload || {}, req.body?.changes);
  if (merged.error) return fail(res, 400, merged.error);
  const r = await rpc('upload_update_draft', { p_submission_id: Number(id), p_user: auth.userId, p_payload: merged.payload });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json({ submission_id: Number(id), status: 'draft', payload: merged.payload });
}

async function exclude(req, res, auth) {
  const id = req.body?.submission_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '上傳編號錯誤');
  const r = await rpc('upload_withdraw_draft', { p_submission_id: Number(id), p_user: auth.userId });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json(r.data);
}

async function submit(req, res, auth) {
  const id = req.body?.document_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '卷宗編號錯誤');
  const use = req.body?.external_use;
  if (!['allowed', 'internal_only'].includes(use)) return fail(res, 400, '請選擇「可用於對外服務」或「僅限院內」');
  const r = await rpc('upload_submit_document', { p_document_id: Number(id), p_user: auth.userId, p_external_use: use });
  await recordUsage(req, auth, 'upload_submit', { endpoint: 'upload', ok: r.ok, status: r.ok ? 200 : (r.status || 0) });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json(r.data);
}

async function withdraw(req, res, auth) {
  const id = req.body?.document_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '卷宗編號錯誤');
  const r = await rpc('upload_withdraw_document', { p_document_id: Number(id), p_user: auth.userId });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json(r.data);
}

// ---------- 審核（super／admin） ----------
const isReviewer = auth => REVIEWERS.includes(auth.role);
const SERVICE_DOWN = '上傳服務暫時無法使用，請稍後再試';

async function countItems(ids) {
  const counts = new Map(ids.map(id => [id, {}]));
  if (!ids.length) return { counts };
  const items = await sb('GET', 'upload_submissions', { query: { select: 'document_id,status', document_id: `in.(${ids.join(',')})` } });
  if (!items.ok) return { error: true };
  for (const it of items.data || []) {
    const c = counts.get(it.document_id);
    if (c) c[it.status] = (c[it.status] || 0) + 1;
  }
  return { counts };
}

async function reviewList(req, res, auth) {
  if (!isReviewer(auth)) return fail(res, 403, '只有 super 或 admin 可以審核');
  const docs = await sb('GET', 'upload_documents', { query: { select: `${DOC_FIELDS},uploaded_email`,
    status: 'eq.submitted', order: 'submitted_at.asc', limit: '100' } });
  if (!docs.ok) return fail(res, 503, SERVICE_DOWN);
  const list = Array.isArray(docs.data) ? docs.data : [];
  const { counts, error } = await countItems(list.map(d => d.document_id));
  if (error) return fail(res, 503, SERVICE_DOWN);
  return res.status(200).json({ documents: list.map(({ uploaded_by: owner, ...d }) => ({
    ...d, is_mine: owner === auth.userId, item_counts: counts.get(d.document_id) || {} })) });
}

// 審核者的修改：只收上傳者也能改的欄位（白名單），只送出有改的那幾個鍵
function reviewChanges(kind, payload, changes) {
  if (changes == null) return { review: {} };
  const merged = mergeDraft(kind, payload || {}, changes);
  if (merged.error) return { error: merged.error };
  const allowed = EDITABLE[kind] || [];
  const review = {};
  for (const key of Object.keys(changes)) if (allowed.includes(key)) review[key] = merged.payload[key];
  return { review };
}

const readNote = value => (typeof value === 'string' ? value.trim() : '');

async function loadPending(id) {
  const current = await sb('GET', 'upload_submissions', { query: { select: 'submission_id,document_id,temp_ref,kind,status,payload',
    submission_id: `eq.${id}`, limit: '1' } });
  if (!current.ok) return { status: 503, error: SERVICE_DOWN };
  const row = current.data?.[0];
  if (!row) return { status: 404, error: '找不到這筆資料' };
  if (row.status !== 'pending') return { status: 409, error: '這筆已經審核過了' };
  return { row };
}

async function approve(req, res, auth) {
  if (!isReviewer(auth)) return fail(res, 403, '只有 super 或 admin 可以審核');
  const id = req.body?.submission_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '上傳編號錯誤');
  const note = readNote(req.body?.note);
  if ([...note].length > 500) return fail(res, 400, '審核備註最多 500 字');
  const loaded = await loadPending(id);
  if (loaded.error) return fail(res, loaded.status, loaded.error);
  const { review, error } = reviewChanges(loaded.row.kind, loaded.row.payload, req.body?.changes);
  if (error) return fail(res, 400, error);
  const r = await rpc('upload_approve', { p_submission_id: Number(id), p_reviewer: auth.userId, p_review: review, p_note: note || null });
  await recordUsage(req, auth, 'upload_review', { endpoint: 'upload', ok: r.ok, status: r.ok ? 200 : (r.status || 0) });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json(r.data);
}

async function reject(req, res, auth) {
  if (!isReviewer(auth)) return fail(res, 403, '只有 super 或 admin 可以審核');
  const id = req.body?.submission_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '上傳編號錯誤');
  const note = readNote(req.body?.note);
  if (!note) return fail(res, 400, '退回要寫原因，上傳者會看到');
  if ([...note].length > 500) return fail(res, 400, '退回原因最多 500 字');
  const r = await rpc('upload_reject', { p_submission_id: Number(id), p_reviewer: auth.userId, p_note: note });
  await recordUsage(req, auth, 'upload_review', { endpoint: 'upload', ok: r.ok, status: r.ok ? 200 : (r.status || 0) });
  if (!r.ok) return rpcError(res, r);
  return res.status(200).json(r.data);
}

// 整份核准：依 公司 → 方案 → 案例 一筆一筆核准（每筆各自一個交易）；
// 遇到第一筆失敗就停（後面的多半依賴它），回報已核准與失敗原因。獎項不收錄，略過。
async function approveAll(req, res, auth) {
  if (!isReviewer(auth)) return fail(res, 403, '只有 super 或 admin 可以審核');
  const id = req.body?.document_id;
  if (!ID.test(String(id || ''))) return fail(res, 400, '卷宗編號錯誤');
  const items = await sb('GET', 'upload_submissions', { query: { select: 'submission_id,temp_ref,kind',
    document_id: `eq.${id}`, status: 'eq.pending', order: 'submission_id.asc' } });
  if (!items.ok) return fail(res, 503, SERVICE_DOWN);
  const queue = (items.data || []).filter(it => it.kind !== 'award')
    .sort((a, b) => (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9) || a.submission_id - b.submission_id);
  const skipped = (items.data || []).filter(it => it.kind === 'award').map(it => it.temp_ref);
  if (!queue.length) return fail(res, 409, '這份沒有待審核的資料');
  const approved = [];
  for (const it of queue) {
    const r = await rpc('upload_approve', { p_submission_id: it.submission_id, p_reviewer: auth.userId, p_review: {}, p_note: null });
    await recordUsage(req, auth, 'upload_review', { endpoint: 'upload', ok: r.ok, status: r.ok ? 200 : (r.status || 0) });
    if (!r.ok) {
      if (r.code !== 'P0001') return fail(res, 503, SERVICE_DOWN, { approved });
      return res.status(200).json({ approved, failed: { submission_id: it.submission_id, temp_ref: it.temp_ref, error: plainMessage(r.message) }, skipped });
    }
    approved.push(it.temp_ref);
  }
  return res.status(200).json({ approved, failed: null, skipped });
}

const HANDLERS = { extract, mine, get, update, exclude, submit, withdraw,
  review_list: reviewList, approve, reject, approve_all: approveAll };

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
  res.setHeader('Cache-Control', 'no-store');
  const action = String(req.query?.action || '');
  const method = ACTIONS[action];
  if (!method) return fail(res, 404, '找不到這個動作');
  if (req.method !== method) return fail(res, 405, 'Method not allowed');
  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (auth.method !== 'user' || !auth.userId || !auth.email) return fail(res, 403, '上傳資料需要使用個人帳號登入');
  return HANDLERS[action](req, res, auth);
}
