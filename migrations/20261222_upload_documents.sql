-- ============================================================
-- 檔案上傳 PR-U1：卷宗表 upload_documents、upload_submissions 擴充（草稿池、多種實體）、草稿操作函式
-- 日期：2026-12-22 撰寫（PPC 於 Supabase SQL Editor 一次執行整份；單一交易，任一檢查失敗即整份撤銷）
-- 設計：Project `claude/design_upload_v0_3_2026-12-22.md`
-- 前提：20261207_upload_submissions.sql（PR①）已執行
-- 原則（延續 PR①）：
--   1. 一份文件＝一個卷宗（upload_documents）；AI 從卷宗抽出的每筆資料是一列 upload_submissions，用 temp_ref（c1、s1…）互相關聯
--   2. ai_payload 寫入後永不修改；payload 只在 draft 期間、只能經由 upload_update_draft() 修改
--   3. 卷宗與資料列一律不可刪除；離開 draft 後內容凍結
--   4. 狀態轉換只能經由函式（draft→pending／withdrawn）；審核欄位仍只能經由 upload_approve()／upload_reject()
--   5. 新表與函式只給 service_role（伺服器端 API）；anon、authenticated、PUBLIC 一律無權限
--   6. 每日上限改以「卷宗」計算（每人 24 小時 20 份）；舊路徑（無卷宗的單筆上傳）維持每人 24 小時 20 筆
-- 不在本 PR：upload_approve() 支援 company／award 與 temp_ref 解析（PR-U4）、Storage bucket（PR-U2）
-- 預期：新表 1、函式 4（新增）＋ 2（改寫觸發器函式）；usage_logs.action 增加 upload_extract；
--       既有 upload_submissions 2 筆維持 pending、內容不變；solutions／cases／companies／usage_logs 筆數不變
-- ============================================================

begin;


-- ---------- 前置檢查 ----------
do $pre$
declare
  v_def text;
begin
  if to_regclass('public.upload_submissions') is null then
    raise exception '前置檢查失敗：upload_submissions 不存在（PR① 尚未執行），已中止';
  end if;
  if to_regclass('public.upload_documents') is not null then
    raise exception '前置檢查失敗：upload_documents 已存在（可能已執行過），已中止';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public'
             and table_name = 'upload_submissions' and column_name in ('document_id','temp_ref','ai_payload','submitted_for_review_at')) then
    raise exception '前置檢查失敗：upload_submissions 已有本 PR 要新增的欄位，已中止';
  end if;
  -- PR① 的約束名稱與內容必須如預期，否則下面的 drop／add 會改錯
  select string_agg(conname, ',' order by conname) into v_def from pg_constraint
   where conrelid = 'public.upload_submissions'::regclass and contype = 'c';
  if v_def is distinct from 'upload_submissions_external_use_check,upload_submissions_kind_check,upload_submissions_payload_check,upload_submissions_reject_note,upload_submissions_review_consistent,upload_submissions_source_required,upload_submissions_status_check' then
    raise exception '前置檢查失敗：upload_submissions 的檢查約束與 PR① 不同：%，已中止', v_def;
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.usage_logs'::regclass
                           and conname = 'usage_logs_action_check'))
     is distinct from $c$CHECK ((action = ANY (ARRAY['ai_search'::text, 'ai_ask'::text, 'ai_manufacturing'::text, 'contact_view'::text, 'upload_submit'::text, 'upload_review'::text])))$c$ then
    raise exception '前置檢查失敗：usage_logs_action_check 與 PR① 執行後不同，已中止';
  end if;
  if exists (select 1 from public.upload_submissions where status <> 'pending') then
    raise exception '前置檢查失敗：upload_submissions 有非 pending 的資料，與 12/22 盤點不同，已中止';
  end if;
end $pre$;

-- 執行前快照（自檢比對用）
create temp table v_before on commit drop as
select (select count(*) from public.solutions) as solutions_n,
       (select count(*) from public.cases) as cases_n,
       (select count(*) from public.companies) as companies_n,
       (select count(*) from public.usage_logs) as usage_n,
       (select count(*) from public.upload_submissions) as sub_n,
       (select md5(coalesce(string_agg(t::text, '|' order by submission_id), '')) from public.upload_submissions t) as sub_md5;

