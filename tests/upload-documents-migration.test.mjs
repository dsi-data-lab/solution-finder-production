import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const sql = read('migrations/20261222_upload_documents.sql');
const body = sql.replace(/--[^\n]*/g, '');

test('upload_documents migration is one transaction with prechecks and a self-check', () => {
  assert.match(body, /^\s*begin;/);
  assert.match(body, /\ncommit;\s*$/);
  assert.ok(body.indexOf('前置檢查失敗') > 0 && body.indexOf('前置檢查失敗') < body.indexOf('create table public.upload_documents'));
  assert.ok(body.indexOf('create table public.upload_documents') < body.indexOf('自檢失敗'));
});

test('new table and functions are service_role only, and nothing can be deleted', () => {
  assert.match(body, /alter table public\.upload_documents enable row level security;/);
  assert.match(body, /revoke all on table public\.upload_documents from public, anon, authenticated;/);
  assert.match(body, /grant select, insert, update on table public\.upload_documents to service_role;/);
  assert.doesNotMatch(body, /grant[^;]*delete/i);
  assert.doesNotMatch(body, /grant[^;]*to (anon|authenticated)/i);
  assert.doesNotMatch(body, /drop table/i);
  assert.match(body, /raise exception '卷宗不可刪除/);
  assert.match(body, /raise exception '上傳紀錄不可刪除/);
  for (const f of ['upload_update_draft', 'upload_withdraw_draft', 'upload_submit_document', 'upload_withdraw_document', 'upload_check_owner']) {
    assert.match(body, new RegExp(`create or replace function public\\.${f}\\(`), f);
  }
});

test('check constraints on nullable columns use coalesce so NULL cannot slip through', () => {
  assert.match(body, /coalesce\(source_url, ''\) ~ '\^https\?:\/\/'/);
  assert.match(body, /coalesce\(temp_ref, ''\) ~ /);
  assert.match(body, /coalesce\(jsonb_typeof\(ai_payload\), ''\) = 'object'/);
});

test('contacts are not an upload kind', () => {
  const kind = body.match(/add constraint upload_submissions_kind_check check \(kind in \(([^)]*)\)\)/)?.[1] ?? '';
  assert.equal(kind, "'solution','case','company','award'");
});

test('AI DB guide lists upload_documents as service_role only', () => {
  const guide = read('docs/db/AI_DB_GUIDE.md');
  assert.match(guide, /`upload_documents`、`upload_submissions` 只有 service_role 可讀寫/);
  assert.match(guide, /一份文件＝一個卷宗（`upload_documents`）/);
});
