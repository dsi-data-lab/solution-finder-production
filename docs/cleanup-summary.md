# Production 精簡摘要（2026-12-11）

## 來源

- 來源 repo：`Pcc329/solution-finder`，分支 `main`
- 來源 commit：`866aecc11b9f5196ce885d4a4ac09d475ad0c92b`（fix: 更新 AI 問答與製造業推薦 Claude 模型 (#329)）
- 本 repo 從零開始建立 Git 歷史。完整開發歷史、交接紀錄、截圖與測試證據都留在來源 repo 的上述 commit。

## 保留

所有使用中的頁面、API、共用模組、Edge Functions、migration 與測試都保留，程式行為沒有改變。

- `public/`：首頁（找方案／找公司）、知識庫、AI 方案分析、資料來源、方案比較、產業策略、回饋頁、平台盤點頁，以及它們引用的 JS、CSS、圖片、案例圖
- `api/` 全部 12 個端點、`_lib/` 全部 5 個模組（驗證、權限、密碼政策、資料存取、用量）
- `supabase/config.toml`、`supabase/functions/dash-data`、`supabase/functions/sf-mcp`（仍提供 SF MCP 連接器使用）
- `migrations/` 全部 28 份（未合併、未改寫）
- `tests/` 全部測試與 fixtures；`tests/sf-mcp/sf_search_parity_gen_test.js`（migration 註解引用的 QA 產生器）
- `vercel.json`（未修改）、`.gitattributes`、`docs/platform-overview.md`、`docs/sf-mcp-*`

## 刪除

| 項目 | 數量 | 原因 |
|---|---:|---|
| 根目錄 `CODEX_SYNC_*.md` | 29 | 2026-06 的歷史交接紀錄，執行期與測試都不依賴 |
| `_handover/` | 291 | 交接文件、截圖、patch、測試 log、evidence（約 16 MB）。仍有效的設定與限制已整理進 README、`docs/deployment.md`、`AGENTS.md`、`.env.example`；唯一被測試讀取的驗證 SQL 移到 `docs/verify/` |
| `csp_resource_inventory_20260914.md` | 1 | 2026-09 的 CSP 資源盤點紀錄；現行 CSP 在 `vercel.json` |
| `public/diagnosis.html` | 1 | 2026-09-11 起由 `vercel.json` 永久導向 `/manufacturing.html`，正式環境從未提供這個檔案；導向規則保留 |

修改前後統計（同一口徑：`git ls-files` 列出的追蹤檔案，以工作目錄實際位元組加總）：

| | 追蹤檔案數 | 總大小 |
|---|---:|---:|
| 精簡前（866aecc） | 457 | 19,431,139 bytes |
| 精簡後 | 159 | 3,269,493 bytes |

## 為了沒有 Git 歷史也能測試所做的調整

- 6 個測試檔原本用 `git show <舊 commit>` 讀取歷史原始碼做行為等價比對，新 repo 沒有這些 commit。現在改為讀取 `tests/fixtures/baselines/<commit>/...` 的逐位元組快照（16 個檔案，blob hash 都已和原 commit 核對）。斷言內容沒有變更，`.gitattributes` 也把這些快照設為 `-text`，避免換行轉換。
- 刪除 `diagnosis.html` 後，從 `global-nav`、`solution-name`、`theme-tokens` 三個測試的頁面清單移除 `diagnosis`，因此少了 3 項針對該頁的測試。
- **既有失敗的處理（請確認）**：PR #329 把 `api/ask.js` 的模型改成 `claude-sonnet-5-5`，但 `iam-p2`、`iam-p2-signup` 兩個「受保護檔案必須和基準逐字相同」的測試沒有同步更新，所以來源 commit 原本就有 2 項失敗。這次把這一行登記為明確允許的修改，只限 `api/ask.js` 的這一行；其餘內容仍須逐字相同。

## 測試結果

| | 測試數 | 通過 | 失敗 |
|---|---:|---:|---:|
| 精簡前（來源 commit，含 Git 歷史） | 822 | 820 | 2（上述 PR #329 既有失敗） |
| 精簡後 | 819 | 819 | 0 |

另以本機驗證伺服器（套用 `vercel.json` 路由與標頭、真實 API handler、合成 Supabase 資料）搭配 Edge headless 驗證：登入／錯誤密碼／登出／未登入 401、搜尋／篩選／詳情／找公司、全部導覽頁、`/diagnosis.html` 導向、手機 390px 版面與選單，以及 Supabase 斷線、資料 API 500、空資料、AI 服務失敗，共 50 項全部通過。這次沒有連到真實的 Supabase、Anthropic，也沒有在 Vercel Preview 上驗證。

## 待確認事項

1. `strategy-guide.html`：2026-06-30 起導覽列已經沒有入口，只能用直接網址進入，但 2026-12 仍有維護。這次保留；如果確定不再使用，可以一起刪除頁面與相關測試項目。
2. `feedback.html` 與 `/api/feedback`：站內沒有任何連結，可能透過外部連結發送。這次保留。
3. `/api/claude` 讀取 `CLAUDE_API_KEY`，其他 AI 端點讀取 `ANTHROPIC_API_KEY`。要統一的話得修改禁區檔 `api/claude.js`，所以這次沒有改。
4. 上面「既有失敗的處理」中登記的 PR #329 模型變更。
5. 交接流程：本 repo 的 `.gitignore` 排除 `CODEX_SYNC_*.md`、`_handover/`，`AGENTS.md` 改為把交接摘要寫在 PR 描述。如果要繼續在 repo 內保留 SYNC 紀錄，需要調整這兩處。
6. Supabase 是 Free plan，沒有可下載的自動備份，也沒有 PITR（見 `docs/deployment.md` 第 4 節）。
