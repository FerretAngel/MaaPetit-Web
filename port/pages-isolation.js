/** 为 Pages 项目内的页面和 Worker 建立跨源隔离，支持多线程 WASM。 */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

/**
 * 保留资源流和原始错误状态，仅修正静态站点无法配置的响应头。
 * @param {Request} request 当前项目范围内的 GET 请求。
 * @returns {Promise<Response>} 带隔离策略的响应。
 */
async function isolatedResponse(request) {
  // 固定文件名的 Python、模型和引擎随每次发布更新，复用 HTTP 条件请求。
  const response = await fetch(request, { cache: 'no-cache' });
  if (!response.ok || response.redirected) return response;

  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  const path = new URL(request.url).pathname;
  if (path.endsWith('.mjs')) headers.set('Content-Type', 'text/javascript; charset=utf-8');
  if (path.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  // 受控页面的外部请求和同源其他仓库的资源均按浏览器默认规则处理。
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  event.respondWith(isolatedResponse(request));
});
