/**
 * bridge-controller.mjs —— 示例的唯一“瘦控制器”（示例实现，非公共 SDK）。
 *
 * 定位：它**只做委托**，不实现新的 SDK / 传输 / 策略引擎 / 鉴权。
 *   - 用真实注入面 window.jiuzhangSdk（或显式离线 fixture）作为唯一 SDK；
 *   - 只调用 4 个入口：init({})、getContext()、requestCapability('evidence.write', reason)、
 *     本地 on('interop:intent', handler)；
 *   - 不自行断言 tenant/app/user/instance/device 身份（身份由宿主导出，页面只是显示派生字段）；
 *   - 不导入服务端 HTTP SDK、Node/Electron 或其他仓库源码；
 *   - 不做任何自动重试或副作用调用（writeEvidence / createTask / models / fetch / upload 等一律不碰）。
 *
 * 目的：页面与离线 fixture 演示复用**同一个** 控制器，因此离线演练不是第二套宿主实现。
 */

/** 期望的注入 SDK 版本（preload 暴露的属性，不是 IPC 方法）。 */
export const SDK_VERSION_EXPECTED = 'jiuzhang-sdk-v1';
/** 本示例实际会用到的注入方法（顺序即调用顺序；on 为本地入口，不经 app-sdk:call）。 */
export const REQUIRED_METHODS = ['init', 'getContext', 'requestCapability', 'on'];
/** 壳 → 应用下行通道的白名单事件名（本示例只关心这一个）。 */
export const PUSH_EVENT = 'interop:intent';
/** 本示例申请的能力（必须在 fixture manifest 中声明）。 */
export const CAPABILITY = 'evidence.write';
/** 申请理由：有意义、非空、不含凭据。 */
export const CAPABILITY_REASON = '示例：向用户展示一次“证据写入”授权申请（离线演练，不产生真实副作用）';
/** getContext 结果里允许显示的非敏感派生子集（整份原始 context 不显示）。 */
export const CONTEXT_FIELDS = ['tenantId', 'userId', 'deviceId', 'appId', 'instanceId'];
/** interop envelope 里允许显示的小子集（整份事件载荷不显示）。 */
export const INTENT_FIELDS = ['schemaVersion', 'intent', 'sourceAppId', 'targetAppId'];

/**
 * 已注册错误码的**固定短说明**（白名单）。
 *
 * 只在这里列出的码会被原样呈现；任何其他码一律折叠为固定兜底码。绝不回显原始
 * message / 栈 / 诊断 / requestId，也不用更宽的正则去“过滤”任意文本。
 */
export const SAFE_CODE_DESCRIPTIONS = Object.freeze({
  VALIDATION_FAILED: '参数或形状校验未通过（宿主在边界拒绝）。',
  STATE_INVALID_TRANSITION: '生命周期不允许该调用（例如未 init 或实例已关闭）。',
  AUTHZ_SCOPE_VIOLATION: '来源 / 作用域不匹配（调用来源未归属到已登记实例）。',
  AUTHZ_CAPABILITY_DENIED: '能力未获授权或未在应用清单声明。',
  UPSTREAM_UNAVAILABLE: '上游不可达（例如权益检查暂不可用，拒绝而非放行）。',
  LOCAL_STATE_WRITE_FAILED: '本地状态落盘失败（队列续传未能持久化）。',
  INTERNAL: '宿主内部错误（详情不外显）。',
  // 以下两个是**控制器本地**的固定标签（非宿主注册码）；不来自任意输入。
  UNRECOGNIZED_ERROR: '未收录的错误码（原始详情不外显）。',
  SUBSCRIPTION_UNSUPPORTED: '宿主 on() 未按约定同步返回退订函数，已拒绝连接。'
});

/** 未收录码的固定兜底码名（不是从输入派生的值）。 */
export const UNRECOGNIZED_ERROR_CODE = 'UNRECOGNIZED_ERROR';

function isCallable(value) {
  return typeof value === 'function';
}

/**
 * 形状预检：只判断“注入面是否可用”，不发起任何调用、不回显任意版本字符串。
 * 缺失 / 版本不符 / 必需方法不可调用 → 视为明确未接入，调用方不得回退到 fixture。
 */
export function inspectSdk(sdk) {
  if (sdk === null || typeof sdk !== 'object') {
    return { ok: false, status: 'unsupported-missing', sdkVersion: null, missingMethods: [] };
  }
  if (sdk.sdkVersion !== SDK_VERSION_EXPECTED) {
    // 版本不符：只给固定状态，不回显任意原始版本值。
    return { ok: false, status: 'unsupported-version', sdkVersion: null, missingMethods: [] };
  }
  const missingMethods = REQUIRED_METHODS.filter((name) => !isCallable(sdk[name]));
  if (missingMethods.length > 0) {
    return { ok: false, status: 'unsupported-method', sdkVersion: null, missingMethods };
  }
  return { ok: true, status: 'usable', sdkVersion: SDK_VERSION_EXPECTED, missingMethods: [] };
}

/** 只保留白名单字段；凭据 / 额外字段一律丢弃。 */
function pickFields(raw, fields) {
  const out = {};
  if (raw === null || typeof raw !== 'object') return out;
  for (const field of fields) {
    const value = raw[field];
    if (typeof value === 'string' && value.length > 0 && value.length <= 256) out[field] = value;
  }
  return out;
}

/** 派生 context 的小白名单子集（不是整份原始 context）。 */
export function deriveContextFields(raw) {
  return pickFields(raw, CONTEXT_FIELDS);
}

/** 派生 interop 事件的小白名单子集（不是整份事件载荷）。 */
export function deriveIntentFields(raw) {
  return pickFields(raw, INTENT_FIELDS);
}

