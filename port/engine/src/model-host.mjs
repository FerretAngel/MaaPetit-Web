/** 管理浏览器推理 Worker 的生命周期、模型注册和张量所有权。供 Python 和 C++ 两种调用方共用。 */
const workerURL = new URL('./ort-bridge/ort-worker.mjs', import.meta.url);

/**
 * 根据隔离状态和可用核心数选择 CPU 线程，给视频解码及游戏保留算力。
 * @param {object} [options] 用户选择的后端和可选线程数。
 * @returns {object} Worker 初始化所需的配置。
 */
function settings(options = {}) {
  const cores = globalThis.navigator?.hardwareConcurrency || 1;
  const desired = Number.isInteger(options.numThreads) ? options.numThreads : Math.ceil(cores / 2);
  return {
    provider: options.provider === 'webgpu' ? 'webgpu' : 'wasm',
    numThreads: globalThis.crossOriginIsolated ? Math.max(1, Math.min(4, cores, desired)) : 1,
    allowSoftware: options.allowSoftware === true,
  };
}

/**
 * 创建共享协议的推理宿主，首次提交权重，后续只传模型键。
 * @param {object} options 推理配置、模型加载函数及 Worker 工厂。
 * @returns {object} 元数据查询、张量推理、后端切换及释放接口。
 */
