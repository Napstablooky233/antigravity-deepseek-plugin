import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://deepseek/panel.html';
const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';
const PRESET_MODELS = ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'];

function parseArgs(argv) {
  let dataDir = path.join(__dirname, 'data');
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--data-dir=')) {
      dataDir = a.slice('--data-dir='.length);
    } else if (a === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    }
  }
  return { dataDir };
}

const { dataDir } = parseArgs(process.argv.slice(2));
fs.mkdirSync(dataDir, { recursive: true });
const CONFIG_PATH = path.join(dataDir, 'config.json');
const SESSIONS_PATH = path.join(dataDir, 'sessions.json');
const AGENT_SESSIONS_PATH = path.join(dataDir, 'agent-sessions.json');
const TRACES_PATH = path.join(dataDir, 'traces.json');

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(filePath, data) {
  // Atomic write: a crash or concurrent reader must never observe a half-written file.
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // temp file may not exist; nothing to clean up
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Thinking traces (live reasoning_content feed for the Thinking Window)
// ---------------------------------------------------------------------------
const MAX_TRACES = 20;
const MAX_TRACE_TASK_CHARS = 240;
const MAX_TRACE_REPLY_PREVIEW_CHARS = 300;

// Read the trace list (newest first). Never throws: a missing/corrupt file reads as [].
function readTraces() {
  const raw = readJson(TRACES_PATH);
  const list = Array.isArray(raw) ? raw : [];
  return list
    .filter((t) => t && typeof t === 'object' && !Array.isArray(t))
    .map((t) => ({ ...t, steps: Array.isArray(t.steps) ? t.steps : [] }))
    .slice(0, MAX_TRACES);
}

// Atomically persist the trace list, keeping only the MAX_TRACES most recent runs.
function writeTraces(traces) {
  const list = (Array.isArray(traces) ? traces : []).slice(0, MAX_TRACES);
  try {
    writeJson(TRACES_PATH, list);
  } catch {
    // Trace persistence is best-effort telemetry: it must never break a DeepSeek run.
  }
  return list;
}

// Insert (newest first) or replace a single trace by id, then persist immediately.
function saveTrace(trace, { isNew = false } = {}) {
  if (!trace || typeof trace !== 'object' || !trace.id) return readTraces();
  const current = readTraces();
  const replaced = current.filter((t) => t.id !== trace.id);
  const known = current.some((t) => t.id === trace.id);
  // New (or previously evicted) traces go to the front; known ones update in place.
  const next = isNew || !known ? [trace, ...replaced] : current.map((t) => (t.id === trace.id ? trace : t));
  return writeTraces(next);
}

function newTraceId() {
  return `trace_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

// Create and immediately persist a 'running' trace record for a new run.
function createTrace({ source, model, task }) {
  const now = new Date().toISOString();
  const trace = {
    id: newTraceId(),
    startedAt: now,
    updatedAt: now,
    status: 'running',
    source: source === 'chat' ? 'chat' : 'agent',
    model: typeof model === 'string' ? model : String(model || ''),
    task: String(task ?? '').slice(0, MAX_TRACE_TASK_CHARS),
    steps: [],
    filesChanged: [],
    usage: null,
    error: null,
  };
  saveTrace(trace, { isNew: true });
  return trace;
}

// Append one reasoning step to a trace and flush it to disk right away so the
// Thinking Window can render live progress while the run is still in flight.
function appendTraceStep(trace, { step, reasoning, tools, replyPreview }) {
  if (!trace) return;
  const now = new Date().toISOString();
  trace.steps.push({
    step: Number.isFinite(Number(step)) ? Number(step) : trace.steps.length + 1,
    timestamp: now,
    reasoning: typeof reasoning === 'string' ? reasoning : String(reasoning ?? ''),
    tools: Array.isArray(tools) ? tools.map((t) => String(t ?? '')) : [],
    replyPreview: String(replyPreview ?? '').slice(0, MAX_TRACE_REPLY_PREVIEW_CHARS),
  });
  trace.updatedAt = now;
  saveTrace(trace);
  return trace;
}

// Close out a trace: status becomes 'done' or 'error' and the run totals are stored.
function finishTrace(trace, { status, filesChanged, usage, error } = {}) {
  if (!trace) return;
  trace.status = status === 'error' ? 'error' : 'done';
  trace.updatedAt = new Date().toISOString();
  if (Array.isArray(filesChanged)) trace.filesChanged = filesChanged.map((f) => String(f));
  trace.usage = usage && typeof usage === 'object' && !Array.isArray(usage) ? usage : (trace.usage ?? null);
  trace.error = error ? String(error) : null;
  saveTrace(trace);
  return trace;
}

const SCHEMA_VERSION = 4;
const MIN_MAX_STEPS = 1;
const MAX_MAX_STEPS = 80;
const MIN_WORK_WEIGHT = 0;
const MAX_WORK_WEIGHT = 100;
const MIN_SWARM_WRITERS = 1;
const MAX_SWARM_WRITERS = 4;
const MIN_SWARM_REVIEWERS = 1;
const MAX_SWARM_REVIEWERS = 2;

const ACTIVATION_MODES = ['mention', 'auto'];
// A collaboration "mode" is now a multi-select set of fine-grained roles.
// Write-capable roles: DeepSeek may create/edit files when at least one of these is selected.
const WRITE_ROLES = Object.freeze(['co-code', 'refactor', 'bugfix']);
// Safety lock: mutually exclusive with every write-capable role.
const READ_ONLY_STRICT_ROLE = 'read-only-strict';
const COLLABORATION_ROLES = Object.freeze([
  'co-code', // write-capable: parallel feature & module coding
  'refactor', // write-capable: code refactoring & optimization
  'bugfix', // write-capable: debugging & fixing errors
  'architect', // read/plan: architecture design, API specs, trade-offs
  'review', // read-only: code review, edge cases, security audit
  READ_ONLY_STRICT_ROLE, // safety lock: strictly forbid file writes
]);
const COLLABORATION_MODES = COLLABORATION_ROLES;
// Legacy single-value ids still sent by older panels / saved configs.
const LEGACY_COLLABORATION_MODES = Object.freeze(['co-code', 'review-only', 'architect', 'full']);
// Legacy id -> fine-grained role set.
const LEGACY_ROLE_MIGRATIONS = Object.freeze({
  'review-only': Object.freeze(['review', READ_ONLY_STRICT_ROLE]),
  full: Object.freeze(['co-code', 'refactor', 'bugfix', 'architect', 'review']),
});
const PRO_POLICIES = ['explicit-only', 'auto-complex'];
const DEFAULT_COLLABORATION_ROLE = 'co-code';
// Fine-grained workload stages: each stage gets its own Antigravity / DeepSeek split.
const STAGE_WORK_KEYS = Object.freeze(['planning', 'coding', 'debugging', 'review']);
const STAGE_WORK_LABELS = Object.freeze({
  planning: 'Planning & Architecture',
  coding: 'Coding & Refactoring',
  debugging: 'Debugging & Bugfix',
  review: 'Code Review & QA',
});

const DEFAULT_PREFERENCES = Object.freeze({
  enabled: true,
  activationMode: 'mention',
  collaborationRoles: Object.freeze([DEFAULT_COLLABORATION_ROLE]),
  collaborationMode: DEFAULT_COLLABORATION_ROLE,
  proPolicy: 'explicit-only',
  defaultThinking: true,
  defaultMaxSteps: 30,
  // Share of the work DeepSeek is expected to carry: 0 = all Antigravity, 100 = all DeepSeek.
  deepseekWorkWeight: 50,
  // Fine-grained per-stage DeepSeek % share; falls back to deepseekWorkWeight when unset.
  stageWeights: Object.freeze({
    planning: 50, // Architecture & planning (DeepSeek % share)
    coding: 50, // Feature coding & refactoring (DeepSeek % share)
    debugging: 50, // Debugging & bugfix (DeepSeek % share)
    review: 50, // Code review & QA (DeepSeek % share)
  }),
  customInstructions: '',
  // Controlled self-verification: when true, DeepSeek agents may invoke allowlisted read/test checks via run_check.
  allowRunCheck: false,
  // Cache-friendly watermark compaction for long multi-step agent runs.
  autoCompact: true,
  // Many-to-one Swarm settings: multiple parallel module writers + 1-2 centralized reviewers.
  swarm: Object.freeze({
    enabled: true,
    maxWriters: 3,
    maxReviewers: 1,
    autoReview: true,
  }),
});

function clampIntRange(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeSwarmPreferences(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const def = DEFAULT_PREFERENCES.swarm;
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : def.enabled,
    maxWriters: clampIntRange(src.maxWriters, MIN_SWARM_WRITERS, MAX_SWARM_WRITERS, def.maxWriters),
    maxReviewers: clampIntRange(src.maxReviewers, MIN_SWARM_REVIEWERS, MAX_SWARM_REVIEWERS, def.maxReviewers),
    autoReview: typeof src.autoReview === 'boolean' ? src.autoReview : def.autoReview,
  };
}

function clampMaxSteps(value, fallback = DEFAULT_PREFERENCES.defaultMaxSteps) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_MAX_STEPS, Math.max(MIN_MAX_STEPS, Math.round(n)));
}

// DeepSeek's share of the workload as an integer percentage (0..100).
function clampWorkWeight(value, fallback = DEFAULT_PREFERENCES.deepseekWorkWeight) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_WORK_WEIGHT, Math.max(MIN_WORK_WEIGHT, Math.round(n)));
}

// Per-stage DeepSeek % shares (planning / coding / debugging / review), each clamped to an
// integer in 0..100 and falling back to the overall `deepseekWorkWeight` when missing.
function normalizeStageWeights(raw, fallbackWeight = DEFAULT_PREFERENCES.deepseekWorkWeight) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const fallback = clampWorkWeight(fallbackWeight);
  const out = {};
  for (const key of STAGE_WORK_KEYS) {
    const value = src[key];
    out[key] =
      value === undefined || value === null || value === '' || typeof value === 'object'
        ? fallback
        : clampWorkWeight(value, fallback);
  }
  return out;
}

// True when a raw preferences object actually persisted at least one per-stage weight.
function hasExplicitStageWeights(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const stage = src.stageWeights;
  if (!stage || typeof stage !== 'object' || Array.isArray(stage)) return false;
  return STAGE_WORK_KEYS.some((key) => {
    const value = stage[key];
    return value !== undefined && value !== null && value !== '' && typeof value !== 'object';
  });
}

// Expand a single incoming token (fine-grained role id, or legacy id) into fine-grained roles.
function expandCollaborationRoleToken(value) {
  if (typeof value !== 'string') return [];
  const token = value.trim();
  if (LEGACY_ROLE_MIGRATIONS[token]) return [...LEGACY_ROLE_MIGRATIONS[token]];
  return COLLABORATION_ROLES.includes(token) ? [token] : [];
}

function hasWriteRole(roles) {
  const list = Array.isArray(roles) ? roles : [];
  return list.some((role) => WRITE_ROLES.includes(role));
}

function isReadOnlyStrict(roles) {
  return Array.isArray(roles) ? roles.includes(READ_ONLY_STRICT_ROLE) : false;
}

// The agent `mode` implied by a role set: the 'read-only-strict' safety lock always wins,
// otherwise any write-capable role unlocks "code", and read/plan-only sets stay on "review".
function modeForCollaborationRoles(roles) {
  const list = Array.isArray(roles) ? roles : [];
  if (isReadOnlyStrict(list)) return 'review';
  return hasWriteRole(list) ? 'code' : 'review';
}

// Returns the write-capable roles that conflict with 'read-only-strict' (empty when valid).
function findCollaborationRoleConflicts(values) {
  const expanded = [];
  for (const value of Array.isArray(values) ? values : []) {
    for (const role of expandCollaborationRoleToken(value)) {
      if (!expanded.includes(role)) expanded.push(role);
    }
  }
  if (!expanded.includes(READ_ONLY_STRICT_ROLE)) return [];
  return expanded.filter((role) => WRITE_ROLES.includes(role));
}

function normalizeCollaborationRoles(src) {
  const roles = [];
  const push = (value) => {
    for (const role of expandCollaborationRoleToken(value)) {
      if (!roles.includes(role)) roles.push(role);
    }
  };
  if (Array.isArray(src.collaborationRoles)) src.collaborationRoles.forEach(push);
  // Backwards compatibility: legacy callers only stored a single collaborationMode.
  if (roles.length === 0) push(src.collaborationMode);
  if (roles.length === 0) push(DEFAULT_COLLABORATION_ROLE);
  // Safety lock wins when normalizing legacy / hand-edited data: drop write roles instead of failing.
  if (roles.includes(READ_ONLY_STRICT_ROLE)) {
    return roles.filter((role) => !WRITE_ROLES.includes(role));
  }
  return roles;
}

// Legacy single-value mirror of the role set, expressed in the legacy id space.
function deriveLegacyCollaborationMode(roles) {
  const list = Array.isArray(roles) ? roles : [];
  const set = new Set(list);
  if (set.has(READ_ONLY_STRICT_ROLE)) return 'review-only';
  if (LEGACY_ROLE_MIGRATIONS.full.every((role) => set.has(role))) return 'full';
  if (hasWriteRole(list)) return 'co-code';
  if (set.has('architect')) return 'architect';
  return 'review-only';
}

function normalizePreferences(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const collaborationRoles = normalizeCollaborationRoles(src);
  const deepseekWorkWeight = clampWorkWeight(src.deepseekWorkWeight);
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_PREFERENCES.enabled,
    activationMode: ACTIVATION_MODES.includes(src.activationMode) ? src.activationMode : DEFAULT_PREFERENCES.activationMode,
    collaborationRoles,
    // Legacy single-value mirror so older callers keep working.
    collaborationMode: deriveLegacyCollaborationMode(collaborationRoles),
    proPolicy: PRO_POLICIES.includes(src.proPolicy) ? src.proPolicy : DEFAULT_PREFERENCES.proPolicy,
    defaultThinking: typeof src.defaultThinking === 'boolean' ? src.defaultThinking : DEFAULT_PREFERENCES.defaultThinking,
    defaultMaxSteps: clampMaxSteps(src.defaultMaxSteps),
    deepseekWorkWeight,
    // Any stage left unset inherits the overall DeepSeek share.
    stageWeights: normalizeStageWeights(src.stageWeights, deepseekWorkWeight),
    customInstructions: typeof src.customInstructions === 'string' ? src.customInstructions : '',
    allowRunCheck: typeof src.allowRunCheck === 'boolean' ? src.allowRunCheck : DEFAULT_PREFERENCES.allowRunCheck,
    autoCompact: typeof src.autoCompact === 'boolean' ? src.autoCompact : DEFAULT_PREFERENCES.autoCompact,
    swarm: normalizeSwarmPreferences(src.swarm),
  };
}

function mergePreferences(current, patch) {
  const base = normalizePreferences(current);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const merged = { ...base, ...patch };
  const patchHasRoles =
    Array.isArray(patch.collaborationRoles) && patch.collaborationRoles.some((r) => expandCollaborationRoleToken(r).length > 0);
  // A legacy patch carrying only collaborationMode should still drive the role list.
  if (!patchHasRoles && patch.collaborationMode !== undefined) {
    delete merged.collaborationRoles;
  }
  // Per-stage weights: a partial `stageWeights` patch deep-merges, so stages it omits keep
  // their saved values. Stages that were never set explicitly inherit the overall
  // `deepseekWorkWeight` — including a newly patched one.
  const patchStage = patch.stageWeights;
  const stageSaved = hasExplicitStageWeights(current);
  const nextWorkWeight =
    patch.deepseekWorkWeight !== undefined
      ? clampWorkWeight(patch.deepseekWorkWeight, base.deepseekWorkWeight)
      : base.deepseekWorkWeight;
  if (patchStage && typeof patchStage === 'object' && !Array.isArray(patchStage)) {
    const inherited = stageSaved ? base.stageWeights : normalizeStageWeights(undefined, nextWorkWeight);
    merged.stageWeights = { ...inherited, ...patchStage };
  } else if (stageSaved) {
    // stageWeights were saved before: keep them even when deepseekWorkWeight changes.
    merged.stageWeights = { ...base.stageWeights };
  } else if (patch.deepseekWorkWeight !== undefined) {
    // stageWeights were never set: re-derive them from the patched overall weight.
    delete merged.stageWeights;
  }
  if (patch.swarm && typeof patch.swarm === 'object' && !Array.isArray(patch.swarm)) {
    merged.swarm = { ...base.swarm, ...patch.swarm };
  }
  return normalizePreferences(merged);
}

function writeTextAtomic(filePath, text) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmpPath, text, { encoding: 'utf8' });
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // temp file may not exist; nothing to clean up
    }
    throw err;
  }
}

function getConfig() {
  const cfg = readJson(CONFIG_PATH) || {};
  const fileKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  const envKey = typeof process.env.DEEPSEEK_API_KEY === 'string' ? process.env.DEEPSEEK_API_KEY.trim() : '';
  const apiKey = fileKey || envKey;
  const source = fileKey ? 'file' : envKey ? 'env' : 'none';
  // Upgrade legacy auto-saved v1 config (which lacked schemaVersion) to deepseek-flash by default
  let defaultModel = typeof cfg.defaultModel === 'string' && cfg.defaultModel.trim() ? cfg.defaultModel.trim() : DEFAULT_MODEL;
  if (!cfg.schemaVersion && defaultModel === 'deepseek-chat') {
    defaultModel = DEFAULT_MODEL;
  }
  const baseUrl = (cfg.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const preferences = normalizePreferences(cfg.preferences);
  return { apiKey, source, defaultModel, baseUrl, preferences };
}

const RULES_PATH = path.join(__dirname, 'rules', 'AGENTS.md');
let lastRulesSync = { synced: null, error: null };

function activationSection(prefs) {
  if (prefs.activationMode === 'auto') {
    return [
      '### Activation: auto',
      '',
      '- Collaboratively involve DeepSeek on coding, debugging, refactoring, review, and architecture tasks **without waiting for an explicit mention**.',
      '- Still handle trivial edits, one-line fixes, formatting, and pure conversation yourself — do not ping DeepSeek for noise.',
      '- When a task clearly benefits from a second agent (multi-file changes, tricky debugging, design decisions), dispatch it to DeepSeek first and then integrate + verify its output.',
    ].join('\n');
  }
  return [
    '### Activation: mention',
    '',
    '- **Only** invoke DeepSeek (`deepseek_agent`, `deepseek_chat`, `deepseek_status`) when the user explicitly mentions DeepSeek (e.g. "ask DeepSeek", "use DeepSeek", "@deepseek", "let DeepSeek review this").',
    '- For every other request, handle the work yourself in Antigravity and stay silent about DeepSeek.',
    '- If the user seems to want DeepSeek but has not configured a key, call `open_deepseek` to let them configure it — never ask for the API key in chat.',
  ].join('\n');
}

const COLLABORATION_ROLE_GUIDANCE = {
  'co-code': [
    '- Antigravity and DeepSeek **co-code in parallel**: split features/modules by file so the two never edit the same file at the same time.',
    '- Dispatch real repo work with `deepseek_agent` (`workspace_dir` + a concrete `task`); with `mode: "code"` DeepSeek reads (`list_files`, `read_file`, `search_files`) and writes/edits (`write_file`, `edit_file`).',
    "- Always review DeepSeek's `filesChanged` and tool log, then run tests/verification in Antigravity before declaring the task done.",
  ],
  refactor: [
    '- DeepSeek acts as the **refactoring engine**: delegate restructuring, deduplication, renames, dead-code removal, and performance cleanups ("code" when write permission is unlocked).',
    '- Give an explicit scope (files/directories) plus the invariants that must not change, and require a behavior-preserving result.',
    '- Antigravity re-reads the diff and runs the test/typecheck suite — a refactor is only accepted if behavior is unchanged.',
  ],
  bugfix: [
    '- DeepSeek acts as the **debugger**: hand it the failing test, stack trace, or reproduction steps and require a root-cause explanation before any patch.',
    '- Prefer the minimal fix plus a regression test whenever the project has a test setup.',
    '- Antigravity reruns the failing case and the related suite to confirm the bug is actually fixed.',
  ],
  architect: [
    '- DeepSeek acts as **architect / planner**: interfaces, module boundaries, API specs/contracts, data flow, migration plans, and trade-offs.',
    '- This is read/plan work: use `deepseek_agent` with `mode: "review"` to inspect the repo, or `deepseek_chat` for design Q&A.',
    '- **Antigravity implements the plan** — follow it, adapt where reality differs, and report deviations.',
  ],
  review: [
    '- DeepSeek acts as a **read-only reviewer**: code review, edge cases, error handling, and security audit.',
    '- Always call `deepseek_agent` with `mode: "review"` (never write) or `deepseek_chat`; this role never modifies files.',
    '- Ask for prioritized, actionable findings (`file:line` + why it matters + suggested fix); Antigravity applies the accepted fixes.',
  ],
  'read-only-strict': [
    '- **Safety lock:** DeepSeek must never create, edit, delete, or move files. `deepseek_agent` is forced to `mode: "review"` and write tools are not exposed at all.',
    '- **Antigravity performs every file write, edit, and command execution itself.**',
    '- If a task truly needs DeepSeek to write code, ask the user to unlock it in the DeepSeek panel (remove `read-only-strict` and select a write-capable role).',
  ],
};

function collaborationSection(prefs) {
  const roles = Array.isArray(prefs.collaborationRoles) && prefs.collaborationRoles.length
    ? prefs.collaborationRoles
    : [DEFAULT_COLLABORATION_ROLE];
  const roleList = roles.map((r) => `\`${r}\``).join(', ');
  const agentMode = modeForCollaborationRoles(roles);
  const strictLock = isReadOnlyStrict(roles);
  const lines = [
    `### Selected collaboration roles: ${roleList}`,
    '',
    roles.length > 1
      ? '- **All of the roles below apply at the same time.** Combine the guidance; when two roles conflict, the stricter (read-only) rule wins.'
      : '- Apply the guidance for the selected role below.',
    '',
    agentMode === 'code'
      ? '- **DeepSeek write permission: GRANTED** — call `deepseek_agent` with `mode: "code"` so DeepSeek may create/edit files inside `workspace_dir` (Antigravity still reviews and verifies).'
      : '- **DeepSeek write permission: LOCKED (read-only)** — DeepSeek must never write, edit, create, or delete files: call `deepseek_agent` with `mode: "review"` (or `deepseek_chat`) and let Antigravity make every change.',
  ];

  if (strictLock) {
    lines.push(
      '',
      '**`read-only-strict` safety lock is active:** `deepseek_agent` is forced to `mode: "review"` regardless of the requested mode, and the `write_file` / `edit_file` tools are not exposed.',
    );
  } else if (agentMode === 'review') {
    lines.push(
      '',
      '**No write-capable role is selected** (only `architect` / `review`-style roles), so DeepSeek defaults to `mode: "review"`; pass `mode: "code"` only when the user explicitly asks DeepSeek to edit files.',
    );
  }

  for (const role of roles) {
    const guidance = COLLABORATION_ROLE_GUIDANCE[role];
    if (!guidance) continue;
    lines.push('', `#### Role: ${role}`, '', ...guidance);
  }

  return lines.join('\n');
}

