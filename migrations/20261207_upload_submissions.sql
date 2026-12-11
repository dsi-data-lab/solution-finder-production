-- ============================================================
-- 同仁上傳 MVP PR①：暫存表 upload_submissions、防竄改觸發器、核准／退回函式；正式表新增 external_use
-- 日期：2026-12-07 執行（PPC 於 Supabase SQL Editor 一次執行整份；單一交易，任一檢查失敗即整份撤銷）
-- 執行前備份：backup_20261207.sql（6.98 MB，OneDrive 副本雜湊一致）
-- 執行後驗證：solutions 2489／external_use=unconfirmed 2489；cases 115／115；anon 無暫存表與函式權限；usage_logs_action_check 含 upload_submit
-- 設計：Project `claude/design_upload_mvp_2026-12-07.md` v0.1
-- 12/07 決策：方案＋案例；super＋admin 審核；只收公開資訊（來源必填）；對外用途每筆勾選；
--             核准時寫 solution_status_log；新建公司只限 super；external_use 進正式表，既有資料預設 unconfirmed
-- 原則：
--   1. 上傳內容（payload、來源、對外用途、上傳者、時間）寫入後永不修改；審核者補充另存 review_payload
--   2. 離開 pending 後整列凍結；任何列都不可刪除
--   3. 核准在單一函式（單一交易）內完成：寫正式表＋留痕＋更新狀態，任一步失敗整筆撤銷
--   4. 暫存表與函式只給 service_role（伺服器端 API）；anon、authenticated、PUBLIC 一律無權限
--   5. 函式不信任前端：審核者身分由 API 驗證後傳入，函式再查 user_roles 確認啟用與角色
--   6. 審核欄位只能經由兩個函式變更；直接 UPDATE status 會被觸發器擋下
-- 預期：usage_logs.action 增加 upload_submit、upload_review 兩個值；solutions、cases 各 +1 欄 external_use（既有列全為 unconfirmed）；新表 1、序號 1、函式 4、觸發器 2；
--       solutions／cases／companies／solution_status_log／usage_logs 筆數不變
-- ============================================================

begin;

create temp table v_before on commit drop as
select (select count(*) from public.solutions) as solutions_n,
       (select count(*) from public.cases) as cases_n,
       (select count(*) from public.companies) as companies_n,
       (select count(*) from public.solution_status_log) as log_n,
       (select count(*) from public.usage_logs) as usage_n;

-- ---------- 前置檢查 ----------
do $pre$
declare
  v_missing text;
begin
  if to_regclass('public.upload_submissions') is not null then
    raise exception '前置檢查失敗：upload_submissions 已存在（可能已執行過），已中止';
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name in ('solutions','cases') and column_name = 'external_use') then
    raise exception '前置檢查失敗：solutions 或 cases 已有 external_use 欄位，已中止';
  end if;
  if exists (select 1 from public.solutions where solution_id like 'SOL-UP-%') then
    raise exception '前置檢查失敗：已有 SOL-UP- 開頭的方案編號，已中止';
  end if;

  -- 核准函式寫入的欄位必須涵蓋正式表所有「必填且無預設值」的欄位，否則執行時才會失敗
  select string_agg(table_name || '.' || column_name, '、') into v_missing
  from information_schema.columns
  where table_schema = 'public' and is_nullable = 'NO' and column_default is null
    and ((table_name = 'solutions' and column_name not in
          ('solution_id','company_id','solution_name','description','has_ai','industry_category','website_url',
           'target_industry','target_scale','program_type','data_source','has_award','has_certification',
           'record_status','created_at','updated_at'))
      or (table_name = 'cases' and column_name not in
          ('case_name','case_type','outcome_status','confidentiality','is_real','company_display_name',
           'company_real_name','linked_company_id','industry','pain_points','diagnosis','resistance','resolution',
           'outcome','provider_linked_company_id','solution_vendor','case_relationship_type','created_at','updated_at'))
      or (table_name = 'companies' and column_name not in
          ('company_id','company_name','data_source','note','created_at','updated_at'))
      or (table_name = 'solution_status_log' and column_name not in ('solution_id','status_change','reason')));
  if v_missing is not null then
    raise exception '前置檢查失敗：下列欄位必填且無預設值，核准函式未提供：%，已中止', v_missing;
  end if;

  -- 案例列舉值必須存在
  if (select count(*) from pg_enum e join pg_type t on t.oid = e.enumtypid
      where (t.typname = 'case_type_t' and e.enumlabel in ('輔導規劃','實績案例'))
         or (t.typname = 'outcome_status_t' and e.enumlabel in ('實際成效','預期成效'))
         or (t.typname = 'confidentiality_level' and e.enumlabel = '公開')) <> 5 then
    raise exception '前置檢查失敗：cases 列舉值與 2026-12-07 查詢不符，已中止';
  end if;

  if (select pg_get_constraintdef(oid) from pg_constraint
      where conrelid = 'public.usage_logs'::regclass and conname = 'usage_logs_action_check')
     is distinct from $c$CHECK ((action = ANY (ARRAY['ai_search'::text, 'ai_ask'::text, 'ai_manufacturing'::text, 'contact_view'::text])))$c$ then
    raise exception '前置檢查失敗：usage_logs_action_check 與 2026-11-24 建立時不同，已中止';
  end if;

  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                 and table_name = 'user_roles' and column_name = 'user_id') then
    raise exception '前置檢查失敗：user_roles.user_id 不存在，已中止';
  end if;
