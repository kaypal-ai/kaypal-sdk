/**
 * serve.mjs —— 本示例的最小静态预览（仅本机，普通前台进程）。
 *
 * 只用 Node 内置模块；绑定 127.0.0.1；仅提供本页与其浏览器模块的**精确白名单**。
 * 不提供任意文件系统目录、不做 API 代理、不做上传、不启动任何真实宿主、不监听外部网卡。
 * 打印宿主模式与离线模式的 URL；不会自动打开浏览器或连接真实宿主。
 *
 * 用法：node scripts/serve.mjs   （可用 PORT 环境变量改端口）
 */

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT ?? 8783);

/** 精确白名单：只允许本页 + 其浏览器模块（不含 fixtures/app-manifest.json，那是测试用）。 */
const ALLOWLIST = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/src/page.mjs', { file: 'src/page.mjs', type: 'text/javascript; charset=utf-8' }],
  ['/src/bridge-controller.mjs', { file: 'src/bridge-controller.mjs', type: 'text/javascript; charset=utf-8' }],
  ['/fixtures/offline-sdk.mjs', { file: 'fixtures/offline-sdk.mjs', type: 'text/javascript; charset=utf-8' }]
]);

const server = createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD' });
    res.end('method not allowed');
    return;
  }
  let pathname = '/';
  try {
    pathname = new URL(req.url, `http://${HOST}:${PORT}`).pathname;
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('bad request');
    return;
  }
  const entry = ALLOWLIST.get(pathname);
  if (!entry) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found (only this example page and its browser modules are served)');
    return;
  }
  const abs = join(ROOT, entry.file);
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('missing file');
    return;
  }
  const body = readFileSync(abs);
  res.writeHead(200, {
    'content-type': entry.type,
    'content-length': body.length,
    'cache-control': 'no-store',
    // 本页不加载外部资源；给出保守的同源策略，不影响本地预览。
    'x-content-type-options': 'nosniff'
  });
  if (req.method === 'HEAD') res.end();
  else res.end(body);
});

server.listen(PORT, HOST, () => {
  console.log('万象 remote-web 示例 · 本机静态预览（非真实宿主）');
  console.log(`  宿主模式（默认，REAL HOST）: http://${HOST}:${PORT}/`);
  console.log(`  离线模式（显式 fixture）:   http://${HOST}:${PORT}/?mode=offline`);
  console.log('  仅提供 index.html 与 src/page.mjs、src/bridge-controller.mjs、fixtures/offline-sdk.mjs。');
  console.log('  真实宿主不会由本脚本启动；请按 Ctrl+C 停止。');
});

server.on('error', (error) => {
  console.error(`serve 失败：${error && error.message ? error.message : error}`);
  process.exitCode = 1;
});