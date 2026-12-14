# @kaypal/remote-web-example

万象开放平台 remote-web 第三方页面接入示例。演示宿主注入的
`window.jiuzhangSdk` 的最小调用、能力申请、上下文读取与离线 fixture。

## 运行

```bash
npm install
npm run serve          # http://127.0.0.1:8783/
npm run demo:offline   # 纯 Node 离线演练，不连接真实宿主
```

- 真实宿主模式需要由宿主注入 `window.jiuzhangSdk`；本示例不会启动宿主。
- 离线模式使用显式 fixture，所有身份与数据均为无效占位值。
- 静态预览只监听 `127.0.0.1`，只提供本页与浏览器模块的白名单文件。

## 文件

- `index.html`：示例页面。
- `src/page.mjs`：页面入口与模式切换。
- `src/bridge-controller.mjs`：宿主桥接控制逻辑。
- `fixtures/offline-sdk.mjs`：显式离线 fixture。
- `fixtures/app-manifest.json`：示例 manifest。

## 许可证

Apache-2.0。见 `LICENSE` 与 `NOTICE`。