-- ---------- A. 計量帳：AI 抽取 ----------
alter table public.usage_logs drop constraint usage_logs_action_check;
alter table public.usage_logs add constraint usage_logs_action_check
  check (action in ('ai_search','ai_ask','ai_manufacturing','contact_view','upload_submit','upload_review','upload_extract'));
comment on column public.usage_logs.action is 'ai_search＝首頁 AI 搜尋；ai_ask＝結果頁 AI 問答；ai_manufacturing＝方案探索 AI；contact_view＝查看公司聯絡資訊；upload_extract＝上傳文件的 AI 抽取（成功或失敗）；upload_submit＝同仁送審（成功或被擋）；upload_review＝核准或退回。';

-- ---------- B. 卷宗表 ----------
-- 注意：CHECK 遇到 NULL 視為通過，所以可能為 NULL 的欄位在條件裡一律先 coalesce
create table public.upload_documents (
  document_id     bigint      generated always as identity primary key,
  source_type     text        not null check (source_type in ('file','url','text')),
  file_kind       text        check (file_kind in ('pdf','docx','image','txt')),
  file_name       text        check (char_length(file_name) <= 255),
  source_url      text        check (char_length(source_url) <= 2000),
  storage_path    text        check (char_length(storage_path) <= 500),
  content_sha256  text        not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  snapshot_mode   text        not null check (snapshot_mode in ('text','images','url')),
  snapshot_text   text        check (octet_length(snapshot_text) <= 1000000),
  page_count      integer     check (page_count between 1 and 20),
  context_note    text        check (char_length(context_note) <= 500),
  quick_pick      text        not null check (quick_pick in ('vendor','adopter','unsure')),
  triage          jsonb       check (triage is null or jsonb_typeof(triage) = 'object'),
  ai_kind         text        check (ai_kind in ('vendor','adopter','other')),
  ai_summary      text        check (char_length(ai_summary) <= 1000),
  ai_warnings     jsonb       check (ai_warnings is null or jsonb_typeof(ai_warnings) = 'array'),
  ai_model        text,
  extract_ms      integer     check (extract_ms >= 0),
  external_use    text        check (external_use in ('allowed','internal_only')),
  status          text        not null default 'extracting'
                              check (status in ('extracting','failed','draft','withdrawn','submitted')),
  fail_reason     text,
  uploaded_by     uuid        not null,
  uploaded_email  text        not null,
  created_at      timestamptz not null default now(),
  submitted_at    timestamptz,
  withdrawn_at    timestamptz,
  constraint upload_documents_source_consistent check (
       (source_type = 'file' and file_kind is not null and coalesce(btrim(file_name), '') <> '' and source_url is null)
    or (source_type = 'url'  and file_kind is null and coalesce(source_url, '') ~ '^https?://' and snapshot_mode = 'url')
    or (source_type = 'text' and file_kind is null and source_url is null and snapshot_mode = 'text')),
  constraint upload_documents_submitted_consistent check (
    (status = 'submitted') = (submitted_at is not null) and (status <> 'submitted' or external_use is not null)),
  constraint upload_documents_withdrawn_consistent check ((status = 'withdrawn') = (withdrawn_at is not null)),
  constraint upload_documents_failed_reason check (status <> 'failed' or coalesce(btrim(fail_reason), '') <> '')
);
-- 同一份內容（檔案位元組、正規化網址或貼上文字）在處理中、草稿或已送審時只能有一個卷宗；失敗或捨棄後可重傳
create unique index upload_documents_active_sha_uq on public.upload_documents (content_sha256)
  where status in ('extracting','draft','submitted');
