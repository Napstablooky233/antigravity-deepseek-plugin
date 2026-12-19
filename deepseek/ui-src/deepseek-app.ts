import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

declare const __DEEPSEEK_LOGO_DATA_URI__: string;

const app = new App({ name: 'DeepSeek Control Center', version: '0.3.0' }, {});

const MODEL_LABELS: Record<string, string> = {
  'deepseek-flash': 'deepseek-flash · DeepSeek V4.1 Flash',
  'deepseek-v4-pro': 'deepseek-v4-pro · DeepSeek V4 Pro',
  'deepseek-chat': 'deepseek-chat · Legacy Chat',
  'deepseek-reasoner': 'deepseek-reasoner · Legacy Reasoner',
};

function labelForModel(id: string): string {
  return MODEL_LABELS[id] || id;
}

type CollabRole = 'co-code' | 'refactor' | 'bugfix' | 'architect' | 'review' | 'read-only-strict';
const WRITE_ROLES: CollabRole[] = ['co-code', 'refactor', 'bugfix'];

interface RoleDef {
  id: CollabRole;
  title: string;
  sub: string;
  desc: string;
  kind: 'write' | 'read' | 'lock';
  tag: string;
}

const ROLE_DEFS: RoleDef[] = [
  { id: 'co-code', title: '模块编写', sub: 'Co-Coding', desc: '并行开发新功能与模块文件', kind: 'write', tag: '写入' },
  { id: 'refactor', title: '代码重构', sub: 'Refactoring', desc: '优化架构、清理冗余与提速', kind: 'write', tag: '写入' },
  { id: 'bugfix', title: 'Bug 调试修复', sub: 'Debug & Fix', desc: '定位报错根因并直接修复', kind: 'write', tag: '写入' },
  { id: 'architect', title: '架构与方案', sub: 'Architecture', desc: '系统设计、接口拆分与选型', kind: 'read', tag: '规划' },
  { id: 'review', title: '代码审查', sub: 'Code Review', desc: '审查 Diff、边界漏洞与安全', kind: 'read', tag: '只读' },
  { id: 'read-only-strict', title: '严格只读锁', sub: 'Strict Read-Only', desc: '禁止改写任何文件（与写入互斥）', kind: 'lock', tag: '安全锁' },
];

interface StageWeights {
  planning: number;
  coding: number;
  debugging: number;
  review: number;
}

interface SwarmPreferences {
  enabled: boolean;
  maxWriters: number;
  maxReviewers: number;
  autoReview: boolean;
}

interface Preferences {
  enabled: boolean;
  activationMode: 'mention' | 'auto';
  collaborationMode: string;
  collaborationRoles: CollabRole[];
  deepseekWorkWeight: number;
  stageWeights: StageWeights;
  proPolicy: 'explicit-only' | 'auto-complex';
  defaultThinking: boolean;
  defaultMaxSteps: number;
  customInstructions: string;
  allowRunCheck: boolean;
  autoCompact: boolean;
  swarm: SwarmPreferences;
}

interface StatusPayload {
  configured: boolean;
  source?: 'file' | 'env' | 'none';
  keyPreview?: string | null;
  defaultModel: string;
  availableModels?: string[];
  baseUrl: string;
  preferences?: Preferences;
  rulesPreview?: string;
  rulesSynced?: boolean;
  balance?: {
    is_available?: boolean;
    balance_infos?: Array<{ currency: string; total_balance: string }>;
  } | null;
}

const DEFAULT_PREFS: Preferences = {
  enabled: true,
  activationMode: 'mention',
  collaborationMode: 'co-code',
  collaborationRoles: ['co-code'],
  deepseekWorkWeight: 50,
  stageWeights: { planning: 50, coding: 50, debugging: 50, review: 50 },
  proPolicy: 'explicit-only',
  defaultThinking: true,
  defaultMaxSteps: 30,
  customInstructions: '',
  allowRunCheck: false,
  autoCompact: true,
  swarm: { enabled: true, maxWriters: 3, maxReviewers: 1, autoReview: true },
};

interface WeightPreset {
  id: string;
  icon: string;
  label: string;
  desc: string;
  overall: number;
  stages: StageWeights;
}

