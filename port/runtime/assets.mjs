/** 任务引擎的静态资源下载、错误定位与本地资源装载。 */

/**
 * 错误只包含静态路径，避免携带源站、签名参数或请求正文。
 * @param {string|URL} url 资源地址。
 * @param {string} stage 失败阶段。
 * @param {string} reason 已知原因或 HTTP 状态。
 * @returns {Error} 可直接显示的错误。
 */
export function assetError(url, stage, reason) {
  const { pathname } = new URL(url, globalThis.location?.href ?? 'http://localhost/');
  return Error(`${stage}加载失败（${reason}） ${pathname}`);
}

/**
 * 同时覆盖建立连接及读取响应体时的中断。永久错误直接返回给调用方。
 * @param {string|URL} url 同站点静态文件。
 * @param {string} stage 资源名称。
 * @param {object} [options] 取消信号，或 Pyodide 传给原生 fetch 的参数和完整性校验。
 * @returns {Promise<Uint8Array|Response>} 文件字节，或交给 Pyodide 流式读取的响应。
 */
export async function fetchAsset(url, stage, { signal, fetcher = globalThis.fetch, init, stream = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    let reason = '网络请求失败';
    let retry = true;
    try {
      const response = await fetcher.call(globalThis, url, init ?? { signal });
      if (!response.ok) {
        reason = 'HTTP ' + response.status;
        if (response.headers?.get('X-MaaPetit-Source') === 'integrity-error') reason += '，文件版本校验失败';
        retry = [408, 429, 500, 502, 503, 504].includes(response.status);
      } else if (response.headers?.get('content-type')?.includes('text/html')) {
        reason = '收到网页而非资源文件';
        retry = false;
      } else {
        if (stream) return response;
        const source = response.headers?.get('X-MaaPetit-Source');
        const origin = source === 'cache' ? '本地缓存' : source === 'verified' ? '已校验下载' : '网络';
        reason = `HTTP ${response.status}，${origin}响应体读取失败`;
        return new Uint8Array(await response.arrayBuffer());
      }
      await response.body?.cancel();
    } catch {
      signal?.throwIfAborted();
    }
    if (!retry || attempt === 3) {
      const count = attempt > 1 ? `，已尝试 ${attempt} 次` : '';
      throw assetError(url, stage, reason + count);
    }
    await new Promise(resolve => setTimeout(resolve, 200 * attempt));
  }
}

/**
 * Python 包与引擎使用同一套资源。限制同时传输的文件数，旧版 Worker
 * 或缺少单个打包文件时才使用独立静态文件。失败后等待读取结束再释放引擎。
 * @param {string[]} files 发布清单中的文件名。
 * @param {object} python 当前任务的 Python Worker。
 * @param {object} engine 目标引擎实例。
 * @param {(path:string, signal:AbortSignal) => Promise<Uint8Array>} download 旧包回退。
 * @returns {Promise<void>} 原始资源全部写入引擎文件系统。
 */
export async function stageResources(files, python, engine, download) {
  const queue = files.filter(path => path.startsWith('resource/')).values();
  const cancel = new AbortController();
  let failure;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const path of queue) {
      if (failure) return;
      try {
        const packed = await python.readResource?.(path).catch(() => {
          throw assetError(path, 'Python 包内资源', '文件读取失败');
        });
        if (failure) return;
        const bytes = packed ?? await download(path, cancel.signal);
        if (!failure) engine.putFile('/resources/project/' + path.slice('resource/'.length), bytes);
      } catch (error) {
        failure ??= error;
        cancel.abort();
        return;
      }
    }
  }));
  if (failure) throw failure;
}