create index upload_documents_uploader_idx on public.upload_documents (uploaded_by, created_at);
create index upload_documents_status_idx on public.upload_documents (status, created_at);
comment on table public.upload_documents is '同仁上傳的卷宗：一份文件（檔案、網址或貼上文字）一列。AI 抽出的資料在 upload_submissions（document_id）。不可刪除；僅 service_role 可存取。';
comment on column public.upload_documents.content_sha256 is '內容雜湊（小寫 hex）：檔案為原始位元組、網址為正規化後網址、文字為 UTF-8 內容。用於重複偵測。';
comment on column public.upload_documents.snapshot_text is '讀取到的文字快照（掃描檔為空）；只供審核比對，不對外顯示。';
comment on column public.upload_documents.storage_path is '原始檔在私有 Storage 的路徑（PR-U2 建立 bucket）；只供審核者比對。';
comment on column public.upload_documents.quick_pick is '上傳者快篩：vendor＝方案商或技術介紹；adopter＝導入企業的成果；unsure＝不確定。與 ai_kind 不一致時審核頁標記。';
comment on column public.upload_documents.status is 'extracting＝AI 處理中；failed＝失敗（保留紀錄）；draft＝上傳者確認中；withdrawn＝上傳者捨棄；submitted＝已送審。';

-- ---------- C. 卷宗觸發器 ----------
create or replace function public.upload_documents_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_today int;
begin
  if tg_op = 'INSERT' then
    new.status := 'extracting';
    new.created_at := now();
    new.submitted_at := null; new.withdrawn_at := null; new.external_use := null; new.fail_reason := null;
    select count(*) into v_today from public.upload_documents
     where uploaded_by = new.uploaded_by and created_at > now() - interval '1 day';
    if v_today >= 20 then
      raise exception '上傳次數已達每日上限（20 份／24 小時）' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if old.status in ('failed','withdrawn','submitted') then
      raise exception '卷宗 % 已是 %，不可再修改', old.document_id, old.status;
    end if;
    if (new.document_id, new.source_type, new.file_kind, new.file_name, new.source_url, new.content_sha256,
        new.snapshot_mode, new.page_count, new.context_note, new.quick_pick, new.uploaded_by, new.uploaded_email, new.created_at)
       is distinct from
       (old.document_id, old.source_type, old.file_kind, old.file_name, old.source_url, old.content_sha256,
        old.snapshot_mode, old.page_count, old.context_note, old.quick_pick, old.uploaded_by, old.uploaded_email, old.created_at) then
      raise exception '卷宗 % 的來源與上傳者資訊不可修改', old.document_id;
    end if;
    if old.status = 'extracting' then
      -- 處理中：API 寫入快照與 AI 結果，並轉為 draft 或 failed
      if new.status not in ('extracting','draft','failed') then
        raise exception '卷宗 % 處理中只能轉為 draft 或 failed', old.document_id;
      end if;
      if new.external_use is not null or new.submitted_at is not null or new.withdrawn_at is not null then
        raise exception '卷宗 % 處理中不可設定送審或捨棄欄位', old.document_id;
      end if;
      return new;
    end if;
    -- old.status = 'draft'：快照與 AI 結果凍結；狀態只能經由 upload_submit_document()／upload_withdraw_document()
    if (new.storage_path, new.snapshot_text, new.triage, new.ai_kind, new.ai_summary, new.ai_warnings, new.ai_model, new.extract_ms, new.fail_reason)
       is distinct from
       (old.storage_path, old.snapshot_text, old.triage, old.ai_kind, old.ai_summary, old.ai_warnings, old.ai_model, old.extract_ms, old.fail_reason) then
      raise exception '卷宗 % 的快照與 AI 結果不可修改', old.document_id;
    end if;
    if coalesce(current_setting('app.upload_draft', true), '') <> 'on' then
      raise exception '卷宗 % 的狀態只能透過 upload_submit_document() 或 upload_withdraw_document() 變更', old.document_id;
    end if;
    if new.status not in ('draft','submitted','withdrawn') then
      raise exception '卷宗 % 不可從 draft 轉為 %', old.document_id, new.status;
    end if;
    return new;
  else
    raise exception '卷宗不可刪除（卷宗 %）', old.document_id;
  end if;
end $fn$;

create trigger upload_documents_guard_ins_upd
  before insert or update on public.upload_documents
  for each row execute function public.upload_documents_guard();
create trigger upload_documents_guard_del
  before delete on public.upload_documents
  for each row execute function public.upload_documents_guard();