const WEIGHT_PRESETS: WeightPreset[] = [
  { id: 'balanced', icon: '⚖️', label: '均衡协同', desc: '全流程 50 / 50 并行协作', overall: 50, stages: { planning: 50, coding: 50, debugging: 50, review: 50 } },
  { id: 'agy-plan-ds-code', icon: '🧭', label: 'AGY规划·DS写码', desc: 'AGY 定架构，DS 高速编码', overall: 55, stages: { planning: 25, coding: 80, debugging: 70, review: 45 } },
  { id: 'ds-heavy', icon: '🚀', label: 'DS全主力', desc: 'DeepSeek 主力开发，省 AGY 额度', overall: 75, stages: { planning: 65, coding: 90, debugging: 85, review: 60 } },
  { id: 'bug-hunter', icon: '🔍', label: '专攻调试排障', desc: '集中火力修 Bug 与深度审查', overall: 56, stages: { planning: 30, coding: 40, debugging: 85, review: 70 } },
  { id: 'advisor', icon: '🛡️', label: '只读架构顾问', desc: '侧重方案评审，极少直接改码', overall: 38, stages: { planning: 40, coding: 0, debugging: 30, review: 80 } },
  { id: 'agy-lead', icon: '⚡', label: 'AGY主导轻辅', desc: 'AGY 承担主力，DS 轻度辅助', overall: 23, stages: { planning: 15, coding: 20, debugging: 25, review: 30 } },
];

const STAGE_META: Array<{ key: keyof StageWeights; label: string; writeStage?: boolean }> = [
  { key: 'planning', label: '架构与规划' },
  { key: 'coding', label: '编码与重构', writeStage: true },
  { key: 'debugging', label: 'Bug 调试修复', writeStage: true },
  { key: 'review', label: '代码审查验证' },
];

function weightTierLabel(dsPct: number): string {
  if (dsPct <= 25) return 'Antigravity 主导 · DeepSeek 轻度辅助';
  if (dsPct <= 45) return 'Antigravity 为主 · DeepSeek 承接子模块';
  if (dsPct <= 60) return '均衡协同 (50 / 50 并行分工)';
  if (dsPct <= 80) return 'DeepSeek 主力编码 · Antigravity 编排与验证';
  return 'DeepSeek 深度接管 · Antigravity 审查与测试';
}

let state: {
  status: StatusPayload;
  draftModel: string;
  customModelMode: boolean;
  customModelText: string;
  prefs: Preferences;
  apiKeyDraft: string;
  showKeySection: boolean;
  showFineSliders: boolean;
  saving: boolean;
  dirty: boolean;
  infoMsg: string;
  errorMsg: string;
} = {
  status: {
    configured: false,
    defaultModel: 'deepseek-flash',
    availableModels: ['deepseek-flash', 'deepseek-v4-pro'],
    baseUrl: 'https://api.deepseek.com',
    preferences: { ...DEFAULT_PREFS },
  },
  draftModel: 'deepseek-flash',
  customModelMode: false,
  customModelText: '',
  prefs: { ...DEFAULT_PREFS },
  apiKeyDraft: '',
  showKeySection: false,
  showFineSliders: false,
  saving: false,
  dirty: false,
  infoMsg: '',
  errorMsg: '',
};

function esc(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const msg = res.content?.map((c: any) => c.text).join(' ') || 'Tool error';
    throw new Error(msg);
  }
  return res.structuredContent as any;
}

function hydrateFromStatus(st: StatusPayload) {
  state.status = st;
  const models = st.availableModels?.length
    ? st.availableModels
    : ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-chat', 'deepseek-reasoner'];
  state.status.availableModels = models;
  const merged = { ...DEFAULT_PREFS, ...(st.preferences || {}) };
  const validSet = new Set<string>(ROLE_DEFS.map((r) => r.id));
  let roles = (Array.isArray(merged.collaborationRoles) ? merged.collaborationRoles : []).filter((r) =>
    validSet.has(r),
  ) as CollabRole[];
  if (roles.length === 0) {
    if (merged.collaborationMode === 'review-only') roles = ['review', 'read-only-strict'];
    else if (merged.collaborationMode === 'full') roles = ['co-code', 'refactor', 'bugfix', 'architect', 'review'];
    else if (validSet.has(merged.collaborationMode)) roles = [merged.collaborationMode as CollabRole];
    else roles = ['co-code'];
  }
  merged.collaborationRoles = roles;
  const baseW = Number.isFinite(Number(merged.deepseekWorkWeight)) ? Number(merged.deepseekWorkWeight) : 50;
  merged.deepseekWorkWeight = Math.min(100, Math.max(0, Math.round(baseW)));
  const sw = merged.stageWeights || ({} as Partial<StageWeights>);
  merged.stageWeights = {
    planning: Number.isFinite(Number(sw.planning)) ? Math.round(Number(sw.planning)) : merged.deepseekWorkWeight,
    coding: Number.isFinite(Number(sw.coding)) ? Math.round(Number(sw.coding)) : merged.deepseekWorkWeight,
    debugging: Number.isFinite(Number(sw.debugging)) ? Math.round(Number(sw.debugging)) : merged.deepseekWorkWeight,
    review: Number.isFinite(Number(sw.review)) ? Math.round(Number(sw.review)) : merged.deepseekWorkWeight,
  };
  merged.allowRunCheck = Boolean(merged.allowRunCheck);
  merged.autoCompact = merged.autoCompact !== false;
  const rawSwarm = (merged.swarm && typeof merged.swarm === 'object' ? merged.swarm : {}) as Partial<SwarmPreferences>;
  merged.swarm = {
    enabled: rawSwarm.enabled !== false,
    maxWriters: Math.min(4, Math.max(1, Math.round(Number(rawSwarm.maxWriters) || 3))),
    maxReviewers: Math.min(2, Math.max(1, Math.round(Number(rawSwarm.maxReviewers) || 1))),
    autoReview: rawSwarm.autoReview !== false,
  };
  state.prefs = merged;
  state.draftModel = st.defaultModel || 'deepseek-flash';
  state.customModelMode = !models.includes(state.draftModel);
  if (state.customModelMode) state.customModelText = state.draftModel;
  state.showKeySection = !st.configured;
  state.dirty = false;
}

