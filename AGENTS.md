# ConsulGent（原 Solution Finder）— Codex 工作說明書

## 專案概述
台灣資服業者方案查詢系統，iii 內部使用。
架構：純 HTML + Vanilla JS + Vercel Serverless Functions（Node.js ESM）+ Supabase（PostgreSQL、RLS、Edge Functions）。
非 Next.js，非 React Framework，非 TypeScript。
index.html 例外使用 React UMD + Babel standalone（瀏覽器端編譯）。

## GitHub & 部署
- Repo：https://github.com/Pcc329/solution-finder
- 部署：Vercel，push main → 自動上線
- 現有功能網址：https://solution-finder-gray.vercel.app

## ✅ 每次任務完成後的必要動作
1. commit 推送到指定分支
2. **自動建立 Pull Request**：base: main，head: 當前分支，title 使用 commit message
3. 回報 PR 連結（格式：https://github.com/Pcc329/solution-finder/pull/xxx）；交接紀錄、截圖與測試輸出寫在 PR 描述或 repo 外，不提交 `CODEX_SYNC_*.md`、`_handover/`（已列入 .gitignore）
4. 提交前跑完整測試：`npm ci --prefix tests/sf-mcp` 後執行 `node --test "tests/*.test.mjs" "tests/*.test.cjs" "tests/sf-mcp/*.test.mjs"`

## 資料庫（Supabase）
- 執行期資料全部讀取 Supabase（Airtable 已於 2026-10 停用讀寫，欄位 `airtable_rec_id` 僅為歷史 ID）
- 環境變數：見 `.env.example` 與 `docs/deployment.md`（SUPABASE_URL、SUPABASE_ANON_KEY、SUPABASE_SERVICE_ROLE_KEY、SESSION_SECRET、LOG_HASH_SALT、ANTHROPIC_API_KEY、CLAUDE_API_KEY 等）
- Claude Model（問答 ask、製造業推薦）：claude-sonnet-5-5
- Claude Model（搜尋 claude、製造業分析）：claude-haiku-4-5-20251001
- Claude Model（同仁上傳抽取 upload）：claude-sonnet-5-5（可用環境變數 `UPLOAD_MODEL` 覆寫）
- Schema 變更寫成 `migrations/YYYYMMDD_*.sql`，由負責人在 SQL Editor 執行；歷史 migration 不改寫
- **AI 讀寫資料庫前必讀 `docs/db/AI_DB_GUIDE.md`**（核心表、關聯、業務陷阱、權限）；需要欄位型別再讀 `docs/db/public.dbml`。不要一開始就掃全部 schema 或 `select *` 大表
- 改 schema 時，同一個 PR 同步更新 `docs/db/public.dbml` 與 `docs/db/AI_DB_GUIDE.md`

## 欄位縮寫對照（api/solutions.js 回傳格式）
id=方案ID s=方案名 c=公司名 cid=統編
p=方案類型 ai=是否AI(bool) d=目標產業
cat=類別 iv=產業垂直 pr=價格(數字) pt=費用級距
mo=月費 mt=月費級距 r=地區 st=是否新創(bool)
city=城市 desc=說明 feat=功能列表 tags=技術標籤
scale=目標規模 slogan=標語
img=方案圖片網址（無圖為空字串）

---

## ⛔ 最高禁令（違反必定導致功能損壞）

### API 禁區
1. **禁止修改 `api/solutions.js`**：語意搜尋核心，任何改動都會壞掉
2. **禁止修改 `api/ask.js`、`api/claude.js`、`api/stats.js`**：已上線功能，勿動
3. **禁止在前端 hardcode API Key**：一律走後端 api/*.js，金鑰只放環境變數

### index.html 禁區
4. **禁止修改 `<script type="text/babel">` 標籤**：不得新增任何屬性（包括 data-type、data-presets 等），此標籤維持最簡形式，否則白屏
5. **index.html 使用 React UMD + Babel standalone**：不能用 ES module import，JSX runtime 必須維持 classic 模式

### 資料庫禁區
6. **禁止直接修改正式資料庫結構或資料**（除非任務明確要求）；新增或重建 View 後須確認 anon／authenticated 權限仍為撤銷狀態
7. **service_role key 只能用於伺服器端**；前端與 Edge Function 回應不得帶出金鑰或第三方個資

### 資料禁區
8. **program_type 值請使用最新名稱**：SME AI平台（非 SEMI平台）、雲市集工業館、商業服務業專區

---

## 強制規範

### API 開發規範
- 每個 `api/*.js` 開頭必須加 CORS header：
  ```js
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
  ```
- Supabase 大量讀取必須分頁（Range header + 穩定 order），並處理 416 結束訊號，禁止單次撈取
- Vercel Serverless Functions 的 Hobby 上限是 12 個；目前 12 個，已滿（2026-12-23 新增 `api/upload.js`）。再新增 API 前先整併既有函式
- 新 API 檔案放 `api/`，新頁面放 `public/`
- 外部 JS 套件只能用 CDN（優先 cdnjs.cloudflare.com）
- 格式：`export default async function handler(req, res)`

### 已知資料異常（排除用）
- 國眾電腦：capital = 2147483647（整數溢位），推算相關功能需排除
- 馬太網路科技：capital = null，推算相關功能需排除

### BOM 字元問題
- 自 Airtable 遷移的 ID 值前可能有 `\ufeff`，讀取時需 `.replace(/^\uFEFF/, '')`

---

## 欄位資料品質備忘
- service_region：48% 空值，複合字串格式「北北基,桃竹苗」
- price_tier：42% 空值
- Companies.city：「台北市」與「臺北市」兩種寫法需正規化
- employee_range_estimated：資本額推算，準確率約 60.8%

---

## 頁面清單
| 檔案 | 說明 |
|---|---|
| index.html | 主頁（React UMD + Babel standalone） |
| dashboard.html | 知識庫（原戰情儀表板） |
| compare.html | 方案比較 |
| manufacturing.html | AI 方案分析 |
| sources.html | 資料來源 |
| strategy-guide.html | 產業策略（導覽列無入口，直接網址） |
| feedback.html | 回饋表單（導覽列無入口，直接網址） |
| platform-overview.html | 政府數位工具平台盤點（`/platform-overview`，資料來自 Supabase `dash-data`） |
| upload.html | 同仁資料上傳＋我的草稿（導覽列暫無入口，直接網址；只限個人帳號；呼叫 `/api/upload`；PDF／Word 在瀏覽器讀取，原檔不上傳） |
| review.html | 審核同仁上傳（導覽列暫無入口，直接網址；只限 super／admin；核准只寫 temp 表 `upload_temp_*`，正式表由每日批次寫入） |

`diagnosis.html` 已移除，`/diagnosis.html` 由 vercel.json 永久導向 `/manufacturing.html`。

---

*最後更新：2026-12-11（production 精簡版）*