export function createModelHost({
  loadModel,
  models = {},
  allowedHashes,
  workerFactory = () => new Worker(workerURL, { type: 'module', name: 'MaaModelWorker' }),
  timeoutMs = 60000,
  inference,
  onEvent = () => {},
} = {}) {
  if (typeof loadModel !== 'function') throw TypeError('A model-byte loader is required');
  const digests = new Map(Object.entries(models).map(([sha, path]) => [path, sha]));
  const registered = new Set();
  let config = settings(inference);
  let worker,
    pending,
    disposed = false,
    seq = 0;

  /**
   * 拒绝未完成的请求并清除旧线程的模型登记。
   * @param {Error} error 线程退出原因。
   * @returns {void}
   */
  function terminate(error) {
    const old = worker;
    worker = undefined;
    registered.clear();
    pending?.reject(error);
    pending = undefined;
    old?.terminate();
  }

  /**
   * 同一线程按顺序调用，重建时忽略来自旧实例的迟到回复。
   * @param {object} message 初始化、推理或释放消息。
   * @param {ArrayBuffer[]} [transfer] 允许移交所有权的缓冲区。
   * @returns {Promise<object>} Worker 回复。
   */
  function send(message, transfer = []) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => terminate(Error('ORT Worker timed out')),
        message.type === 'dispose' ? 1500 : timeoutMs,
      );
      pending = {
        id: message.id,
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      };
      try {
        worker.postMessage(message, transfer);
      } catch (error) {
        terminate(error);
      }
    });
  }

  /**
   * 监听会话、缓存和请求结果。浏览器与 Node 离线测试共用协议。
   * @returns {Promise<object>} Worker 就绪信息。
   */
  function start() {
    const current = (worker = workerFactory());
    const receive = (message) => {
      if (worker !== current) return;
      if (message.type === 'evicted') return void registered.delete(message.model);
      if (message.type === 'backend') {
        try {
          onEvent({ kind: 'inference', ...message });
        } catch {}
        return;
      }
      if (!pending || message.id !== pending.id) return;
      if (message.type === 'error') pending.reject(Error(message.error));
      else pending.resolve(message);
      pending = undefined;
    };
    const fail = (event) => {
      if (worker === current) terminate(Error(event.message || 'ORT Worker failed'));
    };
    if (current.addEventListener) {
      current.addEventListener('message', (e) => receive(e.data));
      current.addEventListener('error', fail);
    } else {
      current.on('message', receive);
      current.on('error', fail);
    }
    return send({ type: 'init', inference: config });
  }

  const ready = start();
  let queue = ready.catch(() => {});

  /**
   * 串行处理模型请求和设置切换，避免释放仍有调用方的会话。
   * @param {Function} operation 需要独占 Worker 的操作。
   * @returns {Promise<object>} 本次操作的独立结果。
   */
  function enqueue(operation) {
    const result = queue.then(() => {
      if (disposed) throw Error('Model host disposed');
      return operation();
    });
    queue = result.catch(() => {});
    return result;
  }

  /**
   * 仅传输独占数组。共享内存视图由调用方持有至推理结束，保留准确偏移和长度。
   * @param {string} model 模型路径或原生会话键。
   * @param {number} opcode 1 查询元数据，2 推理。
   * @param {number[]} [shape] 输入张量维度。
   * @param {Float32Array} [input] 模型输入。
   * @param {object} [options] 重验权重、移交输入所有权和采集测试摘要的开关。
   * @returns {Promise<object>} 含原始张量和阶段耗时的结果。
   */
  function request(model, opcode, shape, input, options = {}) {
    return enqueue(async () => {
      if (typeof model !== 'string' || !model) throw TypeError('Model key required');
      if (!worker) await start();
      const transfer = [];
      let modelBytes,
        data = input;
      if (!registered.has(model) || options.reload) {
        const source = await loadModel(model);
        if (!(source instanceof Uint8Array || source instanceof ArrayBuffer) || !source.byteLength)
          throw Error('Model file unavailable: ' + model);
        // 文件视图首次复制一次，原生桥返回的独占 ArrayBuffer 直接移交。
        modelBytes = new Uint8Array(source);
        transfer.push(modelBytes.buffer);
      }
      if (input && input.buffer instanceof ArrayBuffer) {
        if (!options.transfer || input.byteLength !== input.buffer.byteLength) data = input.slice();
        transfer.push(data.buffer);
      }
      if (disposed || !worker) throw Error('Model host disposed');
      const id = ++seq;
      try {
        const result = await send(
          {
            type: 'request',
            id,
            opcode,
            model,
            modelBytes,
            expectedHash: digests.get(model),
            allowedHashes: modelBytes && allowedHashes,
            shape,
            data,
            trace: options.trace,
          },
          transfer,
        );
        registered.add(model);
        return result;
      } catch (error) {
        registered.delete(model);
        throw error;
      }
    });
  }

  /**
   * 清理会话及嵌套线程后再应用新的设置，普通重复设置保留热缓存。
   * @param {object} options 新后端和线程上限。
   * @returns {Promise<void>} 新 Worker 已就绪。
   */
  function setInference(options) {
    return enqueue(async () => {
      const next = settings(options);
      if (
        worker &&
        next.provider === config.provider &&
        next.numThreads === config.numThreads &&
        next.allowSoftware === config.allowSoftware
      )
        return;
      if (worker) await send({ type: 'dispose' }).catch(() => {});
      terminate(Error('Inference settings changed'));
      if (disposed) throw Error('Model host disposed');
      config = next;
      await start();
    });
  }

  /**
   * 释放当前会话，强制中止仍在执行的请求。
   * @returns {Promise<void>} 所有待处理请求均失效。
   */
  async function dispose() {
    if (disposed) return;
    disposed = true;
    if (worker && !pending) await send({ type: 'dispose' }).catch(() => {});
    terminate(Error('Model host disposed'));
  }

  return Object.freeze({
    ready,
    request,
    setInference,
    dispose,
    async describe(model) {
      return (await request(model, 1)).meta;
    },
    async infer(model, shape, data, options) {
      if (
        !(data instanceof Float32Array) ||
        !Array.isArray(shape) ||
        !shape.length ||
        shape.some((x) => !Number.isSafeInteger(x) || x < 1) ||
        shape.reduce((a, b) => a * b, 1) !== data.length
      ) {
        throw TypeError('Invalid input tensor');
      }
      return request(model, 2, shape, data, options);
    },
  });
}