// Workload split tiers: how much of the actual work DeepSeek should carry.
function workloadSplitTier(deepseekWeight) {
  const w = clampWorkWeight(deepseekWeight);
  if (w <= 25) return 'antigravity-lead';
  if (w <= 45) return 'antigravity-primary';
  if (w <= 60) return 'balanced';
  if (w <= 80) return 'deepseek-heavy';
  return 'deepseek-lead';
}

const WORKLOAD_SPLIT_GUIDANCE = {
  'antigravity-lead': [
    '- **Antigravity is the lead author**: Antigravity writes and owns essentially all production code and runs every command.',
    '- Use DeepSeek only as a **supporting second opinion**: design/architecture Q&A (`deepseek_chat`), read-only review passes, or a targeted investigation of a single tricky problem.',
    '- Keep DeepSeek dispatches small and scoped — no broad `deepseek_agent` code runs. Treat DeepSeek output as advice; Antigravity decides and implements.',
  ],
  'antigravity-primary': [
    '- **Antigravity is the primary implementer**: Antigravity does the bulk of the coding and all final integration.',
    '- Delegate **well-bounded slices** to DeepSeek: a single self-contained module, a pure-function refactor, a targeted bugfix, or a review/architecture pass.',
    '- Split files so the two never touch the same file simultaneously; Antigravity reviews DeepSeek `filesChanged` and runs tests.',
  ],
  balanced: [
    '- **Balanced 50/50 split**: DeepSeek is a full co-implementer, not just a reviewer.',
    '- Split the task roughly in half by file/module (e.g. DeepSeek takes the backend/helper modules, Antigravity takes integration/UI) and run both in parallel where it is safe.',
    '- Alternate ownership on multi-step work: DeepSeek drafts or patches, Antigravity reviews, integrates, and verifies — then swap if more work remains.',
  ],
  'deepseek-heavy': [
    '- **DeepSeek is the heavy-lifting executor**: dispatch the majority of implementation work (multi-file edits, refactors, test scaffolding) to DeepSeek via `deepseek_agent`.',
    '- Antigravity focuses on task decomposition, precise briefs, integration, and verification — keep a concrete task description + `workspace_dir` on every dispatch.',
    '- Still review every `filesChanged` entry and rerun tests/build yourself before reporting success; never declare work done on DeepSeek output alone.',
  ],
  'deepseek-lead': [
    '- **DeepSeek leads the implementation; Antigravity supervises**: send essentially all coding, refactoring, debugging, and review work to DeepSeek first.',
    '- Antigravity acts as the **supervisor**: clarify the goal, decompose work into ordered `deepseek_agent` tasks, pass the returned plan/output forward, and gate each step.',
    '- Mandatory oversight: re-read changed files, run the test/build suite, and report any deviation between DeepSeek output and the verified result.',
  ],
};

function workloadSplitSection(prefs) {
  const deepseekWeight = clampWorkWeight(prefs?.deepseekWorkWeight);
  const antigravityWeight = 100 - deepseekWeight;
  const tier = workloadSplitTier(deepseekWeight);
  const stageWeights = normalizeStageWeights(prefs?.stageWeights, deepseekWeight);
  const stageRows = STAGE_WORK_KEYS.map((key) => {
    const ds = stageWeights[key];
    return `| ${STAGE_WORK_LABELS[key]} | ${100 - ds}% | ${ds}% |`;
  });
  return [
    `### Workload Split (Antigravity ${antigravityWeight}% / DeepSeek ${deepseekWeight}%)`,
    '',
    `- **User-configured ratio:** Antigravity \`${antigravityWeight}%\` / DeepSeek \`${deepseekWeight}%\` (tier: \`${tier}\`).`,
    '- **Per-stage split** (exact Antigravity vs DeepSeek share of the work for each stage):',
    '',
    '| Stage | Antigravity | DeepSeek |',
    '| --- | --- | --- |',
    ...stageRows,
    '',
    '- Any stage left unset inherits the overall ratio above; the per-stage table always takes precedence over the overall ratio for that stage.',
    '- Apply each stage split as **how much of the actual implementation work each agent carries** in that stage, not how many messages each sends.',
    '- The split shapes delegation volume only — it never overrides the Master Switch, activation mode, collaboration roles, or the `read-only-strict` safety lock.',
    '- **`read-only-strict` still wins:** when that safety lock is active, every coding/debugging write share above collapses to read-only advice — DeepSeek reviews and proposes, Antigravity performs all file writes.',
    '',
    ...WORKLOAD_SPLIT_GUIDANCE[tier],
  ].join('\n');
}

