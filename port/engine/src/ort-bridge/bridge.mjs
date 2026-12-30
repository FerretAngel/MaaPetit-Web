/** 使用共享内存连接原生推理邮箱和模型宿主。仅 C++ 线程阻塞等待。 */
import { createModelHost } from '../model-host.mjs';
export const ABI = Object.freeze({
  WORDS: 23,
  STATE: 0,
  SERIAL: 1,
  OPCODE: 2,
  MODEL_PTR: 3,
  MODEL_LEN: 4,
  INPUT_PTR: 5,
  INPUT_COUNT: 6,
  INPUT_RANK: 7,
  INPUT_DIMS: 8,
  OUTPUT_PTR: 12,
  OUTPUT_CAP: 13,
  OUTPUT_COUNT: 14,
  OUTPUT_RANK: 15,
  OUTPUT_DIMS: 16,
  ERROR_PTR: 20,
  ERROR_CAP: 21,
  ERROR_LEN: 22,
  IDLE: 0,
  SUBMITTED: 1,
  CLAIMED: 2,
  OK: 3,
  FAILED: 4,
  WRITING: 5,
  METADATA: 1,
  INFER: 2,
});
const MAX_MODEL_BYTES = 32 * 1024 * 1024,
  MAX_INPUT = 3 * 1280 * 1280,
  MAX_OUTPUT = 24 * 1024 * 1024,
  MAX_ERR = 512;
/**
 * 建立 C++ 推理桥，验证请求序号和状态后才允许访问共享内存。
 * @param {object} options Emscripten 模块、邮箱地址及推理宿主选项。
 * @returns {object} 轮询、追踪与生命周期接口。
 */
