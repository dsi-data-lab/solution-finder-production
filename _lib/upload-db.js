// 同仁上傳用的 Supabase REST 小工具（只在伺服器端，用 service_role）。
// 回傳 { ok, status, data, code, message }；錯誤只帶 PostgREST 的錯誤代碼與我們自己寫的 P0001 訊息，
// 不把資料庫原文或資料內容寫進 log。
export async function sb(method, path, { query, body, prefer } = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { ok: false, status: 0, data: null, code: 'config', message: '' };
  const endpoint = new URL(`/rest/v1/${path}`, url);
  if (query) endpoint.search = new URLSearchParams(query).toString();
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (prefer) headers.Prefer = prefer;
  try {
    const response = await fetch(endpoint, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (response.ok) return { ok: true, status: response.status, data, code: '', message: '' };
    const code = typeof data?.code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(data.code) ? data.code : 'unknown';
    // 只有我們自己在函式／觸發器裡寫的 raise exception（P0001）訊息可以給使用者看
    const message = code === 'P0001' && typeof data?.message === 'string' ? data.message.slice(0, 200) : '';
    console.error(`[upload] supabase status=${response.status} path=${path.split('?')[0]} code=${code}`);
    return { ok: false, status: response.status, data: null, code, message };
  } catch {
    console.error(`[upload] supabase unreachable path=${path.split('?')[0]}`);
    return { ok: false, status: 0, data: null, code: 'network', message: '' };
  }
}

export const rpc = (name, args) => sb('POST', `rpc/${name}`, { body: args });
