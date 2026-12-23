// 同仁上傳：草稿與資料庫比對（程式比對，不靠 AI）。
// 結果寫進 upload_submissions.match_result，給上傳者與審核者看；比對失敗不擋流程。
import { sb } from './upload-db.js';

const SUFFIX = /股份有限公司|有限公司|公司|（[^）]*）|\([^)]*\)|\s|_|-/g;
export const normName = value => String(value || '').replace(SUFFIX, '').toLowerCase();

// PostgREST ilike 的萬用字元與分隔字元不能出現在關鍵字裡
const safeKeyword = value => normName(value).replace(/[*,()%\\:."']/g, '').slice(0, 30);

export function solutionKeys(name) {
  const keys = [];
  const latin = (String(name).match(/[A-Za-z][A-Za-z0-9]{3,}/g) || []).sort((a, b) => b.length - a.length);
  if (latin[0]) keys.push(latin[0].toLowerCase());
  const cjk = normName(name).replace(/[a-z0-9]/g, '');
  if (cjk.length >= 2) keys.push(cjk.slice(0, 5));
  return [...new Set(keys)];
}

async function findCompany(name, companyId) {
  if (/^[0-9]{8}$/.test(companyId || '')) {
    const r = await sb('GET', 'companies', { query: { select: 'company_id,company_name', company_id: `eq.${companyId}`, limit: '1' } });
    if (!r.ok) return { status: 'unchecked' };
    if (r.data?.length) return { status: 'found', company_id: r.data[0].company_id, company_name: r.data[0].company_name, by: 'company_id' };
  }
  const keyword = safeKeyword(name);
  if (keyword.length < 2) return { status: 'not_found' };
  const r = await sb('GET', 'companies', { query: { select: 'company_id,company_name', company_name: `ilike.*${keyword}*`, limit: '10' } });
  if (!r.ok) return { status: 'unchecked' };
  const rows = Array.isArray(r.data) ? r.data : [];
  const exact = rows.find(row => normName(row.company_name) === normName(name));
  if (exact) return { status: 'found', company_id: exact.company_id, company_name: exact.company_name, by: 'name' };
  if (rows.length) return { status: 'similar', candidates: rows.slice(0, 3).map(row => ({ company_id: row.company_id, company_name: row.company_name })) };
  return { status: 'not_found' };
}

async function findDuplicateSolutions(companyId, name) {
  const r = await sb('GET', 'solutions', { query: { select: 'solution_id,solution_name', company_id: `eq.${companyId}`, limit: '100' } });
  if (!r.ok) return null;
  const keys = solutionKeys(name);
  return (Array.isArray(r.data) ? r.data : [])
    .filter(row => keys.some(key => normName(row.solution_name).includes(key)))
    .slice(0, 3).map(row => ({ solution_id: row.solution_id, solution_name: row.solution_name }));
}

// rows：normalizeEntities() 的 rows；回傳同順序的 match_result，並把找到的統編帶進 payload
export async function matchRows(rows) {
  const results = new Map();
  const companies = new Map();
  for (const row of rows.filter(r => r.kind === 'company')) {
    const m = await findCompany(row.payload.company_name, row.payload.company_id);
    companies.set(row.temp_ref, m);
    results.set(row.temp_ref, { company: m });
    if (m.status === 'found') row.payload.company_id = m.company_id;
  }
  for (const row of rows.filter(r => r.kind === 'solution')) {
    const company = companies.get(row.payload.company_ref) || { status: 'no_company' };
    const result = { company };
    if (company.status === 'found') {
      row.payload.company_id = company.company_id;
      const dup = await findDuplicateSolutions(company.company_id, row.payload.solution_name);
      result.duplicates = dup === null ? 'unchecked' : dup;
    }
    results.set(row.temp_ref, result);
  }
  for (const row of rows.filter(r => r.kind === 'case')) {
    const adopter = companies.get(row.payload.adopter_ref) || { status: 'no_company' };
    const provider = companies.get(row.payload.provider_ref) || { status: 'no_company' };
    if (adopter.status === 'found') row.payload.linked_company_id = adopter.company_id;
    if (provider.status === 'found') row.payload.provider_linked_company_id = provider.company_id;
    results.set(row.temp_ref, { adopter, provider });
  }
  return rows.map(row => results.get(row.temp_ref) || {});
}
