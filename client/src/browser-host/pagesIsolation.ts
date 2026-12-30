/** 在 GitHub Pages 启动应用前检查多线程 WebAssembly 所需的跨源隔离。 */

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
      workers.register(base + 'pages-isolation.js', { scope: base, updateViaCache: 'none' })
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
