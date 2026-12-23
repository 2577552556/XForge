// XForge REST API Client — Strict Fail-Loud, Zero Silent Fallback

async function request(method, path, body = undefined) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) {
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(path, opts);
  let data = null;
  try {
    data = await resp.json();
  } catch (_) {}

  if (!resp.ok) {
    const detail = data?.detail || data?.message || `HTTP ${resp.status}`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return data;
}

export const api = {
  bootstrap: () => request('GET', '/api/bootstrap'),

  // 1. Compute Machines
  createMachine: (payload) => request('POST', '/api/machines', payload),
  updateMachine: (id, payload) => request('PUT', `/api/machines/${encodeURIComponent(id)}`, payload),
  deleteMachine: (id) => request('DELETE', `/api/machines/${encodeURIComponent(id)}`),
  probeMachine: (id) => request('POST', `/api/machines/${encodeURIComponent(id)}/probe`),
  scanWeights: (id, baseDir) => request('POST', `/api/machines/${encodeURIComponent(id)}/scan-weights`, { base_dir: baseDir }),

  // 2 & 3. Model Weights + Key Metadata Inspection
  createWeight: (payload) => request('POST', '/api/weights', payload),
  updateWeight: (id, payload) => request('PUT', `/api/weights/${encodeURIComponent(id)}`, payload),
  deleteWeight: (id) => request('DELETE', `/api/weights/${encodeURIComponent(id)}`),
  inspectWeight: (id) => request('POST', `/api/weights/${encodeURIComponent(id)}/inspect`),

  // 4. AI Providers & Available AI Models & Role Bindings
  createProvider: (payload) => request('POST', '/api/ai/providers', payload),
  updateProvider: (id, payload) => request('PUT', `/api/ai/providers/${encodeURIComponent(id)}`, payload),
  deleteProvider: (id) => request('DELETE', `/api/ai/providers/${encodeURIComponent(id)}`),
  testProvider: (id) => request('POST', `/api/ai/providers/${encodeURIComponent(id)}/test`),

  createAiModel: (payload) => request('POST', '/api/ai/models', payload),
  updateAiModel: (id, payload) => request('PUT', `/api/ai/models/${encodeURIComponent(id)}`, payload),
  deleteAiModel: (id) => request('DELETE', `/api/ai/models/${encodeURIComponent(id)}`),
  testAiModel: (id) => request('POST', `/api/ai/models/${encodeURIComponent(id)}/test`),

  updateRoleBinding: (roleKey, payload) => request('PUT', `/api/ai/roles/${encodeURIComponent(roleKey)}`, payload),

  // 7 & 8. Receipts & Sign-off
  importReceipt: (filename, rawJson) => request('POST', '/api/receipts/import', { filename, raw_json: rawJson }),
  signoffReceipt: (id, payload) => request('POST', `/api/receipts/${encodeURIComponent(id)}/signoff`, payload),
  toggleBaseline: (id, isBaseline) => request('POST', `/api/receipts/${encodeURIComponent(id)}/baseline`, { is_agent_baseline: isBaseline }),

  // 9. Issues
  createIssue: (payload) => request('POST', '/api/issues', payload),
  updateIssue: (id, payload) => request('PUT', `/api/issues/${encodeURIComponent(id)}`, payload),
  deleteIssue: (id) => request('DELETE', `/api/issues/${encodeURIComponent(id)}`),

  // Sandbox Proxy
  sandboxChat: (payload) => request('POST', '/api/sandbox/chat', payload),
};