end $pre$;

-- ---------- A0. 計量帳：允許記錄上傳與審核（含失敗；detail 只放結果代碼與編號，不放上傳內容） ----------
alter table public.usage_logs drop constraint usage_logs_action_check;
alter table public.usage_logs add constraint usage_logs_action_check
  check (action in ('ai_search','ai_ask','ai_manufacturing','contact_view','upload_submit','upload_review'));
comment on column public.usage_logs.action is 'ai_search＝首頁 AI 搜尋；ai_ask＝結果頁 AI 問答；ai_manufacturing＝方案探索 AI；contact_view＝查看公司聯絡資訊；upload_submit＝同仁上傳（成功或被擋）；upload_review＝核准或退回。';
comment on column public.usage_logs.detail is '補充資訊，例如 {"company_id":"..."}；上傳類為 {"ok":false,"reason":"daily_limit","kind":"case"} 或 {"ok":true,"submission_id":12}。不得放入聯絡人內容或上傳內容。';

-- ---------- A. 正式表：external_use ----------
alter table public.solutions
  add column external_use text not null default 'unconfirmed'
  constraint solutions_external_use_check check (external_use in ('allowed','internal_only','unconfirmed'));
alter table public.cases
  add column external_use text not null default 'unconfirmed'
  constraint cases_external_use_check check (external_use in ('allowed','internal_only','unconfirmed'));
comment on column public.solutions.external_use is 'allowed＝可用於對外服務；internal_only＝僅限院內；unconfirmed＝未確認（2026-12-08 前既有資料，授權未確認）。同仁上傳者依上傳時勾選寫入。';
comment on column public.cases.external_use is '同 solutions.external_use。';

-- ---------- B. 暫存表 ----------
create table public.upload_submissions (
  submission_id    bigint generated always as identity primary key,
  kind             text        not null check (kind in ('solution','case')),
  payload          jsonb       not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 50000),
  source_url       text,
  source_note      text,
  external_use     text        not null check (external_use in ('allowed','internal_only')),
  submitted_by     uuid        not null,
  submitted_email  text        not null,
  submitted_at     timestamptz not null default now(),
  status           text        not null default 'pending' check (status in ('pending','approved','rejected')),
  match_result     jsonb,
  match_checked_at timestamptz,
  review_payload   jsonb,
  reviewed_by      uuid,
  reviewed_email   text,
  reviewed_at      timestamptz,
  review_note      text,
  approved_ids     text[],
  constraint upload_submissions_source_required
    check (coalesce(btrim(source_url), '') <> '' or coalesce(btrim(source_note), '') <> ''),
  constraint upload_submissions_review_consistent
    check ((status = 'pending' and reviewed_by is null and reviewed_at is null)
        or (status <> 'pending' and reviewed_by is not null and reviewed_at is not null)),
  constraint upload_submissions_reject_note
    check (status <> 'rejected' or coalesce(btrim(review_note), '') <> '')
);
create index upload_submissions_status_idx on public.upload_submissions (status, submitted_at);
create index upload_submissions_submitter_idx on public.upload_submissions (submitted_by, submitted_at);
comment on table public.upload_submissions is '同仁上傳暫存表（資料湖）。上傳內容永不修改；審核通過才由 upload_approve() 寫入正式表。僅 service_role 可存取。';
comment on column public.upload_submissions.payload is '原始上傳內容（JSON 物件），寫入後永不修改。';
comment on column public.upload_submissions.review_payload is '審核者補充或改判的內容；核准時以 payload || review_payload 合併（審核者的值優先）。';
comment on column public.upload_submissions.approved_ids is '核准後寫入正式表的編號：方案編號、case:<case_id>、company:<統編>。';

