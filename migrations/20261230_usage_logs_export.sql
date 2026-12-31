-- 用量紀錄新增動作 export（下載查詢結果）。只放寬 CHECK，不改任何既有資料。
-- 執行：PPC 於 Supabase SQL Editor；須在對應的程式上線前執行，否則下載紀錄會寫不進去（下載本身不受影響）。
begin;
set local lock_timeout = '5s';

-- 現有動作清單與預期不同就停下，避免蓋掉別人剛加的動作
do $$
declare d text;
begin
  select pg_get_constraintdef(oid) into d from pg_constraint
   where conrelid = 'public.usage_logs'::regclass and conname = 'usage_logs_action_check';
  if d is null then raise exception '找不到 usage_logs_action_check'; end if;
  if (select array_agg(m[1] order by m[1]) from regexp_matches(d, '''([a-z_]+)''::text', 'g') m)
     is distinct from array['ai_ask','ai_manufacturing','ai_search','contact_view','upload_extract','upload_review','upload_submit'] then
    raise exception '動作清單與預期不同，請先核對：%', d;
  end if;
end $$;

alter table public.usage_logs drop constraint usage_logs_action_check;
alter table public.usage_logs add constraint usage_logs_action_check check (action in (
  'ai_search', 'ai_ask', 'ai_manufacturing', 'contact_view',
  'upload_submit', 'upload_review', 'upload_extract', 'export'));
comment on column public.usage_logs.action is 'ai_search＝首頁 AI 搜尋；ai_ask＝結果頁 AI 問答；ai_manufacturing＝方案探索 AI；contact_view＝查看公司聯絡資訊；upload_extract＝上傳文件的 AI 抽取（成功或失敗）；upload_submit＝同仁送審（成功或被擋）；upload_review＝核准或退回；export＝下載查詢結果（檔案成功產生才記一次；detail 只有格式、項數、入口）。';
commit;

-- 執行後確認：應看到 export
select pg_get_constraintdef(oid) as 動作清單 from pg_constraint
 where conrelid = 'public.usage_logs'::regclass and conname = 'usage_logs_action_check';
