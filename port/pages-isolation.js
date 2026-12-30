/** 为网页与 Worker 建立跨源隔离，共用按发布内容校验的任务资源缓存。 */
/* global pagesMode, runtimeDigests -- 构建时注入的相对路径到 SHA-256 的映射。 */
const scope = self.registration.scope;
const inFlight = new Map();
let database;
let warming;
let development = false;
let writeBlocked = false;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

/**
 * 仅打开当前部署目录的资源库。浏览器阻止存储时放弃缓存。
 * @returns {Promise<IDBDatabase|null>} 可用的数据库连接。
 */
function openCache() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('MaaPetit-runtime:' + scope, 1);
    const timer = setTimeout(() => reject(Error('IndexedDB timeout')), 3000);
    request.onupgradeneeded = () => request.result.createObjectStore('assets');
    request.onerror = request.onblocked = () => reject(Error('IndexedDB unavailable'));
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      resolve(db);
    };
  }).catch(() => null);
}

/**
 * 每次操作等待事务提交，超时或配额不足不阻塞引擎启动。
 * @param {IDBDatabase} db 当前部署的数据库。
 * @param {IDBTransactionMode} mode 读写模式。
 * @param {(store: IDBObjectStore) => IDBRequest} operation 存取动作。
 * @returns {Promise<unknown>} 提交后的结果。
 */
function transact(db, mode, operation) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('assets', mode);
    const request = operation(tx.objectStore('assets'));
    const timer = setTimeout(() => reject(Error('IndexedDB timeout')), 5000);
    tx.onabort = tx.oncomplete = () => {
      clearTimeout(timer);
      if (tx.error) reject(tx.error);
      else resolve(request.result);
    };
  });
}

/**
 * 发布时和命中时均按构建摘要校验，避免同源其他应用改写缓存后执行错误代码。
 * @param {Blob} blob 资源内容。
 * @param {string} digest 期望摘要。
 * @returns {Promise<boolean>} 内容是否与本版本一致。
 */
async function verified(blob, digest) {
  if (!(blob instanceof Blob)) return false;
  const sha = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(sha), b => b.toString(16).padStart(2, '0')).join('') === digest;
}

/**
 * 预取与真实任务按摘要合并。只缓存无凭据的静态 GET 内容，不持久化响应头。
 * @param {string} name 公开文件相对路径。
 * @param {string} digest 当前版本内容摘要。
 * @returns {Promise<Blob|null>} 已校验的内容，不可用时由原请求自行联网。
 */
function loadAsset(name, digest) {
  if (inFlight.has(digest)) return inFlight.get(digest);
  const loading = (async () => {
    const db = await (database ??= openCache());
    if (!db) return null;
    const cached = await transact(db, 'readonly', store => store.get(digest));
    if (await verified(cached, digest)) return cached;

    if (writeBlocked) return null;
    const response = await fetch(new URL(name, scope), {
      credentials: 'omit', cache: 'no-cache', redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    if (response.status !== 200) return null;
    const blob = await response.blob();
    if (!await verified(blob, digest)) return null;

    // 写入失败仍将刚下载的有效内容交给等待中的任务，暂停本轮后台下载。
    try {
      await transact(db, 'readwrite', store => store.put(blob, digest));
    } catch {
      writeBlocked = true;
    }
    return blob;
  })().catch(() => null).finally(() => inFlight.delete(digest));
  inFlight.set(digest, loading);
  return loading;
}

/**
 * 清理不再发布的摘要，仅下载缺失内容，限制同时在内存中的大型文件数量。
 * @returns {Promise<void>} 本轮预取结束。
 */
async function preload() {
  const db = await (database ??= openCache());
  if (!db || writeBlocked) return;
  const missing = new Map(Object.entries(runtimeDigests).map(([name, digest]) => [digest, name]));
  for (const key of await transact(db, 'readonly', store => store.getAllKeys())) {
    if (!missing.delete(key)) await transact(db, 'readwrite', store => store.delete(key));
  }
  const queue = missing.entries();
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (const [digest, name] of queue) {
      if (development || writeBlocked) return;
      await loadAsset(name, digest);
    }
  }));
}

self.addEventListener('message', event => {
  if (event.data !== 'preload-runtime' || !event.source?.url.startsWith(scope)) return;
  warming ??= preload().catch(() => {}).finally(() => { warming = undefined; });
  event.waitUntil(warming);
});

/**
 * 保留资源流和原始错误状态，仅修正静态站点无法配置的响应头。
 * @param {Request} request 当前项目范围内的 GET 请求。
 * @returns {Promise<Response>} 带隔离策略的响应。
 */
async function isolatedResponse(request) {
  const url = new URL(request.url);
  const name = request.url.slice(scope.length);
  let response;
  // 仅匹配完整发布路径，带查询、认证或分段请求的内容始终走网络。
  if (Object.hasOwn(runtimeDigests, name) && !request.headers.has('Range') && !request.headers.has('Authorization')) {
    const data = await loadAsset(name, runtimeDigests[name]);
    if (data) response = new Response(data);
  }
  response ??= await fetch(request, { cache: 'no-cache' });
  if (!response.ok || response.redirected) return response;
  if (request.mode === 'navigate' && response.headers.has('X-MaaPetit-Development')) {
    development = true;
    await self.registration.unregister();
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  if (/\.m?js$/.test(url.pathname)) headers.set('Content-Type', 'text/javascript; charset=utf-8');
  if (url.pathname.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  // 受控页面的外部请求和同源其他仓库的资源均按浏览器默认规则处理。
  if (development || request.method !== 'GET' || !request.url.startsWith(scope)) return;
  // 本地预览服务已提供隔离头，其他接口、开发测试页和非清单文件保持原请求。
  const name = request.url.slice(scope.length);
  if (!pagesMode && !Object.hasOwn(runtimeDigests, name) && !/^(index\.html)?(\?|$)/.test(name)) return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  event.respondWith(isolatedResponse(request));
});