async function refreshStatus() {
  try {
    state.errorMsg = '';
    const st = (await callTool('deepseek_status')) as StatusPayload;
    hydrateFromStatus(st);
  } catch (e: any) {
    state.errorMsg = e?.message || String(e);
  }
  render();
}

async function persistSettings(toastText?: string) {
  const st = state.status;
  const chosenModel = state.customModelMode
    ? state.customModelText.trim() || 'deepseek-flash'
    : state.draftModel || 'deepseek-flash';
  const newKey = state.apiKeyDraft.trim();
  if (!newKey && !st.configured) {
    state.errorMsg = '请先输入你的 DeepSeek API Key (sk-...)。';
    state.showKeySection = true;
    render();
    return;
  }
  try {
    state.saving = true;
    state.errorMsg = '';
    state.infoMsg = '';
    render();
    const updated = (await callTool('deepseek_save_config', {
      ...(newKey ? { apiKey: newKey } : {}),
      defaultModel: chosenModel,
      preferences: state.prefs,
    })) as StatusPayload;
    state.apiKeyDraft = '';
    hydrateFromStatus(updated);
    state.saving = false;
    state.infoMsg =
      toastText ||
      (updated.rulesSynced ? '已保存并实时同步到 Antigravity 协作规则' : '设置已保存');
    render();
  } catch (e: any) {
    state.saving = false;
    state.errorMsg = e?.message || String(e);
    render();
  }
}

