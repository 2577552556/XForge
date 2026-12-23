// Real Data Store — Loads verbatim workspace artifacts from ./src/data/realData.json
// Local user annotations (human sign-off, baseline bindings, local draft tasks, local issues)
// are stored separately in localStorage and NEVER mixed with fabricated metrics.

const LOCAL_KEY = 'xforge_user_records_v2';

export function loadUserRecords() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        signoffs: parsed.signoffs || {},         // { [receiptId]: { status: 'approved'|'rejected', reviewer, note, at } }
        baselines: parsed.baselines || {},       // { [receiptId]: true }
        draftTasks: parsed.draftTasks || [],     // user-submitted local task drafts (explicitly marked unexecuted)
        userIssues: parsed.userIssues || [],     // user-submitted review issues (downloadable as issues/*.md)
        sandboxEndpoint: parsed.sandboxEndpoint || '',
        sandboxModel: parsed.sandboxModel || '',
      };
    }
  } catch (_) {}
  return {
    signoffs: {},
    baselines: {},
    draftTasks: [],
    userIssues: [],
    sandboxEndpoint: '',
    sandboxModel: '',
  };
}

export function saveUserRecords(records) {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(records));
  } catch (_) {}
}

export function resetUserRecords() {
  localStorage.removeItem(LOCAL_KEY);
  return loadUserRecords();
}

export async function fetchRealData() {
  const resp = await fetch('./src/data/realData.json', { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error(`无法加载 realData.json（HTTP ${resp.status}）`);
  }
  return resp.json();
}