-- ---------- D. upload_submissions 擴充 ----------
alter table public.upload_submissions
  add column document_id bigint references public.upload_documents (document_id),
  add column temp_ref text,
  add column ai_payload jsonb,
  add column submitted_for_review_at timestamptz;
comment on column public.upload_submissions.document_id is '所屬卷宗；NULL＝2026-12-22 前的單筆上傳（舊路徑）。';
comment on column public.upload_submissions.temp_ref is '卷宗內暫時編號：公司 c1、方案 s1、案例 k1、獎項 a1；payload 內的 provider_ref 等以此互相指向。';
comment on column public.upload_submissions.ai_payload is 'AI 抽取的原始結果，寫入後永不修改；與 payload（上傳者確認後）、review_payload（審核補正）比對可統計 AI 準確率。';

alter table public.upload_submissions
  drop constraint upload_submissions_kind_check,
  drop constraint upload_submissions_status_check,
  drop constraint upload_submissions_external_use_check,
  drop constraint upload_submissions_review_consistent;
alter table public.upload_submissions alter column external_use drop not null;
alter table public.upload_submissions alter column status set default 'draft';
alter table public.upload_submissions
  add constraint upload_submissions_kind_check check (kind in ('solution','case','company','award')),
  add constraint upload_submissions_status_check check (status in ('draft','withdrawn','pending','approved','rejected')),
  add constraint upload_submissions_external_use_check check (
    external_use in ('allowed','internal_only') or (external_use is null and status in ('draft','withdrawn'))),
  add constraint upload_submissions_review_consistent check (
       (status in ('approved','rejected') and reviewed_by is not null and reviewed_at is not null)
    or (status not in ('approved','rejected') and reviewed_by is null and reviewed_at is null)),
  add constraint upload_submissions_document_consistent check (
       (document_id is null and temp_ref is null and ai_payload is null)
    or (document_id is not null and coalesce(temp_ref, '') ~ '^[a-z][0-9]{1,3}$' and coalesce(jsonb_typeof(ai_payload), '') = 'object'
        and octet_length(ai_payload::text) <= 50000)),
  add constraint upload_submissions_review_time check ((status = 'pending') <= (submitted_for_review_at is not null or document_id is null));
create unique index upload_submissions_doc_ref_uq on public.upload_submissions (document_id, temp_ref) where document_id is not null;
create index upload_submissions_document_idx on public.upload_submissions (document_id);
comment on column public.upload_submissions.status is 'draft＝卷宗草稿中（上傳者可改 payload）；withdrawn＝上傳者排除或捨棄；pending＝已送審；approved／rejected＝已審核。';

-- ---------- E. upload_submissions 觸發器（改寫 PR① 版本） ----------
create or replace function public.upload_submissions_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_today int;
  d public.upload_documents%rowtype;
