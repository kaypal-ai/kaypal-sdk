# Kaypal SDK

Kaypal 开放平台（万象开放平台）的服务端 SDK 与 remote-web 接入示例。

本仓库只包含两个可独立使用的包；平台服务端、控制台、模型权重与内部运维材料不在本仓库中。

> **发布状态：预览，尚未发布到 npm。** 本仓库已公开，但 `@kaypal/server-sdk` 与
> `@kaypal/remote-web-example` **还没有发布到 npm**，此时执行上面的 `npm install`
> 会得到 404。请先按“本地开发”一节从本仓库构建使用；正式发布完成后再移除本提示。

## 包

| 包 | 版本 | 说明 |
|---|---|---|
| `@kaypal/server-sdk` | 0.1.1 | 服务端 HTTP SDK：`createClient`、`listModels`、最小文本 `chat` |
| `@kaypal/remote-web-example` | 0.1.0 | remote-web 第三方页面接入示例与离线 fixture |

两个包都是 ESM、Node.js >= 22、零运行时依赖。

## 快速开始

```bash
npm install @kaypal/server-sdk
```

```js
import { randomUUID } from 'node:crypto';
import { createClient } from '@kaypal/server-sdk';

const client = createClient({
  baseUrl: 'https://api.example.com',
  apiKey: process.env.KAYPAL_API_KEY,
});

const models = await client.listModels();
const outcome = await client.chat({ text: '你好', requestId: randomUUID() });
console.log(outcome.result);
```

`apiKey` 只放在服务端。非回环 `baseUrl` 必须使用 HTTPS。计费结果不确定时先按
`requestId` 对账，不要自动重放计费请求。

## 本地开发

```bash
npm install
npm test                 # SDK 测试
npm run typecheck        # 类型消费测试
npm run example:sdk      # SDK 离线示例（无网络）
npm run demo:remote-web  # remote-web 离线演练
```

构建并校验发布制品：

```bash
mkdir dist
npm pack --workspace @kaypal/server-sdk --pack-destination dist
npm pack --workspace @kaypal/remote-web-example --pack-destination dist
npm run verify:artifacts
```

## 安全

请不要在 Issue 中提交密钥、租户数据或未修复的漏洞细节。安全报告方式见
[`SECURITY.md`](SECURITY.md)。

## 许可证

Apache-2.0。见 [`LICENSE`](LICENSE) 与 [`NOTICE`](NOTICE)。
