/** 每个 Worker 独占 ORT 会话。首次上传校验权重，热推理只交换模型标识、形状和张量。 */
const dist = new URL('../../node_modules/onnxruntime-web/dist/', import.meta.url).href;
const sessions = new Map();
const MAX_SESSIONS = 8;
let lastSession,
  threads,
  requestedProvider,
  gpu,
  gpuFailure,
  software = false,
  cpu;

/**
 * 计算首次模型校验或显式测试跟踪的摘要，避免对共享缓冲区的无关区域取样。
 * @param {ArrayBufferView} view 有效数据区。
 * @returns {Promise<string>} 小写十六进制 SHA-256。
 */
async function digest(view) {
  const source = view.buffer instanceof ArrayBuffer ? view : view.slice();
  const hash = await crypto.subtle.digest('SHA-256', source);
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}

/**
 * 加载锁定版本的对应推理库。WebGPU 的 asyncify 模块独立于普通 CPU 模块。
 * @param {string} name ORT 入口名。
 * @returns {Promise<object>} 配置后的 ORT 模块。
 */
async function loadOrt(name) {
  const ort = await import(dist + 'ort.' + name + '.min.mjs');
  ort.env.wasm.wasmPaths = dist;
  ort.env.wasm.numThreads = name === 'wasm' ? threads : 1;
  return ort;
}

/**
 * 仅在用户选择 GPU 时检测适配器。默认不在 CPU 上模拟 GPU 加速。
 * @param {object} options 由宿主选择的后端及线程数。
 * @returns {Promise<void>} 记录可用的执行后端。
 */
async function initialize(options) {
  threads = options.numThreads;
  requestedProvider = options.provider;
  if (requestedProvider !== 'webgpu') return;
  try {
    const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      gpuFailure = 'unavailable';
      return;
    }
    software = Boolean(
      adapter.info?.isFallbackAdapter ||
      adapter.isFallbackAdapter ||
      /swiftshader|llvmpipe|software/i.test(
        [adapter.info?.architecture, adapter.info?.description].join(' '),
      ),
    );
    if (software && !options.allowSoftware) {
      gpuFailure = 'software-adapter';
      return;
    }
    gpu = await loadOrt('webgpu');
    gpu.env.webgpu.adapter = adapter;
  } catch {
    gpuFailure = 'initialization';
    gpu = undefined;
  }
}

/**
 * 检查桥接层与模型的输入输出约定。
 * @param {object} session 已成功创建的 ORT 会话。
 * @returns {object} 输入输出名称和维度。
 */
function describe(session) {
  if (session.inputNames.length !== 1 || session.outputNames.length !== 1)
    throw Error('Expected one input and output');
  const input = session.inputMetadata[0],
    output = session.outputMetadata[0];
  if (!input?.isTensor || input.type !== 'float32' || !output?.isTensor || output.type !== 'float32') {
    throw Error('Expected float32 input/output');
  }
  return {
    inputName: input.name,
    outputName: output.name,
    inputDims: input.shape.map((d) => (typeof d === 'number' ? d : -1)),
    outputDims: output.shape.map((d) => (typeof d === 'number' ? d : -1)),
  };
}

/**
 * 构建单模型会话。只为失败的模型改用 CPU，其他模型继续尝试 WebGPU。
 * @param {object} entry 已校验的权重与会话记录。
 * @param {Function} send 回传实际后端的消息函数。
 * @param {string} [reason] 回退原因。
 * @returns {Promise<void>} 会话就绪。
 */
async function openSession(entry, send, reason = gpuFailure) {
  const useGPU = gpu && !reason;
  const ort = useGPU ? gpu : await (cpu ??= loadOrt('wasm'));
  const provider = useGPU ? 'webgpu' : 'wasm';
  const start = performance.now();
  try {
    entry.session = await ort.InferenceSession.create(entry.bytes, {
      executionProviders: [provider],
      graphOptimizationLevel: 'all',
    });
    entry.meta = { ...describe(entry.session), provider };
  } catch (error) {
    await entry.session?.release();
    entry.session = undefined;
    if (useGPU) return openSession(entry, send, 'unsupported-model');
    throw error;
  }
  // 只有 WebGPU 的执行期回退需要重新打开原始权重。
  if (!useGPU) entry.bytes = undefined;
  entry.ort = ort;
  entry.provider = provider;
  entry.createMs = performance.now() - start;
  entry.backend = {
    type: 'backend',
    requestedProvider,
    provider,
    model: entry.model,
    threads: ort.env.wasm.numThreads,
    software,
    reason,
  };
  send(entry.backend);
  lastSession = entry;
}

/**
 * 仅首次上传或原生会话重建时读取模型。模型地址复用时重新验证内容。
 * @param {object} msg 元数据或推理请求。
 * @param {Function} send 发送会话状态和缓存失效通知。
 * @returns {Promise<object>} 会话和本次加载耗时。
 */