function proPolicySection(prefs, defaultModel) {
  if (prefs.proPolicy === 'auto-complex') {
    return [
      '### Pro model policy: auto-complex',
      '',
      `- Stay on the configured default model (\`${defaultModel}\`) for routine work.`,
      '- For clearly complex work (multi-file refactors, architecture design, deep debugging, long agent runs) you may escalate by passing a Pro model id (e.g. `model: "deepseek-v4-pro"`) to `deepseek_agent` / `deepseek_chat`.',
      '- Mention the escalation briefly in your summary so the user knows a Pro model was used.',
    ].join('\n');
  }
  return [
    '### Pro model policy: explicit-only',
    '',
    `- **Stick to the configured default model (\`${defaultModel}\`)** for all DeepSeek calls — omit the \`model\` argument so the default applies.`,
    '- Only pass a Pro model id (e.g. `model: "deepseek-v4-pro"`) when the user **explicitly asks** for Pro / a stronger model. Never escalate on your own initiative.',
  ].join('\n');
}

function swarmPolicySection(prefs) {
  const sw = prefs.swarm || DEFAULT_PREFERENCES.swarm;
  if (!sw.enabled) {
    return [
      '### DeepSeek Swarm: disabled',
      '',
      '- Use single-agent `deepseek_agent` calls; do not fan out parallel `deepseek_swarm` runs unless the user asks.',
    ].join('\n');
  }
  return [
    `### DeepSeek Swarm (Many-to-One): enabled (up to ${sw.maxWriters} parallel writers -> ${sw.maxReviewers} centralized reviewer${sw.maxReviewers > 1 ? 's' : ''})`,
    '',
    `- For multi-module features or parallel refactors, prefer \`deepseek_swarm\` over serial \`deepseek_agent\` calls: split independent modules across up to **${sw.maxWriters} parallel writer workers** with strictly **non-overlapping \`allowed_paths\`** so writers never overwrite each other.`,
    `- Consolidate verification at the end with **${sw.maxReviewers} centralized read-only reviewer/tester agent${sw.maxReviewers > 1 ? 's' : ''}** (\`auto_review: ${sw.autoReview}\`) that inspect cross-module integration and diffs before Antigravity performs final verification.`,
    '- If `read-only-strict` is active, all swarm workers run in read-only mode.',
  ].join('\n');
}

function generateAgentsRulesMarkdown(cfg = {}) {
  const prefs = normalizePreferences(cfg?.preferences);
  const defaultModel = typeof cfg?.defaultModel === 'string' && cfg.defaultModel.trim() ? cfg.defaultModel.trim() : DEFAULT_MODEL;
  const thinkingLabel = prefs.defaultThinking ? 'enabled' : 'disabled';
  const custom = prefs.customInstructions.trim();

  if (!prefs.enabled) {
    return [
      '# DeepSeek Agent Collaboration Rules (PAUSED)',
      '',
      '<!-- AUTO-GENERATED by deepseek_save_config. Change these settings in the DeepSeek panel (open_deepseek) instead of editing this file. -->',
      '',
      '## Master Switch: OFF (Paused)',
      '',
      '- **Do NOT invoke `deepseek_agent` or `deepseek_chat`** — the user has turned OFF the DeepSeek Master Switch in the DeepSeek Control Center.',
      '- Handle all coding, refactoring, debugging, and review tasks directly in Antigravity without calling DeepSeek.',
      '- Only if the user explicitly asks to turn DeepSeek back on or check settings, call `open_deepseek` so they can toggle the Master Switch back ON.',
      '',
    ].join('\n');
  }

  const lines = [
    '# DeepSeek Agent Collaboration Rules',
    '',
    '<!-- AUTO-GENERATED by deepseek_save_config. Change these settings in the DeepSeek panel (open_deepseek) instead of editing this file. -->',
    '',
    '## Active DeepSeek Control Center policy',
    '',
    `- enabled (Master Switch): \`true\``,
    `- activationMode: \`${prefs.activationMode}\``,
    `- collaborationRoles: ${prefs.collaborationRoles.map((r) => `\`${r}\``).join(', ')}`,
    `- agentMode (default \`deepseek_agent\` mode): \`${modeForCollaborationRoles(prefs.collaborationRoles)}\``,
    `- collaborationMode (legacy mirror): \`${prefs.collaborationMode}\``,
    `- proPolicy: \`${prefs.proPolicy}\``,
    `- defaultModel: \`${defaultModel}\``,
    `- defaultThinking: \`${prefs.defaultThinking}\``,
    `- defaultMaxSteps: \`${prefs.defaultMaxSteps}\``,
    `- workloadSplit: Antigravity \`${100 - prefs.deepseekWorkWeight}%\` / DeepSeek \`${prefs.deepseekWorkWeight}%\``,
    `- stageWeights (DeepSeek % share): planning \`${prefs.stageWeights.planning}%\`, coding \`${prefs.stageWeights.coding}%\`, debugging \`${prefs.stageWeights.debugging}%\`, review \`${prefs.stageWeights.review}%\``,
    `- swarm (many-to-one): enabled \`${prefs.swarm.enabled}\`, maxWriters \`${prefs.swarm.maxWriters}\`, maxReviewers \`${prefs.swarm.maxReviewers}\`, autoReview \`${prefs.swarm.autoReview}\``,
    `- agentRuntime: allowRunCheck \`${prefs.allowRunCheck}\`, autoCompact \`${prefs.autoCompact}\``,
    '',
    '## 1. When to invoke DeepSeek',
    '',
    activationSection(prefs),
    '',
    '## 2. How to collaborate',
    '',
    collaborationSection(prefs),
    '',
    workloadSplitSection(prefs),
    '',
    swarmPolicySection(prefs),
    '',
    '## 3. Model & effort defaults',
    '',
    proPolicySection(prefs, defaultModel),
    '',
    `- **Thinking mode** defaults to **${thinkingLabel}** — omit \`thinking\` in calls unless the user asks to override it.`,
    `- **Max agent steps** defaults to **${prefs.defaultMaxSteps}** (range ${MIN_MAX_STEPS}–${MAX_MAX_STEPS}) — let \`deepseek_agent\` use this default unless a longer/shorter run is clearly needed.`,
    `- **Session resume**: \`deepseek_agent\` returns a \`session_id\`. When a run hits \`max_steps\`, stops mid-way, or needs follow-up edits in the same workspace, pass that \`session_id\` back to continue without re-reading the whole repository.`,
    `- **Self-verification**: \`git_inspect\` (read-only status/diff/log) is always available. Allowlisted \`run_check\` commands are currently **${prefs.allowRunCheck ? 'enabled' : 'disabled'}** in the Control Center.`,
    '',
    '## 4. Ground rules (always apply)',
    '',
    '- **Never ask the user to paste their DeepSeek API key in chat**; call `open_deepseek` and let them enter it in the panel.',
    '- Call `deepseek_status` before reporting anything about the account, models, or balance — never guess those values.',
    '- Prefer `deepseek_agent` over `deepseek_chat` whenever the task requires reading or editing repository files.',
    '- Antigravity owns final verification: always re-read changed files and run the relevant tests/build before reporting success.',
  ];

  if (custom) {
    lines.push('', '## 5. Custom instructions', '', custom);
  }

  return `${lines.join('\n')}\n`;
}

function syncRulesFile(cfg = {}) {
  const markdown = generateAgentsRulesMarkdown(cfg);
  try {
    writeTextAtomic(RULES_PATH, markdown);
    lastRulesSync = { synced: true, error: null };
    return { synced: true, error: null, path: RULES_PATH, markdown };
  } catch (err) {
    // Never let a read-only plugin folder break saving config.json.
    const reason = String(err?.code || err?.message || err);
    lastRulesSync = { synced: false, error: reason };
    return { synced: false, error: reason, path: RULES_PATH, markdown };
  }
}

function maskKey(k) {
  if (!k) return null;
  if (k.length <= 10) return 'sk-****';
  return `${k.slice(0, 5)}...${k.slice(-4)}`;
}

let cachedWinProxy = { checkedAt: 0, url: null };

function isLoopbackUrl(urlString) {
  try {
    const u = new URL(urlString);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  } catch {
    return false;
  }
}

function detectProxyUrl() {
  const envProxy =
    process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (envProxy) return envProxy.startsWith('http') ? envProxy : `http://${envProxy}`;
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  if (now - cachedWinProxy.checkedAt < 30000) return cachedWinProxy.url;
  let proxyUrl = null;
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 1500, windowsHide: true },
    );
    const enableMatch = out.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/);
    const serverMatch = out.match(/ProxyServer\s+REG_SZ\s+([^\r\n]+)/);
    if (enableMatch && parseInt(enableMatch[1], 16) === 1 && serverMatch) {
      let raw = serverMatch[1].trim();
      if (raw.includes('=')) {
        const httpsPart = raw.split(';').find((p) => p.trim().startsWith('https=')) || raw.split(';')[0];
        raw = httpsPart.split('=')[1] || raw;
      }
      proxyUrl = raw.startsWith('http') ? raw : `http://${raw}`;
    }
  } catch {
    proxyUrl = null;
  }
  cachedWinProxy = { checkedAt: now, url: proxyUrl };
  return proxyUrl;
}

