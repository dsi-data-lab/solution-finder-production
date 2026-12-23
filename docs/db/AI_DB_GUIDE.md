# SF 資料庫 AI 操作手冊（AI_DB_GUIDE）

> 給 AI（Claude、GPT、Codex……）在**讀寫資料庫之前先讀**的手冊。先看這份，再決定要查哪張表，不要一開始就掃全部 schema 或全表資料。
> 結構定義：`docs/db/public.dbml`（崇惟維護，2026-12-17 版）。本檔補充 DBML 表達不了的業務規則與陷阱。
> 正式資料庫：Supabase，schema `public`。

## 0. 讀取順序

1. 先讀本檔第 1～4 節（核心表、關聯、陷阱）。
2. 需要欄位型別、預設值、檢查限制時，讀 `public.dbml`。
3. 只有在本檔和 DBML 都沒寫到時，才查 `information_schema`／`pg_description`，而且只查目標那一張表。
4. 不要 `select *` 整張大表。先 `count(*)` 或加 `limit`。

## 1. 核心表

| 表 | 主鍵 | 約略筆數 | 說明 |
|---|---|---|---|
| `companies` | `company_id`（統編） | 約 3.6 萬 | 公司主檔：基本資料、稅籍、產業分類、外部資料 |
| `solutions` | `solution_id` | 約 2,500 | 數位方案主檔 |

**關聯**：`solutions.company_id` → `companies.company_id`（FK，**可為 NULL**）。方案 join 公司請用 `left join`，用 inner join 會漏掉沒有公司的方案。

其他和 `companies.company_id` 有 FK 的表：`awards`、`cases.linked_company_id`、`company_cdm_categories`、`company_tax_industry`、`contacts`、`digital_needs`、`gov_registrations`。
其他和 `solutions.solution_id` 有 FK 的表：`program_promotions`、`solution_images`、`solution_reviews`。

## 2. ⚠ DBML 與正式 DB 目前不一致（以正式 DB 為準，待與崇惟確認）

| 位置 | `public.dbml` 寫法 | 正式 DB 實際 | 影響 |
|---|---|---|---|
| companies | `organization_type text` | `org_type text` | 照 DBML 寫 SQL 會報欄位不存在 |
| companies | `uses_uniform_invoice text`（保留稅籍原始值） | `uses_invoice boolean`（Y→true、N→false） | 名稱和型別都不同 |
| companies | （沒有列出） | `is_active boolean`：true＝確認營業中，false＝確認未營業，NULL＝未確認 | DBML 少一欄（39 欄，實際 40 欄） |
| solutions.is_active | 「是否在官方清單上」，由目錄同步更新 | DB comment：「人工確認在架」，預設 false，與 `record_status` 互相獨立 | 兩邊語意不同，要確認哪一個才對 |

確認後，更新 DBML 或 DB 其中一邊，並刪除本節對應列。

## 3. 必知陷阱（查詢和回答都要遵守）

1. **價格**：`price`／`monthly_price` 為 0 或 NULL 代表「未提供」，**不是免費**。
2. **上下架**：前台可見範圍是 `(record_status is null or record_status not like '已下架%') and company_id is not null`（沒有對到公司的方案不顯示，2026-12-23 起）。值有：`正常`、`疑似已下架_…`（未逐筆驗證，回答時要標 ⚠）、`已下架_…`（已確認失效）。`solutions.is_active` 和 `record_status` **不會自動同步**。
3. **地區有三種意思**：`companies.region`／`city` 是公司所在地；`solutions.service_region` 是服務範圍，詞彙是另一套；第三種是口語的「北部」。回答前要說明用的是哪一種，並說明有多少筆因為未填而沒被涵蓋。`city` 用官方寫法「臺」。`district` 要搭配 `city` 一起讀（例如東區、北區在多個縣市重名）。
4. **稅籍**：`it_code_rank`：1～4 是 62/63 代號首次出現的順位，0 表示登記中沒有 62/63，**NULL 表示不在名冊、未知，不能當 0**。稅籍代號是設立時自行申報，只能說「稅籍登記主業」，不能說成「主力業務」。`tax_address` 是稅籍地址，和 `city`（營運據點）可能不同。`hq_tax_id` 有值代表這筆是分支機構。
5. **獲獎**：官網的「獲獎肯定」來自 `awards` 表（公司層級），**不是** `solutions.has_award`，兩者差很多。`awards.award_category` 是層級（國家級等），`award_level` 是得獎結果，不要弄反。
6. **資本額**：`capital` 是登記資本，單位為元，來源可能混有資本總額與實收資本額。NULL 表示未填，0 照實保留。引用時要附涵蓋率，不能當成企業規模。
7. **目標產業**：`target_industry` 有多套寫法並存（例如「金融保險」與「K金融及保險業」），比對時用詞根（金融、零售、製造……）。列出某產業不代表專門針對該產業。
8. **external_use**：`allowed`＝可對外使用，`internal_only`＝僅限院內，`unconfirmed`＝未確認（2026-12-08 前的既有資料）。對外產出時要過濾。
9. **company_id**：統編是 text，比對前注意前導 0（Airtable 時期存入時去掉了前導 0）。
10. **內容可信度**：方案文字多為廠商或來源平台自述，收錄不等於推薦或認證。