begin
  if tg_op = 'INSERT' then
    new.submitted_at := now();
    new.review_payload := null; new.reviewed_by := null; new.reviewed_email := null;
    new.reviewed_at := null; new.review_note := null; new.approved_ids := null;
    new.submitted_for_review_at := null;
    if new.document_id is null then
      -- 舊路徑（PR① 單筆上傳）：行為與 PR① 相同
      if new.ai_payload is not null or new.temp_ref is not null then
        raise exception '沒有卷宗的上傳不可帶 ai_payload 或 temp_ref';
      end if;
      new.status := 'pending';
      new.submitted_for_review_at := now();
      new.match_result := null; new.match_checked_at := null;
      select count(*) into v_today from public.upload_submissions
       where submitted_by = new.submitted_by and document_id is null and submitted_at > now() - interval '1 day';
      if v_today >= 20 then
        raise exception '上傳次數已達每日上限（20 筆／24 小時）' using errcode = 'P0001';
      end if;
      return new;
    end if;
    -- 卷宗路徑：只能在卷宗處理中加入，一律成為 draft，payload 起始值＝ai_payload；
    -- match_result／match_checked_at 由 API 在寫入前以程式比對完成後一併寫入，之後不可改
    select * into d from public.upload_documents where document_id = new.document_id;
    if not found then raise exception '卷宗 % 不存在', new.document_id; end if;
    if d.status <> 'extracting' then
      raise exception '卷宗 % 已是 %，不可再加入資料', d.document_id, d.status;
    end if;
    if new.submitted_by is distinct from d.uploaded_by then
      raise exception '資料的上傳者必須與卷宗相同（卷宗 %）', d.document_id;
    end if;
    new.status := 'draft';
    new.payload := new.ai_payload;
    new.external_use := null;
    new.submitted_email := d.uploaded_email;
    new.source_url := d.source_url;
    new.source_note := format('卷宗 #%s', d.document_id);
    return new;

  elsif tg_op = 'UPDATE' then
    if old.status in ('approved','rejected','withdrawn') then
      raise exception '上傳編號 % 已是 %，不可再修改', old.submission_id, old.status;
    end if;
    -- 任何狀態都不可改的欄位
    if new.kind is distinct from old.kind or new.ai_payload is distinct from old.ai_payload
       or new.document_id is distinct from old.document_id or new.temp_ref is distinct from old.temp_ref
       or new.source_url is distinct from old.source_url or new.source_note is distinct from old.source_note
       or new.submitted_by is distinct from old.submitted_by or new.submitted_email is distinct from old.submitted_email
       or new.submitted_at is distinct from old.submitted_at then
      raise exception '上傳內容不可修改（上傳編號 %）', old.submission_id;
    end if;
    if old.status = 'draft' then
      -- 草稿：只能經由 upload_update_draft()／upload_withdraw_draft()／upload_submit_document()／upload_withdraw_document()
      if coalesce(current_setting('app.upload_draft', true), '') <> 'on' then
        raise exception '草稿只能透過上傳函式修改（上傳編號 %）', old.submission_id;
      end if;
      if new.status not in ('draft','pending','withdrawn') then
        raise exception '草稿不可轉為 %（上傳編號 %）', new.status, old.submission_id;
      end if;
      if (new.match_result, new.match_checked_at, new.review_payload, new.reviewed_by, new.reviewed_email, new.reviewed_at, new.review_note, new.approved_ids)
         is distinct from
         (old.match_result, old.match_checked_at, old.review_payload, old.reviewed_by, old.reviewed_email, old.reviewed_at, old.review_note, old.approved_ids) then
        raise exception '草稿的比對與審核欄位不可修改（上傳編號 %）', old.submission_id;
      end if;
      return new;
    end if;
    -- old.status = 'pending'：PR① 規則
    if new.payload is distinct from old.payload or new.external_use is distinct from old.external_use
       or new.submitted_for_review_at is distinct from old.submitted_for_review_at then
      raise exception '上傳內容不可修改（上傳編號 %）', old.submission_id;
    end if;
    if (new.status, new.review_payload, new.reviewed_by, new.reviewed_email, new.reviewed_at, new.review_note, new.approved_ids)
       is distinct from (old.status, old.review_payload, old.reviewed_by, old.reviewed_email, old.reviewed_at, old.review_note, old.approved_ids)
       and coalesce(current_setting('app.upload_review', true), '') <> 'on' then
      raise exception '審核狀態只能透過 upload_approve() 或 upload_reject() 變更（上傳編號 %）', old.submission_id;
    end if;
    return new;
  else
    raise exception '上傳紀錄不可刪除（上傳編號 %）', old.submission_id;
  end if;
end $fn$;
-- 觸發器本身（upload_submissions_guard_ins_upd、upload_submissions_guard_del）沿用 PR①，函式已替換

-- ---------- F. 草稿操作函式（API 驗證身分後傳入 p_user；函式再核對擁有者與帳號啟用） ----------
create or replace function public.upload_check_owner(p_user uuid, p_owner uuid)
returns void language plpgsql set search_path = public, pg_temp as $fn$
begin
  if p_user is null or p_user is distinct from p_owner then
    raise exception '只有上傳者本人可以操作這份草稿';
  end if;
  if not exists (select 1 from public.user_roles where user_id = p_user and is_active) then
    raise exception '帳號未啟用';
  end if;
end $fn$;