function render() {
  const root = document.getElementById('app')!;
  const st = state.status;
  const p = state.prefs;
  const models = st.availableModels || ['deepseek-flash', 'deepseek-v4-pro'];
  const bal = st.balance?.balance_infos?.[0];
  const balBadge = bal ? `${bal.total_balance} ${bal.currency}` : null;
  const hasWrite = p.collaborationRoles.some((r) => WRITE_ROLES.includes(r));
  const hasStrictLock = p.collaborationRoles.includes('read-only-strict');

  root.innerHTML = `
    <div class="container">
      <div class="hero ${p.enabled ? 'is-on' : 'is-off'}">
        <div class="hero-left">
          <div class="logo-wrap">
            <img class="logo-img" src="${__DEEPSEEK_LOGO_DATA_URI__}" alt="DeepSeek" />
          </div>
          <div class="hero-meta">
            <div class="hero-title-row">
              <span class="hero-title">DeepSeek Control Center</span>
              <span class="status-chip ${p.enabled ? 'chip-on' : 'chip-off'}">${p.enabled ? '运行中' : '已暂停'}</span>
            </div>
            <div class="hero-sub">
              ${st.configured ? `<span>${esc(st.keyPreview || '')}</span>` : `<span class="warn-text">未配置 API Key</span>`}
              ${balBadge ? `<span class="sep">·</span><span class="bal-text">余额 ${esc(balBadge)}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="hero-right">
          <button class="icon-btn" id="refresh-btn" title="刷新状态与余额">↻</button>
          <label class="master-switch" title="全局总开关（无需去插件列表反复禁用/启用）">
            <input type="checkbox" id="master-switch-chk" ${p.enabled ? 'checked' : ''} ${state.saving ? 'disabled' : ''} />
            <span class="slider"></span>
          </label>
        </div>
      </div>

      ${!p.enabled ? `<div class="paused-banner">⏸ DeepSeek 协作总开关已关闭——插件保持常驻，Antigravity 暂时不会调用 DeepSeek。点击右上角开关即可随时恢复。</div>` : ''}
      ${state.infoMsg ? `<div class="toast ok">✓ ${esc(state.infoMsg)}</div>` : ''}
      ${state.errorMsg ? `<div class="toast err">⚠ ${esc(state.errorMsg)}</div>` : ''}

      <div class="settings-body ${p.enabled ? '' : 'dimmed'}">
        <section class="card">
          <div class="section-head">
            <div>
              <h3>触发方式</h3>
              <p class="section-sub">决定 Antigravity 何时调度 DeepSeek 介入任务</p>
            </div>
            <span class="pill">${p.activationMode === 'auto' ? '自动协作' : '点名触发'}</span>
          </div>
          <div class="segmented">
            <button type="button" class="seg-btn ${p.activationMode === 'auto' ? 'active' : ''}" data-act="auto">
              <span class="seg-title">⚡ 自动激活 (Auto)</span>
              <span class="seg-desc">编码/重构/调试任务自动调度</span>
            </button>
            <button type="button" class="seg-btn ${p.activationMode === 'mention' ? 'active' : ''}" data-act="mention">
              <span class="seg-title">💬 仅点名时 (Mention)</span>
              <span class="seg-desc">仅明确提到 DeepSeek 时调用</span>
            </button>
          </div>
        </section>

        <section class="card">
          <div class="section-head">
            <div>
              <h3>协作角色 <span class="muted-inline">· 细粒度多选</span></h3>
              <p class="section-sub">自由组合权限，互斥项自动锁定</p>
            </div>
            <span class="pill ${hasWrite ? 'pill-write' : 'pill-read'}">${hasWrite ? '可读写' : '仅只读'} · ${p.collaborationRoles.length} 项</span>
          </div>
          <div class="role-grid">
            ${ROLE_DEFS.map((role) => {
              const checked = p.collaborationRoles.includes(role.id);
              const conflictReason =
                !checked && role.kind === 'write' && hasStrictLock
                  ? '与「严格只读锁」互斥'
                  : !checked && role.kind === 'lock' && hasWrite
                    ? '与写入类角色互斥'
                    : '';
              const disabled = Boolean(conflictReason);
              return `
                <label class="role-card ${checked ? 'selected' : ''} ${disabled ? 'conflict' : ''} kind-${role.kind}">
                  <input type="checkbox" class="sr-only" name="collaborationRoles" value="${role.id}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
                  <div class="role-top">
                    <span class="check-box ${checked ? 'is-checked' : ''}">${checked ? '✓' : ''}</span>
                    <span class="role-tag tag-${role.kind}">${esc(role.tag)}</span>
                  </div>
                  <div class="role-title">${esc(role.title)} <span class="role-sub">${esc(role.sub)}</span></div>
                  <div class="role-desc">${esc(role.desc)}</div>
                  ${conflictReason ? `<div class="conflict-pill">⛔ ${esc(conflictReason)}</div>` : ''}
                </label>
              `;
            }).join('')}
          </div>
        </section>

        <section class="card">
          <div class="section-head">
            <div>
              <h3>工作权重比重 <span class="muted-inline">· 场景预设</span></h3>
              <p class="section-sub" id="weight-tier-desc">${esc(weightTierLabel(p.deepseekWorkWeight))}</p>
            </div>
            <span class="pill" id="weight-pill">AGY ${100 - p.deepseekWorkWeight}% / DS ${p.deepseekWorkWeight}%</span>
          </div>

          <div class="preset-card-grid">
            ${WEIGHT_PRESETS.map((pr) => {
              const isMatch =
                p.stageWeights.planning === pr.stages.planning &&
                p.stageWeights.coding === pr.stages.coding &&
                p.stageWeights.debugging === pr.stages.debugging &&
                p.stageWeights.review === pr.stages.review;
              return `
                <button type="button" class="preset-card weight-preset-btn ${isMatch ? 'active' : ''}" data-preset="${pr.id}">
                  <div class="preset-top">
                    <span class="preset-title">${pr.icon} ${esc(pr.label)}</span>
                    <span class="preset-ratio">DS ${pr.overall}%</span>
                  </div>
                  <div class="preset-desc">${esc(pr.desc)}</div>
                  <div class="preset-tags">规${pr.stages.planning}% · 编${pr.stages.coding}% · 调${pr.stages.debugging}% · 审${pr.stages.review}%</div>
                </button>
              `;
            }).join('')}
          </div>

          <div class="split-summary">
            <div class="split-legend">
              <span>当前配比 · Antigravity <strong id="agy-pct-txt">${100 - p.deepseekWorkWeight}%</strong></span>
              <span>DeepSeek <strong id="ds-pct-txt">${p.deepseekWorkWeight}%</strong></span>
            </div>
            <div class="split-bar">
              <div class="split-agy" id="split-agy-bar" style="width:${100 - p.deepseekWorkWeight}%"></div>
              <div class="split-ds" id="split-ds-bar" style="width:${p.deepseekWorkWeight}%"></div>
            </div>
            <div class="stage-pills-row">
              ${STAGE_META.map((sm) => `<span class="stage-chip">${esc(sm.label)} <strong>DS ${p.stageWeights[sm.key]}%</strong></span>`).join('')}
            </div>
            <button type="button" class="btn-link" id="toggle-sliders-btn">
              ${state.showFineSliders ? '收起自定义滑条 ▴' : '需要手动微调比例？展开滑条 ▾'}
            </button>
          </div>

          ${
            state.showFineSliders
              ? `<div class="fine-sliders-panel">
                  <div class="overall-weight-box">
                    <div class="stage-head">
                      <span class="stage-name">总权重联动</span>
                      <span class="stage-val">AGY ${100 - p.deepseekWorkWeight}% / DS ${p.deepseekWorkWeight}%</span>
                    </div>
                    <input id="weight-range" type="range" min="0" max="100" step="1" value="${p.deepseekWorkWeight}" />
                  </div>
                  <div class="stage-grid">
                    ${STAGE_META.map((sm) => {
                      const val = p.stageWeights[sm.key];
                      const lockedNote = sm.writeStage && hasStrictLock ? ' · 只读锁' : '';
                      return `
                        <div class="stage-item">
                          <div class="stage-head">
                            <span class="stage-name">${esc(sm.label)}${lockedNote ? `<span class="lock-note">${lockedNote}</span>` : ''}</span>
                            <span class="stage-val" id="stage-val-${sm.key}">DS ${val}%</span>
                          </div>
                          <input class="stage-range" data-stage="${sm.key}" type="range" min="0" max="100" step="1" value="${val}" />
                        </div>
                      `;
                    }).join('')}
                  </div>
                </div>`
              : ''
          }
        </section>

        <section class="card">
          <div class="section-head">
            <div>
              <h3>DeepSeek Swarm 多 Agent 协作（多写少测）</h3>
              <p class="section-sub">多个 Worker 按不重叠路径锁并行编写不同模块，最后由 1–2 个集中审测 Agent 统一把关</p>
            </div>
            <label class="mini-switch">
              <input type="checkbox" id="swarm-enabled-chk" ${p.swarm.enabled ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>

          <div class="${p.swarm.enabled ? '' : 'swarm-disabled'}">
            <div class="row-between" style="margin-bottom:10px">
              <span class="swarm-topo-pill">多对一拓扑 · 最多 ${p.swarm.maxWriters} 并行写 → ${p.swarm.maxReviewers} 集中审测</span>
            </div>

            <div class="grid-two">
              <div class="field">
                <label>并行编写 Worker 上限 (1–4)</label>
                <div class="preset-chips">
                  ${[1, 2, 3, 4]
                    .map((n) => `<button type="button" class="chip-btn swarm-writer-btn ${p.swarm.maxWriters === n ? 'active' : ''}" data-swarm-writers="${n}">${n} 个</button>`)
                    .join('')}
                </div>
              </div>

              <div class="field">
                <label>集中审测 Agent 数量 (1–2)</label>
                <div class="preset-chips">
                  ${[1, 2]
                    .map((n) => `<button type="button" class="chip-btn swarm-reviewer-btn ${p.swarm.maxReviewers === n ? 'active' : ''}" data-swarm-reviewers="${n}">${n} 个</button>`)
                    .join('')}
                </div>
              </div>
            </div>

            <div class="toggle-row">
              <div>
                <div class="toggle-title">写完自动触发集中审测</div>
                <div class="toggle-sub">并行编写完成后自动汇总改动交给只读审测 Agent 查跨模块集成与边界问题</div>
              </div>
              <label class="mini-switch">
                <input type="checkbox" id="swarm-autoreview-chk" ${p.swarm.autoReview ? 'checked' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          </div>
        </section>

        <section class="card">
          <div class="section-head">
            <div>
              <h3>模型与执行预算</h3>
              <p class="section-sub">配置默认模型、Pro 升级策略与步数上限</p>
            </div>
          </div>

          <div class="grid-two">
            <div class="field">
              <label for="model-select">默认协作模型</label>
              <select id="model-select">
                ${models
                  .map(
                    (m) =>
                      `<option value="${esc(m)}" ${!state.customModelMode && state.draftModel === m ? 'selected' : ''}>${esc(labelForModel(m))}</option>`,
                  )
                  .join('')}
                <option value="__custom__" ${state.customModelMode ? 'selected' : ''}>自定义模型 ID...</option>
              </select>
            </div>

            <div class="field">
              <label for="pro-policy-select">Pro 模型升级策略</label>
              <select id="pro-policy-select">
                <option value="explicit-only" ${p.proPolicy === 'explicit-only' ? 'selected' : ''}>仅点名 Pro 时启用</option>
                <option value="auto-complex" ${p.proPolicy === 'auto-complex' ? 'selected' : ''}>高难度任务自动升级</option>
              </select>
            </div>
          </div>

          ${
            state.customModelMode
              ? `<div class="field"><input id="custom-model-input" type="text" placeholder="输入精确模型 ID，如 deepseek-flash" value="${esc(state.customModelText)}" /></div>`
              : ''
          }

          <div class="toggle-row">
            <div>
              <div class="toggle-title">默认开启深度思考 (Thinking Mode)</div>
              <div class="toggle-sub">对 deepseek-flash 启用推理链以提升复杂编码准确率</div>
            </div>
            <label class="mini-switch">
              <input type="checkbox" id="thinking-chk" ${p.defaultThinking ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-title">允许受控自检命令 (run_check)</div>
              <div class="toggle-sub">只读 Git 感知已默认启用；开启后允许 DeepSeek 运行白名单测试 / 类型检查（禁止 shell 注入）</div>
            </div>
            <label class="mini-switch">
              <input type="checkbox" id="run-check-chk" ${p.allowRunCheck ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>

          <div class="toggle-row">
            <div>
              <div class="toggle-title">长任务缓存友好压缩 + 断点续跑</div>
              <div class="toggle-sub">超过水位线时一次性折叠旧读取以保留前缀缓存命中，并持久化 session_id 支持续跑</div>
            </div>
            <label class="mini-switch">
              <input type="checkbox" id="auto-compact-chk" ${p.autoCompact ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>

          <div class="field">
            <div class="row-between">
              <label for="steps-range">单次最大执行步数</label>
              <span class="pill" id="steps-val">${p.defaultMaxSteps} 步</span>
            </div>
            <input id="steps-range" type="range" min="5" max="80" step="5" value="${p.defaultMaxSteps}" />
            <div class="preset-chips">
              ${[15, 30, 45, 60, 80]
                .map((n) => `<button type="button" class="chip-btn ${p.defaultMaxSteps === n ? 'active' : ''}" data-step="${n}">${n}</button>`)
                .join('')}
            </div>
          </div>

          <div class="field">
            <label for="custom-inst">附加协作指令 <span class="muted-inline">(可选)</span></label>
            <textarea id="custom-inst" rows="2" placeholder="例如：优先用 TypeScript，修改后附带验证命令...">${esc(p.customInstructions)}</textarea>
          </div>
        </section>

        <section class="card compact">
          <div class="row-between">
            <div class="key-label">
              <span class="key-icon">🔑</span>
              <span>API Key 管理</span>
              ${st.configured ? `<span class="badge">${esc(st.keyPreview || '')}</span>` : `<span class="badge warn">未配置</span>`}
            </div>
            <button type="button" class="btn-ghost" id="toggle-key-btn">${state.showKeySection ? '收起' : '修改 Key'}</button>
          </div>
          ${
            state.showKeySection
              ? `<div class="field key-body">
                  <label for="key-input">DeepSeek API Key (<a href="#" id="open-ds-platform">platform.deepseek.com</a>)</label>
                  <input id="key-input" type="password" placeholder="${st.configured ? '留空保持当前 Key，或粘贴新 sk-...' : 'sk-...'}" value="${esc(state.apiKeyDraft)}" autocomplete="off" />
                  <div class="row-between">
                    <span class="hint">仅存储于本机插件目录，不经过聊天上下文</span>
                    ${st.configured && st.source === 'file' ? `<button type="button" class="btn-danger-xs" id="clear-key-btn">移除 Key</button>` : ''}
                  </div>
                </div>`
              : ''
          }
        </section>
      </div>

      <div class="sticky-bar">
        <button type="button" class="btn-save ${state.dirty ? 'is-dirty' : ''}" id="save-all-btn" ${state.saving ? 'disabled' : ''}>
          ${state.saving ? '保存并同步中...' : state.dirty ? '保存设置并同步到 Antigravity 规则' : '已同步生效 · 点击重新保存'}
        </button>
      </div>

      ${
        st.rulesPreview
          ? `<details class="rules-box">
              <summary>查看当前同步的规则文件 (rules/AGENTS.md)</summary>
              <pre>${esc(st.rulesPreview)}</pre>
            </details>`
          : ''
      }
    </div>
  `;

  document.getElementById('refresh-btn')?.addEventListener('click', () => refreshStatus());
  document.getElementById('toggle-key-btn')?.addEventListener('click', () => {
    state.showKeySection = !state.showKeySection;
    render();
  });
  document.getElementById('open-ds-platform')?.addEventListener('click', (e) => {
    e.preventDefault();
    app.openLink({ url: 'https://platform.deepseek.com/api_keys' });
  });

  document.getElementById('master-switch-chk')?.addEventListener('change', async (e) => {
    const nextEnabled = (e.target as HTMLInputElement).checked;
    state.prefs.enabled = nextEnabled;
    if (st.configured) {
      await persistSettings(nextEnabled ? '已开启 DeepSeek 协作总开关' : '已暂停 DeepSeek 协作（总开关关闭）');
    } else {
      state.dirty = true;
      render();
    }
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = (btn as HTMLElement).dataset.act as 'auto' | 'mention';
      if (state.prefs.activationMode !== act) {
        state.prefs.activationMode = act;
        state.dirty = true;
        render();
      }
    });
  });

  document.querySelectorAll('input[name="collaborationRoles"]').forEach((el) => {
    el.addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const role = input.value as CollabRole;
      const cur = new Set(state.prefs.collaborationRoles);
      if (input.checked) {
        cur.add(role);
      } else {
        if (cur.size <= 1) {
          input.checked = true;
          state.infoMsg = '至少需要保留一个协作角色。';
          render();
          return;
        }
        cur.delete(role);
      }
      state.prefs.collaborationRoles = Array.from(cur);
      state.prefs.collaborationMode = state.prefs.collaborationRoles[0];
      state.infoMsg = '';
      state.dirty = true;
      render();
    });
  });

  document.getElementById('model-select')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value;
    if (val === '__custom__') {
      state.customModelMode = true;
      if (!state.customModelText) state.customModelText = state.draftModel;
    } else {
      state.customModelMode = false;
      state.draftModel = val;
    }
    state.dirty = true;
    render();
  });

  document.getElementById('custom-model-input')?.addEventListener('input', (e) => {
    state.customModelText = (e.target as HTMLInputElement).value;
    state.dirty = true;
  });

  document.getElementById('pro-policy-select')?.addEventListener('change', (e) => {
    state.prefs.proPolicy = (e.target as HTMLSelectElement).value as Preferences['proPolicy'];
    state.dirty = true;
  });

  document.getElementById('thinking-chk')?.addEventListener('change', (e) => {
    state.prefs.defaultThinking = (e.target as HTMLInputElement).checked;
    state.dirty = true;
  });

  document.getElementById('run-check-chk')?.addEventListener('change', (e) => {
    state.prefs.allowRunCheck = (e.target as HTMLInputElement).checked;
    state.dirty = true;
  });

  document.getElementById('auto-compact-chk')?.addEventListener('change', (e) => {
    state.prefs.autoCompact = (e.target as HTMLInputElement).checked;
    state.dirty = true;
  });

  document.getElementById('swarm-enabled-chk')?.addEventListener('change', (e) => {
    state.prefs.swarm.enabled = (e.target as HTMLInputElement).checked;
    state.dirty = true;
    render();
  });

  document.getElementById('swarm-autoreview-chk')?.addEventListener('change', (e) => {
    state.prefs.swarm.autoReview = (e.target as HTMLInputElement).checked;
    state.dirty = true;
  });

  document.querySelectorAll('.swarm-writer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = Number((btn as HTMLElement).dataset.swarmWriters);
      if (n >= 1 && n <= 4) {
        state.prefs.swarm.maxWriters = n;
        state.dirty = true;
        render();
      }
    });
  });

  document.querySelectorAll('.swarm-reviewer-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = Number((btn as HTMLElement).dataset.swarmReviewers);
      if (n >= 1 && n <= 2) {
        state.prefs.swarm.maxReviewers = n;
        state.dirty = true;
        render();
      }
    });
  });

  const syncOverallUI = (v: number) => {
    const agy = 100 - v;
    const pill = document.getElementById('weight-pill');
    const desc = document.getElementById('weight-tier-desc');
    const agyBar = document.getElementById('split-agy-bar');
    const dsBar = document.getElementById('split-ds-bar');
    const agyTxt = document.getElementById('agy-pct-txt');
    const dsTxt = document.getElementById('ds-pct-txt');
    const overallRange = document.getElementById('weight-range') as HTMLInputElement | null;
    if (pill) pill.textContent = `AGY ${agy}% / DS ${v}%`;
    if (desc) desc.textContent = weightTierLabel(v);
    if (agyBar) agyBar.style.width = `${agy}%`;
    if (dsBar) dsBar.style.width = `${v}%`;
    if (agyTxt) agyTxt.textContent = `${agy}%`;
    if (dsTxt) dsTxt.textContent = `${v}%`;
    if (overallRange && overallRange.value !== String(v)) overallRange.value = String(v);
  };

  document.getElementById('toggle-sliders-btn')?.addEventListener('click', () => {
    state.showFineSliders = !state.showFineSliders;
    render();
  });

  document.getElementById('weight-range')?.addEventListener('input', (e) => {
    const v = Math.min(100, Math.max(0, Number((e.target as HTMLInputElement).value) || 0));
    state.prefs.deepseekWorkWeight = v;
    state.prefs.stageWeights = { planning: v, coding: v, debugging: v, review: v };
    state.dirty = true;
    syncOverallUI(v);
    for (const sm of STAGE_META) {
      const sv = document.getElementById(`stage-val-${sm.key}`);
      const sa = document.getElementById(`stage-agy-${sm.key}`);
      const sd = document.getElementById(`stage-ds-${sm.key}`);
      const sr = document.querySelector(`.stage-range[data-stage="${sm.key}"]`) as HTMLInputElement | null;
      if (sv) sv.textContent = `AGY ${100 - v}% / DS ${v}%`;
      if (sa) sa.style.width = `${100 - v}%`;
      if (sd) sd.style.width = `${v}%`;
      if (sr) sr.value = String(v);
    }
    document.querySelectorAll('.weight-preset-btn').forEach((c) => c.classList.remove('active'));
  });

  document.querySelectorAll('.stage-range').forEach((el) => {
    el.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement;
      const key = input.dataset.stage as keyof StageWeights;
      const v = Math.min(100, Math.max(0, Number(input.value) || 0));
      state.prefs.stageWeights[key] = v;
      const avg = Math.round(
        (state.prefs.stageWeights.planning +
          state.prefs.stageWeights.coding +
          state.prefs.stageWeights.debugging +
          state.prefs.stageWeights.review) /
          4,
      );
      state.prefs.deepseekWorkWeight = avg;
      state.dirty = true;
      const sv = document.getElementById(`stage-val-${key}`);
      if (sv) sv.textContent = `DS ${v}%`;
      syncOverallUI(avg);
      document.querySelectorAll('.weight-preset-btn').forEach((c) => c.classList.remove('active'));
    });
  });

  document.querySelectorAll('.weight-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = (btn as HTMLElement).dataset.preset;
      const pr = WEIGHT_PRESETS.find((x) => x.id === id);
      if (!pr) return;
      state.prefs.deepseekWorkWeight = pr.overall;
      state.prefs.stageWeights = { ...pr.stages };
      state.dirty = true;
      render();
    });
  });

  document.getElementById('steps-range')?.addEventListener('input', (e) => {
    const v = Number((e.target as HTMLInputElement).value) || 30;
    state.prefs.defaultMaxSteps = v;
    state.dirty = true;
    const badge = document.getElementById('steps-val');
    if (badge) badge.textContent = `${v} 步`;
    document.querySelectorAll('.chip-btn[data-step]').forEach((c) => {
      c.classList.toggle('active', Number((c as HTMLElement).dataset.step) === v);
    });
  });

  document.querySelectorAll('.chip-btn[data-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const n = Number((btn as HTMLElement).dataset.step);
      state.prefs.defaultMaxSteps = n;
      state.dirty = true;
      render();
    });
  });

  document.getElementById('custom-inst')?.addEventListener('input', (e) => {
    state.prefs.customInstructions = (e.target as HTMLTextAreaElement).value;
    state.dirty = true;
  });

  document.getElementById('key-input')?.addEventListener('input', (e) => {
    state.apiKeyDraft = (e.target as HTMLInputElement).value;
    state.dirty = true;
  });

  document.getElementById('clear-key-btn')?.addEventListener('click', async () => {
    try {
      const updated = (await callTool('deepseek_clear_key')) as StatusPayload;
      state.apiKeyDraft = '';
      hydrateFromStatus(updated);
      state.infoMsg = '已移除 API Key。';
      render();
    } catch (e: any) {
      state.errorMsg = e?.message || String(e);
      render();
    }
  });

  document.getElementById('save-all-btn')?.addEventListener('click', () => persistSettings());
}

app.ontoolresult = (result: any) => {
  const sc = result?.structuredContent;
  const st = sc?.status || (sc && 'configured' in sc ? sc : null);
  if (st) {
    hydrateFromStatus(st);
    render();
  } else {
    refreshStatus();
  }
};

app.onhostcontextchanged = (ctx: any) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  await refreshStatus();
}

init();
