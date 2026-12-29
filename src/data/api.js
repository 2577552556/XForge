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

async function uploadBinary(path, file) {
  const resp = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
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
  pollActive: () => request('GET', '/api/poll/active'),
  refreshLocalCatalog: (component = 'all') => request('POST', '/api/local-catalog/refresh', { component }),

  // 1. Compute Machines
  createMachine: (payload) => request('POST', '/api/machines', payload),
  updateMachine: (id, payload) => request('PUT', `/api/machines/${encodeURIComponent(id)}`, payload),
  deleteMachine: (id) => request('DELETE', `/api/machines/${encodeURIComponent(id)}`),
  probeMachine: (id) => request('POST', `/api/machines/${encodeURIComponent(id)}/probe`),
  probeMachineStorage: (id, checkPath = '') => request('POST', `/api/machines/${encodeURIComponent(id)}/probe-storage`, { check_path: checkPath }),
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
  discoverProviderModels: (id) => request('POST', `/api/ai/providers/${encodeURIComponent(id)}/discover`),
  importProviderModels: (id, models) => request('POST', `/api/ai/providers/${encodeURIComponent(id)}/import-models`, { models }),

  createAiModel: (payload) => request('POST', '/api/ai/models', payload),
  updateAiModel: (id, payload) => request('PUT', `/api/ai/models/${encodeURIComponent(id)}`, payload),
  deleteAiModel: (id) => request('DELETE', `/api/ai/models/${encodeURIComponent(id)}`),
  testAiModel: (id) => request('POST', `/api/ai/models/${encodeURIComponent(id)}/test`),
  testAllAiModels: () => request('POST', '/api/ai/models/test-all'),

  updateRoleBinding: (roleKey, payload) => request('PUT', `/api/ai/roles/${encodeURIComponent(roleKey)}`, payload),
  resetRoleBinding: (roleKey) => request('POST', `/api/ai/roles/${encodeURIComponent(roleKey)}/reset`),

  // 7 & 8. Receipts & Sign-off
  importReceipt: (filename, rawJson) => request('POST', '/api/receipts/import', { filename, raw_json: rawJson }),
  updateReceipt: (id, payload) => request('PUT', `/api/receipts/${encodeURIComponent(id)}`, payload),
  deleteReceipt: (id) => request('DELETE', `/api/receipts/${encodeURIComponent(id)}`),
  batchDeleteReceipts: (receiptIds) => request('POST', '/api/receipts/batch-delete', { receipt_ids: receiptIds }),
  signoffReceipt: (id, payload) => request('POST', `/api/receipts/${encodeURIComponent(id)}/signoff`, payload),
  toggleBaseline: (id, isBaseline) => request('POST', `/api/receipts/${encodeURIComponent(id)}/baseline`, { is_agent_baseline: isBaseline }),

  // 9. Issues
  createIssue: (payload) => request('POST', '/api/issues', payload),
  updateIssue: (id, payload) => request('PUT', `/api/issues/${encodeURIComponent(id)}`, payload),
  deleteIssue: (id) => request('DELETE', `/api/issues/${encodeURIComponent(id)}`),

  // Sandbox Proxy
  sandboxChat: (payload) => request('POST', '/api/sandbox/chat', payload),

  // Component Versions (Offline-first: Archive / Local Path / Intranet Git) & Base Images
  createComponent: (payload) => request('POST', '/api/components', payload),
  uploadComponentArchive: (params, file) => {
    const qs = new URLSearchParams(params).toString();
    return uploadBinary(`/api/components/upload?${qs}`, file);
  },
  updateComponent: (id, payload) => request('PUT', `/api/components/${encodeURIComponent(id)}`, payload),
  deleteComponent: (id) => request('DELETE', `/api/components/${encodeURIComponent(id)}`),
  resolveComponent: (id) => request('POST', `/api/components/${encodeURIComponent(id)}/verify`),
  verifyComponent: (id) => request('POST', `/api/components/${encodeURIComponent(id)}/verify`),
  syncComponentLocal: (id) => request('POST', `/api/components/${encodeURIComponent(id)}/sync-local`),
  loadBuiltinComponents: () => request('POST', '/api/components/load-builtin'),
  syncComponentLineage: (component = '', force = false) =>
    request('POST', '/api/components/sync-lineage', { component, force }),
  getComponentLineageDiff: (id, baseId = '') =>
    request('GET', `/api/components/${encodeURIComponent(id)}/lineage-diff${baseId ? `?base_id=${encodeURIComponent(baseId)}` : ''}`),

  createImage: (payload) => request('POST', '/api/images', payload),
  updateImage: (id, payload) => request('PUT', `/api/images/${encodeURIComponent(id)}`, payload),
  deleteImage: (id) => request('DELETE', `/api/images/${encodeURIComponent(id)}`),
  checkImagesOnMachine: (machineId) => request('POST', '/api/images/check-on-machine', { machine_id: machineId }),
  scanImagesOnMachine: (machineId) => request('POST', `/api/machines/${encodeURIComponent(machineId)}/scan-images`),
  batchImportImages: (payload) => request('POST', '/api/images/batch-import', payload),
  loadDockerTar: (payload) => request('POST', '/api/images/load-tar', payload),

  // Offline Runtime Dependencies (Python Wheelhouse / Prebuilt Python) & Node Readiness Audit
  createOfflineEnv: (payload) => request('POST', '/api/offline-envs', payload),
  uploadOfflineEnvArchive: (params, file) => {
    const qs = new URLSearchParams(params).toString();
    return uploadBinary(`/api/offline-envs/upload?${qs}`, file);
  },
  updateOfflineEnv: (id, payload) => request('PUT', `/api/offline-envs/${encodeURIComponent(id)}`, payload),
  deleteOfflineEnv: (id) => request('DELETE', `/api/offline-envs/${encodeURIComponent(id)}`),
  verifyOfflineEnv: (id) => request('POST', `/api/offline-envs/${encodeURIComponent(id)}/verify`),
  deployOfflineEnv: (id, machineId) => request('POST', `/api/offline-envs/${encodeURIComponent(id)}/deploy`, { machine_id: machineId }),
  checkMachineOfflineReadiness: (machineId) => request('POST', `/api/machines/${encodeURIComponent(machineId)}/offline-readiness`),

  // Pipeline Tasks
  getTask: (id) => request('GET', `/api/tasks/${encodeURIComponent(id)}`),
  createTask: (payload) => request('POST', '/api/tasks', payload),
  cancelTask: (id) => request('POST', `/api/tasks/${encodeURIComponent(id)}/cancel`),
  deleteTask: (id) => request('DELETE', `/api/tasks/${encodeURIComponent(id)}`),

  // Managed Sandboxes
  createSandbox: (payload) => request('POST', '/api/sandboxes', payload),
  checkSandboxHealth: (id) => request('POST', `/api/sandboxes/${encodeURIComponent(id)}/health`),
  getSandboxLogs: (id, tail = 160) => request('GET', `/api/sandboxes/${encodeURIComponent(id)}/logs?tail=${tail}`),
  stopSandbox: (id) => request('POST', `/api/sandboxes/${encodeURIComponent(id)}/stop`),
  deleteSandbox: (id) => request('DELETE', `/api/sandboxes/${encodeURIComponent(id)}`),

  // Releases (Fail-Closed Image Publish & Bundle)
  createRelease: (payload) => request('POST', '/api/releases', payload),
  publishReleaseNow: (id) => request('POST', `/api/releases/${encodeURIComponent(id)}/publish`),
  deleteRelease: (id) => request('DELETE', `/api/releases/${encodeURIComponent(id)}`),

  // Local-Git Evolution Workspaces, Air-Gapped Export Bundles & Online Push
  inspectEvolutionRepo: (payload) => request('POST', '/api/evolution/inspect-repo', payload),
  initEvolutionWorkspace: (payload) => request('POST', '/api/evolution/init-workspace', payload),
  createEvolutionExport: (payload) => request('POST', '/api/evolution/exports', payload),
  deleteEvolutionExport: (id) => request('DELETE', `/api/evolution/exports/${encodeURIComponent(id)}`),

  // Optimization Campaigns, Roofline Physics, Rounds & External Test Reports
  parseTesterReport: (rawText) => request('POST', '/api/campaigns/parse-report', { raw_text: rawText }),
  createCampaign: (payload) => request('POST', '/api/campaigns', payload),
  updateCampaign: (id, payload) => request('PUT', `/api/campaigns/${encodeURIComponent(id)}`, payload),
  deleteCampaign: (id) => request('DELETE', `/api/campaigns/${encodeURIComponent(id)}`),
  addCampaignCompetitor: (id, payload) => request('POST', `/api/campaigns/${encodeURIComponent(id)}/competitors`, payload),
  updateCampaignCompetitor: (id, compId, payload) => request('PUT', `/api/campaigns/${encodeURIComponent(id)}/competitors/${encodeURIComponent(compId)}`, payload),
  deleteCampaignCompetitor: (id, compId) => request('DELETE', `/api/campaigns/${encodeURIComponent(id)}/competitors/${encodeURIComponent(compId)}`),
  createCampaignRound: (id, payload) => request('POST', `/api/campaigns/${encodeURIComponent(id)}/rounds`, payload),
  updateCampaignRound: (id, roundId, payload) => request('PUT', `/api/campaigns/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}`, payload),
  deleteCampaignRound: (id, roundId) => request('DELETE', `/api/campaigns/${encodeURIComponent(id)}/rounds/${encodeURIComponent(roundId)}`),

  // Custom Evalith Evaluation Suites
  listSuites: () => request('GET', '/api/suites'),
  createSuite: (payload) => request('POST', '/api/suites', payload),
  updateSuite: (id, payload) => request('PUT', `/api/suites/${encodeURIComponent(id)}`, payload),
  deleteSuite: (id) => request('DELETE', `/api/suites/${encodeURIComponent(id)}`),

  // Day-0 AI Runner Auto-Generation, Prompt Editing & Manual Retry
  getDay0PromptTemplate: () => request('GET', '/api/day0/prompt-template'),
  updateDay0PromptTemplate: (payload) => request('PUT', '/api/day0/prompt-template', payload),
  resetDay0PromptTemplate: () => request('POST', '/api/day0/prompt-template/reset'),
  listTaskDay0Runs: (taskId) => request('GET', `/api/tasks/${encodeURIComponent(taskId)}/day0-runs`),
  previewDay0Prompt: (taskId, userFeedback = '') =>
    request('POST', `/api/tasks/${encodeURIComponent(taskId)}/day0-runs/preview-prompt`, { user_feedback: userFeedback }),
  triggerDay0Run: (taskId, payload) =>
    request('POST', `/api/tasks/${encodeURIComponent(taskId)}/day0-runs`, payload),
  getDay0Run: (runId) =>
    request('GET', `/api/day0-runs/${encodeURIComponent(runId)}`),
  promoteDay0Run: (runId) =>
    request('POST', `/api/day0-runs/${encodeURIComponent(runId)}/promote`),
  getDay0DiagnosticDiff: (runId) =>
    request('GET', `/api/day0-runs/${encodeURIComponent(runId)}/diagnostic-diff`),
  getDay0Events: (runId, afterId = 0) =>
    request('GET', `/api/day0-runs/${encodeURIComponent(runId)}/events?after_id=${Number(afterId || 0)}`),
  cancelDay0Run: (runId) =>
    request('POST', `/api/day0-runs/${encodeURIComponent(runId)}/cancel`),
  pauseDay0Run: (runId) =>
    request('POST', `/api/day0-runs/${encodeURIComponent(runId)}/pause`),
  resumeDay0Run: (runId, payload) =>
    request('POST', `/api/day0-runs/${encodeURIComponent(runId)}/resume`, payload || {}),
  steerDay0Run: (runId, message) =>
    request('POST', `/api/day0-runs/${encodeURIComponent(runId)}/steer`, { message }),
  getDay0StreamUrl: (runId, afterId = 0) =>
    `/api/day0-runs/${encodeURIComponent(runId)}/stream?after_id=${Number(afterId || 0)}`,
};