create or replace function public.upload_update_draft(p_submission_id bigint, p_user uuid, p_payload jsonb)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  s public.upload_submissions%rowtype;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' or octet_length(p_payload::text) > 50000 then
    raise exception '草稿內容格式錯誤（須為 JSON 物件，50,000 bytes 以內）';
  end if;
  select * into s from public.upload_submissions where submission_id = p_submission_id for update;
  if not found then raise exception '找不到上傳編號 %', p_submission_id; end if;
  perform public.upload_check_owner(p_user, s.submitted_by);
  if s.status <> 'draft' then raise exception '上傳編號 % 已是 %，不可修改', p_submission_id, s.status; end if;
  perform set_config('app.upload_draft', 'on', true);
  update public.upload_submissions set payload = p_payload where submission_id = p_submission_id;
  perform set_config('app.upload_draft', 'off', true);
  return jsonb_build_object('submission_id', p_submission_id, 'status', 'draft');
end $fn$;

create or replace function public.upload_withdraw_draft(p_submission_id bigint, p_user uuid)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  s public.upload_submissions%rowtype;
begin
  select * into s from public.upload_submissions where submission_id = p_submission_id for update;
  if not found then raise exception '找不到上傳編號 %', p_submission_id; end if;
  perform public.upload_check_owner(p_user, s.submitted_by);
  if s.status <> 'draft' then raise exception '上傳編號 % 已是 %，不可排除', p_submission_id, s.status; end if;
  perform set_config('app.upload_draft', 'on', true);
  update public.upload_submissions set status = 'withdrawn' where submission_id = p_submission_id;
  perform set_config('app.upload_draft', 'off', true);
  return jsonb_build_object('submission_id', p_submission_id, 'status', 'withdrawn');
end $fn$;

create or replace function public.upload_submit_document(p_document_id bigint, p_user uuid, p_external_use text)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  d public.upload_documents%rowtype;
  v_n int;
begin
  if p_external_use is null or p_external_use not in ('allowed','internal_only') then
    raise exception '對外用途須為 allowed 或 internal_only';
  end if;
  select * into d from public.upload_documents where document_id = p_document_id for update;
  if not found then raise exception '找不到卷宗 %', p_document_id; end if;
  perform public.upload_check_owner(p_user, d.uploaded_by);
  if d.status <> 'draft' then raise exception '卷宗 % 已是 %，不可送審', p_document_id, d.status; end if;
  perform 1 from public.upload_submissions where document_id = p_document_id for update;
  select count(*) into v_n from public.upload_submissions where document_id = p_document_id and status = 'draft';
  if v_n = 0 then raise exception '卷宗 % 沒有可送審的資料', p_document_id; end if;
  perform set_config('app.upload_draft', 'on', true);
  update public.upload_submissions
     set status = 'pending', external_use = p_external_use, submitted_for_review_at = now()
   where document_id = p_document_id and status = 'draft';
  update public.upload_documents
     set status = 'submitted', external_use = p_external_use, submitted_at = now()
   where document_id = p_document_id;
  perform set_config('app.upload_draft', 'off', true);
  return jsonb_build_object('document_id', p_document_id, 'status', 'submitted', 'submitted_items', v_n);
end $fn$;

create or replace function public.upload_withdraw_document(p_document_id bigint, p_user uuid)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  d public.upload_documents%rowtype;
  v_n int;
begin
  select * into d from public.upload_documents where document_id = p_document_id for update;
  if not found then raise exception '找不到卷宗 %', p_document_id; end if;
  perform public.upload_check_owner(p_user, d.uploaded_by);
  if d.status <> 'draft' then raise exception '卷宗 % 已是 %，不可捨棄', p_document_id, d.status; end if;
  perform set_config('app.upload_draft', 'on', true);
  update public.upload_submissions set status = 'withdrawn' where document_id = p_document_id and status = 'draft';
  get diagnostics v_n = row_count;
  update public.upload_documents set status = 'withdrawn', withdrawn_at = now() where document_id = p_document_id;
  perform set_config('app.upload_draft', 'off', true);
  return jsonb_build_object('document_id', p_document_id, 'status', 'withdrawn', 'withdrawn_items', v_n);
