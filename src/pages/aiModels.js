// AI 模型配置 (#ai-models) — 可用模型 / 服务商配置 / Agent 角色路由（含恢复默认 & >10 模型自动切 Searchable Pill Picker）
// 3 个全宽独立子界面（新增/编辑服务商含预设 Choice Card / 在线探测批量导入模型 / 手动新增/编辑 AI 模型）
// 全量可视化列举选择、单视口唯一 .btn-primary、表格行内动作 <= 3、零裸色与未定义变量
import { icon } from '../components/icons.js';
import {
  alertBanner,
  emptyState,
  escapeHtml,
  fmtDate,
  kvGrid,
  neutralTag,
  renderAdaptivePills,
  renderChoiceCards,
  renderChoicePills,
  renderRowMoreMenu,
  renderSubpageFooter,
  renderSubpageHeader,
  statusTag,
} from '../components/primitives.js';

const PTYPE_LABELS = {
  openai_compatible: 'OpenAI 兼容 (/v1)',
  anthropic: 'Anthropic (/v1/messages)',
  gemini: 'Google Gemini (v1beta)',
  local_xengine: '本地 XEngine / 内网网关',
};

export function initProviderSubpage(ctx, id = 'new', presetKey = '') {
  const existing = id && id !== 'new' ? (ctx.data.providers || []).find((x) => x.id === id) : null;
  const presets = ctx.data.providerPresets || [];
  const initPreset = !existing && presetKey ? presets.find((p) => p.key === presetKey) : null;
  if (existing) {
    return {
      mode: 'provider-form',
      editId: existing.id,
      presetKey: '',
      name: existing.name || '',
      provider_type: existing.provider_type || 'openai_compatible',
      base_url: existing.base_url || '',
      api_key: '',
      proxy_url: existing.proxy_url || '',
      timeout_s: existing.timeout_s || 30,
      enabled: Boolean(existing.enabled),
      notes: existing.notes || '',
      key_hint: 'sk-...',
      has_api_key: Boolean(existing.has_api_key),
      api_key_masked: existing.api_key_masked || '',
    };
  }
  if (initPreset) {
    return {
      mode: 'provider-form',
      editId: 'new',
      presetKey: initPreset.key,
      name: initPreset.name,
      provider_type: initPreset.provider_type,
      base_url: initPreset.base_url,
      api_key: '',
      proxy_url: '',
      timeout_s: initPreset.timeout_s || 30,
      enabled: true,
      notes: initPreset.notes || '',
      key_hint: initPreset.key_hint || 'sk-...',
      has_api_key: false,
      api_key_masked: '',
    };
  }
  return {
    mode: 'provider-form',
    editId: 'new',
    presetKey: '',
    name: '',
    provider_type: 'openai_compatible',
    base_url: 'https://api.openai.com/v1',
    api_key: '',
    proxy_url: '',
    timeout_s: 30,
    enabled: true,
    notes: '',
    key_hint: 'sk-...',
    has_api_key: false,
    api_key_masked: '',
  };
}

export function initAiModelSubpage(ctx, id = 'new') {
  const existing = id && id !== 'new' ? (ctx.data.aiModels || []).find((x) => x.id === id) : null;
  const providers = ctx.data.providers || [];
  if (existing) {
    return {
      mode: 'aimodel-form',
      editId: existing.id,
      provider_id: existing.provider_id || '',
      model_id: existing.model_id || '',
      display_name: existing.display_name || '',
      context_length: existing.context_length || 131072,
      capabilitiesText: (existing.capabilities || []).join(', '),
      enabled: Boolean(existing.enabled),
      notes: existing.notes || '',
    };
  }
  return {
    mode: 'aimodel-form',
    editId: 'new',
    provider_id: providers[0]?.id || '',
    model_id: '',
    display_name: '',
    context_length: 200000,
    capabilitiesText: 'coding, reasoning',
    enabled: true,
    notes: '',
  };
}