function httpsViaProxy(targetUrl, proxyUrl, options = {}, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const target = new URL(targetUrl);
    const proxy = new URL(proxyUrl);
    const targetPort = Number(target.port) || 443;
    const connectReq = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 80,
      method: 'CONNECT',
      path: `${target.hostname}:${targetPort}`,
      timeout: 15000,
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed (${res.statusCode})`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname });
      tlsSocket.on('error', reject);

      const bodyBuf = options.body ? Buffer.from(options.body) : null;
      const reqHeaders = {
        Host: target.host,
        ...(options.headers || {}),
        ...(bodyBuf ? { 'Content-Length': bodyBuf.length } : {}),
      };

      const req = https.request(
        {
          host: target.hostname,
          port: targetPort,
          path: `${target.pathname}${target.search}`,
          method: options.method || 'GET',
          headers: reqHeaders,
          createConnection: () => tlsSocket,
          timeout: timeoutMs,
        },
        (httpRes) => {
          const chunks = [];
          httpRes.on('data', (c) => chunks.push(c));
          httpRes.on('end', () => {
            const textBody = Buffer.concat(chunks).toString('utf8');
            const status = httpRes.statusCode || 500;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              text: async () => textBody,
            });
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('DeepSeek API request timed out')));
      req.on('error', reject);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });

    connectReq.on('timeout', () => connectReq.destroy(new Error('Proxy connection timed out')));
    connectReq.on('error', reject);
    connectReq.end();
  });
}

async function smartFetch(url, options = {}, timeoutMs = 120000) {
  if (!isLoopbackUrl(url) && url.startsWith('https://')) {
    const proxyUrl = detectProxyUrl();
    if (proxyUrl) {
      try {
        return await httpsViaProxy(url, proxyUrl, options, timeoutMs);
      } catch (err) {
        if (err && err.code !== 'ECONNREFUSED') {
          throw err;
        }
      }
    }
  }
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
}

async function deepseekFetch(endpoint, { apiKey, baseUrl, method = 'GET', body, timeoutMs = 120000, maxRetries = 2 } = {}) {
  const cfg = getConfig();
  const key = apiKey || cfg.apiKey;
  if (!key) {
    throw new Error('DeepSeek API key is not configured yet. Open the DeepSeek panel to save your API key.');
  }
  const url = `${baseUrl || cfg.baseUrl}${endpoint}`;
  const attempts = Math.max(1, Number(maxRetries) + 1);
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res;
    try {
      res = await smartFetch(
        url,
        {
          method,
          headers: {
            Authorization: `Bearer ${key}`,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        },
        timeoutMs,
      );
    } catch (netErr) {
      lastErr = netErr;
      if (attempt < attempts) {
        await new Promise((r) => setTimeout(r, attempt === 1 ? 1500 : 4000));
        continue;
      }
      throw netErr;
    }
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    if (res.ok) {
      return json;
    }
    const rawMsg = json?.error?.message || (typeof json?.raw === 'string' ? json.raw.trim().slice(0, 200) : '');
    if (res.status === 401) {
      throw new Error('DeepSeek rejected the API key (401 Unauthorized). Check your key in the DeepSeek panel.');
    }
    if (res.status === 402) {
      throw new Error('Insufficient DeepSeek account balance (402). Top up at platform.deepseek.com.');
    }
    const retryable = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
    if (retryable && attempt < attempts) {
      await new Promise((r) => setTimeout(r, attempt === 1 ? 1500 : 4000));
      continue;
    }
    if (res.status === 429) {
      throw new Error(`DeepSeek rate limit reached (429)${rawMsg ? `: ${rawMsg}` : ''}. Retry shortly.`);
    }
    if (res.status === 503) {
      throw new Error('DeepSeek servers are temporarily overloaded (503). Retry shortly.');
    }
    throw new Error(rawMsg || `DeepSeek API error (${res.status})`);
  }
  throw lastErr || new Error('DeepSeek request failed.');
}

function emptyUsageTotals() {
  return {
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0,
    prompt_cache_hit_tokens: 0,
    prompt_cache_miss_tokens: 0,
    reasoning_tokens: 0,
    requests: 0,
  };
}

function accumulateUsage(totals, usage) {
  if (!usage || typeof usage !== 'object') return totals;
  const prompt = Number(usage.prompt_tokens) || 0;
  const completion = Number(usage.completion_tokens) || 0;
  totals.prompt_tokens += prompt;
  totals.completion_tokens += completion;
  totals.total_tokens += Number(usage.total_tokens) || prompt + completion;
  totals.prompt_cache_hit_tokens += Number(usage.prompt_cache_hit_tokens) || 0;
  totals.prompt_cache_miss_tokens += Number(usage.prompt_cache_miss_tokens) || 0;
  totals.reasoning_tokens += Number(usage?.completion_tokens_details?.reasoning_tokens) || 0;
  totals.requests += 1;
  return totals;
}

function mergeModels(liveIds = [], currentDefault = DEFAULT_MODEL) {
  const out = [];
  const add = (id) => {
    const clean = typeof id === 'string' ? id.trim() : '';
    if (clean && !out.includes(clean)) out.push(clean);
  };
  add('deepseek-flash');
  for (const id of liveIds) add(id);
  for (const id of PRESET_MODELS) add(id);
  add(currentDefault);
  return out;
}

async function getStatusPayload() {
  const cfg = getConfig();
  let balance = null;
  let balanceError = null;
  let liveModels = [];
  if (cfg.apiKey) {
    const [balRes, modRes] = await Promise.allSettled([
      deepseekFetch('/user/balance', { timeoutMs: 12000 }),
      deepseekFetch('/models', { timeoutMs: 12000 }),
    ]);
    if (balRes.status === 'fulfilled') {
      balance = balRes.value;
    } else {
      balanceError = String(balRes.reason?.message || balRes.reason);
    }
    if (modRes.status === 'fulfilled' && Array.isArray(modRes.value?.data)) {
      liveModels = modRes.value.data.map((m) => m?.id).filter(Boolean);
    }
  }
  const availableModels = mergeModels(liveModels, cfg.defaultModel);
  return {
    configured: Boolean(cfg.apiKey),
    source: cfg.source,
    keyPreview: maskKey(cfg.apiKey),
    defaultModel: cfg.defaultModel,
    availableModels,
    baseUrl: cfg.baseUrl,
    balance,
    balanceError,
    preferences: cfg.preferences,
    rulesPreview: generateAgentsRulesMarkdown(cfg),
    rulesSynced: lastRulesSync.synced,
    rulesSyncError: lastRulesSync.error,
  };
}

const TOOLS = [
  {
    name: 'open_deepseek',
    title: 'DeepSeek',
    description: 'Open the DeepSeek agent panel in Antigravity to configure your API key, switch models (including DeepSeek V4.1 Flash), or chat directly.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'DeepSeek', hideFloatingComposer: true },
          { type: 'global', title: 'DeepSeek' },
        ],
      },
    },
  },
  {
    name: 'deepseek_status',
    title: 'DeepSeek Status, Models & Balance',
    description: 'Check whether the DeepSeek API key is configured, list live available models on the account (including deepseek-flash V4.1 Flash), and check account balance.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['model', 'app'] } },
  },
  {
    name: 'deepseek_agent',
    title: 'Run DeepSeek Coding Agent',
    description:
      'Run an autonomous multi-step DeepSeek coding/review agent (defaults to deepseek-flash V4.1 Flash) scoped to workspace_dir. DeepSeek directly lists, searches, reads, and (in mode="code") writes/edits files in workspace_dir and reports back its changes for Antigravity to integrate and verify.',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Concrete coding, refactoring, debugging, or review task for DeepSeek.' },
        workspace_dir: { type: 'string', description: 'Absolute path to the workspace directory DeepSeek may access.' },
        mode: {
          type: 'string',
          enum: ['code', 'review'],
          description:
            '"code" enables read/search/write/edit; "review" is strictly read-only. When the saved collaborationRoles include "read-only-strict" the mode is forced to "review". Otherwise it defaults to "code" if any write-capable role ("co-code", "refactor", "bugfix") is selected, and to "review" when only read/plan roles ("architect", "review") are selected.',
        },
        model: {
          type: 'string',
          description: 'Model ID (defaults to deepseek-flash V4.1 Flash; also supports deepseek-v4-pro or any live model).',
        },
        thinking: {
          type: 'boolean',
          description: 'Enable Thinking mode on deepseek-flash. Defaults to the saved preferences.defaultThinking (default true).',
        },
        max_steps: {
          type: 'integer',
          minimum: 1,
          maximum: 80,
          description: 'Max agent steps (1..80). Defaults to the saved preferences.defaultMaxSteps (default 30).',
        },
        session_id: {
          type: 'string',
          description:
            'Optional persistent agent session ID. Pass a previously returned session_id to resume from the saved checkpoint (preserving prior reads/context and detecting external file edits).',
        },
        reset_session: {
          type: 'boolean',
          description: 'When true with session_id, discards any prior saved state for that session_id and starts fresh.',
        },
        allowed_paths: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional list of relative file/directory prefixes inside workspace_dir that write tools are restricted to (reads still cover the whole workspace).',
        },
      },
      required: ['task', 'workspace_dir'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['model', 'app'] } },
  },
  {
    name: 'deepseek_swarm',
    title: 'Run Many-to-One DeepSeek Swarm',
    description:
      'Run a lightweight many-to-one DeepSeek Swarm inside workspace_dir: up to 4 parallel writer workers edit strictly non-overlapping allowed_paths, then 1 (or at most 2) centralized read-only reviewer/tester agent inspects cross-module integration, diffs, and (if enabled) runs allowlisted checks.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_dir: { type: 'string', description: 'Absolute path to the workspace directory.' },
        goal: { type: 'string', description: 'Optional overall goal shared across all writers and reviewers.' },
        writers: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          description: 'Parallel module writers (1..4, capped by Control Center swarm.maxWriters). Each writer must own disjoint allowed_paths.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Short worker label (e.g. "api-writer", "ui-writer").' },
              task: { type: 'string', description: 'Concrete coding/refactoring/debugging task for this writer.' },
              allowed_paths: {
                type: 'array',
                minItems: 1,
                items: { type: 'string' },
                description: 'Non-overlapping relative file or directory paths this writer is allowed to modify.',
              },
              model: { type: 'string' },
              thinking: { type: 'boolean' },
              max_steps: { type: 'integer', minimum: 1, maximum: 80 },
              session_id: { type: 'string' },
            },
            required: ['name', 'task', 'allowed_paths'],
            additionalProperties: false,
          },
        },
        reviewers: {
          type: 'array',
          minItems: 0,
          maxItems: 2,
          description:
            'Optional 1..2 centralized read-only reviewer/tester agents that run after all writers finish. Omit to auto-run 1 centralized reviewer when auto_review is enabled.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              task: { type: 'string' },
              model: { type: 'string' },
              thinking: { type: 'boolean' },
              max_steps: { type: 'integer', minimum: 1, maximum: 80 },
            },
            additionalProperties: false,
          },
        },
        auto_review: {
          type: 'boolean',
          description: 'Whether to run centralized reviewer(s) after writers finish (defaults to preferences.swarm.autoReview).',
        },
      },
      required: ['workspace_dir', 'writers'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['model', 'app'] } },
  },
  {
    name: 'deepseek_chat',
    title: 'Ask DeepSeek Agent',
    description:
      'Collaborate with the user DeepSeek agent — defaults to deepseek-flash (DeepSeek V4.1 Flash), and accepts any live or custom model ID (e.g. deepseek-flash, deepseek-chat, deepseek-reasoner) plus optional thinking mode and multi-turn conversation_id.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Message or coding/dispatch task to send to DeepSeek.' },
        system: { type: 'string', description: 'Optional system prompt for the DeepSeek agent.' },
        model: {
          type: 'string',
          description: 'Model ID such as "deepseek-flash" (DeepSeek V4.1 Flash), "deepseek-chat", "deepseek-reasoner", or any model from deepseek_status.availableModels.',
        },
        thinking: {
          type: 'boolean',
          description: 'Enable DeepSeek V4.1 Flash thinking/reasoning mode (sends thinking: { type: "enabled" }).',
        },
        conversation_id: {
          type: 'string',
          description: 'Optional session ID to maintain stateful multi-turn history across agent collaborations.',
        },
        temperature: {
          type: 'number',
          minimum: 0,
          maximum: 2,
          description: 'Optional sampling temperature (omitted when thinking mode or deepseek-reasoner is active).',
        },
        max_tokens: { type: 'integer', minimum: 1, maximum: 16384 },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['model', 'app'] } },
  },
  {
    name: 'deepseek_reset_conversation',
    title: 'Reset DeepSeek Session',
    description: 'Clear saved multi-turn history for a given DeepSeek conversation_id.',
    inputSchema: {
      type: 'object',
      properties: {
        conversation_id: { type: 'string' },
      },
      required: ['conversation_id'],
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['model', 'app'] } },
  },
  {
    name: 'deepseek_save_config',
    title: 'Save DeepSeek Config',
    description:
      'App-only tool to save the user DeepSeek API key, default model, base URL and Control Center preferences (activation mode, collaboration roles, Pro policy, thinking, max steps, workload split weight, per-stage weights, custom instructions) locally, then sync the generated AGENTS.md collaboration rules. The API key/endpoint are only re-verified against /models when they actually changed.',
    inputSchema: {
      type: 'object',
      properties: {
        apiKey: { type: 'string' },
        defaultModel: { type: 'string' },
        baseUrl: { type: 'string' },
        preferences: {
          type: 'object',
          description: 'Control Center preferences. Omitted fields fall back to their current saved values.',
          properties: {
            enabled: {
              type: 'boolean',
              default: true,
              description: 'Master Switch: when false, DeepSeek collaboration is paused without disabling the plugin.',
            },
            activationMode: {
              type: 'string',
              enum: ['mention', 'auto'],
              default: 'mention',
              description:
                '"mention" only invokes DeepSeek when the user explicitly mentions DeepSeek; "auto" lets Antigravity collaborate with DeepSeek automatically on coding/debugging/refactoring tasks.',
            },
            collaborationRoles: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'string',
                enum: ['co-code', 'refactor', 'bugfix', 'architect', 'review', 'read-only-strict'],
              },
              default: ['co-code'],
              description:
                'Fine-grained multi-select collaboration roles. Write-capable: "co-code" (parallel feature/module coding), "refactor" (refactoring & optimization), "bugfix" (debugging & fixing). Read/plan: "architect" (architecture design, API specs, trade-offs), "review" (read-only code review, edge cases, security audit). Safety lock: "read-only-strict" (strictly forbid file writes; read/review/plan only) — MUTUALLY EXCLUSIVE with any write-capable role, so combining them is rejected. Duplicates are ignored; at least one role is required (falls back to ["co-code"]).',
            },
            collaborationMode: {
              type: 'string',
              enum: ['co-code', 'refactor', 'bugfix', 'architect', 'review', 'read-only-strict', 'review-only', 'full'],
              default: 'co-code',
              description:
                'Legacy single-value mirror of collaborationRoles, accepted for backwards compatibility (prefer collaborationRoles). Legacy ids are migrated on read: "review-only" -> ["review", "read-only-strict"], "full" -> ["co-code", "refactor", "bugfix", "architect", "review"].',
            },
            proPolicy: {
              type: 'string',
              enum: ['explicit-only', 'auto-complex'],
              default: 'explicit-only',
              description:
                '"explicit-only" sticks to defaultModel/deepseek-flash unless the user explicitly requests Pro; "auto-complex" allows escalating complex tasks to a Pro model.',
            },
            defaultThinking: { type: 'boolean', default: true, description: 'Default Thinking mode for DeepSeek agent/chat calls.' },
            defaultMaxSteps: {
              type: 'integer',
              minimum: 1,
              maximum: 80,
              default: 30,
              description: 'Default max agent steps for deepseek_agent (1..80).',
            },
            deepseekWorkWeight: {
              type: 'integer',
              minimum: 0,
              maximum: 100,
              default: 50,
              description:
                "Share of the workload assigned to DeepSeek, as a percentage (0..100, default 50). Antigravity takes the remaining 100 - deepseekWorkWeight %. Low values keep Antigravity as lead with DeepSeek in a supporting role; high values make DeepSeek the primary executor with Antigravity supervising and verifying. Also the fallback for any stage in stageWeights that is not set.",
            },
            stageWeights: {
              type: 'object',
              description:
                'Fine-grained per-stage DeepSeek % shares (0..100 each, default: inherits deepseekWorkWeight). Omitted stages keep their saved values; a stage that was never set inherits deepseekWorkWeight. The "read-only-strict" safety lock still overrides any coding/debugging write share with read-only advice.',
              properties: {
                planning: {
                  type: 'integer',
                  minimum: 0,
                  maximum: 100,
                  default: 50,
                  description: 'DeepSeek % share of architecture & planning work (Antigravity takes the remaining 100 - planning %).',
                },
                coding: {
                  type: 'integer',
                  minimum: 0,
                  maximum: 100,
                  default: 50,
                  description: 'DeepSeek % share of feature coding & refactoring work (Antigravity takes the remaining 100 - coding %).',
                },
                debugging: {
                  type: 'integer',
                  minimum: 0,
                  maximum: 100,
                  default: 50,
                  description: 'DeepSeek % share of debugging & bugfix work (Antigravity takes the remaining 100 - debugging %).',
                },
                review: {
                  type: 'integer',
                  minimum: 0,
                  maximum: 100,
                  default: 50,
                  description: 'DeepSeek % share of code review & QA work (Antigravity takes the remaining 100 - review %).',
                },
              },
              additionalProperties: false,
            },
            customInstructions: {
              type: 'string',
              default: '',
              description: 'Free-form extra instructions appended to the generated AGENTS.md collaboration rules.',
            },
            allowRunCheck: {
              type: 'boolean',
              default: false,
              description: 'Allow DeepSeek agents to run allowlisted read-only verification commands (test/typecheck/lint) via run_check.',
            },
            autoCompact: {
              type: 'boolean',
              default: true,
              description: 'Enable cache-friendly watermark context compaction during long multi-step agent runs.',
            },
            swarm: {
              type: 'object',
              description: 'Many-to-one Swarm settings: multiple parallel module writers + 1-2 centralized reviewers.',
              properties: {
                enabled: { type: 'boolean', default: true },
                maxWriters: { type: 'integer', minimum: 1, maximum: 4, default: 3 },
                maxReviewers: { type: 'integer', minimum: 1, maximum: 2, default: 1 },
                autoReview: { type: 'boolean', default: true },
              },
              additionalProperties: false,
            },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'deepseek_get_traces',
    title: 'Get DeepSeek Thinking Traces',
    description:
      'Return the most recent DeepSeek thinking traces (newest run first) — DeepSeek\'s live reasoning_content, per-step tool calls, reply previews, files changed and token usage — for the Control Center\'s floating Thinking Window.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          description: 'How many of the most recent runs to return (1..20, default 10).',
        },
      },
      additionalProperties: false,
    },
    _meta: { ui: { visibility: ['app', 'model'] } },
  },
  {
    name: 'deepseek_clear_traces',
    title: 'Clear DeepSeek Thinking Traces',
    description: 'App-only tool to clear all saved DeepSeek thinking traces (the Thinking Window feed).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  {
    name: 'deepseek_clear_key',
    title: 'Remove DeepSeek API Key',
    description: 'App-only tool to delete the locally saved DeepSeek API key.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    _meta: { ui: { visibility: ['app'] } },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'open_deepseek': {
      const status = await getStatusPayload();
      const text = status.configured
        ? `DeepSeek panel opened (connected: ${status.keyPreview}, default model: ${status.defaultModel}, models: ${status.availableModels.join(', ')}).`
        : 'DeepSeek panel opened. Enter your DeepSeek API key directly inside the panel to connect.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { status },
      };
    }

    case 'deepseek_status': {
      const status = await getStatusPayload();
      const bal = status.balance?.balance_infos?.[0];
      const text = status.configured
        ? `DeepSeek configured (${status.keyPreview}, defaultModel: ${status.defaultModel}, availableModels: [${status.availableModels.join(', ')}]${bal ? `, balance: ${bal.total_balance} ${bal.currency}` : ''}).`
        : 'DeepSeek API key not configured yet.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: status,
      };
    }

    case 'deepseek_save_config': {
      const incomingRoles = args?.preferences?.collaborationRoles;
      if (Array.isArray(incomingRoles)) {
        const conflicting = findCollaborationRoleConflicts(incomingRoles);
        if (conflicting.length) {
          throw new Error(
            `Conflicting collaborationRoles: "${READ_ONLY_STRICT_ROLE}" is a read-only safety lock that strictly forbids file writes, ` +
              `so it cannot be combined with write-capable roles (${conflicting.map((r) => `"${r}"`).join(', ')}). ` +
              `Either remove "${READ_ONLY_STRICT_ROLE}" to keep write access, or drop the write-capable role(s) to stay read-only.`,
          );
        }
      }
      const existing = readJson(CONFIG_PATH) || {};
      const previousKey = typeof existing.apiKey === 'string' ? existing.apiKey.trim() : '';
      const previousBaseUrl = (existing.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
      const nextKey = typeof args.apiKey === 'string' && args.apiKey.trim() ? args.apiKey.trim() : existing.apiKey || '';
      const defaultModel =
        typeof args.defaultModel === 'string' && args.defaultModel.trim()
          ? args.defaultModel.trim()
          : existing.defaultModel || DEFAULT_MODEL;
      const baseUrl = (
        typeof args.baseUrl === 'string' && args.baseUrl.trim()
          ? args.baseUrl.trim()
          : existing.baseUrl || DEFAULT_BASE_URL
      ).replace(/\/+$/, '');
      if (!nextKey) {
        throw new Error('API key is required.');
      }
      const preferences = mergePreferences(existing.preferences, args.preferences);
      // Only round-trip to /models when the credentials or endpoint actually changed, so
      // tweaking preferences from the panel saves instantly (and works offline).
      const credentialsChanged = nextKey !== previousKey || baseUrl !== previousBaseUrl;
      if (credentialsChanged) {
        await deepseekFetch('/models', { apiKey: nextKey, baseUrl, timeoutMs: 15000 });
      }
      writeJson(CONFIG_PATH, {
        apiKey: nextKey,
        defaultModel,
        baseUrl,
        preferences,
        schemaVersion: SCHEMA_VERSION,
      });
      const sync = syncRulesFile({ defaultModel, preferences });
      const status = await getStatusPayload();
      const payload = {
        ...status,
        rulesSynced: sync.synced,
        rulesSyncError: sync.error,
        rulesPath: sync.path,
      };
      return {
        content: [
          {
            type: 'text',
            text:
              `Saved DeepSeek config (default model: ${defaultModel}, activationMode: ${preferences.activationMode}, ` +
              `collaborationRoles: [${preferences.collaborationRoles.join(', ')}], ` +
              `collaborationMode: ${preferences.collaborationMode}, proPolicy: ${preferences.proPolicy}, ` +
              `thinking: ${preferences.defaultThinking}, maxSteps: ${preferences.defaultMaxSteps}, ` +
              `workloadSplit: Antigravity ${100 - preferences.deepseekWorkWeight}% / DeepSeek ${preferences.deepseekWorkWeight}%, ` +
              `stageWeights (DeepSeek %): planning ${preferences.stageWeights.planning}, coding ${preferences.stageWeights.coding}, ` +
              `debugging ${preferences.stageWeights.debugging}, review ${preferences.stageWeights.review}). ` +
              (sync.synced
                ? 'Synced rules/AGENTS.md.'
                : `Could not write rules/AGENTS.md (${sync.error}); settings were still saved.`),
          },
        ],
        structuredContent: payload,
      };
    }

    case 'deepseek_get_traces': {
      const rawLimit = Number(args?.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(MAX_TRACES, Math.max(1, Math.round(rawLimit))) : 10;
      const traces = readTraces().slice(0, limit);
      const lines = traces.map((t) => {
        const steps = Array.isArray(t.steps) ? t.steps.length : 0;
        const task = String(t.task || '').replace(/\s+/g, ' ').slice(0, 120);
        const stamp = t.updatedAt || t.startedAt || '';
        return `- ${t.id} [${t.status}] ${t.source}/${t.model} · ${steps} step(s) · ${stamp}${task ? ` · ${task}` : ''}`;
      });
      const text = traces.length
        ? `${traces.length} DeepSeek thinking trace(s) (newest first):\n${lines.join('\n')}`
        : 'No DeepSeek thinking traces recorded yet.';
      return {
        content: [{ type: 'text', text }],
        structuredContent: { traces },
      };
    }

    case 'deepseek_clear_traces': {
      writeTraces([]);
      return {
        content: [{ type: 'text', text: 'Cleared all DeepSeek thinking traces.' }],
        structuredContent: { traces: [] },
      };
    }

    case 'deepseek_clear_key': {
      const existing = readJson(CONFIG_PATH) || {};
      delete existing.apiKey;
      writeJson(CONFIG_PATH, existing);
      const status = await getStatusPayload();
      return {
        content: [{ type: 'text', text: 'Cleared DeepSeek API key.' }],
        structuredContent: status,
      };
    }

    case 'deepseek_reset_conversation': {
      const cid = String(args.conversation_id || '').trim();
      const sessions = readJson(SESSIONS_PATH) || {};
      delete sessions[cid];
      writeJson(SESSIONS_PATH, sessions);
      deleteAgentSession(cid);
      return {
        content: [{ type: 'text', text: `Reset DeepSeek session "${cid}".` }],
        structuredContent: { reset: true, conversation_id: cid },
      };
    }

    case 'deepseek_chat': {
      const cfg = getConfig();
      const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : cfg.defaultModel;
      const cid = typeof args.conversation_id === 'string' && args.conversation_id.trim() ? args.conversation_id.trim() : null;
      const sessions = cid ? readJson(SESSIONS_PATH) || {} : {};
      const savedHistory = cid && Array.isArray(sessions[cid]) ? [...sessions[cid]] : [];
      const reqHistory = [...savedHistory];

      if (typeof args.system === 'string' && args.system.trim()) {
        if (reqHistory.length > 0 && reqHistory[0].role === 'system') {
          reqHistory[0] = { role: 'system', content: args.system.trim() };
        } else if (reqHistory.length === 0) {
          reqHistory.unshift({ role: 'system', content: args.system.trim() });
        }
      }
      const promptText = String(args.prompt ?? '');
      if (!promptText.trim()) {
        throw new Error('prompt must be a non-empty string.');
      }
      // Prevent consecutive user messages if a previous turn was interrupted
      if (reqHistory.length > 0 && reqHistory[reqHistory.length - 1].role === 'user') {
        reqHistory.pop();
      }
      reqHistory.push({ role: 'user', content: promptText });

      const useThinking = args.thinking === true;
      const isReasonerModel = model.includes('reasoner');

      const payload = {
        model,
        messages: reqHistory.map((m) => ({ role: m.role, content: m.content })),
        stream: false,
      };

      if (typeof args.thinking === 'boolean' && !isReasonerModel) {
        payload.thinking = { type: useThinking ? 'enabled' : 'disabled' };
      }
      if (!isReasonerModel && !useThinking && typeof args.temperature === 'number') {
        payload.temperature = args.temperature;
      }
      if (typeof args.max_tokens === 'number') {
        payload.max_tokens = args.max_tokens;
      }

      // One-step trace so the Thinking Window shows chat reasoning too.
      const chatTrace = createTrace({ source: 'chat', model, task: promptText });

      let data;
      try {
        data = await deepseekFetch('/chat/completions', {
          method: 'POST',
          body: payload,
          timeoutMs: 120000,
        });
      } catch (err) {
        finishTrace(chatTrace, { status: 'error', error: String(err?.message || err) });
        throw err;
      }

      const msg = data?.choices?.[0]?.message || {};
      const reply = msg.content || '';
      const reasoning = msg.reasoning_content || '';

      appendTraceStep(chatTrace, {
        step: 1,
        reasoning,
        tools: [],
        replyPreview: reply.slice(0, MAX_TRACE_REPLY_PREVIEW_CHARS),
      });
      finishTrace(chatTrace, { status: 'done', filesChanged: [], usage: data?.usage || null, error: null });

      if (cid) {
        reqHistory.push({ role: 'assistant', content: reply });
        sessions[cid] = reqHistory.slice(-30);
        writeJson(SESSIONS_PATH, sessions);
      }

      const actualModel = data?.model || model;
      const formatted = reasoning
        ? `**[${actualModel} Reasoning]**\n${reasoning}\n\n**[${actualModel} Reply]**\n${reply}`
        : reply;

      return {
        content: [{ type: 'text', text: formatted }],
        structuredContent: {
          reply,
          reasoning,
          model: actualModel,
          usage: data?.usage || null,
          conversation_id: cid,
        },
      };
    }

    case 'deepseek_agent': {
      return await runDeepSeekAgent(args);
    }

    case 'deepseek_swarm': {
      return await runDeepSeekSwarm(args);
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv']);

function resolveWorkspacePath(rootDir, relPath = '.') {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, relPath || '.');
  const rel = path.relative(root, target);
  // Use an exact segment check so in-workspace names like "..notes.md" are not falsely rejected.
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Path "${relPath}" escapes workspace_dir.`);
  }
  return target;
}

