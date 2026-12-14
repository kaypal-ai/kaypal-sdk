/**
 * offline-sdk.mjs —— **显式离线 fixture**（不是第二个宿主 / 策略引擎）。
 *
 * 它只实现本示例实际用到的入口（sdkVersion、init、getContext、requestCapability、on），
 * 并保留一个极小 trace 与可控的 grant / denial / failure / push 开关，供测试与离线演练使用。
 * 所有标识符都是明显无效的 fixture 值；不包含任何长期 Key、令牌或真实凭据。
 *
 * 直接执行本文件（`npm run demo:offline`）会运行一个**模拟**演练：
 * 它复用与页面**同一个**生产控制器 src/bridge-controller.mjs，输出明确标注为 SIMULATED/OFFLINE。
 *
 * ⚠️ 浏览器安全：本模块会被页面在离线模式下**动态 import**。因此顶层**没有任何 Node 内置导入**，
 *    Node 专属的演练入口被 `typeof process` 守卫并用**动态 import('node:url')** 延迟加载，
 *    浏览器初始化路径不会触碰它。
 */

/** 明显无效的 fixture 身份（不来自任何真实宿主；页面不得据此自报身份）。 */
export const FIXTURE_CONTEXT = Object.freeze({
  tenantId: 'tenant-fixture-invalid',
  userId: 'user-fixture-invalid',
  deviceId: 'device-fixture-invalid',
  appId: 'com.example.remoteexample.invalid',
  instanceId: 'instance-fixture-invalid'
});

/** 明显的假 envelope 载荷（仅用于演示“推送→显示”，不会被转成任务/应用/命令）。 */
export const FIXTURE_INTENT = Object.freeze({
  schemaVersion: 'jiuzhang.interop.v1',
  intent: 'intent.fixture.invalid',
  sourceAppId: 'com.example.remoteexample.invalid',
  targetAppId: 'com.example.other.invalid',
  context: { artifactRef: 'artifact://fixture-invalid/0000', contentType: 'application/json' }
});

/**
 * @param {object} [options]
 * @param {string} [options.sdkVersion]  覆盖版本（用于版本不符负例）。
 * @param {'granted'|'denied'|'non-granted'|'empty'|'error'} [options.capabilityDecision] 受控的 requestCapability 结果。
 * @param {object} [options.capabilityError] denied/error 时抛出的线协议拒绝对象。
 * @param {object} [options.initError]      init 拒绝对象。
 * @param {object} [options.contextError]   getContext 拒绝对象。
 * @param {object} [options.context]        覆盖 getContext 返回（可含敏感额外字段以验证白名单）。
 * @param {{init?:Promise<any>,getContext?:Promise<any>,requestCapability?:Promise<any>}} [options.gates]
 *        确定性挂起门：await 对应门之后再返回，用于“处理中销毁”测试。
 */
export function createOfflineSdk(options = {}) {
  const settings = {
    sdkVersion: options.sdkVersion ?? 'jiuzhang-sdk-v1',
    capabilityDecision: options.capabilityDecision ?? 'granted',
    capabilityError: options.capabilityError ?? null,
    initError: options.initError ?? null,
    contextError: options.contextError ?? null,
    context: options.context ?? { ...FIXTURE_CONTEXT },
    gates: options.gates ?? {}
  };

  const listeners = new Map();
  const trace = [];

  const sdk = {
    sdkVersion: settings.sdkVersion,

    async init(context) {
      trace.push({ call: 'init', context });
      if (settings.gates.init) await settings.gates.init;
      if (settings.initError) throw settings.initError;
      return { sdkVersion: settings.sdkVersion };
    },

    async getContext() {
      trace.push({ call: 'getContext' });
      if (settings.gates.getContext) await settings.gates.getContext;
      if (settings.contextError) throw settings.contextError;
      return { ...settings.context };
    },

    async requestCapability(capability, reason) {
      trace.push({ call: 'requestCapability', capability, reason });
      if (settings.gates.requestCapability) await settings.gates.requestCapability;
      if (settings.capabilityDecision === 'error') {
        throw settings.capabilityError ?? { code: 'UPSTREAM_UNAVAILABLE', message: 'fixture: 权益检查不可达' };
      }
      if (settings.capabilityDecision === 'denied') {
        throw settings.capabilityError ?? { code: 'AUTHZ_CAPABILITY_DENIED', message: 'fixture: 能力未获授权' };
      }
      if (settings.capabilityDecision === 'non-granted') {
        return { granted: false };
      }
      if (settings.capabilityDecision === 'empty') {
        return {};
      }
      return { granted: true };
    },

    on(event, handler) {
      trace.push({ call: 'on', event });
      if (typeof event !== 'string' || event.length === 0) {
        return Promise.reject({ code: 'VALIDATION_FAILED', message: 'fixture: event 必须是非空字符串' });
      }
      if (typeof handler !== 'function') {
        return Promise.reject({ code: 'VALIDATION_FAILED', message: 'fixture: handler 必须是函数' });
      }
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(handler);
      return () => {
        listeners.get(event)?.delete(handler);
      };
    },

    // —— 仅供测试 / 演练的控制面（不是 SDK 业务方法）——
    __push(event, payload) {
      const set = listeners.get(event);
      if (!set) return 0;
      let delivered = 0;
      for (const handler of [...set]) {
        handler(payload);
        delivered += 1;
      }
      return delivered;
    },
    __listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
    get trace() {
      return trace.map((entry) => ({ ...entry }));
    }
  };

  return sdk;
}

