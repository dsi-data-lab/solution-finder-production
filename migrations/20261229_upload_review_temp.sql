-- ============================================================
-- 同仁上傳 PR-U4a：temp 表（交接給每日批次）＋核准改為只寫 temp 表
-- 日期：2026-12-29（草稿，PPC 於 Supabase SQL Editor 一次執行整份；單一交易，任一檢查失敗即整份撤銷）
-- 設計：Project `claude/design_upload_u4_temp_2026-12-28.md` v0.1（12/28 PPC、崇惟定案：正式表一天只寫一次，由崇惟的批次寫入）
-- 前提：U1（20261222_upload_documents.sql）已執行
-- 變更：
--   1. 新表 upload_temp_companies／upload_temp_solutions／upload_temp_cases（欄位與正式表同名）
--   2. temp 表觸發器：不可刪除；核准後內容不可改，只有 import_* 欄位可改（給批次回寫）
--   3. upload_approve() 改寫：檢查＋解析卷宗內引用（c1、s1）→ 寫 temp 表；不再寫 companies／solutions／cases／solution_status_log
--   4. upload_reject() 不變
-- 原則：
--   - 正式表只有崇惟的批次會寫；本 migration 不碰正式表的資料與結構
--   - temp 表只給 service_role；anon、authenticated、PUBLIC 一律無權限
--   - 核准時就把資料檢查好、引用換成正式編號，批次不用懂 c1／s1
-- 預期：新表 3、觸發器 6（每表 2）、函式 1 新增（upload_temp_guard）＋1 改寫（upload_approve）；
--       companies／solutions／cases／solution_status_log／upload_submissions／upload_documents 筆數不變
-- ============================================================

begin;

-- ---------- 前置檢查 ----------
do $pre$
begin
  if to_regclass('public.upload_documents') is null then
    raise exception '前置檢查失敗：upload_documents 不存在（U1 尚未執行），已中止';
  end if;
  if to_regclass('public.upload_temp_companies') is not null
     or to_regclass('public.upload_temp_solutions') is not null
     or to_regclass('public.upload_temp_cases') is not null then
    raise exception '前置檢查失敗：temp 表已存在（可能已執行過），已中止';
  end if;
  if to_regprocedure('public.upload_approve(bigint, uuid, jsonb, text)') is null then
    raise exception '前置檢查失敗：upload_approve(bigint, uuid, jsonb, text) 不存在，已中止';
  end if;
  if to_regclass('public.upload_solution_id_seq') is null then
    raise exception '前置檢查失敗：upload_solution_id_seq 不存在，已中止';
  end if;
  if (select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid
      where (t.typname = 'case_type_t' and e.enumlabel in ('輔導規劃','實績案例'))
         or (t.typname = 'outcome_status_t' and e.enumlabel in ('實際成效','預期成效'))) <> 4 then
    raise exception '前置檢查失敗：cases 列舉值與 2026-12-07 不符，已中止';
  end if;
end $pre$;

create temp table v_before on commit drop as
select (select count(*) from public.solutions) as solutions_n,
       (select count(*) from public.cases) as cases_n,
       (select count(*) from public.companies) as companies_n,
       (select count(*) from public.solution_status_log) as log_n,
       (select count(*) from public.upload_submissions) as subs_n,
       (select count(*) from public.upload_documents) as docs_n,
       (select count(*) from public.upload_submissions where status = 'pending') as pending_n;

-- ---------- A. temp 表 ----------
-- 共同欄位：submission_id（追溯）、document_id、來源、核准者；import_* 由批次回寫
create table public.upload_temp_companies (
  temp_id          bigint generated always as identity primary key,
  submission_id    bigint      not null unique references public.upload_submissions (submission_id),
  document_id      bigint      not null references public.upload_documents (document_id),
  company_id       text        not null check (company_id ~ '^[0-9]{8}$'),
  company_name     text        not null check (btrim(company_name) <> ''),
  website_url      text,
  city             text,
  data_source      text        not null default '同仁上傳',
  note             text        not null,
  source_url       text,
  uploaded_email   text        not null,
  approved_by      uuid        not null,
  approved_email   text        not null,
  approved_at      timestamptz not null default now(),
  import_status    text        not null default 'queued' check (import_status in ('queued','imported','failed')),
  import_batch_id  text,
  imported_at      timestamptz,
  import_error     text,
  imported_ref     text,
  constraint upload_temp_companies_import_consistent check (
       (import_status = 'queued')
    or (import_status = 'imported' and imported_at is not null and import_batch_id is not null)
    or (import_status = 'failed' and coalesce(btrim(import_error), '') <> '' and import_batch_id is not null))
);
-- 同一統編只會排隊一次（失敗的不算，可重新核准別份）
create unique index upload_temp_companies_company_uq on public.upload_temp_companies (company_id)
  where import_status <> 'failed';
