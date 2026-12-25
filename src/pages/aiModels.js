// 功能 4：内置常见供应商 + 实时检测并批量导入可用模型 + 批量测通 + Agent 角色路由
import { icon } from '../components/icons.js';
import {
  emptyState,
  escapeHtml,
  fmtDate,
  neutralTag,
  statusTag,
} from '../components/primitives.js';

const PTYPE_LABELS = {
  openai_compatible: 'OpenAI 兼容',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  local_xengine: '本地端点',
};

export function renderAiModels(ctx) {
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

  const enabledModelsCount = models.filter((m) => m.enabled).length;
  const primaryCta = tab === 'providers'
    ? `<button type="button" class="btn btn-primary" data-open-provider-form="new">${icon('plus', 14)} 新增 AI 服务商</button>`
    : `<button type="button" class="btn btn-primary" ${providers.length === 0 ? 'disabled title="请先新增至少一个 AI 服务商"' : ''} data-open-aimodel-form="new">${icon('plus', 14)} 新增可用 AI 模型</button>`;

  return `
    <div class="page-subnav">
      <div class="pill-tabs" role="tablist">
        <button type="button" class="pill-tab ${tab === 'models' ? 'active' : ''}" data-ai-tab="models">可用 AI 模型 <span class="tab-count">${models.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'providers' ? 'active' : ''}" data-ai-tab="providers">AI 服务商配置 <span class="tab-count">${providers.length}</span></button>
        <button type="button" class="pill-tab ${tab === 'roles' ? 'active' : ''}" data-ai-tab="roles">Agent 角色路由 <span class="tab-count">${roles.length}</span></button>
      </div>
      <div class="flex-row">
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
            <div class="filter-left">
              <div class="search-box">
                ${icon('search', 15)}
                <input type="search" class="search-input" placeholder="搜索模型名、Model ID、能力标签…" value="${escapeHtml(ctx.ui.aiQuery || '')}" data-ai-search="1" />
              </div>
              <select class="select-ctrl" data-ai-prov-filter="1" aria-label="按服务商筛选">
                <option value="all" ${provFilter === 'all' ? 'selected' : ''}>全部服务商 (${providers.length})</option>
                ${providers.map((p) => `<option value="${escapeHtml(p.id)}" ${provFilter === p.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
              </select>
            </div>
            <div class="filter-right">
              <span class="text-xs text-subtle">启用中 ${enabledModelsCount} / ${models.length}</span>
            </div>
          </div>

          ${filteredModels.length === 0 ? emptyState({
            title: models.length === 0 ? '尚未配置任何可用 AI 模型（0）' : '没有匹配的 AI 模型',
            description: providers.length === 0
              ? '先到「AI 服务商配置」一键套用内置常见供应商（OpenAI / Anthropic / Gemini / DeepSeek / Kimi / 百炼 / 火山方舟等），然后点击「检测可用模型」批量导入。'
              : '可在「AI 服务商配置」点击「检测可用模型」自动拉取并勾选导入，或直接手动录入模型 ID。',
            actionHtml: providers.length === 0
              ? `<button type="button" class="btn btn-primary" data-ai-tab="providers">${icon('plus', 14)} 去配置内置常见供应商</button>`
              : `<button type="button" class="btn btn-primary" data-open-discover-models="${escapeHtml(providers[0].id)}">${icon('search', 14)} 检测可用模型并导入</button>`,
          }) : `
            <div class="table-scroll">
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
                            ${(m.capabilities || []).length ? m.capabilities.map((c) => neutralTag(c)).join('') : '<span class="text-subtle">—</span>'}
                          </div>
                        </td>
                        <td class="col-num">${m.context_length ? `${Math.round(m.context_length / 1024)}K` : '—'}</td>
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
        <!-- 内置常见供应商快速接入托盘 -->
        <div class="card-l1">
          <div class="flex-between flex-wrap">
            <div class="text-sm fw-600">内置常见供应商（一键预填官方接口地址与协议，填入 API Key 即可检测可用模型）</div>
            <span class="text-xs text-subtle">${presets.length} 个预设模板</span>
          </div>
          <div class="flex-row flex-wrap" style="gap:8px;margin-top:8px;">
            ${presets.map((pr) => `
              <button type="button" class="btn btn-sm" data-open-provider-preset="${escapeHtml(pr.key)}" title="${escapeHtml(pr.base_url)}">
                ${icon('plus', 12)} ${escapeHtml(pr.name)}
              </button>
            `).join('')}
          </div>
        </div>

        <div class="card-l2">
          ${providers.length === 0 ? emptyState({
            title: '尚未接入任何 AI 服务商（0）',
            description: '点击上方任一内置常见供应商按钮，只需粘贴你的 API Key 即可一键保存，并点击「检测可用模型」自动发现与勾选导入模型。',
            actionHtml: `<button type="button" class="btn btn-primary" data-open-provider-form="new">${icon('plus', 14)} 自定义新增 AI 服务商</button>`,
          }) : `
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>服务商名称 / Base URL</th>
                    <th>协议类型</th>
                    <th>API Key（脱敏）</th>
                    <th>已导入模型</th>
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
                      : `${neutralTag('未测试')}<div class="cell-sub">超时 ${p.timeout_s}s</div>`;
                    return `
                      <tr>
                        <td>
                          <div class="fw-500">${escapeHtml(p.name)} ${p.enabled ? '' : neutralTag('已停用')}</div>
                          <div class="cell-sub font-mono truncate" style="max-width:280px;" title="${escapeHtml(p.base_url)}">${escapeHtml(p.base_url)}</div>
                        </td>
                        <td>${neutralTag(PTYPE_LABELS[p.provider_type] || p.provider_type)}</td>
                        <td class="font-mono text-xs">${p.has_api_key ? escapeHtml(p.api_key_masked) : '<span class="text-subtle">无密钥</span>'}</td>
                        <td class="font-mono text-xs">${pModels.length} 个</td>
                        <td>${testCell}</td>
                        <td class="col-actions">
                          <div class="row-actions">
                            <button type="button" class="btn btn-sm btn-primary" data-open-discover-models="${escapeHtml(p.id)}">${icon('search', 13)} 检测可用模型</button>
                            <button type="button" class="btn btn-sm" ${busyTest ? 'disabled' : ''} data-test-provider="${escapeHtml(p.id)}">${busyTest ? '测试中…' : '测通'}</button>
                            <button type="button" class="btn btn-sm" data-open-provider-form="${escapeHtml(p.id)}">编辑</button>
                            <button type="button" class="btn btn-sm" data-confirm-delete="provider" data-target-id="${escapeHtml(p.id)}" data-target-name="${escapeHtml(p.name)}">删除</button>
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
            const enabledModels = models.filter((m) => m.enabled);
            const prim = models.find((m) => m.id === r.primary_model_id);
            const rcfg = r.runtime_config || { max_steps: 0, reasoning_effort: 'medium', max_context_tokens: 200000 };
            const primStatus = !prim
              ? statusTag('未绑定主模型', 'warning', false)
              : prim.last_test_ok === true
                ? statusTag(`主模型正常 · ${prim.last_test_latency_ms ?? '—'}ms`, 'success')
                : prim.last_test_ok === false
                  ? statusTag('主模型最近测通失败', 'error')
                  : statusTag('主模型尚未测通', 'neutral', false);
            return `
              <div class="card-l2-padded flex-col" style="gap:14px;">
                <div class="flex-between flex-wrap" style="gap:8px;">
                  <div>
                    <div class="flex-row flex-wrap" style="gap:6px;">
                      <span class="fw-600">${escapeHtml(r.role_name)}</span>
                      <span class="font-mono text-xs text-subtle">(${escapeHtml(r.role_key)})</span>
                      ${primStatus}
                    </div>
                    <div class="text-xs text-muted" style="margin-top:2px;">${escapeHtml(r.description)}</div>
                  </div>
                  <div class="flex-row" style="gap:8px;">
                    ${prim ? `<button type="button" class="btn btn-sm" data-test-aimodel="${escapeHtml(prim.id)}">测通主模型</button>` : ''}
                    <span class="text-xs text-subtle font-mono">更新：${fmtDate(r.updated_at)}</span>
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">默认主模型</label>
                    <div class="choice-pills" style="gap:5px;">
                      <button type="button" class="choice-pill ${!r.primary_model_id ? 'is-selected' : ''}" style="font-size:12px;" data-role-pick-primary="${escapeHtml(r.role_key)}|">未绑定</button>
                      ${enabledModels.map((m) => `
                        <button type="button" class="choice-pill ${r.primary_model_id === m.id ? 'is-selected' : ''}" style="font-size:12px;" data-role-pick-primary="${escapeHtml(r.role_key)}|${escapeHtml(m.id)}">
                          ${escapeHtml(m.display_name || m.model_id)}
                        </button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">备用回退模型</label>
                    <div class="choice-pills" style="gap:5px;">
                      <button type="button" class="choice-pill ${!r.fallback_model_id ? 'is-selected' : ''}" style="font-size:12px;" data-role-pick-fallback="${escapeHtml(r.role_key)}|">不配置</button>
                      ${enabledModels.map((m) => `
                        <button type="button" class="choice-pill ${r.fallback_model_id === m.id ? 'is-selected' : ''}" style="font-size:12px;" data-role-pick-fallback="${escapeHtml(r.role_key)}|${escapeHtml(m.id)}">
                          ${escapeHtml(m.display_name || m.model_id)}
                        </button>
                      `).join('')}
                    </div>
                  </div>
                </div>
                <div class="form-grid-2" style="padding-top:10px;border-top:1px solid var(--c-border-subtle);">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">执行引擎（Executor）</label>
                    <div class="choice-pills" style="gap:4px;">
                      ${[
                        ['opencode', `OpenCode CLI${ctx.data.opencodeStatus?.available ? ` (${ctx.data.opencodeStatus.version || '就绪'})` : ' (未安装将自动回退)'}`],
                        ['builtin', '内置 Python Runtime（零依赖）'],
                      ].map(([val, lbl]) => `
                        <button type="button" class="choice-pill ${(rcfg.executor || 'opencode') === val ? 'is-selected' : ''}" style="padding:2px 9px;font-size:11.5px;" data-role-pick-cfg="${escapeHtml(r.role_key)}|executor|${val}">${escapeHtml(lbl)}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">迭代步数策略（推荐无限制）</label>
                    <div class="choice-pills" style="gap:4px;">
                      ${[[0, '无限制'], [20, '20 步暂停'], [50, '50 步暂停']].map(([val, lbl]) => `
                        <button type="button" class="choice-pill ${Number(rcfg.max_steps ?? 0) === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-role-pick-cfg="${escapeHtml(r.role_key)}|max_steps|${val}">${lbl}</button>
                      `).join('')}
                    </div>
                  </div>
                </div>
                <div class="form-grid-2">
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">思考强度（Reasoning Effort）</label>
                    <div class="choice-pills" style="gap:4px;">
                      ${[['auto', '自动'], ['low', '低'], ['medium', '中'], ['high', '高'], ['max', '极限']].map(([val, lbl]) => `
                        <button type="button" class="choice-pill ${(rcfg.reasoning_effort || 'medium') === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-role-pick-cfg="${escapeHtml(r.role_key)}|reasoning_effort|${val}">${lbl}</button>
                      `).join('')}
                    </div>
                  </div>
                  <div class="field-group" style="margin:0;">
                    <label class="field-label">最高上下文预算（默认 200K）</label>
                    <div class="choice-pills" style="gap:4px;">
                      ${[[128000, '128K'], [200000, '200K'], [256000, '256K'], [1000000, '1M']].map(([val, lbl]) => `
                        <button type="button" class="choice-pill ${Number(rcfg.max_context_tokens || 200000) === val ? 'is-selected' : ''}" style="padding:2px 8px;font-size:11.5px;" data-role-pick-cfg="${escapeHtml(r.role_key)}|max_context_tokens|${val}">${lbl}</button>
                      `).join('')}
                    </div>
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
