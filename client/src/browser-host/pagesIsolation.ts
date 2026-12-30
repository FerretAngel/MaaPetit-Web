/** 在 GitHub Pages 启动应用前检查多线程 WebAssembly 所需的跨源隔离。 */

/**
 * 从发行包入口读取与当前清单匹配的 Worker 版本。
 * @param {string} base 站点根路径。
 * @returns {string} 当前发布对应的脚本地址。
 */
function workerURL(base: string): string {
  const hash = document.querySelector<HTMLMetaElement>('meta[name="maapetit-worker"]')?.content;
  return base + 'pages-isolation.js' + (hash ? '?v=' + hash : '');
}

/**
 * 首次访问时仅自动重载一次。浏览器阻止服务工作线程或隔离失败时交由启动页提示。
 * @returns {Promise<void>} 当前页面可以安全使用共享内存时完成。
 */
export async function ensurePagesIsolation(): Promise<void> {
  const base = import.meta.env.BASE_URL;
  const key = 'MaaPetit-isolation-reload:' + base;
  if (window.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined') {
    sessionStorage.removeItem(key);
    return;
  }
  if (!window.isSecureContext || !navigator.serviceWorker) throw new Error('无法使用 Service Worker');
  if (sessionStorage.getItem(key)) {
    // 此次导航只显示错误，下次由用户主动重试时可重新注册。
    sessionStorage.removeItem(key);
    throw new Error('浏览器未启用跨源隔离');
  }

  // 已注册但被浏览器策略阻止激活的 Worker 不能无限阻塞首屏。
  const workers = navigator.serviceWorker;
  let timer: number | undefined;
  try {
    await Promise.race([
      workers.register(workerURL(base), { scope: base, updateViaCache: 'none' })
        .then(() => workers.ready),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('跨源隔离初始化超时')), 15000);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
  sessionStorage.setItem(key, '1');
  window.location.reload();
  // 导航完成前避免创建依赖共享内存的 Worker。
  return new Promise(() => {});
}

/**
 * 已隔离的静态页面和本地发行包也能共用任务资源缓存。
 * 不等待下载完成，浏览器禁止 Service Worker 时保持原有网络加载。
 * @returns {Promise<void>} 已向当前版本的 Worker 发送后台任务。
 */
export async function preloadRuntimeAssets(): Promise<void> {
  const base = import.meta.env.BASE_URL;
  if (!window.isSecureContext || !navigator.serviceWorker) return;
  const registration = await navigator.serviceWorker.register(workerURL(base), {
    scope: base, updateViaCache: 'none',
  });
  // 更新时优先通知新版本，避免旧 Worker 再次下载已被本次发布替换的模型。
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  worker?.postMessage('preload-runtime');
}