end $fn$;

-- ---------- G. 權限：只給 service_role ----------
alter table public.upload_documents enable row level security;
revoke all on table public.upload_documents from public, anon, authenticated;
revoke all on table public.upload_documents from service_role;
grant select, insert, update on table public.upload_documents to service_role;
revoke all on function public.upload_documents_guard() from public, anon, authenticated;
revoke all on function public.upload_check_owner(uuid, uuid) from public, anon, authenticated;
grant execute on function public.upload_check_owner(uuid, uuid) to service_role;
do $g$
declare f text;
begin
  foreach f in array array['public.upload_update_draft(bigint, uuid, jsonb)','public.upload_withdraw_draft(bigint, uuid)',
                           'public.upload_submit_document(bigint, uuid, text)','public.upload_withdraw_document(bigint, uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $g$;

-- ---------- 自檢（任一不符即整份撤銷） ----------
do $chk$
declare
  b record;
  r text;
  f text;
begin
  select * into b from v_before;
  if (select count(*) from public.solutions) <> b.solutions_n
     or (select count(*) from public.cases) <> b.cases_n
     or (select count(*) from public.companies) <> b.companies_n
     or (select count(*) from public.usage_logs) <> b.usage_n
     or (select count(*) from public.upload_submissions) <> b.sub_n then
    raise exception '自檢失敗：既有資料筆數改變';
  end if;
  if (select md5(coalesce(string_agg(t::text, '|' order by submission_id), ''))
        from (select submission_id, kind, payload, source_url, source_note, external_use, submitted_by, submitted_email,
                     submitted_at, status, match_result, match_checked_at, review_payload, reviewed_by, reviewed_email,
                     reviewed_at, review_note, approved_ids from public.upload_submissions) t)
     is distinct from b.sub_md5 then
    raise exception '自檢失敗：既有上傳資料內容改變';
  end if;
  if exists (select 1 from public.upload_submissions where document_id is not null or status <> 'pending') then
    raise exception '自檢失敗：既有上傳資料的卷宗或狀態改變';
  end if;
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r, 'public.upload_documents', 'select,insert,update,delete') then
      raise exception '自檢失敗：% 仍有 upload_documents 權限', r;
    end if;
    foreach f in array array['public.upload_update_draft(bigint, uuid, jsonb)','public.upload_withdraw_draft(bigint, uuid)',
                             'public.upload_submit_document(bigint, uuid, text)','public.upload_withdraw_document(bigint, uuid)',
                             'public.upload_check_owner(uuid, uuid)'] loop
      if has_function_privilege(r, f, 'execute') then raise exception '自檢失敗：% 可執行 %', r, f; end if;
    end loop;
  end loop;
  if has_table_privilege('service_role', 'public.upload_documents', 'delete') then
    raise exception '自檢失敗：service_role 不應有 upload_documents 刪除權限';
  end if;
  if not has_table_privilege('service_role', 'public.upload_documents', 'select,insert,update')
     or not has_function_privilege('service_role', 'public.upload_submit_document(bigint, uuid, text)', 'execute') then
    raise exception '自檢失敗：service_role 缺少必要權限';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.upload_documents'::regclass) then
    raise exception '自檢失敗：upload_documents 未開啟 RLS';
  end if;
  if (select count(*) from pg_trigger where tgrelid = 'public.upload_documents'::regclass and not tgisinternal) <> 2
     or (select count(*) from pg_trigger where tgrelid = 'public.upload_submissions'::regclass and not tgisinternal) <> 2 then
    raise exception '自檢失敗：觸發器數量不符';
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.usage_logs'::regclass
                          and conname = 'usage_logs_action_check')) not like '%upload_extract%' then
    raise exception '自檢失敗：usage_logs_action_check 未包含 upload_extract';
  end if;
  raise notice '自檢通過：方案 % 案例 % 公司 % 計量 % 既有上傳 % 筆（內容不變）；新表權限僅 service_role',
    b.solutions_n, b.cases_n, b.companies_n, b.usage_n, b.sub_n;
end $chk$;

commit;