create sequence public.upload_solution_id_seq;
comment on sequence public.upload_solution_id_seq is '同仁上傳方案編號 SOL-UP-0001 起。';

-- ---------- C. 觸發器：新增時固定初始值與每日上限；更新時防竄改；禁止刪除 ----------
create or replace function public.upload_submissions_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
declare
  v_today int;
begin
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.submitted_at := now();
    new.match_result := null; new.match_checked_at := null;
    new.review_payload := null; new.reviewed_by := null; new.reviewed_email := null;
    new.reviewed_at := null; new.review_note := null; new.approved_ids := null;
    select count(*) into v_today from public.upload_submissions
     where submitted_by = new.submitted_by and submitted_at > now() - interval '1 day';
    if v_today >= 20 then
      raise exception '上傳次數已達每日上限（20 筆／24 小時）' using errcode = 'P0001';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if old.status <> 'pending' then
      raise exception '上傳編號 % 已審核（%），不可再修改', old.submission_id, old.status;
    end if;
    -- 審核欄位只能由 upload_approve()／upload_reject() 改（兩者在交易內設定 app.upload_review = on）
    if (new.status, new.review_payload, new.reviewed_by, new.reviewed_email, new.reviewed_at, new.review_note, new.approved_ids)
       is distinct from (old.status, old.review_payload, old.reviewed_by, old.reviewed_email, old.reviewed_at, old.review_note, old.approved_ids)
       and coalesce(current_setting('app.upload_review', true), '') <> 'on' then
      raise exception '審核狀態只能透過 upload_approve() 或 upload_reject() 變更（上傳編號 %）', old.submission_id;
    end if;
    if new.kind is distinct from old.kind or new.payload is distinct from old.payload
       or new.source_url is distinct from old.source_url or new.source_note is distinct from old.source_note
       or new.external_use is distinct from old.external_use or new.submitted_by is distinct from old.submitted_by
       or new.submitted_email is distinct from old.submitted_email or new.submitted_at is distinct from old.submitted_at then
      raise exception '上傳內容不可修改（上傳編號 %）', old.submission_id;
    end if;
    return new;
  else
    raise exception '上傳紀錄不可刪除（上傳編號 %）', old.submission_id;
  end if;
end $fn$;

create trigger upload_submissions_guard_ins_upd
  before insert or update on public.upload_submissions
  for each row execute function public.upload_submissions_guard();
create trigger upload_submissions_guard_del
  before delete on public.upload_submissions
  for each row execute function public.upload_submissions_guard();

-- ---------- D. 核准 ----------
create or replace function public.upload_approve(
  p_submission_id bigint, p_reviewer uuid, p_review jsonb default '{}'::jsonb, p_note text default null)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  s        public.upload_submissions%rowtype;
  v_role   text;
  v_email  text;
  f        jsonb;
  v_kind   text;
  v_ids    text[] := '{}';
  v_sol    text;
  v_case   int;
  v_cid    text;
  v_cats   text[];
  v_bad    text;
  v_adopt  text;
  v_adname text;
  v_prov   text;
  v_vendor text;
  v_review jsonb := coalesce(p_review, '{}'::jsonb);