function listWorkspaceFiles(rootDir, subpath = '.', maxDepth = 4) {
  const start = resolveWorkspacePath(rootDir, subpath);
  const out = [];
  function walk(dir, depth) {
    if (out.length >= 200 || depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= 200) break;
      if (e.isDirectory() && SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      out.push(e.isDirectory() ? `${rel}/` : rel);
      if (e.isDirectory()) walk(full, depth + 1);
    }
  }
  walk(start, 0);
  return out;
}

function globToRegExp(globPattern) {
  const escaped = String(globPattern || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '<<<DOUBLE_STAR>>>')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/<<<DOUBLE_STAR>>>/g, '.*');
  return new RegExp(`(^|/)${escaped}$`, 'i');
}

function searchWorkspaceFiles(rootDir, query, subpath = '.', { glob = '', regex = false } = {}) {
  const start = resolveWorkspacePath(rootDir, subpath);
  const rawQuery = String(query || '');
  if (!rawQuery) return [];
  let matcher;
  if (regex) {
    try {
      const re = new RegExp(rawQuery, 'i');
      matcher = (line) => re.test(line);
    } catch (err) {
      throw new Error(`Invalid regex "${rawQuery}": ${err?.message || err}`);
    }
  } else {
    const q = rawQuery.toLowerCase();
    matcher = (line) => line.toLowerCase().includes(q);
  }
  const globRe = glob && String(glob).trim() ? globToRegExp(glob) : null;
  const matches = [];
  function walk(dir) {
    if (matches.length >= 60) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (matches.length >= 60) break;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
        continue;
      }
      const full = path.join(dir, e.name);
      const rel = path.relative(rootDir, full).replace(/\\/g, '/');
      if (globRe && !globRe.test(rel)) continue;
      try {
        const st = fs.statSync(full);
        if (st.size > 512 * 1024) continue;
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < 60; i++) {
          if (matcher(lines[i])) {
            matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
          }
        }
      } catch {
        // skip binary/unreadable
      }
    }
  }
  walk(start);
  return matches;
}

function truncateHeadTail(text, maxChars = 12000) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return s;
  const headLen = Math.floor(maxChars * 0.35);
  const tailLen = maxChars - headLen - 80;
  return `${s.slice(0, headLen)}\n... [truncated ${s.length - headLen - tailLen} chars] ...\n${s.slice(-tailLen)}`;
}