/**
 * 模拟演练：复用与页面相同的生产控制器。输出明确标注为离线/模拟。
 * 纯本地：无 network / fetch / provider / 任务 / 证据副作用。
 */
export async function runOfflineDemo(log = console.log) {
  const { createBridgeController, CAPABILITY, PUSH_EVENT } = await import('../src/bridge-controller.mjs');

  log('== 万象 remote-web 示例 · 离线 fixture 演练（SIMULATED / OFFLINE）==');
  log('说明：以下结果由 fixtures/offline-sdk.mjs 模拟，复用 src/bridge-controller.mjs（与页面同一控制器）。');
  log('     这不是真实宿主授权；所有标识均为无效 fixture 值。');
  log('');

  async function run(label, sdkOptions, steps) {
    log(`-- 场景：${label} --`);
    const sdk = createOfflineSdk(sdkOptions);
    const states = [];
    const controller = createBridgeController({ sdk, onState: (state) => states.push(state) });
    await controller.connect();
    await steps(controller, sdk);
    controller.dispose();
    const final = controller.getState();
    log(`   调用序列: ${sdk.trace.map((t) => t.call).join(' → ') || '(无调用)'}`);
    log(`   最终阶段: ${final.phase} / status=${final.status}`);
    log(`   能力状态: ${final.capability}${final.capabilityError ? ` (${final.capabilityError.code})` : ''}`);
    log(`   context(白名单子集): ${JSON.stringify(final.context)}`);
    log(`   收到 interop:intent 次数: ${final.intentCount}`);
    log(`   退订后监听器数: ${sdk.__listenerCount(PUSH_EVENT)}`);
    log('');
    return { sdk, final, states };
  }

  await run('授权通过（granted）', { capabilityDecision: 'granted' }, async (controller, sdk) => {
    await controller.requestWriteCapability();
    const delivered = sdk.__push(PUSH_EVENT, { ...FIXTURE_INTENT });
    log(`   [模拟推送] 匹配事件投递次数=${delivered}`);
    const ignored = sdk.__push('other:event', { anything: true });
    log(`   [模拟推送] 未订阅事件投递次数=${ignored}（应为 0）`);
  });

  await run('能力被拒（denied）', { capabilityDecision: 'denied' }, async (controller) => {
    await controller.requestWriteCapability();
  });

  // 单独演示“宿主缺失”不静默回退：直接以 null 作为注入面。
  log('-- 场景：真实宿主缺失（sdk = null）--');
  {
    const controller = createBridgeController({ sdk: null, onState: () => {} });
    await controller.connect();
    const final = controller.getState();
    log(`   最终阶段: ${final.phase} / status=${final.status}`);
    log('   无任何业务调用，且不会回退到 fixture（离线模式必须由使用者显式选择）。');
    log('');
  }

  log(`提示：能力标识 = ${CAPABILITY}，推送事件 = ${PUSH_EVENT}。以上均为本地模拟输出。`);
}

/**
 * Node 专属演练入口：仅在 Node 主模块场景触发。
 * 用动态 import 延迟加载 node:url，浏览器路径（无 process）不会执行到这里。
 */
async function runOfflineDemoIfNodeMain() {
  const { pathToFileURL } = await import('node:url');
  const entry = process.argv[1];
  if (entry && import.meta.url === pathToFileURL(entry).href) {
    await runOfflineDemo();
  }
}

if (typeof process !== 'undefined' && process.argv && process.argv[1]) {
  void runOfflineDemoIfNodeMain();
}