## 4. 權限與敏感資料

- 唯讀角色 `sf_readonly` 讀公司資料用 `companies_ro`（已去除 `contact_email`），聯絡人用 `contacts_masked`。
- `contact_access_logs`、`usage_logs`、`user_roles`、`upload_documents`、`upload_submissions` 只有 service_role 可讀寫，AI 不要查。
- 同仁上傳：一份文件＝一個卷宗（`upload_documents`），AI 抽出的每筆公司／方案／案例／獎項是一列 `upload_submissions`（`document_id`、`temp_ref` 互相關聯）。`ai_payload` 永不修改；草稿期間只能經由 `upload_update_draft()` 等函式修改；兩張表都不可刪除。審核通過後由 `upload_approve()` 寫入正式表。
- 任何寫入、DDL 或刪除，先和資料維護者（崇惟）確認。
- Storage bucket `public-stats` 為公開讀取，只放彙總數字（`home/stats.json`），不得放公司名單、聯絡資訊等明細。寫入只用專用 secret key `stats_json_job`，不要用其他 key 寫入。

## 5. 其他表一覽（要用時才查細節）

| 表／檢視 | 類型 | 欄數 | 用途 |
|---|---|---|---|
| `registry_companies` | table | 22 | 資服業者母體（稅籍主業 62/63），獨立於 companies，不進前台 |
| `company_tax_industry` | table | 7 | 稅籍行業代號（最多 4 個，`code_rank`＝申報順序） |
| `company_field_log` | table | 7 | 公司欄位變更留痕（來源、改前值、原因） |
| `solution_status_log` | table | 5 | 方案下架與狀態變更的原因和時間 |
| `solution_images` | table | 9 | 方案圖片（引用網址）；`status=active` 才顯示 |
| `awards` | table | 11 | 公司獲獎紀錄（見第 3 節第 5 點） |
| `cases` | table | 32 | ＊導入案例；`linked_company_id` → companies |
| `contacts` | table | 9 | 公司聯絡人（敏感，用 `contacts_masked`） |
| `digital_needs` | table | 6 | ＊公司數位需求 |
| `gov_registrations` | table | 9 | ＊政府登錄資格 |
| `company_cdm_categories` | table | 10 | ＊公司 CDM 分類 |
| `program_sources` | table | 6 | 來源計畫營運狀態（判斷資料新鮮度用） |
| `program_promotions` | table | 13 | ＊方案推廣活動 |
| `data_sources` | table | 18 | ＊資料來源清單 |
| `platform_profiles` | table | 11 | ＊平台資料 |
| `industry_codes` | table | 4 | 行業統計分類代碼對照（第 11 次修正字母代碼） |
| `solution_reviews` | table | 9 | ＊方案審查 |
| `ask_logs`／`search_logs` | table | 7／8 | AI 問答與搜尋紀錄 |
| `sf_mcp_users`／`sf_mcp_usage`／`sf_mcp_daily_usage` | table | 6／9／6 | SF MCP 白名單與用量 |
| `feedback_submissions`／`csp_violations` | table | 10／5 | 測試回報、CSP 紀錄 |
| `users` | table | 6 | 共用密碼時期舊表，待個人帳號完成後退場 |
| `companies_public`／`companies_ro`／`companies_with_counts` | view | 16／30／12 | ＊公司檢視（公開、唯讀、含方案數） |
| `contacts_masked` | view | 7 | ＊遮罩後聯絡人 |
| `dash_platform_overview`／`dash_vendor_platforms` | view | 7／18 | ＊儀表板用 |

註：標 ＊ 的用途是依表名推測，DB 也還沒有 comment，使用前請先確認。可以補進 DBML，再同步成 `COMMENT ON`。

## 6. 維護規則

- 改 schema 時（`migrations/YYYYMMDD_*.sql`），**同一個 PR** 要同時更新 `public.dbml` 和本檔。
- 本檔只寫業務規則和陷阱。欄位清單以 DBML 為準，不要在兩邊重複寫。
- 最後同步日期：2026-12-18（依正式 DB 盤點）。