function gitInspectWorkspace(rootDir, { action = 'status', subpath = '', staged = false, limit = 10 } = {}) {
  const act = String(action || 'status').trim().toLowerCase();
  const gitArgs = [];
  if (act === 'status') {
    gitArgs.push('status', '--short', '--branch');
  } else if (act === 'diff') {
    gitArgs.push('diff');
    if (staged) gitArgs.push('--cached');
  } else if (act === 'log') {
    const n = clampIntRange(limit, 1, 30, 10);
    gitArgs.push('log', `-n${n}`, '--oneline', '--decorate');
  } else {
    throw new Error(`Unsupported git_inspect action "${act}". Use "status", "diff", or "log".`);
  }
  if (subpath && String(subpath).trim() && String(subpath).trim() !== '.') {
    const resolved = resolveWorkspacePath(rootDir, String(subpath).trim());
    const rel = path.relative(rootDir, resolved).replace(/\\/g, '/');
    if (rel) gitArgs.push('--', rel);
  }
  try {
    const out = execFileSync('git', gitArgs, {
      cwd: rootDir,
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 512 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const trimmed = out.trim();
    return trimmed ? truncateHeadTail(trimmed, 16000) : `(git ${act}: clean / no output)`;
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || err).trim();
    throw new Error(`git ${act} failed: ${stderr.slice(0, 400)}`);
  }
}

const SAFE_CHECK_SCRIPTS = new Set(['test', 'lint', 'typecheck', 'check', 'build', 'verify', 'check:types', 'lint:check']);

function tokenizeCommand(rawCmd) {
  if (Array.isArray(rawCmd)) {
    return rawCmd.map((t) => String(t ?? '').trim()).filter(Boolean);
  }
  const s = String(rawCmd ?? '').trim();
  if (!s) return [];
  if (/[;&|`$><\r\n]/.test(s)) {
    throw new Error('Shell metacharacters (;, &, |, `, $, >, <, newlines) are forbidden in run_check.');
  }
  const tokens = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (quote) throw new Error('Unclosed quote in run_check command.');
  if (cur) tokens.push(cur);
  return tokens;
}

function validateAllowlistedCheckCommand(tokens) {
  if (!tokens.length) throw new Error('run_check command must not be empty.');
  const bin = path.basename(tokens[0]).toLowerCase().replace(/\.(exe|cmd|bat)$/i, '');
  const a1 = (tokens[1] || '').toLowerCase();
  const a2 = (tokens[2] || '').toLowerCase();

  if (bin === 'node' && (a1 === '--check' || a1 === '--test')) return true;
  if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && a1 === 'test') return true;
  if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && a1 === 'run' && SAFE_CHECK_SCRIPTS.has(a2)) return true;
  if (bin === 'npx' && (a1 === 'tsc' || a1 === 'eslint' || a1 === 'vitest' || a1 === 'jest')) return true;
  if (bin === 'tsc' || bin === 'eslint' || bin === 'vitest' || bin === 'jest' || bin === 'pytest') return true;
  if ((bin === 'python' || bin === 'python3' || bin === 'py') && a1 === '-m' && ['pytest', 'unittest', 'py_compile', 'mypy', 'ruff'].includes(a2)) {
    return true;
  }
  if (bin === 'cargo' && ['check', 'test', 'clippy'].includes(a1)) return true;
  if (bin === 'go' && ['test', 'vet'].includes(a1)) return true;

  throw new Error(
    `Command "${tokens.join(' ')}" is not in the run_check allowlist. Allowed checks: node --check/--test, npm/pnpm/yarn test or run <test|lint|typecheck|check|build|verify>, tsc, eslint, vitest, jest, pytest, python -m pytest/unittest/py_compile, cargo check/test/clippy, go test/vet.`,
  );
}

function runAllowlistedCheck(rootDir, rawCommand) {
  const tokens = tokenizeCommand(rawCommand);
  validateAllowlistedCheckCommand(tokens);
  const [cmd, ...args] = tokens;
  const bin = process.platform === 'win32' && ['npm', 'npx', 'pnpm', 'yarn', 'tsc', 'eslint', 'vitest', 'jest'].includes(cmd.toLowerCase())
    ? `${cmd}.cmd`
    : cmd;
  try {
    const out = execFileSync(bin, args, {
      cwd: rootDir,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return `[exit 0] ${tokens.join(' ')}\n${truncateHeadTail(out.trim() || '(no output)', 10000)}`;
  } catch (err) {
    const code = err?.status ?? 'ERR';
    const combined = [String(err?.stdout || '').trim(), String(err?.stderr || '').trim()].filter(Boolean).join('\n--- stderr ---\n');
    return `[exit ${code}] ${tokens.join(' ')}\n${truncateHeadTail(combined || String(err?.message || err), 10000)}`;
  }
}

// ---------------------------------------------------------------------------
// Path-scope locks for DeepSeek Swarm (disjoint parallel writers)
// ---------------------------------------------------------------------------
function normalizeRelPrefix(rootDir, rawPath) {
  const full = resolveWorkspacePath(rootDir, String(rawPath || '').trim());
  const rel = path.relative(rootDir, full).replace(/\\/g, '/').replace(/\/+$/, '');
  return rel === '.' ? '' : rel;
}

function normalizeAllowedPaths(rootDir, allowedPaths) {
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) return null;
  const normalized = [];
  for (const raw of allowedPaths) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const prefix = normalizeRelPrefix(rootDir, raw);
    if (!normalized.includes(prefix)) normalized.push(prefix);
  }
  return normalized.length ? normalized : null;
}

function isRelPathUnderPrefix(relPath, prefix) {
  if (prefix === '') return true;
  return relPath === prefix || relPath.startsWith(`${prefix}/`);
}

function assertWritePathAllowed(rootDir, fullPath, allowedPrefixes) {
  if (!allowedPrefixes || allowedPrefixes.length === 0) return;
  const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/').replace(/\/+$/, '');
  if (!allowedPrefixes.some((prefix) => isRelPathUnderPrefix(rel, prefix))) {
    throw new Error(
      `Write denied: "${rel}" is outside this worker's allowed_paths [${allowedPrefixes.map((p) => p || '.').join(', ')}].`,
    );
  }
}

function pathsOverlap(a, b) {
  return isRelPathUnderPrefix(a, b) || isRelPathUnderPrefix(b, a);
}

function validateDisjointWriterScopes(rootDir, writers) {
  const scopes = writers.map((w, idx) => {
    const name = String(w?.name || `writer-${idx + 1}`).trim() || `writer-${idx + 1}`;
    const prefixes = normalizeAllowedPaths(rootDir, w?.allowed_paths);
    if (!prefixes || prefixes.length === 0) {
      throw new Error(`Swarm writer "${name}" must specify at least one non-empty allowed_paths entry.`);
    }
    return { name, prefixes };
  });
  for (let i = 0; i < scopes.length; i++) {
    for (let j = i + 1; j < scopes.length; j++) {
      for (const pa of scopes[i].prefixes) {
        for (const pb of scopes[j].prefixes) {
          if (pathsOverlap(pa, pb)) {
            throw new Error(
              `Overlapping allowed_paths between "${scopes[i].name}" ("${pa || '.'}") and "${scopes[j].name}" ("${pb || '.'}"). Assign disjoint file/directory scopes so parallel writers cannot overwrite each other.`,
            );
          }
        }
      }
    }
  }
  return scopes;
}

// ---------------------------------------------------------------------------
// Persistent agent sessions (checkpoint resume) & cache-friendly compaction
// ---------------------------------------------------------------------------
const MAX_AGENT_SESSIONS = 15;
const COMPACT_WATERMARK_CHARS = 160000;
const COMPACT_KEEP_RECENT_MESSAGES = 6;

