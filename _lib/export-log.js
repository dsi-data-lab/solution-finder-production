// 下載紀錄：前台檔案產生成功後呼叫 POST /api/feedback?action=export-log。
// Vercel Hobby 方案的 12 支函式已滿，比照 csp-report 由 api/feedback.js 轉交，不另開一支。
// 只記格式、項數、入口；不接收也不記錄搜尋文字、篩選條件或方案內容。
import { requireAuth } from './auth.js';
import { recordUsage } from './usage.js';

export const EXPORT_FORMATS = ['csv', 'pdf', 'docx'];
export const EXPORT_SOURCES = ['results', 'ask'];
const MAX_ROWS = 100000;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const auth = await requireAuth(req, res);
  if (!auth) return;
  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch { body = null; }
  const { format, source, rows } = body || {};
  if (!EXPORT_FORMATS.includes(format) || !EXPORT_SOURCES.includes(source)
    || !Number.isInteger(rows) || rows < 1 || rows > MAX_ROWS) {
    return res.status(400).json({ error: '下載紀錄格式不正確' });
  }
  await recordUsage(req, auth, 'export', { endpoint: 'export-log', ok: true, format, source, rows });
  return res.status(200).json({ ok: true });
}