begin
  if jsonb_typeof(v_review) <> 'object' then
    raise exception '審核內容格式錯誤（須為 JSON 物件）';
  end if;

  -- 鎖定該列，避免兩人同時核准同一筆
  select * into s from public.upload_submissions where submission_id = p_submission_id for update;
  if not found then raise exception '找不到上傳編號 %', p_submission_id; end if;
  if s.status <> 'pending' then raise exception '上傳編號 % 已審核（%）', p_submission_id, s.status; end if;

  select role, email into v_role, v_email from public.user_roles where user_id = p_reviewer and is_active;
  if v_role is null or v_role not in ('super','admin') then
    raise exception '無審核權限（需啟用中的 super 或 admin）';
  end if;
  if s.submitted_by = p_reviewer and v_role <> 'super' then
    raise exception '不可審核自己上傳的資料';
  end if;

  f := s.payload || v_review;
  v_kind := coalesce(v_review->>'kind', s.kind);
  if v_kind not in ('solution','case') then raise exception '類型錯誤：%', v_kind; end if;

  -- 新建提供廠商（只限 super；統編 8 碼數字；檢查碼於 PR③ 另行驗證）
  if f ? 'new_company' then
    if v_role <> 'super' then raise exception '新建公司資料需由 super 核准'; end if;
    v_cid := f->'new_company'->>'company_id';
    if v_cid is null or v_cid !~ '^[0-9]{8}$' then raise exception '新建公司的統編須為 8 碼數字：%', v_cid; end if;
    if coalesce(btrim(f->'new_company'->>'company_name'), '') = '' then raise exception '新建公司需有公司名稱'; end if;
    if exists (select 1 from public.companies where company_id = v_cid) then
      raise exception '統編 % 已存在，不可新建', v_cid;
    end if;
    insert into public.companies (company_id, company_name, data_source, note, created_at, updated_at)
    values (v_cid, btrim(f->'new_company'->>'company_name'), '同仁上傳',
            format('上傳編號 %s 核准時新建；核准者 %s', s.submission_id, v_email), now(), now());
    v_ids := v_ids || ('company:' || v_cid);
  end if;

  if v_kind = 'solution' then
    v_cid := f->>'company_id';
    if v_cid is null or not exists (select 1 from public.companies where company_id = v_cid) then
      raise exception '方案的公司統編不存在於資料庫：%', coalesce(v_cid, '(未填)');
    end if;
    if coalesce(btrim(f->>'solution_name'), '') = '' then raise exception '缺方案名稱'; end if;
    if coalesce(btrim(f->>'description'), '') = '' then raise exception '缺方案說明'; end if;
    if jsonb_typeof(f->'has_ai') is distinct from 'boolean' then raise exception '是否含 AI 須為 true 或 false'; end if;

    select array_agg(btrim(x)) into v_cats
    from unnest(string_to_array(coalesce(f->>'industry_category', ''), ',')) x where btrim(x) <> '';
    if v_cats is null then raise exception '缺服務類別'; end if;
    select string_agg(c, '、') into v_bad from unnest(v_cats) c
     where c not in ('銷售管理','行銷推廣','生產物流','協作辦公','人力資源','資安合規','研發創新','醫療照護','暫無法分類');
    if v_bad is not null then raise exception '服務類別不在 9 類內：%', v_bad; end if;

    v_sol := 'SOL-UP-' || lpad(nextval('public.upload_solution_id_seq')::text, 4, '0');
    insert into public.solutions (
      solution_id, company_id, solution_name, description, has_ai, industry_category, website_url,
      target_industry, target_scale, program_type, data_source, has_award, has_certification,
      record_status, external_use, created_at, updated_at)
    values (
      v_sol, v_cid, btrim(f->>'solution_name'), btrim(f->>'description'), (f->>'has_ai')::boolean,
      array_to_string(v_cats, ','), nullif(btrim(f->>'website_url'), ''),
      case when jsonb_typeof(f->'target_industry') = 'array'
           then array(select jsonb_array_elements_text(f->'target_industry')) end,
      case when jsonb_typeof(f->'target_scale') = 'array'
           then array(select jsonb_array_elements_text(f->'target_scale')) end,
      '同仁上傳', '同仁上傳', false, false, '正常', s.external_use, now(), now());

    insert into public.solution_status_log (solution_id, status_change, reason)
    values (v_sol, '新增_同仁上傳',
            format('上傳編號 %s；上傳者 %s；核准者 %s；來源 %s', s.submission_id, s.submitted_email, v_email,
                   coalesce(nullif(btrim(s.source_url), ''), s.source_note)));
    v_ids := v_ids || v_sol;

  else
    if coalesce(btrim(f->>'case_name'), '') = '' then raise exception '缺案例名稱'; end if;
    if coalesce(btrim(f->>'industry'), '') = '' then raise exception '缺產業'; end if;
    if coalesce(f->>'case_type', '') not in ('輔導規劃','實績案例') then
      raise exception '案例類型須為輔導規劃或實績案例'; end if;
    if coalesce(f->>'outcome_status', '') not in ('實際成效','預期成效') then
      raise exception '成效狀態須為實際成效或預期成效'; end if;
    if coalesce(f->>'case_relationship_type', '') not in ('媒合案例','客戶案例','廠商案例') then
      raise exception '案例關係類型須為媒合案例、客戶案例或廠商案例'; end if;
    select string_agg(k, '、') into v_bad
    from unnest(array['pain_points','diagnosis','resistance','resolution','outcome']) k
    where coalesce(btrim(f->>k), '') = '';
    if v_bad is not null then raise exception '案例必填長文字未補完：%', v_bad; end if;

    -- 導入企業：有統編就必須存在；沒有統編就要有名稱（不新建導入企業）
    v_adopt := nullif(btrim(f->>'linked_company_id'), '');
    v_adname := nullif(btrim(f->>'company_real_name'), '');
    if v_adopt is not null then
      select coalesce(v_adname, company_name) into v_adname from public.companies where company_id = v_adopt;
      if not found then raise exception '導入企業統編不存在於資料庫：%（不在資料庫者只填名稱）', v_adopt; end if;
    elsif v_adname is null then
      raise exception '缺導入企業（統編或名稱擇一）';
    end if;

    v_prov := nullif(btrim(f->>'provider_linked_company_id'), '');
    v_vendor := nullif(btrim(f->>'solution_vendor'), '');
    if v_prov is not null then
      select coalesce(v_vendor, company_name) into v_vendor from public.companies where company_id = v_prov;
      if not found then raise exception '提供廠商統編不存在於資料庫：%', v_prov; end if;
    end if;

    insert into public.cases (
      case_name, case_type, outcome_status, confidentiality, is_real, company_display_name, company_real_name,
      linked_company_id, industry, pain_points, diagnosis, resistance, resolution, outcome,
      provider_linked_company_id, solution_vendor, case_relationship_type, external_use, created_at, updated_at)
    values (
      btrim(f->>'case_name'), (f->>'case_type')::public.case_type_t, (f->>'outcome_status')::public.outcome_status_t,
      '公開', true, v_adname, v_adname, v_adopt, btrim(f->>'industry'),
      btrim(f->>'pain_points'), btrim(f->>'diagnosis'), btrim(f->>'resistance'), btrim(f->>'resolution'),
      btrim(f->>'outcome'), v_prov, v_vendor, f->>'case_relationship_type', s.external_use, now(), now())
    returning case_id into v_case;
    v_ids := v_ids || ('case:' || v_case);
  end if;

  perform set_config('app.upload_review', 'on', true);
  update public.upload_submissions
     set status = 'approved', review_payload = v_review, reviewed_by = p_reviewer, reviewed_email = v_email,
         reviewed_at = now(), review_note = nullif(btrim(p_note), ''), approved_ids = v_ids
   where submission_id = p_submission_id;

  return jsonb_build_object('submission_id', p_submission_id, 'kind', v_kind, 'approved_ids', to_jsonb(v_ids));