function renderAiSubpage(ctx, f) {
  const providers = ctx.data.providers || [];
  const presets = ctx.data.providerPresets || [];

  if (f.mode === 'provider-form') {
    const isEdit = f.editId && f.editId !== 'new';
    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回 AI 服务商',
          backAttr: 'close-ai-subpage',
          title: isEdit ? `编辑 AI 服务商 · ${f.name}` : '新增 AI 服务商',
        })}

        ${!isEdit && presets.length ? `
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">1</span> 快速选用内置供应商预设模板（一键预填协议与官方 Base URL）</div>
            </div>
            <div class="eng-section-body">
              ${renderChoiceCards({
                cols: 3,
                value: f.presetKey,
                actionAttr: 'apply-provider-preset',
                options: presets.map((pr) => ({
                  value: pr.key,
                  title: pr.name,
                  meta: PTYPE_LABELS[pr.provider_type] || pr.provider_type,
                  desc: pr.base_url,
                })),
              })}
            </div>
          </div>
        ` : ''}

        <div style="display:grid;grid-template-columns:minmax(0,1.9fr) minmax(300px,1fr);gap:18px;align-items:start;">
          <div class="eng-section" style="margin:0;">
            <div class="eng-section-head">
              <div class="form-section-title"><span class="form-section-num">${!isEdit && presets.length ? '2' : '1'}</span> 接口协议与鉴权配置</div>
            </div>
            <div class="eng-section-body flex-col" style="gap:14px;">
              <div class="field-group">
                <label class="field-label">服务商展示名称 *</label>
                <input class="input-field" type="text" value="${escapeHtml(f.name)}" placeholder="例如：DeepSeek / Kimi / 内网模型网关" data-focus-key="prov:name" data-sp-form="aiSubpage" data-sp-field="name" />
              </div>

              <div class="field-group">
                <label class="field-label">接口协议类型 *</label>
                ${renderChoiceCards({
                  cols: 2,
                  value: f.provider_type,
                  actionAttr: 'sp-pick',
                  actionPrefix: 'aiSubpage:provider_type:',
                  options: [
                    { value: 'openai_compatible', title: 'OpenAI 兼容 (/v1)', desc: '标准 /v1/chat/completions 与 /v1/models 协议' },
                    { value: 'anthropic', title: 'Anthropic (/v1/messages)', desc: '原生 Claude Messages 与 Thinking 协议' },
                    { value: 'gemini', title: 'Google Gemini (v1beta)', desc: 'Gemini generateContent 与 Tool-Use 协议' },
                    { value: 'local_xengine', title: '内网本地端点', desc: '断网环境下直连内网 XEngine / vLLM / Ollama 模型服务' },
                  ],
                })}
              </div>

              <div class="field-group">
                <label class="field-label">Base URL *</label>
                <input class="input-field font-mono" type="text" value="${escapeHtml(f.base_url)}" placeholder="https://api.openai.com/v1" data-focus-key="prov:base_url" data-sp-form="aiSubpage" data-sp-field="base_url" />
              </div>

              <div class="field-group">
                <label class="field-label">API Key ${f.has_api_key ? `（已托管：${f.api_key_masked}，留空保持不变）` : '（内网免鉴权端点可留空）'}</label>
                <input class="input-field font-mono" type="password" value="${escapeHtml(f.api_key)}" placeholder="${f.has_api_key ? '留空表示不修改已存密钥' : escapeHtml(f.key_hint || 'sk-...')}" data-focus-key="prov:api_key" data-sp-form="aiSubpage" data-sp-field="api_key" />
              </div>

              <div class="form-grid-2">
                <div class="field-group">
                  <label class="field-label">HTTP 代理（可选）</label>
                  <input class="input-field font-mono" type="text" value="${escapeHtml(f.proxy_url)}" placeholder="http://127.0.0.1:7890" data-focus-key="prov:proxy_url" data-sp-form="aiSubpage" data-sp-field="proxy_url" />
                </div>
                <div class="field-group">
                  <label class="field-label">请求超时 (秒)</label>
                  <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.timeout_s || 30))}" data-focus-key="prov:timeout_s" data-sp-form="aiSubpage" data-sp-field="timeout_s" />
                </div>
              </div>

              <div class="field-group">
                <label class="field-label">备注</label>
                <textarea class="textarea-field" rows="2" data-focus-key="prov:notes" data-sp-form="aiSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
              </div>

              <label class="flex-row" style="gap:8px;cursor:pointer;">
                <input type="checkbox" class="checkbox-ctrl" ${f.enabled ? 'checked' : ''} data-sp-check="aiSubpage:enabled" />
                <span class="text-sm">启用此 AI 服务商</span>
              </label>
            </div>
          </div>

          <div class="eng-section" style="margin:0;position:sticky;top:16px;">
            <div class="eng-section-head"><strong class="text-xs">离线网关与 Tool-Use 接入规范</strong></div>
            <div class="eng-section-body flex-col" style="gap:10px;font-size:12.5px;">
              <div class="card-l3 text-xs text-muted">控制面集中发起 LLM 请求并经由零依赖 stdio MCP + SSH 工具桥操作目标算力机，算力机本身无需访问任何公网模型 API。</div>
              <div class="card-l3 text-xs text-muted">保存服务商后，可直接点击「在线探测可用模型」自动拉取 <code>/models</code> 清单并勾选批量入库。</div>
            </div>
          </div>
        </div>

        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" data-submit-provider="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存修改' : '保存服务商'}</button>`,
          cancelAttr: 'close-ai-subpage',
        })}
      </div>
    `;
  }

  if (f.mode === 'discover-models') {
    const prov = providers.find((p) => p.id === f.providerId);
    const loading = Boolean(f.loading);
    const items = f.models || [];
    const q = (f.query || '').toLowerCase();
    const selectedSet = new Set(f.selectedIds || []);
    const filtered = items.filter((m) => (
      !q || `${m.model_id} ${m.display_name} ${m.owned_by || ''}`.toLowerCase().includes(q)
    ));
    const newCount = items.filter((m) => !m.alreadyImported).length;

    return `
      <div class="page-body">
        ${renderSubpageHeader({
          backLabel: '返回 AI 服务商',
          backAttr: 'close-ai-subpage',
          title: `在线探测批量导入模型 · ${prov?.name || f.providerId}`,
          badgeHtml: f.ok === true ? statusTag(`共发现 ${items.length} 个`, 'success', false) : f.ok === false ? statusTag('探测失败', 'error', false) : '',
        })}

        ${prov ? kvGrid([
          { key: '服务商名称', val: prov.name },
          { key: '接口协议', val: PTYPE_LABELS[prov.provider_type] || prov.provider_type, mono: true },
          { key: 'Base URL', val: prov.base_url, mono: true },
        ], 3) : ''}

        ${f.message ? alertBanner({
          tone: f.ok ? 'success' : 'error',
          title: f.ok ? '远端模型清单探测完成' : '远端模型清单探测失败',
          fact: f.message,
        }) : ''}

        ${loading ? `
          <div class="card-l2-padded text-sm text-muted">正在请求 <code class="font-mono">${escapeHtml(prov?.base_url || '')}</code> 获取可用模型清单…</div>
        ` : items.length === 0 ? `
          <div class="card-l2-padded text-sm text-muted">未探测到模型列表。部分私有网关不开放 <code>/models</code> 枚举端点，可返回后点击「新增 AI 模型」手动录入 Model ID。</div>
        ` : `
          <div class="card-l2">
            <div class="panel-layer2">
              <div class="filter-left" style="flex:1;">
                <div class="search-box" style="width:320px;">
                  ${icon('search', 15)}
                  <input type="search" class="search-input" placeholder="筛选 Model ID（如 deepseek / claude / gpt / qwen）…" value="${escapeHtml(f.query || '')}" data-focus-key="discover:search" data-discover-search="1" />
                </div>
                <span class="text-xs text-subtle font-mono">未导入 ${newCount} · 已勾选 ${selectedSet.size}</span>
              </div>
              <div class="filter-right" style="gap:6px;">
                <button type="button" class="btn btn-sm" data-discover-select-all="1">全选当前未导入 (${filtered.filter((m) => !m.alreadyImported).length})</button>
                <button type="button" class="btn btn-sm" data-discover-clear="1">清空勾选</button>
              </div>
            </div>
            <div class="table-scroll" style="max-height:420px;" data-scroll-key="discover-models-table">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:36px;"></th>
                    <th>Model ID / 展示名称</th>
                    <th>推断能力标签</th>
                    <th class="col-num">上下文容量</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((m) => {
                    const checked = selectedSet.has(m.model_id);
                    return `
                      <tr class="${checked ? 'row-selected' : ''}">
                        <td>
                          <input type="checkbox" class="checkbox-ctrl" ${m.alreadyImported ? 'disabled checked' : checked ? 'checked' : ''} data-toggle-discover-model="${escapeHtml(m.model_id)}" />
                        </td>
                        <td>
                          <div class="font-mono text-xs fw-600">${escapeHtml(m.model_id)}</div>
                          ${m.display_name && m.display_name !== m.model_id ? `<div class="cell-sub">${escapeHtml(m.display_name)}</div>` : ''}
                        </td>
                        <td><div class="flex-row flex-wrap" style="gap:4px;">${(m.capabilities || []).map((c) => neutralTag(c)).join('')}</div></td>
                        <td class="col-num font-mono">${m.context_length ? `${Math.round(m.context_length / 1024)}K` : '—'}</td>
                        <td>${m.alreadyImported ? statusTag('已导入', 'neutral', false) : statusTag('可导入', 'success', false)}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `}

        ${renderSubpageFooter({
          primaryHtml: `<button type="button" class="btn btn-primary" ${selectedSet.size === 0 || loading ? 'disabled' : ''} data-submit-import-models="${escapeHtml(f.providerId)}">${icon('check', 14)} 导入选中模型 (${selectedSet.size})</button>`,
          secondaryHtml: `<button type="button" class="btn" ${loading ? 'disabled' : ''} data-reload-discover-models="${escapeHtml(f.providerId)}">${icon('refresh', 14)} 重新探测</button>`,
          cancelAttr: 'close-ai-subpage',
        })}
      </div>
    `;
  }

  // aimodel-form
  const isEdit = f.editId && f.editId !== 'new';
  const providerOpts = providers.map((p) => ({ value: p.id, label: p.name, sub: p.base_url }));

  return `
    <div class="page-body">
      ${renderSubpageHeader({
        backLabel: '返回可用 AI 模型',
        backAttr: 'close-ai-subpage',
        title: isEdit ? `编辑 AI 模型 · ${f.display_name || f.model_id}` : '手动新增 AI 模型',
      })}

      <div class="eng-section" style="margin:0;">
        <div class="eng-section-body flex-col" style="gap:14px;">
          <div class="field-group">
            <label class="field-label">所属 AI 服务商 *</label>
            ${renderAdaptivePills({
              pickerId: 'aimodel-form-provider',
              options: providerOpts,
              value: f.provider_id,
              actionAttr: 'sp-pick',
              actionPrefix: 'aiSubpage:provider_id:',
              mode: 'inline',
              pickerState: ctx.ui.pickers,
              placeholder: '检索服务商…',
            })}
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">Model ID（API 真实传参名）*</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.model_id)}" placeholder="例如：claude-sonnet-4-5 / deepseek-reasoner" data-focus-key="aimodel:model_id" data-sp-form="aiSubpage" data-sp-field="model_id" />
            </div>
            <div class="field-group">
              <label class="field-label">展示名称 *</label>
              <input class="input-field" type="text" value="${escapeHtml(f.display_name)}" placeholder="例如：Claude Sonnet 4.5" data-focus-key="aimodel:display_name" data-sp-form="aiSubpage" data-sp-field="display_name" />
            </div>
          </div>

          <div class="form-grid-2">
            <div class="field-group">
              <label class="field-label">上下文容量 (tokens)</label>
              <div class="flex-row flex-wrap" style="gap:6px;margin-bottom:6px;">
                ${renderChoicePills({
                  size: 'sm',
                  value: String(f.context_length || ''),
                  actionAttr: 'sp-pick',
                  actionPrefix: 'aiSubpage:context_length:',
                  options: [
                    { value: '65536', label: '64K' },
                    { value: '131072', label: '128K' },
                    { value: '200000', label: '200K' },
                    { value: '262144', label: '256K' },
                    { value: '1000000', label: '1M' },
                  ],
                })}
              </div>
              <input class="input-field font-mono" type="number" value="${escapeHtml(String(f.context_length || ''))}" placeholder="200000" data-focus-key="aimodel:context_length" data-sp-form="aiSubpage" data-sp-field="context_length" />
            </div>
            <div class="field-group">
              <label class="field-label">能力标签（逗号分隔）</label>
              <input class="input-field font-mono" type="text" value="${escapeHtml(f.capabilitiesText)}" placeholder="coding, reasoning, tool_use" data-focus-key="aimodel:capabilitiesText" data-sp-form="aiSubpage" data-sp-field="capabilitiesText" />
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">备注</label>
            <textarea class="textarea-field" rows="2" data-focus-key="aimodel:notes" data-sp-form="aiSubpage" data-sp-field="notes">${escapeHtml(f.notes)}</textarea>
          </div>

          <label class="flex-row" style="gap:8px;cursor:pointer;">
            <input type="checkbox" class="checkbox-ctrl" ${f.enabled ? 'checked' : ''} data-sp-check="aiSubpage:enabled" />
            <span class="text-sm">启用该模型（启用后可在「Agent 角色路由」中绑定选用）</span>
          </label>
        </div>
      </div>

      ${renderSubpageFooter({
        primaryHtml: `<button type="button" class="btn btn-primary" data-submit-aimodel="${isEdit ? escapeHtml(f.editId) : 'new'}">${icon('check', 14)} ${isEdit ? '保存修改' : '确认新增模型'}</button>`,
        cancelAttr: 'close-ai-subpage',
      })}
    </div>
  `;
}

