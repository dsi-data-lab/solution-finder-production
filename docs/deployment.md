# 部署說明

## 1. 環境變數

完整清單與說明見根目錄 `.env.example`。所有變數都只在伺服器端讀取（`api/`、`_lib/`、Edge Functions），前端檔案不含任何金鑰。

| 變數 | 必要性 | 使用位置 |
|---|---|---|
| `SUPABASE_URL` | 必要 | 全部 API |
| `SUPABASE_ANON_KEY` | 必要 | solutions、cases、stats、companies、company search、登入／改密碼 |
| `SUPABASE_SERVICE_ROLE_KEY` | 必要（高權限） | `_lib/auth.js` 角色查詢、用量／回饋／聯絡資訊稽核／CSP 紀錄、申請帳號 |
| `SESSION_SECRET` | 必要 | 簽發與驗證 `sf_session` cookie；更換會讓所有人登出 |
| `LOG_HASH_SALT` | 必要 | 用量與聯絡資訊稽核紀錄的 IP 雜湊；缺少時雜湊存 null |
| `ANTHROPIC_API_KEY` | AI 功能必要 | `/api/ask`、`/api/manufacturing-analyze`、`/api/manufacturing-recommend`、`/api/upload` |
| `UPLOAD_MODEL` | 選用 | `/api/upload` 的 AI 抽取模型，預設 `claude-sonnet-5-5` |
| `CLAUDE_API_KEY` | AI 搜尋必要 | `/api/claude`（首頁 AI 搜尋；失敗時前端退回關鍵字解析） |
| `SHARED_PASSWORD_ENABLED`、`SITE_PASSWORD` | 選用，預設關閉 | 緊急共用密碼登入；改為 `true` 後需 redeploy |
| `API_KEYS_ALLOWLIST` | 選用 | `x-api-key` 伺服器對伺服器存取 |
| `DASH_PASSWORD`、`DASH_TOKEN_SECRET` | `/platform-overview` 必要 | Supabase secrets（`dash-data`），不放在 Vercel |

金鑰規則：真實值只放在 Vercel Environment Variables 與 Supabase secrets；`.env`、`.env.*`（`.env.example` 除外）已列入 `.gitignore`；不要在 log、issue、PR 中貼出金鑰。

## 2. 部署

**Vercel（網站與 API）**
- Framework preset：Other；不需要 Build Command；輸出為 `public/`，`api/*.js` 自動成為 Serverless Functions。
- `vercel.json` 管理 rewrite、`/diagnosis.html` 永久 redirect，以及安全標頭與 CSP（CSP 的 `connect-src` 指定了 Supabase 專案網域，換專案時要一起改）。
- `.vercelignore` 排除 tests、docs、migrations、supabase，這些在執行期間都用不到。
- Serverless Functions 的 Hobby 上限是 12 個（測試也會檢查數量），目前 12 個（已滿）：`/api/csp-report` 經 rewrite 由 `api/feedback.js` 處理（2026-12-22），`api/upload.js` 為第 12 個（2026-12-23）。要新增 API 時，先確認名額，必要時合併現有 API，或升級 Vercel 方案。
- 流程：PR → Vercel Preview 驗收 → merge `main` → 自動部署。
- Function Region：`hnd1`（東京，與 Supabase `ap-northeast-1` 同區），由 `vercel.json` 的 `"regions"` 指定（Vercel 後台 Settings → Functions 也已設定相同值）。2026-12-21 前預設在 `iad1`（美國），API 每次查 DB 都要跨太平洋；改到東京後 `/api/stats` 由約 4 秒降到 0.5 秒。Hobby 方案只能選 1 個 region。確認方式：任一 API 回應標頭 `x-vercel-id` 第二段應為 `hnd1`。

**Supabase**
- 新的 SQL 放在 `migrations/`，由負責人在 Supabase SQL Editor 執行，執行前先做備份。歷史 migration 不要改寫。
- Edge Functions：
  ```bash
  npx supabase functions deploy dash-data --project-ref <project-ref> --no-verify-jwt
  npx supabase functions deploy sf-mcp --project-ref <project-ref> --no-verify-jwt
  npx supabase secrets set DASH_PASSWORD=... DASH_TOKEN_SECRET=... --project-ref <project-ref>
  ```
  `sf-mcp` 過去是在 Supabase Dashboard 貼上 `index.ts` 部署（所以檔案內不 import 其他本地模組），Verify JWT 維持關閉，認證由 OAuth 與 RLS 負責；工具 schema 變更後，要在 Claude 重新連線連接器。
  `dash-data` 只允許正式網域 `https://solution-finder-gray.vercel.app` 跨來源呼叫（寫在 `handler.mjs`）。
- Storage：bucket `public-stats`（公開讀取、檔案上限 1 MB、只允許 `application/json`、沒有任何 policy，所以只有持 secret key 的程式能寫入）。目前只放 `home/stats.json`：首頁統計數字，由崇惟的 DAG 每小時產生並覆蓋，寫入使用專用 secret key `stats_json_job`（只放在 DAG 執行環境；排程停用或換人時到 Settings → API Keys 撤銷）。前端讀取網址：`https://apdbvjruevjprslhhvlx.supabase.co/storage/v1/object/public/public-stats/home/stats.json`。

## 3. 上線驗證

1. 本機：`npm ci --prefix tests/sf-mcp`，再執行 `node --test "tests/*.test.mjs" "tests/*.test.cjs" "tests/sf-mcp/*.test.mjs"`，必須全部通過。
2. Vercel Preview，以測試帳號逐項確認：
   - 未登入時出現登入框，`/api/solutions` 回 401；密碼錯誤有提示；登入後 `/api/session-check` 回 `authenticated: true`。
   - 首頁搜尋、篩選、方案詳情、找公司與公司詳情；知識庫、資料來源、AI 方案分析、方案比較頁可正常開啟。
   - `/diagnosis.html` 會導向 `/manufacturing.html`；`/platform-overview` 可用 dash 密碼登入。
   - 手機寬度（約 390px）沒有水平捲軸，選單可以開關，登出後回到登入框。
   - 瀏覽器 Console 沒有 CSP 阻擋或 JS 錯誤；靜態資源（`/theme.css`、`/brand/logo-mark.svg`、`/case-images/*`）都回 200。
   - Preview 部署的檔案清單不含 `tests/`、`docs/`、`migrations/`，用來確認 `.vercelignore` 有生效。
3. 正式網域重複第 2 步的重點項目。

`docs/verify/` 放的是上線前在 Supabase 執行的唯讀驗證 SQL（全部是 SELECT）。

## 4. 回復

- **網站／API**：在 Vercel Deployments 選擇前一版，執行 Instant Rollback；或在 GitHub revert 有問題的 PR，讓 `main` 重新部署。
- **環境變數**：Vercel 改了變數之後要 redeploy 才會生效；回復時把舊值設回去，再 redeploy。
- **Edge Functions**：從前一個 commit 重新執行 `supabase functions deploy`。
- **資料庫**：migration 沒有自動 down script，要用執行前的備份還原，或手寫反向 SQL。Supabase 目前是 Free plan，**沒有可下載的每日自動備份，也沒有 PITR**，所以執行 migration 前必須先手動 `pg_dump`（目前以 `backup_YYYYMMDD.sql` 存放在 OneDrive），並定期做還原演練。
- **完整原始版本**：開發歷史、交接紀錄與證據保留在 `Pcc329/solution-finder`，來源 commit 見 `docs/cleanup-summary.md`。