async function getSession(msg, send) {
  const { model, modelBytes, expectedHash, allowedHashes } = msg;
  let entry = sessions.get(model);
  let hashMs = 0;
  if (modelBytes) {
    if (!(modelBytes instanceof Uint8Array) || !modelBytes.length) throw Error('Empty ONNX weights');
    const start = performance.now();
    const sha256 = await digest(modelBytes);
    hashMs = performance.now() - start;
    if ((expectedHash && sha256 !== expectedHash) || (allowedHashes && !allowedHashes.includes(sha256))) {
      throw Error('ONNX weights do not match manifest');
    }
    if (entry && entry.sha256 !== sha256) {
      sessions.delete(model);
      await entry.session.release();
      entry = undefined;
    }
    if (!entry) {
      if (sessions.size >= MAX_SESSIONS) {
        const [key, evicted] = sessions.entries().next().value;
        sessions.delete(key);
        send({ type: 'evicted', model: key });
        await evicted.session.release();
      }
      entry = { model, sha256, bytes: modelBytes };
      await openSession(entry, send);
    }
  }
  if (!entry) throw Error('Model has not been registered');
  if (entry !== lastSession) {
    send(entry.backend);
    lastSession = entry;
  }
  const cached = sessions.delete(model);
  sessions.set(model, entry);
  return { entry, hashMs, cached };
}

/**
 * 逐项检查异常值，避免在百万元素张量上反复调用 JS 回调。
 * @param {Float32Array} values 输入或输出数据。
 * @returns {void}
 */
function validate(values) {
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) throw Error('Non-finite tensor');
  }
}

/**
 * 推理并取得 CPU 可读结果。WebGPU 的共享内存输入先写入会话复用的独占数组。
 * @param {object} entry 当前模型会话。
 * @param {number[]} shape 输入维度。
 * @param {Float32Array} data 输入视图，可能只覆盖共享缓冲区的一部分。
 * @returns {Promise<object>} 输出张量和执行耗时。
 */
async function infer(entry, shape, data) {
  if (entry.provider === 'webgpu' && !(data.buffer instanceof ArrayBuffer)) {
    if (entry.staging?.length !== data.length) entry.staging = new Float32Array(data.length);
    entry.staging.set(data);
    data = entry.staging;
  }
  const input = new entry.ort.Tensor('float32', data, shape);
  const start = performance.now();
  const outputs = await entry.session.run({ [entry.meta.inputName]: input });
  const inferenceMs = performance.now() - start;
  const output = outputs[entry.meta.outputName];
  if (output?.type !== 'float32') throw Error('Invalid ORT output');
  const values = output.data;
  validate(values);
  const full = values.buffer instanceof ArrayBuffer && values.byteLength === values.buffer.byteLength;
  return { data: full ? values : values.slice(), shape: Array.from(output.dims), inferenceMs };
}

/**
 * 处理按序提交的请求。只在显式采集张量的测试中计算输入输出摘要。
 * @param {object} msg 工作线程消息。
 * @param {Function} send 消息回复接口。
 * @returns {Promise<void>} 处理完成。
 */
async function onMessage(msg, send) {
  if (msg.type === 'init') {
    await initialize(msg.inference);
    send({ type: 'ready', threads, executionProviders: [gpu ? 'webgpu' : 'wasm'] });
    return;
  }
  if (msg.type === 'dispose') {
    await Promise.allSettled([...sessions.values()].map((entry) => entry.session.release()));
    sessions.clear();
    send({ type: 'disposed' });
    return;
  }
  const { id, opcode, shape, data } = msg;
  const { entry, hashMs, cached } = await getSession(msg, send);
  const { meta, sha256 } = entry;
  const response = {
    type: 'result',
    id,
    opcode,
    meta,
    sha256,
    hashMs,
    cached,
    createMs: cached ? 0 : entry.createMs,
  };
  if (opcode === 1) {
    send({ ...response, shape: meta.inputDims, data: new Float32Array(0) });
    return;
  }
  if (
    opcode !== 2 ||
    !(data instanceof Float32Array) ||
    !Array.isArray(shape) ||
    shape.length !== meta.inputDims.length ||
    shape.some(
      (d, i) => !Number.isSafeInteger(d) || d < 1 || (meta.inputDims[i] > 0 && meta.inputDims[i] !== d),
    ) ||
    shape.reduce((a, b) => a * b, 1) !== data.length
  ) {
    throw Error('Invalid input tensor shape');
  }
  validate(data);
  let result;
  try {
    result = await infer(entry, shape, data);
  } catch (error) {
    if (entry.provider !== 'webgpu') throw error;
    // 设备丢失或动态形状触发不受支持的算子时，仅重试一次。
    sessions.delete(entry.model);
    await entry.session.release().catch(() => {});
    entry.session = undefined;
    await openSession(entry, send, 'execution');
    sessions.set(entry.model, entry);
    result = await infer(entry, shape, data);
  }
  if (msg.trace) {
    response.inputSha256 = await digest(data);
    response.outputSha256 = await digest(result.data);
  }
  send({ ...response, ...result, meta: entry.meta }, [result.data.buffer]);
}

// 串行运行以便安全释放 LRU 会话，避免并发复用同一个暂存区。
const port = typeof self === 'undefined' ? (await import('node:worker_threads')).parentPort : self;
const send = (message, transfer = []) => port.postMessage(message, transfer);
let queue = Promise.resolve();
const receive = (msg) => {
  queue = queue
    .then(() => onMessage(msg, send))
    .catch((error) =>
      send({ type: 'error', id: msg.id, opcode: msg.opcode, error: String(error?.message ?? error) }),
    );
};
if (typeof self === 'undefined') port.on('message', receive);
else port.onmessage = (e) => receive(e.data);