end $fn$;

-- ---------- E. 退回 ----------
create or replace function public.upload_reject(p_submission_id bigint, p_reviewer uuid, p_note text)
returns jsonb language plpgsql set search_path = public, pg_temp as $fn$
declare
  s       public.upload_submissions%rowtype;
  v_role  text;
  v_email text;
begin
  if coalesce(btrim(p_note), '') = '' then raise exception '退回需填寫原因'; end if;
  select * into s from public.upload_submissions where submission_id = p_submission_id for update;
  if not found then raise exception '找不到上傳編號 %', p_submission_id; end if;
  if s.status <> 'pending' then raise exception '上傳編號 % 已審核（%）', p_submission_id, s.status; end if;
  select role, email into v_role, v_email from public.user_roles where user_id = p_reviewer and is_active;
  if v_role is null or v_role not in ('super','admin') then
    raise exception '無審核權限（需啟用中的 super 或 admin）';
  end if;
  perform set_config('app.upload_review', 'on', true);
  update public.upload_submissions
     set status = 'rejected', reviewed_by = p_reviewer, reviewed_email = v_email,
         reviewed_at = now(), review_note = btrim(p_note)
   where submission_id = p_submission_id;
  return jsonb_build_object('submission_id', p_submission_id, 'status', 'rejected');
