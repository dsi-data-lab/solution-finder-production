import { readFileSync } from 'node:fs';

// Byte-exact snapshots of historical source files used by behaviour-equivalence tests.
// Each file was exported with `git show <commit>:<path>` from Pcc329/solution-finder and its
// blob hash verified against that commit, so these tests no longer need the original Git history.
// Directory names are the full commit SHAs; short SHAs used by tests map to them below.
const SHORT = {
  '2675eb5': '2675eb5498271a65ae6e597ecbb4d2b07e28e589',
  d9f1529: 'd9f1529645db57c1fcb84943e9912ad14d556565',
};

// Same return type as execFileSync('git', ['show', `${revision}:${path}`], { encoding }).
export function readBaseline(revision, path, encoding) {
  const file = new URL(`./${SHORT[revision] || revision}/${path}`, import.meta.url);
  return encoding ? readFileSync(file, encoding) : readFileSync(file);
}