create index upload_temp_companies_status_idx on public.upload_temp_companies (import_status, approved_at);

create table public.upload_temp_solutions (
  temp_id            bigint generated always as identity primary key,
  submission_id      bigint      not null unique references public.upload_submissions (submission_id),
  document_id        bigint      not null references public.upload_documents (document_id),
  solution_id        text        not null unique check (solution_id ~ '^SOL-UP-[0-9]{4,}$'),
  company_id         text        not null check (company_id ~ '^[0-9]{8}$'),
  solution_name      text        not null check (btrim(solution_name) <> ''),
  description        text        not null check (btrim(description) <> ''),
  industry_category  text        not null,
  has_ai             boolean     not null,
  target_industry    text[],
  website_url        text,
  external_use       text        not null check (external_use in ('allowed','internal_only')),
  program_type       text        not null default '同仁上傳',
  data_source        text        not null default '同仁上傳',
  record_status      text        not null default '正常',
  has_award          boolean     not null default false,
  has_certification  boolean     not null default false,
  status_log_reason  text        not null,
  source_url         text,
  uploaded_email     text        not null,
  approved_by        uuid        not null,
  approved_email     text        not null,
  approved_at        timestamptz not null default now(),
  import_status      text        not null default 'queued' check (import_status in ('queued','imported','failed')),
  import_batch_id    text,
  imported_at        timestamptz,
  import_error       text,
  imported_ref       text,
  constraint upload_temp_solutions_import_consistent check (
       (import_status = 'queued')
    or (import_status = 'imported' and imported_at is not null and import_batch_id is not null)
    or (import_status = 'failed' and coalesce(btrim(import_error), '') <> '' and import_batch_id is not null))
);
create index upload_temp_solutions_status_idx on public.upload_temp_solutions (import_status, approved_at);

create table public.upload_temp_cases (
  temp_id                     bigint generated always as identity primary key,
  submission_id               bigint      not null unique references public.upload_submissions (submission_id),
  document_id                 bigint      not null references public.upload_documents (document_id),
  case_name                   text        not null check (btrim(case_name) <> ''),
  case_type                   public.case_type_t      not null,
  outcome_status              public.outcome_status_t not null,
  case_relationship_type      text        not null check (case_relationship_type in ('媒合案例','客戶案例','廠商案例')),
  industry                    text        not null check (btrim(industry) <> ''),
  pain_points                 text        not null,
  diagnosis                   text        not null,
  resistance                  text        not null,
  resolution                  text        not null,
  outcome                     text        not null,
  linked_company_id           text        check (linked_company_id ~ '^[0-9]{8}$'),
  company_real_name           text        not null check (btrim(company_real_name) <> ''),
  company_display_name        text        not null,
  provider_linked_company_id  text        check (provider_linked_company_id ~ '^[0-9]{8}$'),
  solution_vendor             text,
  solution_ids                text[]      not null default '{}',
  confidentiality             text        not null default '公開',
  is_real                     boolean     not null default true,
  external_use                text        not null check (external_use in ('allowed','internal_only')),
  source_url                  text,
  uploaded_email              text        not null,
  approved_by                 uuid        not null,
  approved_email              text        not null,
  approved_at                 timestamptz not null default now(),
  import_status               text        not null default 'queued' check (import_status in ('queued','imported','failed')),
  import_batch_id             text,
  imported_at                 timestamptz,
  import_error                text,
  imported_ref                text,
  constraint upload_temp_cases_import_consistent check (
       (import_status = 'queued')
    or (import_status = 'imported' and imported_at is not null and import_batch_id is not null)
    or (import_status = 'failed' and coalesce(btrim(import_error), '') <> '' and import_batch_id is not null))
);
create index upload_temp_cases_status_idx on public.upload_temp_cases (import_status, approved_at);