/**
 * 把“线协议拒绝对象”归一成**只含固定白名单码与固定说明**的结构。
 *
 * - 接受普通对象（不要求 instanceof Error，也不导入 HTTP SDK 错误类）；
 * - 只从对象里读取 `code`，且仅当它精确命中白名单时才保留；否则折叠为固定兜底码；
 * - **不**回显原始 message / 栈 / requestId / 诊断：当前宿主常规拒绝本就不带 requestId，
 *   因此这里不发明“安全的 requestId 契约”，也不展示任意文本。
 */
export function normalizeWireError(reason) {
  const obj = reason !== null && typeof reason === 'object' ? reason : null;
  const rawCode = obj ? obj.code : null;
  const known = typeof rawCode === 'string' && Object.prototype.hasOwnProperty.call(SAFE_CODE_DESCRIPTIONS, rawCode);
  const code = known ? rawCode : UNRECOGNIZED_ERROR_CODE;
  return { code, description: SAFE_CODE_DESCRIPTIONS[code] };
}

function initialState() {
  return {
    phase: 'disconnected',
    status: 'not-connected',
    sdkVersion: null,
    missingMethods: [],
    context: null,
    capability: 'idle',
    capabilityError: null,
    intent: null,
    intentCount: 0,
    error: null
  };
}

/**
 * 创建控制器。
 * @param {{ sdk?: unknown, onState?: (state: object) => void }} options
 *   sdk 为注入面（宿主 window.jiuzhangSdk）或显式离线 fixture；绝不在此处回退。
 */
export function createBridgeController(options = {}) {
  const sdk = options.sdk ?? null;
  const onState = typeof options.onState === 'function' ? options.onState : () => {};

  let state = initialState();
  let disposed = false;
  let connecting = false;
  let connected = false;
  let unsubscribe = null;

  function emit(patch) {
    state = { ...state, ...patch };
    onState({ ...state });
  }

  function intentHandler(payload) {
    if (disposed) return; // 已销毁后到达的推送：只丢弃，不改状态、不转成任务/应用/命令。
    const intent = deriveIntentFields(payload);
    emit({ intent, intentCount: state.intentCount + 1 });
  }

  /**
   * 订阅下行事件。真实 preload 的 on(合法 event, function) **同步**返回退订函数；
   * 非法参数路径返回 rejected Promise。本示例按该选定契约执行：
   *   - 只有同步拿到函数才算订阅成功；
   *   - 任何 thenable（越界契约）都不算成功，就地消化拒绝、若最终解析出函数则清理，不发明通用异步 on 支持。
   */
  function attachPushListener() {
    const result = sdk.on(PUSH_EVENT, intentHandler);
    if (typeof result === 'function') {
      unsubscribe = result;
      return { ok: true };
    }
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      result.then(
        (late) => {
          if (typeof late === 'function') {
            try {
              late(); // 迟到的合法退订：清理掉，避免遗留监听
            } catch {
              /* 清理失败不掩盖“未接入”语义 */
            }
          }
        },
        () => {
          /* 越界契约的拒绝：就地消化，不报告成功、不上抛 */
        }
      );
    }
    return { ok: false };
  }

  async function connect() {
    if (disposed || connecting || connected) return;
    const inspection = inspectSdk(sdk);
    if (!inspection.ok) {
      emit({
        phase: 'disconnected',
        status: inspection.status,
        sdkVersion: inspection.sdkVersion,
        missingMethods: inspection.missingMethods,
        context: null,
        error: null
      });
      return;
    }

    connecting = true;
    emit({ phase: 'connecting', status: 'connecting', sdkVersion: inspection.sdkVersion, error: null });
    try {
      await sdk.init({});
      if (disposed) return;
      const raw = await sdk.getContext();
      if (disposed) return;
      if (!attachPushListener().ok) {
        // 订阅未按契约同步成功：不报告 connected，只给固定本地标签。
        emit({ phase: 'disconnected', status: 'error', context: null, error: normalizeWireError({ code: 'SUBSCRIPTION_UNSUPPORTED' }) });
        return;
      }
      if (disposed) {
        teardownSubscription();
        return;
      }
      connected = true;
      emit({ phase: 'connected', status: 'connected', context: deriveContextFields(raw), capability: 'idle', capabilityError: null, error: null });
    } catch (reason) {
      if (disposed) return;
      emit({ phase: 'disconnected', status: 'error', context: null, error: normalizeWireError(reason) });
    } finally {
      connecting = false;
    }
  }

  async function requestWriteCapability() {
    // 每次连接只在未申请时受理一次显式点击；已 requesting/granted/denied 不再自动或重复发起。
    if (disposed || !connected || state.capability !== 'idle') return;
    emit({ capability: 'requesting', capabilityError: null });
    try {
      const result = await sdk.requestCapability(CAPABILITY, CAPABILITY_REASON);
      if (disposed) return;
      // 只有真实 {granted:true} 才算成功；denied / 非 granted / 其他形状一律视为拒绝。
      if (result !== null && typeof result === 'object' && result.granted === true) {
        emit({ capability: 'granted' });
      } else {
        emit({ capability: 'denied', capabilityError: null });
      }
    } catch (reason) {
      if (disposed) return;
      emit({ capability: 'denied', capabilityError: normalizeWireError(reason) });
    }
  }

  function teardownSubscription() {
    if (typeof unsubscribe === 'function') {
      try {
        unsubscribe();
      } catch {
        /* 退订失败不掩盖销毁语义 */
      }
    }
    unsubscribe = null;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    connected = false;
    teardownSubscription();
    emit({ phase: 'disposed', status: 'disposed' });
  }

  function getState() {
    return { ...state };
  }

  return { connect, requestWriteCapability, dispose, getState };
}