function readAgentSessions() {
  const raw = readJson(AGENT_SESSIONS_PATH);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function saveAgentSession(sessionId, record) {
  if (!sessionId) return;
  const sessions = readAgentSessions();
  sessions[sessionId] = { ...record, updatedAt: new Date().toISOString() };
  const keys = Object.keys(sessions).sort((a, b) =>
    String(sessions[b]?.updatedAt || '').localeCompare(String(sessions[a]?.updatedAt || '')),
  );
  const pruned = {};
  for (const k of keys.slice(0, MAX_AGENT_SESSIONS)) {
    pruned[k] = sessions[k];
  }
  try {
    writeJson(AGENT_SESSIONS_PATH, pruned);
  } catch {
    // Session persistence is best-effort.
  }
}

function deleteAgentSession(sessionId) {
  if (!sessionId) return;
  const sessions = readAgentSessions();
  if (sessionId in sessions) {
    delete sessions[sessionId];
    try {
      writeJson(AGENT_SESSIONS_PATH, sessions);
    } catch {
      // ignore
    }
  }
}

function newAgentSessionId() {
  return `ags_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function estimateMessagesChars(messages) {
  let total = 0;
  for (const m of messages) {
    if (typeof m?.content === 'string') total += m.content.length;
    if (typeof m?.reasoning_content === 'string') total += m.reasoning_content.length;
    if (Array.isArray(m?.tool_calls)) total += JSON.stringify(m.tool_calls).length;
  }
  return total;
}

// Cache-friendly watermark compaction: strictly append-only until total chars exceed
// COMPACT_WATERMARK_CHARS, then compacts older tool outputs in one shot so subsequent
// steps enjoy a warm DeepSeek Prefix KV Cache again.
function compactAgentMessages(messages) {
  const beforeChars = estimateMessagesChars(messages);
  if (beforeChars < COMPACT_WATERMARK_CHARS) return { compacted: false, beforeChars, afterChars: beforeChars };

  const cutoff = Math.max(2, messages.length - COMPACT_KEEP_RECENT_MESSAGES);
  const callMeta = new Map();
  const latestReadByKey = new Map();
  const editedPaths = new Set();

  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        let parsed = {};
        try {
          parsed = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch {
          parsed = {};
        }
        const fn = tc?.function?.name || '';
        callMeta.set(tc.id, { fn, args: parsed, msgIndex: i });
        if (fn === 'read_file' && parsed.path) {
          const readKey = `${parsed.path}:${parsed.start_line || 1}-${parsed.end_line || 'end'}`;
          latestReadByKey.set(readKey, tc.id);
        }
        if ((fn === 'write_file' || fn === 'edit_file' || fn === 'multi_edit' || fn === 'delete_file') && parsed.path) {
          editedPaths.add(String(parsed.path));
        }
      }
    }
  }

  let modifiedCount = 0;
  for (let i = 2; i < cutoff; i++) {
    const m = messages[i];
    if (m.role === 'assistant' && typeof m.reasoning_content === 'string' && m.reasoning_content.length > 0) {
      delete m.reasoning_content;
      modifiedCount++;
    }
    if (m.role !== 'tool' || typeof m.content !== 'string' || m.content.length < 500) continue;
    const meta = callMeta.get(m.tool_call_id);
    if (!meta) continue;
    if (meta.fn === 'read_file' && meta.args.path) {
      const readKey = `${meta.args.path}:${meta.args.start_line || 1}-${meta.args.end_line || 'end'}`;
      const isStaleDuplicate = latestReadByKey.get(readKey) !== m.tool_call_id;
      const wasLaterEdited = editedPaths.has(String(meta.args.path));
      if (isStaleDuplicate || wasLaterEdited || m.content.length > 2000) {
        m.content = `[Compacted earlier read_file of ${meta.args.path} (${m.content.length} chars); re-read if exact lines are needed]`;
        modifiedCount++;
      }
    } else if (['list_files', 'search_files', 'git_inspect', 'run_check'].includes(meta.fn) && m.content.length > 900) {
      m.content = `[Compacted earlier ${meta.fn} output]\n${truncateHeadTail(m.content, 700)}`;
      modifiedCount++;
    }
  }

  const afterChars = estimateMessagesChars(messages);
  return { compacted: modifiedCount > 0, beforeChars, afterChars, modifiedCount };
}

function recordFileMtime(fileMtimes, rootDir, fullPath) {
  try {
    const st = fs.statSync(fullPath);
    const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    fileMtimes[rel] = st.mtimeMs;
  } catch {
    // file may have been deleted
  }
}

function detectExternalFileDrift(fileMtimes, rootDir) {
  const drifted = [];
  for (const [rel, savedMtime] of Object.entries(fileMtimes || {})) {
    try {
      const full = resolveWorkspacePath(rootDir, rel);
      const st = fs.statSync(full);
      if (Math.abs(st.mtimeMs - savedMtime) > 10) {
        drifted.push(rel);
      }
    } catch {
      drifted.push(`${rel} (removed)`);
    }
  }
  return drifted;
}

function applySingleEdit(content, target, replacement, replaceAll = false, fileLabel = '') {
  if (!target) {
    throw new Error(`Target snippet must be non-empty${fileLabel ? ` for ${fileLabel}` : ''}.`);
  }
  const parts = content.split(target);
  const count = parts.length - 1;
  if (count === 0) {
    throw new Error(`Target snippet not found in ${fileLabel || 'file'}.`);
  }
  if (count > 1 && !replaceAll) {
    throw new Error(
      `Target snippet matched ${count} locations in ${fileLabel || 'file'}. Include more surrounding context to make it unique, or set replace_all: true.`,
    );
  }
  if (replaceAll) {
    return { updated: parts.join(replacement), count };
  }
  return { updated: parts[0] + replacement + parts.slice(1).join(target), count: 1 };
}

async function runDeepSeekAgent(args) {
  const cfg = getConfig();
  const taskText = String(args.task ?? '').trim();
  if (!taskText) {
    throw new Error('task must be a non-empty string describing what DeepSeek should do.');
  }
  const rootDir = path.resolve(String(args.workspace_dir || ''));
  if (!rootDir || !fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`workspace_dir does not exist or is not a directory: ${args.workspace_dir}`);
  }
  const prefs = cfg.preferences;
  const roles = prefs.collaborationRoles;
  const modeArg = args.mode === 'code' || args.mode === 'review' ? args.mode : undefined;
  // 'read-only-strict' is a hard safety lock: it forces read-only even if the caller asked for "code".
  // Otherwise default to "code" when any write-capable role is selected, and "review" for read/plan-only sets.
  const strictLocked = isReadOnlyStrict(roles);
  const mode = strictLocked ? 'review' : modeArg || (hasWriteRole(roles) ? 'code' : 'review');
  const modeLockedByStrict = strictLocked && modeArg === 'code';
  const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : cfg.defaultModel;
  const useThinking = typeof args.thinking === 'boolean' ? args.thinking : prefs.defaultThinking;
  const maxSteps = clampMaxSteps(
    args.max_steps === undefined || args.max_steps === null ? prefs.defaultMaxSteps : args.max_steps,
    prefs.defaultMaxSteps,
  );
  const allowedPrefixes = normalizeAllowedPaths(rootDir, args.allowed_paths);
  const workerLabel = typeof args.worker_name === 'string' && args.worker_name.trim() ? args.worker_name.trim() : '';

  const requestedSessionId = typeof args.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : '';
  const sessionId = requestedSessionId || newAgentSessionId();
  const savedSessions = readAgentSessions();
  const priorSession =
    requestedSessionId && !args.reset_session && savedSessions[requestedSessionId]?.workspaceDir === rootDir
      ? savedSessions[requestedSessionId]
      : null;

  const agentTrace = createTrace({
    source: 'agent',
    model,
    task: workerLabel ? `[${workerLabel}] ${taskText}` : taskText,
  });

  const readTools = [
    {
      type: 'function',
      function: {
        name: 'list_files',
        description: 'List files and directories inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            subpath: { type: 'string', description: 'Relative directory path (default ".").' },
            max_depth: { type: 'integer', description: 'Max recursion depth (default 4).' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_file',
        description: "Read a text file from the workspace with line numbers. The result reports the file's total line count.",
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path inside workspace.' },
            start_line: { type: 'integer', description: '1-based start line (default 1).' },
            end_line: { type: 'integer', description: '1-based inclusive end line (default 250).' },
          },
          required: ['path'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_files',
        description: 'Search text files in the workspace (case-insensitive substring or regex, with optional glob filter).',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            subpath: { type: 'string' },
            glob: { type: 'string', description: 'Optional file glob filter (e.g. "*.ts", "src/**/*.js").' },
            regex: { type: 'boolean', description: 'Treat query as a case-insensitive regular expression (default false).' },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'git_inspect',
        description: 'Read-only Git inspection inside the workspace (status, diff, or recent log).',
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['status', 'diff', 'log'], description: 'Git inspection action.' },
            subpath: { type: 'string', description: 'Optional relative path filter.' },
            staged: { type: 'boolean', description: 'For action="diff": inspect staged changes (--cached).' },
            limit: { type: 'integer', description: 'For action="log": number of commits (1..30, default 10).' },
          },
          required: ['action'],
        },
      },
    },
  ];

  if (prefs.allowRunCheck) {
    readTools.push({
      type: 'function',
      function: {
        name: 'run_check',
        description:
          'Run an allowlisted verification command (node --check/--test, npm/pnpm/yarn test or run test/lint/typecheck/check/build/verify, tsc, eslint, vitest, jest, pytest, cargo check/test, go test/vet). No shell operators.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Allowlisted check command (e.g. "npm test", "node --check server.mjs").' },
          },
          required: ['command'],
        },
      },
    });
  }

  const writeTools = [
    {
      type: 'function',
      function: {
        name: 'write_file',
        description: 'Create or overwrite a file inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative path inside workspace.' },
            content: { type: 'string', description: 'Full file contents.' },
          },
          required: ['path', 'content'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'edit_file',
        description:
          'Replace an exact unique string snippet in an existing workspace file. The target must match exactly one location unless replace_all is true.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            target: { type: 'string', description: 'Exact existing text to replace (must be unique unless replace_all is true).' },
            replacement: { type: 'string', description: 'New text.' },
            replace_all: {
              type: 'boolean',
              description: 'Replace every occurrence of target (default false; otherwise a multi-match target is rejected).',
            },
          },
          required: ['path', 'target', 'replacement'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'multi_edit',
        description: 'Apply multiple sequential exact string edits to a single existing workspace file atomically.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            edits: {
              type: 'array',
              minItems: 1,
              items: {
                type: 'object',
                properties: {
                  target: { type: 'string' },
                  replacement: { type: 'string' },
                  replace_all: { type: 'boolean' },
                },
                required: ['target', 'replacement'],
              },
            },
          },
          required: ['path', 'edits'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'move_file',
        description: 'Move or rename a file inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: 'Existing relative file path.' },
            to: { type: 'string', description: 'Destination relative file path.' },
          },
          required: ['from', 'to'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_file',
        description: 'Delete a single file (not a directory) inside the workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path to delete.' },
          },
          required: ['path'],
        },
      },
    },
  ];

  const agentTools = mode === 'code' ? [...readTools, ...writeTools] : readTools;
  const filesChanged = new Set(Array.isArray(priorSession?.filesChanged) ? priorSession.filesChanged : []);
  const fileMtimes = priorSession?.fileMtimes && typeof priorSession.fileMtimes === 'object' ? { ...priorSession.fileMtimes } : {};
  const toolLog = [];

  const systemPrompt =
    `You are DeepSeek${workerLabel ? ` (${workerLabel})` : ''}, working as a co-coding engineering agent inside Antigravity.\n` +
    `Workspace root: ${rootDir}\n` +
    `Mode: ${mode} (${mode === 'code' ? 'you may inspect, create, edit, move, and delete files' : 'read-only: you may only list, search, read, and inspect git'}).\n` +
    (allowedPrefixes
      ? `Write scope lock: you may ONLY write/edit/move/delete inside [${allowedPrefixes.map((p) => p || '.').join(', ')}]. Reads cover the whole workspace.\n`
      : '') +
    (strictLocked
      ? `Safety lock: "${READ_ONLY_STRICT_ROLE}" is active — file writes are forbidden and write tools are unavailable; never attempt to modify the workspace.\n`
      : '') +
    `Collaboration roles: ${roles.join(', ')} (legacy mirror: ${prefs.collaborationMode}).\n` +
    (prefs.allowRunCheck ? 'Self-verification: run_check is enabled for allowlisted test/typecheck/lint commands.\n' : '') +
    (prefs.customInstructions.trim() ? `User custom instructions: ${prefs.customInstructions.trim()}\n` : '') +
    `Use your tools to inspect the workspace before making edits. When finished, summarize concisely what you did and any caveats for Antigravity to verify.`;

  let messages;
  let resumed = false;
  if (priorSession && Array.isArray(priorSession.messages) && priorSession.messages.length >= 2) {
    resumed = true;
    messages = [...priorSession.messages];
    messages[0] = { role: 'system', content: systemPrompt };
    const drifted = detectExternalFileDrift(fileMtimes, rootDir);
    const driftNote = drifted.length
      ? `\n\n[External changes detected since last checkpoint: ${drifted.join(', ')}. Re-read these files before editing them.]`
      : '';
    messages.push({ role: 'user', content: `${taskText}${driftNote}` });
  } else {
    messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: taskText },
    ];
  }

  let finalReply = '';
  let lastAssistantText = '';
  let lastUsage = null;
  let agentError = null;
  const usageTotals = emptyUsageTotals();
  let stepsUsed = 0;
  let compactions = 0;

  for (let step = 1; step <= maxSteps; step++) {
    stepsUsed = step;
    if (prefs.autoCompact) {
      const comp = compactAgentMessages(messages);
      if (comp.compacted) compactions++;
    }
    const isReasonerModel = model.includes('reasoner');
    const payload = {
      model,
      messages,
      tools: agentTools,
      stream: false,
    };
    if (!isReasonerModel) {
      payload.thinking = { type: useThinking ? 'enabled' : 'disabled' };
    }

    let data;
    try {
      data = await deepseekFetch('/chat/completions', {
        method: 'POST',
        body: payload,
        timeoutMs: 120000,
      });
    } catch (err) {
      const message = String(err?.message || err);
      // A failure on the very first step of a fresh run (bad key, no balance, bad model) should surface as a hard error.
      // A mid-run failure (or resumed run) must NOT discard edits/session — persist checkpoint & report partial progress.
      if (resumed || stepsUsed > 1 || filesChanged.size > 0 || toolLog.length > 0) {
        agentError = message;
        break;
      }
      finishTrace(agentTrace, { status: 'error', filesChanged: Array.from(filesChanged), error: message });
      throw err;
    }
    const stepUsage = data?.usage || null;
    lastUsage = stepUsage || lastUsage;
    accumulateUsage(usageTotals, stepUsage);
    const msg = data?.choices?.[0]?.message || {};
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];

    appendTraceStep(agentTrace, {
      step,
      reasoning: msg.reasoning_content || '',
      tools: toolCalls.map((t) => t?.function?.name || ''),
      replyPreview: String(msg.content || '').slice(0, MAX_TRACE_REPLY_PREVIEW_CHARS),
    });

    if (toolCalls.length === 0) {
      finalReply = msg.content || '';
      messages.push({ role: 'assistant', content: finalReply });
      break;
    }
    if (msg.content) lastAssistantText = msg.content;

    const assistantEntry = {
      role: 'assistant',
      content: msg.content || '',
      tool_calls: toolCalls,
    };
    if (msg.reasoning_content) {
      assistantEntry.reasoning_content = msg.reasoning_content;
    }
    messages.push(assistantEntry);

    for (const tc of toolCalls) {
      const fnName = tc?.function?.name || '';
      let fnArgs = {};
      try {
        fnArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        fnArgs = {};
      }
      let toolOut;
      try {
        if (fnName === 'list_files') {
          const list = listWorkspaceFiles(rootDir, fnArgs.subpath || '.', Number(fnArgs.max_depth) || 4);
          toolOut = list.length ? list.join('\n') : '(empty directory)';
        } else if (fnName === 'read_file') {
          const p = resolveWorkspacePath(rootDir, fnArgs.path);
          const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
          recordFileMtime(fileMtimes, rootDir, p);
          const start = Math.max(1, Number(fnArgs.start_line) || 1);
          const end = Math.min(lines.length, Number(fnArgs.end_line) || start + 249);
          const rel = path.relative(rootDir, p).replace(/\\/g, '/');
          const header = `[File: ${rel} | Lines ${start}-${end} of ${lines.length}${end < lines.length ? ' (more lines remain)' : ''}]`;
          const body = lines
            .slice(start - 1, end)
            .map((l, i) => `${start + i}: ${l}`)
            .join('\n');
          toolOut = `${header}\n${body}`;
        } else if (fnName === 'search_files') {
          const hits = searchWorkspaceFiles(rootDir, fnArgs.query, fnArgs.subpath || '.', {
            glob: fnArgs.glob || '',
            regex: fnArgs.regex === true,
          });
          toolOut = hits.length ? hits.join('\n') : 'No matches found.';
        } else if (fnName === 'git_inspect') {
          toolOut = gitInspectWorkspace(rootDir, {
            action: fnArgs.action,
            subpath: fnArgs.subpath,
            staged: fnArgs.staged === true,
            limit: fnArgs.limit,
          });
        } else if (fnName === 'run_check' && prefs.allowRunCheck) {
          toolOut = runAllowlistedCheck(rootDir, fnArgs.command);
        } else if (fnName === 'write_file' && mode === 'code') {
          const p = resolveWorkspacePath(rootDir, fnArgs.path);
          assertWritePathAllowed(rootDir, p, allowedPrefixes);
          fs.mkdirSync(path.dirname(p), { recursive: true });
          const textContent = String(fnArgs.content ?? '');
          fs.writeFileSync(p, textContent, 'utf8');
          recordFileMtime(fileMtimes, rootDir, p);
          const rel = path.relative(rootDir, p).replace(/\\/g, '/');
          filesChanged.add(rel);
          toolOut = `Wrote ${rel} (${Buffer.byteLength(textContent)} bytes).`;
        } else if (fnName === 'edit_file' && mode === 'code') {
          const p = resolveWorkspacePath(rootDir, fnArgs.path);
          assertWritePathAllowed(rootDir, p, allowedPrefixes);
          const cur = fs.readFileSync(p, 'utf8');
          const { updated, count } = applySingleEdit(
            cur,
            String(fnArgs.target ?? ''),
            String(fnArgs.replacement ?? ''),
            fnArgs.replace_all === true,
            fnArgs.path,
          );
          fs.writeFileSync(p, updated, 'utf8');
          recordFileMtime(fileMtimes, rootDir, p);
          const rel = path.relative(rootDir, p).replace(/\\/g, '/');
          filesChanged.add(rel);
          toolOut = `Edited ${rel} (${count} replacement${count > 1 ? 's' : ''}).`;
        } else if (fnName === 'multi_edit' && mode === 'code') {
          const p = resolveWorkspacePath(rootDir, fnArgs.path);
          assertWritePathAllowed(rootDir, p, allowedPrefixes);
          const editsList = Array.isArray(fnArgs.edits) ? fnArgs.edits : [];
          if (!editsList.length) throw new Error('multi_edit requires a non-empty edits array.');
          let working = fs.readFileSync(p, 'utf8');
          let totalCount = 0;
          for (let ei = 0; ei < editsList.length; ei++) {
            const ed = editsList[ei] || {};
            const res = applySingleEdit(
              working,
              String(ed.target ?? ''),
              String(ed.replacement ?? ''),
              ed.replace_all === true,
              `${fnArgs.path} (edit #${ei + 1})`,
            );
            working = res.updated;
            totalCount += res.count;
          }
          fs.writeFileSync(p, working, 'utf8');
          recordFileMtime(fileMtimes, rootDir, p);
          const rel = path.relative(rootDir, p).replace(/\\/g, '/');
          filesChanged.add(rel);
          toolOut = `Applied ${editsList.length} edit(s) (${totalCount} replacement(s)) to ${rel}.`;
        } else if (fnName === 'move_file' && mode === 'code') {
          const src = resolveWorkspacePath(rootDir, fnArgs.from);
          const dst = resolveWorkspacePath(rootDir, fnArgs.to);
          assertWritePathAllowed(rootDir, src, allowedPrefixes);
          assertWritePathAllowed(rootDir, dst, allowedPrefixes);
          if (!fs.existsSync(src)) throw new Error(`Source file does not exist: ${fnArgs.from}`);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.renameSync(src, dst);
          const relSrc = path.relative(rootDir, src).replace(/\\/g, '/');
          const relDst = path.relative(rootDir, dst).replace(/\\/g, '/');
          delete fileMtimes[relSrc];
          recordFileMtime(fileMtimes, rootDir, dst);
          filesChanged.add(relSrc);
          filesChanged.add(relDst);
          toolOut = `Moved ${relSrc} -> ${relDst}.`;
        } else if (fnName === 'delete_file' && mode === 'code') {
          const p = resolveWorkspacePath(rootDir, fnArgs.path);
          assertWritePathAllowed(rootDir, p, allowedPrefixes);
          if (!fs.existsSync(p)) throw new Error(`File does not exist: ${fnArgs.path}`);
          if (fs.statSync(p).isDirectory()) throw new Error(`Refusing to delete directory "${fnArgs.path}".`);
          fs.unlinkSync(p);
          const rel = path.relative(rootDir, p).replace(/\\/g, '/');
          delete fileMtimes[rel];
          filesChanged.add(rel);
          toolOut = `Deleted ${rel}.`;
        } else {
          throw new Error(`Tool "${fnName}" is not available in mode="${mode}".`);
        }
        toolLog.push({ step, tool: fnName, ok: true });
      } catch (e) {
        toolOut = `ERROR: ${e?.message || e}`;
        toolLog.push({ step, tool: fnName, ok: false, error: String(e?.message || e) });
      }
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: String(toolOut).slice(0, 24000),
      });
    }
  }

  const changedList = Array.from(filesChanged);
  const effectiveUsage = usageTotals.requests > 0 ? { ...usageTotals } : lastUsage;

  // Strip reasoning_content from older messages before saving session checkpoint to keep disk compact.
  const persistedMessages = messages.map((m) => {
    if (m.role === 'assistant' && 'reasoning_content' in m) {
      const { reasoning_content: _rc, ...rest } = m;
      return rest;
    }
    return m;
  });
  saveAgentSession(sessionId, {
    workspaceDir: rootDir,
    mode,
    model,
    filesChanged: changedList,
    fileMtimes,
    messages: persistedMessages,
    stepsUsed: (priorSession?.stepsUsed || 0) + stepsUsed,
  });

  finishTrace(agentTrace, {
    status: agentError ? 'error' : 'done',
    filesChanged: changedList,
    usage: effectiveUsage,
    error: agentError,
  });

  const effectiveReply =
    finalReply ||
    (agentError ? `(Stopped mid-run due to error: ${agentError}. Resume with session_id="${sessionId}".)` : lastAssistantText || `(Agent reached max_steps=${maxSteps} without a final text message. Resume with session_id="${sessionId}".)`);

  const summary =
    `[DeepSeek Agent${workerLabel ? `:${workerLabel}` : ''} (${model}, ${stepsUsed} step(s), mode=${mode}${resumed ? ', resumed' : ''}${compactions ? `, compacted×${compactions}` : ''}${modeLockedByStrict ? ' — forced by read-only-strict lock' : ''}) | session_id=${sessionId}]\n` +
    (changedList.length ? `Files modified: ${changedList.join(', ')}\n\n` : '') +
    effectiveReply;

  return {
    content: [{ type: 'text', text: summary }],
    structuredContent: {
      reply: effectiveReply,
      model,
      mode,
      modeLockedByStrict,
      collaborationRoles: roles,
      steps: stepsUsed,
      resumed,
      compactions,
      session_id: sessionId,
      filesChanged: changedList,
      toolLog,
      usage: effectiveUsage,
      error: agentError,
    },
  };
}