comment on table public.upload_temp_companies is '同仁上傳 → 正式表的交接表（公司）。核准時由 upload_approve() 寫入，只放「要新建」的公司；每日批次寫進 companies 後回寫 import_*。欄位與 companies 同名（website_url、city 待崇惟確認）。';
comment on table public.upload_temp_solutions is '同仁上傳 → 正式表的交接表（方案）。solution_id 核准時就給定（SOL-UP-xxxx），批次照抄；company_id 必定已在 companies 或 upload_temp_companies（批次先寫公司）。status_log_reason 供批次寫 solution_status_log（新增_同仁上傳）。';
comment on table public.upload_temp_cases is '同仁上傳 → 正式表的交接表（案例）。solution_ids＝案例用到的方案編號（cases 目前沒有對應欄位，待崇惟決定放哪）；imported_ref 回寫 case_id。';
comment on column public.upload_temp_cases.diagnosis is '可為空字串：原文沒寫時 AI 留空、審核者也可不補（2026-12-29 起放寬，12/07 版要求必填）。';
comment on column public.upload_temp_cases.resistance is '可為空字串，同 diagnosis。';

-- 回寫欄位說明（三張表相同）
do $cm$
declare t text;
begin
  foreach t in array array['upload_temp_companies','upload_temp_solutions','upload_temp_cases'] loop
    execute format('comment on column public.%I.import_status is %L', t,
      'queued＝等批次；imported＝已寫入正式表；failed＝批次寫入失敗（import_error 記原因）。批次只撈 queued；failed 可改回 queued 重跑。');
    execute format('comment on column public.%I.import_batch_id is %L', t, '哪一批處理的，例如 20261230-0200（批次回寫）。');
    execute format('comment on column public.%I.imported_ref is %L', t, '寫入後的正式編號：公司＝統編、方案＝solution_id、案例＝case_id（批次回寫）。');
  end loop;
end $cm$;

-- ---------- B. temp 表觸發器：不可刪除；只有 import_* 可改 ----------
create or replace function public.upload_temp_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_import text[] := array['import_status','import_batch_id','imported_at','import_error','imported_ref'];
begin
  if tg_op = 'DELETE' then
    raise exception '% 不可刪除（temp_id %）', tg_table_name, old.temp_id;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(current_setting('app.upload_review', true), '') <> 'on' then
      raise exception '% 只能由 upload_approve() 寫入', tg_table_name;
    end if;
    new.approved_at := now();
    new.import_status := 'queued';
    new.import_batch_id := null; new.imported_at := null; new.import_error := null; new.imported_ref := null;
    return new;
  end if;
  -- UPDATE：核准內容不可改
  if (to_jsonb(new) - v_import) is distinct from (to_jsonb(old) - v_import) then
    raise exception '% 的核准內容不可修改，只能回寫 import_* 欄位（temp_id %）', tg_table_name, old.temp_id;
  end if;
  if old.import_status = 'imported' and new.import_status <> 'imported' then
    raise exception '% 已寫入正式表，不可改回 %（temp_id %）', tg_table_name, new.import_status, old.temp_id;
  end if;
  return new;
end $fn$;

do $tg$
declare t text;
begin
  foreach t in array array['upload_temp_companies','upload_temp_solutions','upload_temp_cases'] loop
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.upload_temp_guard()',
                   t || '_guard_ins_upd', t);
    execute format('create trigger %I before delete on public.%I for each row execute function public.upload_temp_guard()',
                   t || '_guard_del', t);
  end loop;
end $tg$;

