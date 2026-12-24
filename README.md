# ConsulGent（原 Solution Finder）

資策會內部使用的台灣資服業者方案查詢系統：彙整政府計畫上架方案、業者與導入案例，供顧問以關鍵字／AI 語意搜尋、篩選、比較並查看業者資訊。需院內帳號登入。

正式網址：https://solution-finder-gray.vercel.app（Vercel，`main` 自動部署）

## 架構

| 位置 | 內容 |
|---|---|
| `public/` | 靜態頁面。純 HTML + Vanilla JS；`index.html` 例外使用 React UMD + Babel standalone（瀏覽器端編譯）。外部套件一律走 CDN。 |
| `api/` | Vercel Serverless Functions（Node.js ESM，`export default async function handler(req, res)`）。Hobby 方案上限 12 個，目前 12 個（已滿；`/api/csp-report` 由 `feedback.js` 處理）。 |
| `_lib/` | API 共用模組：登入驗證與權限（`auth.js`）、密碼政策、公司搜尋、Supabase 寫入、用量記錄、CSP 違規回報（`csp-report.js`）。 |
| `supabase/functions/` | Supabase Edge Functions：`dash-data`（`/platform-overview` 資料）、`sf-mcp`（唯讀 MCP 連接器）。 |
| `migrations/` | Supabase SQL 變更紀錄（已在正式庫執行過的歷史；不要合併或改寫）。 |
| `tests/` | `node:test` 測試與合成 fixtures。`tests/fixtures/baselines/` 是行為等價測試使用的歷史原始碼快照。 |
| `docs/` | 部署說明、清理摘要、平台盤點頁與 SF MCP 文件、上線驗證 SQL。 |
| `vercel.json` | 路由（rewrite／redirect）與安全標頭（含 CSP）。 |

資料庫為 Supabase（PostgreSQL + RLS）。API 以 anon key 讀取受 RLS 限制的資料，以 service_role key 讀寫帳號角色、用量與稽核紀錄；金鑰只存在伺服器環境變數。

主要頁面：

| 路徑 | 用途 |
|---|---|
| `/`（`?tab=company`） | 找方案／找公司：AI 搜尋、篩選、方案詳情、比較、匯出 |
| `/dashboard.html` | 知識庫（統計、案例知識庫、公司圖譜） |
| `/manufacturing.html` | AI 方案分析（上傳評量／診斷，AI 推薦方案與案例） |
| `/sources.html` | 資料來源與狀態說明 |
| `/compare.html` | 方案比較（由首頁勾選進入） |
| `/strategy-guide.html`、`/feedback.html` | 直接網址進入，導覽列無入口（見 `docs/cleanup-summary.md` 待確認） |
| `/platform-overview` | 政府數位工具平台盤點（另有密碼，資料來自 `dash-data`） |
| `/diagnosis.html` | 已下架，永久導向 `/manufacturing.html` |

登入：`public/auth-gate.js` 在每頁顯示登入框；`/api/login` 以 Supabase Auth 驗證個人帳號並簽發 `sf_session` HttpOnly cookie；所有資料 API 經 `_lib/auth.js` 的 `requireAuth` 檢查（停權、強制改密碼、共用密碼開關、API key 白名單）。

## 安裝與本機檢查

需求：Node.js 24（已驗證 24.14.1；測試使用 `node:module` 的 `stripTypeScriptTypes` 與 `--test` glob）、npm。專案沒有 build 步驟，根目錄也沒有 `package.json`，Vercel 直接提供 `public/` 並打包 `api/`。

```bash
git clone <repo-url> && cd <repo>
# SF MCP 測試的依賴（僅測試用）
npm ci --prefix tests/sf-mcp
# 全部測試（約 820 項，不需網路、資料庫或金鑰）
node --test "tests/*.test.mjs" "tests/*.test.cjs" "tests/sf-mcp/*.test.mjs"
# 語法檢查範例
node --check api/auth.js
```

本機以真實資料執行需 Vercel CLI（`vercel dev`）並依 `.env.example` 設定 `.env.local`；不要把真實金鑰提交到 repo。

## 文件

- [docs/deployment.md](docs/deployment.md)：環境變數、部署、驗證與回復
- [docs/cleanup-summary.md](docs/cleanup-summary.md)：本版精簡內容、來源 commit 與待確認事項
- [docs/platform-overview.md](docs/platform-overview.md)：平台盤點頁與 `dash-data` 部署
- [docs/sf-mcp-skill/SKILL.md](docs/sf-mcp-skill/SKILL.md)、[docs/sf-mcp-changelog.md](docs/sf-mcp-changelog.md)：SF MCP 連接器
- [AGENTS.md](AGENTS.md)：給開發代理的規範與禁區