export function createOrtBridge({
  module,
  requestPtr,
  pollIntervalMs = 2,
  timeoutMs = 40000,
  workerFactory,
  inference,
  models,
  onEvent = () => {},
  captureTensors = false,
}) {
  if (typeof requestPtr === 'function') requestPtr = requestPtr();
  if (!Number.isSafeInteger(requestPtr) || requestPtr <= 0 || requestPtr % 4 !== 0)
    throw Error('invalid mailbox pointer');
  if (!(module?.HEAPU8?.buffer instanceof SharedArrayBuffer))
    throw Error('bridge requires shared WASM memory / Emscripten pthread');
  let active = null,
    disposed = false;
  const events = [],
    trace = [];
  /**
   * 保留最近的诊断事件，不允许外部监听器中断邮箱处理。
   * @param {object} e 推理事件。
   * @returns {void}
   */
  function event(e) {
    events.push(e);
    if (events.length > 256) events.shift();
    try {
      onEvent(e);
    } catch {}
  }
  /**
   * WASM 内存可增长，每次交互都取最新缓冲区。
   * @returns {object} 共享堆与邮箱视图。
   */
  function views() {
    const buffer = module.HEAPU8.buffer;
    return { buffer, box: new Int32Array(buffer, requestPtr, ABI.WORDS) };
  }
  /**
   * 校验对齐方式、容量和堆边界。
   * @param {SharedArrayBuffer} buffer 共享堆。
   * @param {Function} Type 视图构造器。
   * @param {number} ptr 堆中的字节偏移。
   * @param {number} count 元素个数。
   * @param {number} max 协议允许的最大元素数。
   * @returns {Uint8Array|Float32Array} 有效区间。
   */
  function checkedView(buffer, Type, ptr, count, max) {
    if (
      !Number.isInteger(ptr) ||
      ptr < 0 ||
      ptr % Type.BYTES_PER_ELEMENT ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > max ||
      ptr + count * Type.BYTES_PER_ELEMENT > buffer.byteLength
    )
      throw Error('invalid mailbox memory range');
    return new Type(buffer, ptr, count);
  }
  /**
   * 取得写入权后发布当前请求的结果，丢弃超时请求的迟到回包。
   * @param {object} msg 带有原生序号的结果。
   * @returns {object|false} 响应状态或过期标记。
   */
  function writeResponse(msg) {
    const { buffer, box } = views();
    // Guard against expired or replaced requests. No output writes until C++ no longer has permission to cancel.
    if (
      Atomics.load(box, ABI.SERIAL) !== msg.id ||
      Atomics.compareExchange(box, ABI.STATE, ABI.CLAIMED, ABI.WRITING) !== ABI.CLAIMED
    )
      return false;
    if (Atomics.load(box, ABI.SERIAL) !== msg.id) {
      Atomics.store(box, ABI.STATE, ABI.CLAIMED);
      return false;
    }
    let status = ABI.OK,
      message = '';
    try {
      if (msg.type !== 'result') throw Error(msg.error || 'ORT Worker failure');
      const shape = msg.shape || [],
        data = msg.data || new Float32Array(0);
      if (
        shape.length < 1 ||
        shape.length > 4 ||
        shape.some((v) => !Number.isInteger(v) || (msg.opcode === ABI.METADATA ? v === 0 : v <= 0))
      )
        throw Error('invalid returned shape');
      const cap = box[ABI.OUTPUT_CAP];
      if (data.length > cap || cap > MAX_OUTPUT) throw Error('output exceeds mailbox capacity');
      if (msg.opcode === ABI.INFER && shape.reduce((a, b) => a * b, 1) !== data.length)
        throw Error('output dimensions/count mismatch');
      if (msg.opcode === ABI.METADATA && data.length !== 0) throw Error('invalid metadata payload');
      checkedView(buffer, Float32Array, box[ABI.OUTPUT_PTR], cap, MAX_OUTPUT).set(data);
      box[ABI.OUTPUT_COUNT] = data.length;
      box[ABI.OUTPUT_RANK] = shape.length;
      box.fill(0, ABI.OUTPUT_DIMS, ABI.OUTPUT_DIMS + 4);
      box.set(shape, ABI.OUTPUT_DIMS);
      box[ABI.ERROR_LEN] = 0;
    } catch (error) {
      status = ABI.FAILED;
      message = String(error?.message || error);
      box[ABI.OUTPUT_COUNT] = 0;
      box[ABI.OUTPUT_RANK] = 0;
      try {
        const dest = checkedView(buffer, Uint8Array, box[ABI.ERROR_PTR], box[ABI.ERROR_CAP], MAX_ERR),
          source = new TextEncoder().encode(message),
          len = Math.min(dest.length, source.length);
        dest.set(source.subarray(0, len));
        box[ABI.ERROR_LEN] = len;
      } catch {
        box[ABI.ERROR_LEN] = 0;
      }
    }
    Atomics.store(box, ABI.STATE, status);
    Atomics.notify(box, ABI.STATE);
    event({
      type: status === ABI.OK ? 'completed' : 'failed',
      id: msg.id,
      opcode: msg.opcode,
      shape: msg.shape,
      dataCount: msg.data?.length || 0,
      inputSha256: msg.inputSha256,
      outputSha256: msg.outputSha256,
      meta: msg.meta,
      sha256: msg.sha256,
      cached: msg.cached,
      hashMs: msg.hashMs,
      createMs: msg.createMs,
      inferenceMs: msg.inferenceMs,
      error: message || undefined,
    });
    return { status, error: message || undefined };
  }
  const host = createModelHost({
    workerFactory,
    inference,
    timeoutMs,
    onEvent: (e) => event({ ...e, model: 'native' }),
    // C++ 邮箱没有文件路径，仅允许本版本清单中已登记的权重。
    allowedHashes: models && Object.keys(models),
    /**
     * 首次注册时获取原生会话持有的权重，阻止过期请求读取已释放的模型。
     * @param {string} model 当前原生模型的标识。
     * @returns {ArrayBuffer} 可移交的独占权重。
     */
    loadModel(model) {
      const { buffer, box } = views();
      // 在复制期间短暂锁定邮箱，避免超时取消时释放 C++ 权重。
      if (
        active?.model !== model ||
        Atomics.load(box, ABI.SERIAL) !== active.id ||
        Atomics.compareExchange(box, ABI.STATE, ABI.CLAIMED, ABI.WRITING) !== ABI.CLAIMED
      )
        throw Error('Expired model request');
      try {
        if (Atomics.load(box, ABI.SERIAL) !== active.id) throw Error('Expired model request');
        return checkedView(
          buffer,
          Uint8Array,
          box[ABI.MODEL_PTR],
          box[ABI.MODEL_LEN],
          MAX_MODEL_BYTES,
        ).slice().buffer;
      } finally {
        Atomics.store(box, ABI.STATE, ABI.CLAIMED);
      }
    },
  });
  const ready = host.ready.then((message) => {
    event(message);
    return message;
  });
  /**
   * 非阻塞领取一次请求。C++ 在本次调用结束前保持输入的共享视图有效。
   * @returns {Promise<void>} 已提交响应或当前无请求。
   */
  async function poll() {
    if (disposed) return;
    const { buffer, box } = views();
    if (Atomics.compareExchange(box, ABI.STATE, ABI.SUBMITTED, ABI.CLAIMED) !== ABI.SUBMITTED) return;
    const id = Atomics.load(box, ABI.SERIAL),
      opcode = box[ABI.OPCODE];
    const model = 'native:' + box[ABI.MODEL_PTR] + ':' + box[ABI.MODEL_LEN];
    const current = (active = { id, opcode, model });
    try {
      const modelBytes = checkedView(
        buffer,
        Uint8Array,
        box[ABI.MODEL_PTR],
        box[ABI.MODEL_LEN],
        MAX_MODEL_BYTES,
      );
      if (modelBytes.length === 0) throw Error('empty model');
      let data = new Float32Array(0),
        shape = [];
      if (opcode === ABI.INFER) {
        const rank = box[ABI.INPUT_RANK];
        if (rank < 1 || rank > 4) throw Error('input rank outside 1..4');
        shape = Array.from(box.subarray(ABI.INPUT_DIMS, ABI.INPUT_DIMS + rank));
        data = checkedView(buffer, Float32Array, box[ABI.INPUT_PTR], box[ABI.INPUT_COUNT], MAX_INPUT);
        if (shape.some((d) => d <= 0) || shape.reduce((a, b) => a * b, 1) !== data.length)
          throw Error('invalid input dimensions/count');
      } else if (opcode !== ABI.METADATA) throw Error('invalid opcode');
      if (Atomics.load(box, ABI.SERIAL) !== id || Atomics.load(box, ABI.STATE) !== ABI.CLAIMED) return;
      event({ type: 'submitted', id, opcode, modelBytes: modelBytes.length, inputCount: data.length, shape });
      const inputCopy = captureTensors && opcode === ABI.INFER ? data.slice() : null;
      // 元数据请求标志新建原生会话。相同地址可能由新权重占用，必须重新校验。
      const result = await host.request(model, opcode, shape, data, {
        reload: opcode === ABI.METADATA,
        trace: captureTensors,
      });
      if (disposed || active !== current) return;
      const accepted = writeResponse({ ...result, id });
      if (accepted && captureTensors && opcode === ABI.INFER) {
        trace.push({
          id,
          opcode,
          inputShape: shape,
          inputName: result.meta?.inputName,
          inputSha256: result.inputSha256,
          inputValues: Array.from(inputCopy),
          outputShape: result.shape,
          outputName: result.meta?.outputName,
          outputSha256: result.outputSha256,
          outputValues: Array.from(result.data),
          modelSha256: result.sha256,
          state: accepted.status,
          error: accepted.error,
        });
        if (trace.length > 32) trace.shift();
      }
    } catch (e) {
      writeResponse({ type: 'error', id, opcode, error: String(e?.message || e) });
    } finally {
      if (active === current) active = null;
    }
  }
  const timer = setInterval(poll, pollIntervalMs);
  return {
    ready,
    events,
    trace,
    poll,
    setInference: host.setInference,
    /** 先唤醒阻塞的原生线程，再释放模型。@returns {Promise<void>} 清理完成。 */
    async dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      if (active)
        writeResponse({ type: 'error', id: active.id, opcode: active.opcode, error: 'bridge disposed' });
      active = null;
      await host.dispose();
    },
  };
}
