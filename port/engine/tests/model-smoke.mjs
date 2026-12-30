/** 验证原始模型可用性、会话复用、狭窄共享视图以及后端切换。 */
import assert from 'node:assert/strict';
import { createModelHost } from '../src/model-host.mjs';
import { Worker } from 'node:worker_threads';
import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
const resource = resolve(import.meta.dirname, '../../../resource/model');
const files = [];
async function walk(d) {
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = resolve(d, e.name);
    if (e.isDirectory()) await walk(p);
    else if (e.name.endsWith('.onnx')) files.push(p);
  }
}
await walk(resource);
const workerFactory = () =>
  new Worker(new URL('../src/ort-bridge/ort-worker.mjs', import.meta.url), { type: 'module' });
const loads = new Map(),
  events = [];
const host = createModelHost({
  workerFactory,
  timeoutMs: 90000,
  onEvent: (event) => events.push(event),
  /** 记录真实文件读取次数。@param {string} path 模型路径。@returns {Promise<Buffer>} 权重。 */
  loadModel(path) {
    loads.set(path, (loads.get(path) ?? 0) + 1);
    return readFile(path);
  },
});
try {
  for (const path of files.sort()) {
    const meta = await host.describe(path);
    const name = relative(resource, path);
    const shape = meta.inputDims.map((d, i) =>
      d > 0 ? d : i === 0 ? 1 : name === 'ocr/rec.onnx' ? (i === 2 ? 48 : 320) : i === 2 ? 192 : 320,
    );
    const input = new Float32Array(shape.reduce((a, b) => a * b, 1));
    for (let i = 0; i < input.length; i++) input[i] = (i % 251) / 250;
    const start = performance.now(),
      result = await host.infer(path, shape, input);
    let min = Infinity,
      max = -Infinity;
    for (const v of result.data) {
      if (!Number.isFinite(v)) throw Error(`${name} nonfinite`);
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    assert.equal(loads.get(path), 1);
    assert.equal(result.cached, true);
    assert.equal(result.hashMs, 0);
    assert.equal(result.meta.provider, 'wasm');
    assert.equal(result.inputSha256, undefined);
    if (result.shape.reduce((a, b) => a * b, 1) !== result.data.length) throw Error(`${name} shape mismatch`);
    console.log(
      JSON.stringify({
        name,
        sha256: createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
        input: shape,
        output: result.shape,
        finite: true,
        min,
        max,
        ms: Math.round(performance.now() - start),
      }),
    );
  }
  // Preserve FastDeploy whole-batch preprocessing: each sample retains the exact
  // same padded width. Check whether split scheduling changes ONNX predictions.
  const path = resolve(resource, 'ocr/rec.onnx'),
    shape = [2, 3, 48, 320];
  const input = new Float32Array(shape.reduce((a, b) => a * b, 1));
  for (let i = 0; i < input.length; i++) input[i] = ((i * 19) % 251) / 125 - 1;
  const batched = await host.infer(path, shape, input);
  const split = [];
  const n = input.length / 2;
  for (let i = 0; i < 2; i++)
    split.push((await host.infer(path, [1, 3, 48, 320], input.slice(i * n, (i + 1) * n))).data);
  const joined = new Float32Array(split[0].length + split[1].length);
  joined.set(split[0]);
  joined.set(split[1], split[0].length);
  if (joined.length !== batched.data.length) throw Error('batch geometry mismatch');
  let delta = 0,
    l1 = 0,
    neq = 0;
  for (let i = 0; i < joined.length; i++) {
    const d = Math.abs(joined[i] - batched.data[i]);
    delta = Math.max(delta, d);
    l1 += d;
    if (d !== 0) neq++;
  }
  console.log(
    JSON.stringify({
      name: 'ocr/rec batch compare',
      shape: batched.shape,
      values: joined.length,
      maxAbsoluteDifference: delta,
      meanAbsoluteDifference: l1 / joined.length,
      nonidentical: neq,
    }),
  );
  // 狭窄视图以 NaN 为边界，误读整个缓冲区或忽略偏移应立即暴露。
  const model = resolve(resource, 'coastal/reticle_cls.onnx');
  const dims = [1, 3, 96, 96];
  const shared = new Float32Array(new SharedArrayBuffer((3 * 96 * 96 + 2) * 4));
  shared[0] = shared[shared.length - 1] = NaN;
  const view = shared.subarray(1, -1);
  for (let i = 0; i < view.length; i++) view[i] = (i % 251) / 250;
  const narrow = await host.infer(model, dims, view);
  const before = loads.get(model);
  await host.setInference({ provider: 'wasm' });
  const own = view.slice();
  const copy = await host.infer(model, dims, own, { transfer: true, trace: true });
  assert.equal(own.byteLength, 0);
  assert.equal(loads.get(model), before);
  assert.deepEqual(narrow.data, copy.data);
  assert.equal(copy.inputSha256, createHash('sha256').update(view).digest('hex'));

  // 切换请求与推理串行，Node 无 WebGPU 时必须报告真实回退原因。
  const change = host.setInference({ provider: 'webgpu' });
  const fallback = host.infer(model, dims, view);
  await change;
  assert.deepEqual((await fallback).data, narrow.data);
  assert.equal(loads.get(model), before + 1);
  assert.equal(events.at(-1).requestedProvider, 'webgpu');
  assert.equal(events.at(-1).provider, 'wasm');
  assert.equal(events.at(-1).reason, 'unavailable');
  await host.setInference({ provider: 'wasm' });
  assert.deepEqual((await host.infer(model, dims, view)).data, narrow.data);
  assert.equal(loads.get(model), before + 2);
  assert.equal(events.at(-1).reason, undefined);
} finally {
  await host.dispose();
}
await assert.rejects(host.describe(files[0]), /disposed/);

// 损坏的首包不得登记为有效模型，允许重新读取正确文件。
const weights = await readFile(resolve(resource, 'coastal/reticle_cls.onnx'));
const sha = createHash('sha256').update(weights).digest('hex');
let attempts = 0;
const verified = createModelHost({
  workerFactory,
  models: { [sha]: 'target' },
  loadModel: () => (++attempts === 1 ? weights.subarray(1) : weights),
});
try {
  await assert.rejects(verified.describe('target'), /manifest/);
  assert.equal((await verified.describe('target')).provider, 'wasm');
  await verified.describe('target');
  assert.equal(attempts, 2);
} finally {
  await verified.dispose();
}