export function renderAiModels(ctx) {
  if (ctx.ui.aiSubpage) {
    return renderAiSubpage(ctx, ctx.ui.aiSubpage);
  }

  const tab = ctx.ui.aiTab || 'models';
  const providers = ctx.data.providers || [];
  const presets = ctx.data.providerPresets || [];
  const models = ctx.data.aiModels || [];
  const roles = ctx.data.roleBindings || [];
  const q = (ctx.ui.aiQuery || '').toLowerCase();
  const provFilter = ctx.ui.aiProviderFilter || 'all';

  const filteredModels = models.filter((m) => {
    if (provFilter !== 'all' && m.provider_id !== provFilter) return false;
    if (q && !`${m.display_name} ${m.model_id} ${m.provider_name || ''} ${(m.capabilities || []).join(' ')}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const enabledModels = models.filter((m) => m.enabled);
  const enabledModelsCount = enabledModels.length;

  const primaryCta = tab === 'providers'
    ? `<button type="button" class="btn btn-primary" data-open-provider-form="new">${icon('plus', 14)} 新增 AI 服务商</button>`
    : tab === 'models'
      ? `<button type="button" class="btn btn-primary" ${providers.length === 0 ? 'disabled title="请先新增至少一个 AI 服务商"' : ''} data-open-aimodel-form="new">${icon('plus', 14)} 新增 AI 模型</button>`
      : '';

  const providerFilterOpts = providers.map((p) => ({ value: p.id, label: p.name }));

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'models' ? 'active' : ''}" data-ai-tab="models">可用 AI 模型 <span class="tab-count font-mono">${models.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'providers' ? 'active' : ''}" data-ai-tab="providers">AI 服务商配置 <span class="tab-count font-mono">${providers.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'roles' ? 'active' : ''}" data-ai-tab="roles">Agent 角色路由 <span class="tab-count font-mono">${roles.length}</span></button>
      </div>
      <div class="flex-row" style="gap:8px;">
        ${tab === 'models' && enabledModelsCount > 0 ? `
          <button type="button" class="btn" ${ctx.ui.busyKey === 'test-all-models' ? 'disabled' : ''} data-test-all-aimodels="1">
            ${icon('refresh', 14)} ${ctx.ui.busyKey === 'test-all-models' ? '批量测通中…' : `批量测通 (${enabledModelsCount})`}
          </button>
        ` : ''}
        ${tab !== 'providers' ? `<button type="button" class="btn" data-open-provider-form="new">${icon('plus', 14)} 新增服务商</button>` : ''}
        ${primaryCta}
      </div>
    </div>

    <div class="page-body">
      ${tab === 'models' ? `
        <div class="card-l2">
          <div class="panel-layer2">
            <div class="filter-left flex-wrap" style="gap:8px;">
              <div class="search-box">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="搜索模型名、Model ID、能力标签…" value="${escapeHtml(ctx.ui.aiQuery || '')}" data-focus-key="ai:search" data-ai-search="1" />
              </div>
              ${renderAdaptivePills({
                pickerId: 'ai-toolbar-provider',
                options: providerFilterOpts,
                value: provFilter,
                actionAttr: 'ai-prov-pill',
                mode: 'toolbar',
                pickerState: ctx.ui.pickers,
                allOption: { value: 'all', label: `全部服务商`, count: providers.length },
                placeholder: '检索服务商…',
              })}
            </div>
            <div class="filter-right">
              <span class="text-xs text-subtle font-mono">已启用 ${enabledModelsCount} / ${models.length}</span>
            </div>
          </div>

          ${filteredModels.length === 0 ? emptyState({
            title: models.length === 0 ? '尚未配置任何可用 AI 模型（0）' : '没有匹配的 AI 模型',
            description: providers.length === 0
              ? '请先在「AI 服务商配置」选用内置供应商模板或接入内网网关，再在线探测批量导入模型。'
              : (models.length === 0 ? '可在「AI 服务商配置」点击「探测模型」自动批量导入，或点击右上角手动新增。' : '当前筛选条件下无匹配模型，可清除筛选条件重试。'),
            actionHtml: providers.length === 0
              ? `<button type="button" class="btn" data-ai-tab="providers">${icon('plus', 14)} 去配置 AI 服务商</button>`
              : models.length === 0
                ? `<button type="button" class="btn" data-open-discover-models="${escapeHtml(providers[0].id)}">${icon('search', 14)} 在线探测并导入模型</button>`
                : `<button type="button" class="btn" data-ai-clear-filter="1">清除筛选条件</button>`,
          }) : `
            <div class="table-scroll" data-scroll-key="ai-models-table">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>展示名称 / Model ID</th>
                    <th>所属服务商</th>
                    <th>能力标签</th>
                    <th class="col-num">上下文</th>
                    <th>启停</th>
                    <th>最近测通</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${filteredModels.map((m) => {
                    const busy = ctx.ui.busyKey === `test-model:${m.id}`;
                    const testCell = m.last_test_at
                      ? (m.last_test_ok
                        ? `${statusTag(`正常 · ${m.last_test_latency_ms ?? '—'}ms`, 'success')}<div class="cell-sub truncate" style="max-width:210px;" title="${escapeHtml(m.last_test_msg)}">${escapeHtml(m.last_test_msg)}</div>`
                        : `${statusTag('测通失败', 'error')}<div class="cell-sub truncate" style="max-width:210px;" title="${escapeHtml(m.last_test_msg)}">${escapeHtml(m.last_test_msg)}</div>`)
                      : neutralTag('未测试');
                    return `
                      <tr>
                        <td>
                          <div class="fw-500">${escapeHtml(m.display_name)}</div>
                          <div class="cell-sub font-mono">${escapeHtml(m.model_id)}</div>
                        </td>
                        <td>
                          <div class="text-sm">${escapeHtml(m.provider_name || '—')}</div>
                          <div class="cell-sub">${neutralTag(PTYPE_LABELS[m.provider_type] || m.provider_type || '—')}</div>
                        </td>
                        <td>
                          <div class="flex-row flex-wrap" style="gap:4px;">
                            ${(m.capabilities || []).slice(0, 3).map((c) => neutralTag(c)).join('') || '<span class="text-subtle">—</span>'}
                            ${(m.capabilities || []).length > 3 ? neutralTag(`+${m.capabilities.length - 3}`) : ''}
                          </div>
                        </td>
                        <td class="col-num font-mono">${m.context_length ? `${Math.round(m.context_length / 1024)}K` : '—'}</td>
                        <td>
                          <button type="button" class="switch-track" role="switch" aria-checked="${m.enabled}" data-toggle-aimodel="${escapeHtml(m.id)}">
                            <span class="switch-thumb"></span>
                          </button>
                        </td>
                        <td>${testCell}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" ${busy ? 'disabled' : ''} data-test-aimodel="${escapeHtml(m.id)}">${busy ? '测试中…' : '测通'}</button>
                            <button type="button" class="btn btn-sm" data-open-aimodel-form="${escapeHtml(m.id)}">编辑</button>
                            <button type="button" class="btn btn-sm" data-confirm-delete="aimodel" data-target-id="${escapeHtml(m.id)}" data-target-name="${escapeHtml(m.display_name)}">删除</button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      ` : tab === 'providers' ? `
        ${presets.length ? `
          <div class="card-l1" style="margin-bottom:12px;">
            <div class="flex-between flex-wrap">
              <div class="text-xs fw-600">内置供应商预设（点击直达全宽创建子界面并预填协议与官方地址）</div>
              <span class="text-xs text-subtle font-mono">${presets.length} 个模板</span>
            </div>
            <div class="choice-pills" style="margin-top:8px;">
              ${presets.map((pr) => `
                <button type="button" class="choice-pill" data-open-provider-preset="${escapeHtml(pr.key)}" title="${escapeHtml(pr.base_url)}">
                  + ${escapeHtml(pr.name)}
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div class="card-l2">
          ${providers.length === 0 ? emptyState({
            title: '尚未接入任何 AI 服务商（0）',
            description: '点击上方任一预设胶囊或右上角「新增 AI 服务商」，填入 API Key 即可在线探测并批量导入模型。',
          }) : `
            <div class="table-scroll" data-scroll-key="ai-providers-table">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>服务商名称 / Base URL</th>
                    <th>协议类型</th>
                    <th>API Key（脱敏）</th>
                    <th class="col-num">已导入模型</th>
                    <th>最近连通 / 检测</th>
                    <th class="col-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${providers.map((p) => {
                    const busyTest = ctx.ui.busyKey === `test-prov:${p.id}`;
                    const pModels = models.filter((m) => m.provider_id === p.id);
                    const testCell = p.last_test_at
                      ? (p.last_test_ok
                        ? `${statusTag('连通正常', 'success')}<div class="cell-sub truncate" style="max-width:220px;" title="${escapeHtml(p.last_test_msg)}">${escapeHtml(p.last_test_msg)}</div>`
                        : `${statusTag('连通失败', 'error')}<div class="cell-sub truncate" style="max-width:220px;" title="${escapeHtml(p.last_test_msg)}">${escapeHtml(p.last_test_msg)}</div>`)
                      : `${neutralTag('未测试')}<div class="cell-sub font-mono">超时 ${p.timeout_s}s</div>`;
                    return `
                      <tr>
                        <td>
                          <div class="fw-500">${escapeHtml(p.name)} ${p.enabled ? '' : neutralTag('已停用')}</div>
                          <div class="cell-sub font-mono truncate" style="max-width:280px;" title="${escapeHtml(p.base_url)}">${escapeHtml(p.base_url)}</div>
                        </td>
                        <td>${neutralTag(PTYPE_LABELS[p.provider_type] || p.provider_type)}</td>
                        <td class="font-mono text-xs">${p.has_api_key ? escapeHtml(p.api_key_masked) : '<span class="text-subtle">无密钥</span>'}</td>
                        <td class="col-num font-mono text-xs">${pModels.length} 个</td>
                        <td>${testCell}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm" data-open-discover-models="${escapeHtml(p.id)}">${icon('search', 13)} 探测模型</button>
                            <button type="button" class="btn btn-sm" data-open-provider-form="${escapeHtml(p.id)}">编辑</button>
                            ${renderRowMoreMenu({
                              menuId: `prov:${p.id}`,
                              openMenuId: ctx.ui.openRowMenuId,
                              items: [
                                { label: busyTest ? '测试中…' : '连通性测通', disabled: busyTest, attrs: `data-test-provider="${escapeHtml(p.id)}"` },
                                { label: '删除服务商（级联模型）', danger: true, attrs: `data-confirm-delete="provider" data-target-id="${escapeHtml(p.id)}" data-target-name="${escapeHtml(p.name)}"` },
                              ],
                            })}
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      ` : `
        <div class="flex-col" style="gap:12px;">
          ${roles.map((r) => {
            const prim = models.find((m) => m.id === r.primary_model_id);
            const rcfg = r.runtime_config || { max_steps: 0, reasoning_effort: 'medium', max_context_tokens: 200000 };
            const primStatus = !prim
              ? statusTag('未绑定主模型', 'warning', false)
              : prim.last_test_ok === true
                ? statusTag(`主模型正常 · ${prim.last_test_latency_ms ?? '—'}ms`, 'success')
                : prim.last_test_ok === false
                  ? statusTag('主模型测通异常', 'error')
                  : statusTag('主模型未测通', 'neutral', false);
            const roleModelOpts = enabledModels.map((m) => ({
              value: m.id,
              label: m.display_name || m.model_id,
              sub: m.provider_name || m.model_id,
            }));

            return `
              <div class="card-l2-padded flex-col" style="gap:12px;">
                <div class="flex-between flex-wrap" style="gap:8px;">
                  <div>
                    <div class="flex-row flex-wrap" style="gap:6px;">
                      <span class="fw-600">${escapeHtml(r.role_name)}</span>
                      <span class="font-mono text-xs text-subtle">(${escapeHtml(r.role_key)})</span>
                      ${primStatus}
                    </div>
                    <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(r.description)}</div>
                  </div>
                  <div class="flex-row" style="gap:8px;align-items:center;">
                    ${prim ? `<button type="button" class="btn btn-sm" data-test-aimodel="${escapeHtml(prim.id)}">测通主模型</button>` : ''}
                    <button type="button" class="btn btn-sm" data-reset-role-binding="${escapeHtml(r.role_key)}">${icon('rotateCcw', 13)} 恢复默认</button>
                    <span class="text-xs text-subtle font-mono">更新：${fmtDate(r.updated_at)}</span>
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">默认主模型</label>
                    ${renderAdaptivePills({
                      pickerId: `role-primary-${r.role_key}`,
                      options: roleModelOpts,
                      value: r.primary_model_id || '',
                      actionAttr: 'role-pick-primary',
                      actionPrefix: `${r.role_key}|`,
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: { value: '', label: '未绑定' },
                      placeholder: '检索可用主模型…',
                    })}
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">备用回退模型</label>
                    ${renderAdaptivePills({
                      pickerId: `role-fallback-${r.role_key}`,
                      options: roleModelOpts,
                      value: r.fallback_model_id || '',
                      actionAttr: 'role-pick-fallback',
                      actionPrefix: `${r.role_key}|`,
                      mode: 'inline',
                      pickerState: ctx.ui.pickers,
                      allOption: { value: '', label: '不配置' },
                      placeholder: '检索可用备用模型…',
                    })}
                  </div>
                </div>

                <div class="form-grid-2" style="padding-top:10px;border-top:1px solid var(--c-border-light);">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">执行引擎 (Executor)</label>
                    ${renderChoicePills({
                      size: 'sm',
                      value: rcfg.executor || 'opencode',
                      actionAttr: 'role-pick-cfg',
                      actionPrefix: `${r.role_key}|executor|`,
                      options: [
                        { value: 'opencode', label: `OpenCode CLI${ctx.data.opencodeStatus?.available ? ` (${ctx.data.opencodeStatus.version || '就绪'})` : ' (自动回退)'}` },
                        { value: 'builtin', label: '内置 Python Runtime（零依赖）' },
                      ],
                    })}
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">迭代步数策略（到达阈值安全转暂停）</label>
                    ${renderChoicePills({
                      size: 'sm',
                      value: String(rcfg.max_steps ?? 0),
                      actionAttr: 'role-pick-cfg',
                      actionPrefix: `${r.role_key}|max_steps|`,
                      options: [
                        { value: '0', label: '无限制' },
                        { value: '20', label: '20 步暂停' },
                        { value: '50', label: '50 步暂停' },
                      ],
                    })}
                  </div>
                </div>

                <div class="form-grid-2">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">思考强度 (Reasoning Effort)</label>
                    ${renderChoicePills({
                      size: 'sm',
                      value: rcfg.reasoning_effort || 'medium',
                      actionAttr: 'role-pick-cfg',
                      actionPrefix: `${r.role_key}|reasoning_effort|`,
                      options: [
                        { value: 'auto', label: '自动' },
                        { value: 'low', label: '低' },
                        { value: 'medium', label: '中' },
                        { value: 'high', label: '高' },
                        { value: 'max', label: '最高' },
                      ],
                    })}
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">最高上下文预算（达 85% 自动分级压缩）</label>
                    ${renderChoicePills({
                      size: 'sm',
                      value: String(rcfg.max_context_tokens || 200000),
                      actionAttr: 'role-pick-cfg',
                      actionPrefix: `${r.role_key}|max_context_tokens|`,
                      options: [
                        { value: '128000', label: '128K' },
                        { value: '200000', label: '200K' },
                        { value: '256000', label: '256K' },
                        { value: '1000000', label: '1M' },
                      ],
                    })}
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `}
    </div>
  `;
}