end $fn$;

-- ---------- F. 權限：只給 service_role ----------
alter table public.upload_submissions enable row level security;
revoke all on table public.upload_submissions from public, anon, authenticated;
revoke all on table public.upload_submissions from service_role;
grant select, insert, update on table public.upload_submissions to service_role;
revoke all on sequence public.upload_solution_id_seq from public, anon, authenticated;
grant usage on sequence public.upload_solution_id_seq to service_role;
revoke all on function public.upload_submissions_guard() from public, anon, authenticated;
revoke all on function public.upload_approve(bigint, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.upload_reject(bigint, uuid, text) from public, anon, authenticated;
grant execute on function public.upload_approve(bigint, uuid, jsonb, text) to service_role;
grant execute on function public.upload_reject(bigint, uuid, text) to service_role;

-- ---------- 自檢（任一不符即整份撤銷） ----------
do $chk$
declare
  b record;
  r text;
begin
  select * into b from v_before;
  if (select count(*) from public.solutions) <> b.solutions_n
     or (select count(*) from public.cases) <> b.cases_n
     or (select count(*) from public.companies) <> b.companies_n
     or (select count(*) from public.solution_status_log) <> b.log_n
     or (select count(*) from public.usage_logs) <> b.usage_n then
    raise exception '自檢失敗：既有資料筆數改變';
  end if;
  if exists (select 1 from public.solutions where external_use <> 'unconfirmed')
     or exists (select 1 from public.cases where external_use <> 'unconfirmed') then
    raise exception '自檢失敗：既有資料的 external_use 不是 unconfirmed';
  end if;
  foreach r in array array['anon','authenticated'] loop
    if has_table_privilege(r, 'public.upload_submissions', 'select,insert,update,delete')
       or has_sequence_privilege(r, 'public.upload_solution_id_seq', 'usage')
       or has_function_privilege(r, 'public.upload_approve(bigint, uuid, jsonb, text)', 'execute')
       or has_function_privilege(r, 'public.upload_reject(bigint, uuid, text)', 'execute') then
      raise exception '自檢失敗：% 仍有暫存表、序號或函式權限', r;
    end if;
  end loop;
  if has_table_privilege('service_role', 'public.upload_submissions', 'delete') then
    raise exception '自檢失敗：service_role 不應有刪除權限';
  end if;
  if not (has_table_privilege('service_role', 'public.upload_submissions', 'select,insert,update')
          and has_function_privilege('service_role', 'public.upload_approve(bigint, uuid, jsonb, text)', 'execute')
          and has_function_privilege('service_role', 'public.upload_reject(bigint, uuid, text)', 'execute')) then
    raise exception '自檢失敗：service_role 缺少必要權限';
  end if;
  if pg_get_constraintdef((select oid from pg_constraint where conrelid = 'public.usage_logs'::regclass
                          and conname = 'usage_logs_action_check')) not like '%upload_submit%upload_review%' then
    raise exception '自檢失敗：usage_logs_action_check 未包含 upload_submit、upload_review';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.upload_submissions'::regclass) then
    raise exception '自檢失敗：upload_submissions 未開啟 RLS';
  end if;
  if (select count(*) from pg_trigger where tgrelid = 'public.upload_submissions'::regclass and not tgisinternal) <> 2 then
    raise exception '自檢失敗：觸發器數量不是 2';
  end if;
  raise notice '自檢通過：既有資料 方案 % 案例 % 公司 % 留痕 % 筆數不變；external_use 皆為 unconfirmed；權限僅 service_role',
    b.solutions_n, b.cases_n, b.companies_n, b.log_n;
end $chk$;

commit;