-- ---------- C. 核准：檢查、解析卷宗內引用、寫 temp 表（不寫正式表） ----------
-- 依類型：
--   company：沒有統編 → 只標核准、不建公司（當作案例的導入企業名稱參考）；
--            統編已在 companies 或已排隊 → 只標核准；統編是新的 → 只限 super，寫 upload_temp_companies
--   solution：提供公司＝payload.company_id，或 company_ref 指到同卷宗的公司（要先核准）；寫 upload_temp_solutions
--   case：導入企業、提供廠商同上（沒統編就只記名稱）；用到的方案＝同卷宗已核准的方案；寫 upload_temp_cases
--   award：目前不收錄，不可核准
drop function public.upload_approve(bigint, uuid, jsonb, text);
create function public.upload_approve(
  p_submission_id bigint, p_reviewer uuid, p_review jsonb default '{}'::jsonb, p_note text default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  s        public.upload_submissions%rowtype;
  r        public.upload_submissions%rowtype;
  v_role   text;
  v_email  text;
  f        jsonb;
  v_ids    text[] := '{}';
  v_cid    text;
  v_name   text;
  v_cats   text[];
  v_bad    text;
  v_sol    text;
  v_sols   text[] := '{}';
  v_adopt  text;
  v_adname text;
  v_prov   text;
  v_vendor text;
  v_ref    text;
  v_temp   bigint;
  v_review jsonb := coalesce(p_review, '{}'::jsonb);
begin
  if jsonb_typeof(v_review) <> 'object' then
    raise exception '審核內容格式錯誤（須為 JSON 物件）';
  end if;

  select * into s from public.upload_submissions where submission_id = p_submission_id for update;
  if not found then raise exception '找不到上傳編號 %', p_submission_id; end if;
  if s.status <> 'pending' then raise exception '上傳編號 % 不是待審核（%）', p_submission_id, s.status; end if;
  if s.document_id is null then
    raise exception '上傳編號 % 是 12/22 前的單筆上傳，請退回後改用卷宗上傳', p_submission_id;
  end if;

  select role, email into v_role, v_email from public.user_roles where user_id = p_reviewer and is_active;
  if v_role is null or v_role not in ('super','admin') then
    raise exception '無審核權限（需啟用中的 super 或 admin）';
  end if;
  if s.submitted_by = p_reviewer and v_role <> 'super' then
    raise exception '不可審核自己上傳的資料';
  end if;

  f := s.payload || v_review;
  perform set_config('app.upload_review', 'on', true);

  if s.kind = 'award' then
    raise exception '獎項目前不收錄，請退回';

  elsif s.kind = 'company' then
    v_cid := nullif(btrim(f->>'company_id'), '');
    v_name := nullif(btrim(f->>'company_name'), '');
    if v_name is null then raise exception '缺公司名稱'; end if;
    if v_cid is not null then
      if v_cid !~ '^[0-9]{8}$' then raise exception '統編須為 8 碼數字：%', v_cid; end if;
      if not exists (select 1 from public.companies where company_id = v_cid)
         and not exists (select 1 from public.upload_temp_companies where company_id = v_cid and import_status <> 'failed') then
        if v_role <> 'super' then raise exception '新建公司需由 super 核准'; end if;
        insert into public.upload_temp_companies (
          submission_id, document_id, company_id, company_name, website_url, city, note,
          source_url, uploaded_email, approved_by, approved_email)
        values (s.submission_id, s.document_id, v_cid, v_name,
          nullif(btrim(f->>'website_url'), ''), nullif(btrim(f->>'city'), ''),
          format('上傳編號 %s 核准時新建；核准者 %s', s.submission_id, v_email),
          s.source_url, s.submitted_email, p_reviewer, v_email)
        returning temp_id into v_temp;
        v_ids := array['temp_company:' || v_temp];
      end if;
    end if;

  elsif s.kind = 'solution' then
    v_cid := nullif(btrim(f->>'company_id'), '');
    v_ref := nullif(btrim(f->>'company_ref'), '');
    if v_cid is null and v_ref is not null then
      select * into r from public.upload_submissions
       where document_id = s.document_id and temp_ref = v_ref and kind = 'company';
      if not found then raise exception '提供公司 % 不在這份卷宗', v_ref; end if;
      if r.status <> 'approved' then raise exception '提供公司 % 還沒核准（%），請先核准公司', v_ref, r.status; end if;
      v_cid := nullif(btrim((r.payload || coalesce(r.review_payload, '{}'::jsonb))->>'company_id'), '');
    end if;
    if v_cid is null then raise exception '方案需要提供公司的統編'; end if;
    if not exists (select 1 from public.companies where company_id = v_cid)
       and not exists (select 1 from public.upload_temp_companies where company_id = v_cid and import_status <> 'failed') then
      raise exception '提供公司統編 % 不在資料庫，也不在待建立的公司裡', v_cid;
    end if;
    if coalesce(btrim(f->>'solution_name'), '') = '' then raise exception '缺方案名稱'; end if;
    if coalesce(btrim(f->>'description'), '') = '' then raise exception '缺方案說明'; end if;
    if jsonb_typeof(f->'has_ai') is distinct from 'boolean' then raise exception '有沒有用到 AI 須為是或否'; end if;
    select array_agg(btrim(x)) into v_cats
    from unnest(string_to_array(coalesce(f->>'industry_category', ''), ',')) x where btrim(x) <> '';
    if v_cats is null then raise exception '缺服務類別'; end if;
    if array_length(v_cats, 1) > 2 then raise exception '服務類別最多 2 類'; end if;
    select string_agg(c, '、') into v_bad from unnest(v_cats) c
     where c not in ('銷售管理','行銷推廣','生產物流','協作辦公','人力資源','資安合規','研發創新','醫療照護','暫無法分類');
    if v_bad is not null then raise exception '服務類別不在 9 類內：%', v_bad; end if;
    if s.external_use is null then raise exception '缺對外用途'; end if;

    v_sol := 'SOL-UP-' || lpad(nextval('public.upload_solution_id_seq')::text, 4, '0');
    insert into public.upload_temp_solutions (
      submission_id, document_id, solution_id, company_id, solution_name, description, industry_category, has_ai,
      target_industry, website_url, external_use, status_log_reason, source_url, uploaded_email, approved_by, approved_email)
    values (s.submission_id, s.document_id, v_sol, v_cid, btrim(f->>'solution_name'), btrim(f->>'description'),
      array_to_string(v_cats, ','), (f->>'has_ai')::boolean,
      case when jsonb_typeof(f->'target_industry') = 'array'
           then array(select btrim(x) from jsonb_array_elements_text(f->'target_industry') x where btrim(x) <> '') end,
      nullif(btrim(f->>'website_url'), ''), s.external_use,
      format('上傳編號 %s；上傳者 %s；核准者 %s；來源 %s', s.submission_id, s.submitted_email, v_email,
             coalesce(nullif(btrim(s.source_url), ''), s.source_note)),
      s.source_url, s.submitted_email, p_reviewer, v_email);
    v_ids := array[v_sol];

  else  -- case
    if coalesce(btrim(f->>'case_name'), '') = '' then raise exception '缺案例名稱'; end if;
    if coalesce(btrim(f->>'industry'), '') = '' then raise exception '缺產業'; end if;
    if coalesce(f->>'case_type', '') not in ('輔導規劃','實績案例') then
      raise exception '請選案例類型（輔導規劃或實績案例）'; end if;
    if coalesce(f->>'outcome_status', '') not in ('實際成效','預期成效') then
      raise exception '請選成效狀態（實際成效或預期成效）'; end if;
    if coalesce(f->>'case_relationship_type', '') not in ('媒合案例','客戶案例','廠商案例') then
      raise exception '請選案例關係（媒合案例、客戶案例或廠商案例）'; end if;
    select string_agg(k, '、') into v_bad
    from unnest(array['pain_points','resolution','outcome']) k where coalesce(btrim(f->>k), '') = '';
    if v_bad is not null then raise exception '案例必填欄位未補完：%', v_bad; end if;
    if s.external_use is null then raise exception '缺對外用途'; end if;

    -- 導入企業：統編（直接填或從 adopter_ref 帶）有就要存在；沒有統編就要有名稱
    v_adopt := nullif(btrim(f->>'linked_company_id'), '');
    v_adname := nullif(btrim(f->>'company_real_name'), '');
    v_ref := nullif(btrim(f->>'adopter_ref'), '');
    if v_adopt is null and v_ref is not null then
      select * into r from public.upload_submissions
       where document_id = s.document_id and temp_ref = v_ref and kind = 'company';
      if found and r.status = 'approved' then
        v_adopt := nullif(btrim((r.payload || coalesce(r.review_payload, '{}'::jsonb))->>'company_id'), '');
        v_adname := coalesce(v_adname, nullif(btrim((r.payload || coalesce(r.review_payload, '{}'::jsonb))->>'company_name'), ''));
      end if;
    end if;
    if v_adopt is not null then
      if v_adopt !~ '^[0-9]{8}$' then raise exception '導入企業統編須為 8 碼數字：%', v_adopt; end if;
      if not exists (select 1 from public.companies where company_id = v_adopt)
         and not exists (select 1 from public.upload_temp_companies where company_id = v_adopt and import_status <> 'failed') then
        raise exception '導入企業統編 % 不在資料庫（不在資料庫者只填名稱）', v_adopt;
      end if;
      v_adname := coalesce(v_adname, (select company_name from public.companies where company_id = v_adopt),
                           (select company_name from public.upload_temp_companies where company_id = v_adopt and import_status <> 'failed'));
    end if;
    if v_adname is null then raise exception '缺導入企業（統編或名稱擇一）'; end if;

    -- 提供廠商：同上，可空
    v_prov := nullif(btrim(f->>'provider_linked_company_id'), '');
    v_vendor := nullif(btrim(f->>'solution_vendor'), '');
    v_ref := nullif(btrim(f->>'provider_ref'), '');
    if v_prov is null and v_ref is not null then
      select * into r from public.upload_submissions
       where document_id = s.document_id and temp_ref = v_ref and kind = 'company';
      if found and r.status = 'approved' then
        v_prov := nullif(btrim((r.payload || coalesce(r.review_payload, '{}'::jsonb))->>'company_id'), '');
        v_vendor := coalesce(v_vendor, nullif(btrim((r.payload || coalesce(r.review_payload, '{}'::jsonb))->>'company_name'), ''));
      end if;
    end if;
    if v_prov is not null then
      if v_prov !~ '^[0-9]{8}$' then raise exception '提供廠商統編須為 8 碼數字：%', v_prov; end if;
      if not exists (select 1 from public.companies where company_id = v_prov)
         and not exists (select 1 from public.upload_temp_companies where company_id = v_prov and import_status <> 'failed') then
        raise exception '提供廠商統編 % 不在資料庫，也不在待建立的公司裡', v_prov;
      end if;
    end if;

    -- 用到的方案：同卷宗、已核准的方案 → SOL-UP 編號；退回的略過；還沒審的要先審
    if jsonb_typeof(f->'solution_refs') = 'array' then
      for v_ref in select jsonb_array_elements_text(f->'solution_refs') loop
        select * into r from public.upload_submissions
         where document_id = s.document_id and temp_ref = v_ref and kind = 'solution';
        if not found or r.status in ('rejected','withdrawn') then continue; end if;
        if r.status <> 'approved' then raise exception '用到的方案 % 還沒審核，請先審方案', v_ref; end if;
        select solution_id into v_sol from public.upload_temp_solutions where submission_id = r.submission_id;
        if v_sol is not null then v_sols := v_sols || v_sol; end if;
      end loop;
    end if;

    insert into public.upload_temp_cases (
      submission_id, document_id, case_name, case_type, outcome_status, case_relationship_type, industry,
      pain_points, diagnosis, resistance, resolution, outcome,
      linked_company_id, company_real_name, company_display_name, provider_linked_company_id, solution_vendor, solution_ids,
      external_use, source_url, uploaded_email, approved_by, approved_email)
    values (s.submission_id, s.document_id, btrim(f->>'case_name'),
      (f->>'case_type')::public.case_type_t, (f->>'outcome_status')::public.outcome_status_t,
      f->>'case_relationship_type', btrim(f->>'industry'),
      btrim(f->>'pain_points'), coalesce(btrim(f->>'diagnosis'), ''), coalesce(btrim(f->>'resistance'), ''),
      btrim(f->>'resolution'), btrim(f->>'outcome'),
      v_adopt, v_adname, v_adname, v_prov, v_vendor, v_sols,
      s.external_use, s.source_url, s.submitted_email, p_reviewer, v_email)
    returning temp_id into v_temp;
    v_ids := array['temp_case:' || v_temp];
  end if;

  update public.upload_submissions
     set status = 'approved', review_payload = v_review, reviewed_by = p_reviewer, reviewed_email = v_email,
         reviewed_at = now(), review_note = nullif(btrim(p_note), ''), approved_ids = v_ids
   where submission_id = p_submission_id;

  return jsonb_build_object('submission_id', p_submission_id, 'kind', s.kind, 'approved_ids', to_jsonb(v_ids));
end $fn$;
comment on function public.upload_approve(bigint, uuid, jsonb, text) is
  '核准一筆送審資料（2026-12-29 起只寫 temp 表，不寫正式表）。審核者身分由 API 驗證後傳入，函式再查 user_roles。';

-- ---------- D. 權限：只給 service_role ----------
do $gr$
declare t text;
begin
  foreach t in array array['upload_temp_companies','upload_temp_solutions','upload_temp_cases'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select, insert, update on table public.%I to service_role', t);
  end loop;
end $gr$;
revoke all on function public.upload_temp_guard() from public, anon, authenticated;
revoke all on function public.upload_approve(bigint, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.upload_approve(bigint, uuid, jsonb, text) to service_role;

-- ---------- 自檢（任一不符即整份撤銷） ----------
do $chk$
declare
  b record;
  t text;
  r text;
begin
  select * into b from v_before;
  if (select count(*) from public.solutions) <> b.solutions_n
     or (select count(*) from public.cases) <> b.cases_n
     or (select count(*) from public.companies) <> b.companies_n
     or (select count(*) from public.solution_status_log) <> b.log_n
     or (select count(*) from public.upload_submissions) <> b.subs_n
     or (select count(*) from public.upload_documents) <> b.docs_n
     or (select count(*) from public.upload_submissions where status = 'pending') <> b.pending_n then
    raise exception '自檢失敗：既有資料筆數改變';
  end if;
  foreach t in array array['upload_temp_companies','upload_temp_solutions','upload_temp_cases'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception '自檢失敗：% 未開啟 RLS', t;
    end if;
    foreach r in array array['anon','authenticated'] loop
      if has_table_privilege(r, 'public.' || t, 'select,insert,update,delete') then
        raise exception '自檢失敗：% 仍有 % 的權限', r, t;
      end if;
    end loop;
    if has_table_privilege('service_role', 'public.' || t, 'delete')
       or not has_table_privilege('service_role', 'public.' || t, 'select,insert,update') then
      raise exception '自檢失敗：service_role 對 % 的權限不對', t;
    end if;
    if (select count(*) from pg_trigger where tgrelid = ('public.' || t)::regclass and not tgisinternal) <> 2 then
      raise exception '自檢失敗：% 的觸發器數量不是 2', t;
    end if;
  end loop;
  foreach r in array array['anon','authenticated'] loop
    if has_function_privilege(r, 'public.upload_approve(bigint, uuid, jsonb, text)', 'execute') then
      raise exception '自檢失敗：% 仍可執行 upload_approve', r;
    end if;
  end loop;
  if not has_function_privilege('service_role', 'public.upload_approve(bigint, uuid, jsonb, text)', 'execute') then
    raise exception '自檢失敗：service_role 不能執行 upload_approve';
  end if;
  if pg_get_functiondef('public.upload_approve(bigint, uuid, jsonb, text)'::regprocedure) ~ 'insert into public\.(solutions|cases|companies|solution_status_log)' then
    raise exception '自檢失敗：新版 upload_approve 仍會寫正式表';
  end if;
  raise notice '自檢通過：temp 表 3 張（RLS 開、僅 service_role）、觸發器 6；正式表與上傳表筆數不變（方案 % 案例 % 公司 % 待審 %）',
    b.solutions_n, b.cases_n, b.companies_n, b.pending_n;
end $chk$;

commit;
