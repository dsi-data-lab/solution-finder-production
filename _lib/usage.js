import crypto from 'node:crypto';
import { insertSupabase } from './supabase-insert.js';

const TOKEN_FIELDS = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];

// ai：Anthropic 的 Response（讀副本，不影響端點自己讀內容）或已解析的回應。只取模型名稱與 token 數，不取問題或回答。
async function readAiUsage(ai) {
  try {
    const data = typeof ai?.clone === 'function' ? await ai.clone().json() : ai;
    const out = {};
    if (typeof data?.model === 'string') out.model = data.model.slice(0, 80);
    for (const key of TOKEN_FIELDS) {
      const value = data?.usage?.[key];
      if (Number.isInteger(value) && value >= 0) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export async function recordUsage(req, auth, action, detail = {}) {
  try {
    const safeDetail = {};
    if (typeof detail.endpoint === 'string') safeDetail.endpoint = detail.endpoint;
    if (typeof detail.ok === 'boolean') safeDetail.ok = detail.ok;
    if (Number.isInteger(detail.status)) safeDetail.status = detail.status;
    if (typeof detail.company_id === 'string') safeDetail.company_id = detail.company_id;
    if (action === 'export') {
      safeDetail.format = detail.format;
      safeDetail.source = detail.source;
      safeDetail.rows = detail.rows;
    }
    if (detail.ai) Object.assign(safeDetail, await readAiUsage(detail.ai));
    const ip = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';
    const salt = process.env.LOG_HASH_SALT;
    await insertSupabase('usage_logs', {
      user_id: auth.method === 'user' ? auth.userId : null,
      auth_method: auth.method, action, detail: safeDetail,
      ip_hash: salt ? crypto.createHmac('sha256', salt).update(ip).digest('hex') : null,
    });
  } catch {
    // Metering must never change the business response or disclose upstream details.
  }
}