// ---------------------------------------------------------------------------
// Many-to-One DeepSeek Swarm: parallel module writers + 1-2 centralized reviewers
// ---------------------------------------------------------------------------
async function runDeepSeekSwarm(args) {
  const cfg = getConfig();
  const prefs = cfg.preferences;
  const swPrefs = prefs.swarm || DEFAULT_PREFERENCES.swarm;
  if (!swPrefs.enabled) {
    throw new Error('DeepSeek Swarm is disabled in the Control Center. Enable it in open_deepseek or use deepseek_agent.');
  }
  const rootDir = path.resolve(String(args.workspace_dir || ''));
  if (!rootDir || !fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    throw new Error(`workspace_dir does not exist or is not a directory: ${args.workspace_dir}`);
  }
  const rawWriters = Array.isArray(args.writers) ? args.writers : [];
  if (rawWriters.length === 0) {
    throw new Error('deepseek_swarm requires at least 1 writer in writers[].');
  }
  if (rawWriters.length > swPrefs.maxWriters) {
    throw new Error(
      `Requested ${rawWriters.length} parallel writers, but Control Center swarm.maxWriters is ${swPrefs.maxWriters}. Reduce writers or raise maxWriters in open_deepseek.`,
    );
  }

  // Enforce strictly disjoint allowed_paths across all writers before launching any worker.
  validateDisjointWriterScopes(rootDir, rawWriters);

  const goal = typeof args.goal === 'string' && args.goal.trim() ? args.goal.trim() : '';
  const strictLocked = isReadOnlyStrict(prefs.collaborationRoles);
  const writerMode = strictLocked ? 'review' : hasWriteRole(prefs.collaborationRoles) ? 'code' : 'review';

  // Phase 1: Parallel module writers
  const writerResults = await Promise.all(
    rawWriters.map(async (w, idx) => {
      const name = String(w.name || `writer-${idx + 1}`).trim() || `writer-${idx + 1}`;
      const scopedTask =
        (goal ? `Overall Swarm Goal: ${goal}\n\n` : '') +
        `Your Worker Role: ${name}\n` +
        `Assigned Write Scope: [${w.allowed_paths.join(', ')}]\n\n` +
        `Task:\n${String(w.task || '').trim()}`;
      try {
        const res = await runDeepSeekAgent({
          task: scopedTask,
          workspace_dir: rootDir,
          mode: writerMode,
          model: w.model,
          thinking: w.thinking,
          max_steps: w.max_steps,
          session_id: w.session_id,
          allowed_paths: w.allowed_paths,
          worker_name: name,
        });
        return { name, ok: !res.structuredContent?.error, ...res.structuredContent };
      } catch (err) {
        return {
          name,
          ok: false,
          error: String(err?.message || err),
          reply: '',
          filesChanged: [],
          steps: 0,
          usage: null,
        };
      }
    }),
  );

  const combinedFilesChanged = Array.from(
    new Set(writerResults.flatMap((r) => (Array.isArray(r.filesChanged) ? r.filesChanged : []))),
  );
  const swarmUsage = emptyUsageTotals();
  for (const r of writerResults) {
    if (r.usage) accumulateUsage(swarmUsage, r.usage);
  }

  // Phase 2: Centralized 1..2 read-only reviewer/tester agent(s) (Many-to-One fan-in)
  const shouldReview = typeof args.auto_review === 'boolean' ? args.auto_review : swPrefs.autoReview;
  const rawReviewers = Array.isArray(args.reviewers) ? args.reviewers : [];
  let reviewerSpecs = [];
  if (rawReviewers.length > 0) {
    if (rawReviewers.length > swPrefs.maxReviewers) {
      throw new Error(
        `Requested ${rawReviewers.length} reviewers, but Control Center swarm.maxReviewers is ${swPrefs.maxReviewers} (max 2).`,
      );
    }
    reviewerSpecs = rawReviewers;
  } else if (shouldReview) {
    reviewerSpecs = [
      {
        name: 'central-reviewer',
        task:
          'Review all changes produced by the parallel writers for cross-module integration bugs, contract mismatches, edge cases, and regressions. ' +
          (prefs.allowRunCheck
            ? 'Run relevant allowlisted verification checks via run_check and report exact failures.'
            : 'Inspect git_inspect(diff) and modified files directly and list concrete file:line findings.'),
      },
    ];
  }

  let gitStatPreview = '';
  try {
    gitStatPreview = gitInspectWorkspace(rootDir, { action: 'status' });
  } catch {
    gitStatPreview = '';
  }

  const writerDigest = writerResults
    .map(
      (r) =>
        `### Writer: ${r.name} (${r.ok ? 'OK' : 'ERROR'}, ${r.steps || 0} step(s), session_id=${r.session_id || 'n/a'})\n` +
        `Files modified: ${r.filesChanged?.length ? r.filesChanged.join(', ') : '(none)'}\n` +
        `${r.error ? `Error: ${r.error}\n` : ''}` +
        `${String(r.reply || '').slice(0, 2500)}`,
    )
    .join('\n\n');

  const reviewerResults = reviewerSpecs.length
    ? await Promise.all(
        reviewerSpecs.map(async (rev, idx) => {
          const name = String(rev?.name || `reviewer-${idx + 1}`).trim() || `reviewer-${idx + 1}`;
          const reviewTask =
            (goal ? `Overall Swarm Goal: ${goal}\n\n` : '') +
            `You are the centralized read-only reviewer/tester (${name}) auditing work from ${writerResults.length} parallel writer(s).\n` +
            `Combined modified files: ${combinedFilesChanged.length ? combinedFilesChanged.join(', ') : '(none)'}\n` +
            (gitStatPreview ? `\nCurrent git status:\n${gitStatPreview}\n` : '') +
            `\nParallel Writer Reports:\n${writerDigest}\n\n` +
            `Review Instructions:\n${String(rev?.task || 'Audit integration, edge cases, and correctness; return prioritized file:line findings.').trim()}`;
          try {
            const res = await runDeepSeekAgent({
              task: reviewTask,
              workspace_dir: rootDir,
              mode: 'review',
              model: rev?.model,
              thinking: rev?.thinking,
              max_steps: rev?.max_steps,
              worker_name: name,
            });
            if (res.structuredContent?.usage) accumulateUsage(swarmUsage, res.structuredContent.usage);
            return { name, ok: !res.structuredContent?.error, ...res.structuredContent };
          } catch (err) {
            return {
              name,
              ok: false,
              error: String(err?.message || err),
              reply: '',
              steps: 0,
              usage: null,
            };
          }
        }),
      )
    : [];

  const sections = [
    `[DeepSeek Swarm (Many-to-One): ${writerResults.length} parallel writer(s) -> ${reviewerResults.length} centralized reviewer(s)${strictLocked ? ' — read-only-strict lock active' : ''}]`,
    `Combined files modified (${combinedFilesChanged.length}): ${combinedFilesChanged.length ? combinedFilesChanged.join(', ') : '(none)'}`,
    '',
    '## Parallel Writers',
    ...writerResults.map(
      (r) =>
        `- **${r.name}** [${r.ok ? 'OK' : 'ERROR'}] (${r.steps || 0} step(s), session_id=\`${r.session_id || 'n/a'}\`) — files: ${
          r.filesChanged?.length ? r.filesChanged.join(', ') : 'none'
        }\n  ${r.error ? `Error: ${r.error}` : String(r.reply || '').slice(0, 1200)}`,
    ),
  ];

  if (reviewerResults.length) {
    sections.push(
      '',
      '## Centralized Reviewer(s)',
      ...reviewerResults.map(
        (r) =>
          `- **${r.name}** [${r.ok ? 'OK' : 'ERROR'}] (${r.steps || 0} step(s))\n  ${
            r.error ? `Error: ${r.error}` : String(r.reply || '')
          }`,
      ),
    );
  }

  return {
    content: [{ type: 'text', text: sections.join('\n') }],
    structuredContent: {
      goal,
      writerMode,
      strictLocked,
      filesChanged: combinedFilesChanged,
      writers: writerResults,
      reviewers: reviewerResults,
      usage: swarmUsage,
    },
  };
}

const RESOURCE_META = { ui: { prefersBorder: false } };

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

process.on('uncaughtException', (e) => process.stderr.write(`[deepseek-mcp] uncaught: ${e?.message || e}\n`));
process.on('unhandledRejection', (e) => process.stderr.write(`[deepseek-mcp] unhandled: ${e?.message || e}\n`));

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('close', () => process.exit(0));

let reqQueue = Promise.resolve();

rl.on('line', (line) => {
  reqQueue = reqQueue.then(() => processLine(line)).catch(() => {});
});

async function processLine(line) {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }

  const { id, method, params } = req;
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'deepseek-mcp', version: '0.2.0' },
        },
      });
    } else if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    } else if (method === 'tools/call') {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      send({ jsonrpc: '2.0', id, result });
    } else if (method === 'resources/list') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: 'DeepSeek Agent',
              mimeType: 'text/html;profile=mcp-app',
              _meta: RESOURCE_META,
            },
          ],
        },
      });
    } else if (method === 'resources/read') {
      if (params?.uri !== APP_URI) {
        send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown resource: ${params?.uri}` } });
        return;
      }
      const htmlPath = process.env.DEEPSEEK_APP_HTML || path.join(__dirname, 'panel.html');
      const html = fs.readFileSync(htmlPath, 'utf8');
      send({
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: 'text/html;profile=mcp-app',
              text: html,
              _meta: RESOURCE_META,
            },
          ],
        },
      });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    if (method === 'tools/call') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: String(err?.message || err) }],
        },
      });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err) } });
    }
  }
}
