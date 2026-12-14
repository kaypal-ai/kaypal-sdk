# @kaypal/server-sdk

万象开放平台服务端 HTTP SDK（最小实现）。Node.js >= 22，ESM，零运行时依赖。

## 安装

```bash
npm install @kaypal/server-sdk
```

## 用法

```js
import { randomUUID } from 'node:crypto';
import { createClient, KaypalSdkError } from '@kaypal/server-sdk';

const client = createClient({
  baseUrl: 'https://api.example.com', // 必须是裸 origin；非回环地址必须 HTTPS
  apiKey: process.env.KAYPAL_API_KEY, // 仅在服务端保存
});

const models = await client.listModels();
const outcome = await client.chat({
  text: '你好',
  requestId: randomUUID(), // 一次逻辑操作复用一个 requestId
});
console.log(outcome.result, outcome.settlementNeedsReview);
```

- `createClient({ baseUrl, apiKey, fetchImpl?, timeoutMs? })`
- `listModels()`：读取当前租户可用的模型。
- `chat({ text, model?, requestId })`：最小非流式文本调用；不会自动重试计费 POST。
- 错误类型：`KaypalSdkError`。

## 离线示例

```bash
node examples/server-client.mjs
```

默认完全离线，使用显式无效的假 Key，不发起网络请求。

## 安全

- 不要把租户 Key 放进浏览器、日志或客户端包。
- 非回环 `baseUrl` 必须使用 HTTPS。
- 计费结果不确定时先对账，不要自动重放。

## 许可证

Apache-2.0。见 `LICENSE` 与 `NOTICE`。
