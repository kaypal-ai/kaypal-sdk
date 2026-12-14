/**
 * page.mjs —— 示例页面的接线层（浏览器侧，仅本次示例）。
 *
 * 规则：
 *   - 默认 REAL HOST：只取 window.jiuzhangSdk；缺失 / 版本不符 / 必需方法不可调用 → 明确未接入，
 *     零业务调用，**绝不**静默回退到 fixture。
 *   - 只有显式 `?mode=offline`（或下方模式选择）才进入标注清楚的 OFFLINE/FIXTURE 模式。
 *   - 只有用户点击“申请 evidence.write”才会发起能力申请（连接本身不申请能力）。
 *   - 所有动态文本一律用 textContent 写入；不使用 innerHTML 渲染任何宿主/SDK 文本。
 *   - 不导入服务端 HTTP SDK、Node/Electron 或其他仓库源码。
 */

import { createBridgeController, CONTEXT_FIELDS } from './bridge-controller.mjs';

const MODE_HOST = 'host';
const MODE_OFFLINE = 'offline';

function resolveMode() {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('mode');
  return raw === 'offline' || raw === 'fixture' ? MODE_OFFLINE : MODE_HOST;
}

const el = (id) => document.getElementById(id);

function setText(id, text) {
  const node = el(id);
  if (node) node.textContent = text;
}

function renderContext(context) {
  if (context === null || typeof context !== 'object') return '（未连接）';
  const present = CONTEXT_FIELDS.filter((key) => typeof context[key] === 'string');
  if (present.length === 0) return '（无可显示字段）';
  return present.map((key) => `${key}: ${context[key]}`).join('\n');
}

function renderIntent(intent) {
  if (intent === null || typeof intent !== 'object') return '-';
  const keys = Object.keys(intent);
  if (keys.length === 0) return '（收到意图，但无可显示字段）';
  return keys.map((key) => `${key}: ${intent[key]}`).join('\n');
}

const STATUS_LABELS = {
  'not-connected': '未连接',
  connecting: '正在连接',
  connected: '已连接',
  disposed: '已断开并清理',
  error: '受控失败',
  'unsupported-missing': '未接入：未检测到宿主注入的 jiuzhangSdk',
  'unsupported-version': '未接入：SDK 版本不受支持（需要 jiuzhang-sdk-v1）',
  'unsupported-method': '未接入：注入面缺少必需方法'
};
const PHASE_LABELS = {
  disconnected: '未接入 / 已断开',
  connecting: '连接中',
  connected: '已连接',
  disposed: '已销毁'
};

/** 面向使用者的中文标签，同时保留内部 code 供开发者查看。 */
function label(map, key) {
  const text = map[key];
  return text ? `${text}（${key}）` : String(key);
}

function renderSdkVersion(state, source) {
  if (state.status === 'unsupported-version') return '不受支持（需要 jiuzhang-sdk-v1）';
  if (typeof state.sdkVersion === 'string' && state.sdkVersion.length > 0) return state.sdkVersion;
  return `（注入源：${source}）`;
}

function renderError(error) {
  if (error === null || typeof error !== 'object') return '（无）';
  // 只显示固定白名单码与固定说明；不回显原始 message / 栈 / requestId。
  return [`结果: 受控失败`, `code: ${error.code}`, `说明: ${error.description}`].join('\n');
}

/** 能力结果标签：离线模式必须标注为模拟，不能把 fixture 结果呈现为真实授权。 */
function renderCapability(state, isOffline) {
  const suffix = `（${state.capability}）`;
  switch (state.capability) {
    case 'granted':
      return isOffline
        ? `已通过（模拟 fixture 结果，非真实授权）${suffix}`
        : `已通过（真实宿主 {granted:true}）${suffix}`;
    case 'denied':
      return `未通过${suffix}`;
    case 'requesting':
      return `申请中${suffix}`;
    default:
      return `未申请${suffix}`;
  }
}

async function main() {
  const mode = resolveMode();
  const isOffline = mode === MODE_OFFLINE;

  const modeBadge = el('mode-badge');
  const modeSelect = el('mode-select');
  const modeNote = el('mode-note');
  if (modeSelect) modeSelect.value = mode;

  if (isOffline) {
    if (modeBadge) {
      modeBadge.textContent = 'OFFLINE / FIXTURE';
      modeBadge.className = 'badge offline';
    }
    if (modeNote) {
      modeNote.textContent = '离线 fixture 模式：SDK 由本示例自带的 fake 实现提供，结果全部为模拟，不代表真实宿主授权。';
    }
  } else {
    if (modeBadge) {
      modeBadge.textContent = 'REAL HOST';
      modeBadge.className = 'badge host';
    }
    if (modeNote) {
      modeNote.textContent = '真实宿主模式：只使用 window.jiuzhangSdk；未检测到宿主时不会回退到 fixture。';
    }
  }

  modeSelect?.addEventListener('change', () => {
    const next = modeSelect.value === MODE_OFFLINE ? MODE_OFFLINE : MODE_HOST;
    const url = new URL(window.location.href);
    if (next === MODE_OFFLINE) url.searchParams.set('mode', 'offline');
    else url.searchParams.delete('mode');
    window.location.assign(url.toString());
  });

  // 解析注入面：宿主用真实注入；离线用显式 fixture。二者不会互相替代。
  let sdk = null;
  let sdkSource = isOffline ? 'fixture' : 'host';
  if (isOffline) {
    const mod = await import('../fixtures/offline-sdk.mjs');
    sdk = mod.createOfflineSdk({ capabilityDecision: 'granted' });
  } else {
    sdk = window.jiuzhangSdk ?? null;
  }

  const connectBtn = el('connect-btn');
  const capabilityBtn = el('capability-btn');
  const disposeBtn = el('dispose-btn');

  let controller = null;

  function render(state) {
    setText('phase', label(PHASE_LABELS, state.phase));
    setText('status', label(STATUS_LABELS, state.status));
    setText('sdk-version', renderSdkVersion(state, sdkSource));
    setText('context', renderContext(state.context));
    setText('capability', renderCapability(state, isOffline));
    setText('capability-detail', state.capabilityError ? renderError(state.capabilityError) : '-');
    setText('intent-count', String(state.intentCount));
    setText('intent', renderIntent(state.intent));
    setText('error', renderError(state.error));

    const connected = state.phase === 'connected';
    if (capabilityBtn) capabilityBtn.disabled = !(connected && state.capability === 'idle');
  }

  async function startConnection() {
    pageTeardownDone = false; // 重新连接会重新武装页面 teardown
    if (controller) controller.dispose();
    controller = createBridgeController({ sdk, onState: render });
    render(controller.getState());
    await controller.connect();
  }

  // 页面级 teardown：导航离开 / 页面进入后台生命周期时清理控制器，
  // 包含处理中的初始化（dispose 后迟到的 init/getContext 续作不再更新状态或注册监听）。
  // 幂等；显式“断开并清理”按钮与重连路径仍然有效。
  let pageTeardownDone = false;
  function teardownPage() {
    if (pageTeardownDone) return;
    pageTeardownDone = true;
    if (controller) {
      controller.dispose();
      controller = null;
    }
  }
  window.addEventListener('pagehide', teardownPage);

  connectBtn?.addEventListener('click', () => {
    void startConnection();
  });

  capabilityBtn?.addEventListener('click', () => {
    if (controller) void controller.requestWriteCapability();
  });

  disposeBtn?.addEventListener('click', () => {
    teardownPage();
  });

  await startConnection();
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  void main();
}