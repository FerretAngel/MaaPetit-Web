/** Offline failure injection for Pages asset downloads and in-page retries. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchAsset, stageResources } from './assets.mjs';
import { browserModule, createBrowserRuntimeHost } from './index.mjs';

const project = 'https://example.org/MaaPetit-Web/';
const asset = project + 'runtime-assets/python.zip?private=test';

test('connection errors and a transient 503 retry only the failing file', async () => {
  let calls = 0;
  const bytes = await fetchAsset(asset, 'Python 任务包', {
    fetcher: async () => {
      if (++calls === 1) throw TypeError('Failed to fetch');
      if (calls === 2) return new Response('', { status: 503 });
      return new Response(Uint8Array.of(11));
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(bytes, Uint8Array.of(11));
});

test('HTTP 200 with a broken cached body reports the read stage and relative URL only', async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    return new Response(new ReadableStream({
      start(controller) { controller.error(TypeError('Failed to fetch ' + asset)); },
    }), { headers: { 'X-MaaPetit-Source': 'cache' } });
  };
  await assert.rejects(fetchAsset(asset, 'Python 任务包', { fetcher }), error => {
    assert.match(error.message, /Python 任务包.*HTTP 200.*本地缓存响应体读取失败.*3 次.*\/MaaPetit-Web\/runtime-assets\/python.zip$/);
    assert.doesNotMatch(error.message, /example.org|private|Failed to fetch/);
    return true;
  });
  assert.equal(calls, 3);
});

test('a persistent version mismatch identifies the static path and terminates', async () => {
  const fetcher = async () => new Response(null, {
    status: 502, headers: { 'X-MaaPetit-Source': 'integrity-error' },
  });
  await assert.rejects(fetchAsset(asset, '任务包', { fetcher }), /502.*文件版本校验失败.*3 次.*python.zip$/);
});

test('non-retryable responses include status, stage and the project subpath', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }));
  await assert.rejects(createBrowserRuntimeHost({
    remote: {}, storage: {}, assets: { runtimeRoot: project + 'runtime-assets' },
  }), /资源清单.*HTTP 404.*\/MaaPetit-Web\/runtime-assets\/manifest.json/);
  assert.equal(fetch.mock.callCount(), 1);
  await assert.rejects(fetchAsset(asset, 'Python 任务包', {
    fetcher: async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
  }), /收到网页/);
});

test('legacy workers and missing packaged files fall back to bounded network reads', async () => {
  const files = Array.from({ length: 11 }, (_, i) => 'resource/' + i);
  const data = Uint8Array.of(1);
  for (const python of [{}, { readResource: async path => path.endsWith('/0') ? data : null }]) {
    let requests = 0, active = 0, peak = 0;
    const staged = new Map();
    const engine = { putFile: (path, bytes) => staged.set(path, bytes) };
    await stageResources(['tasks/ignored', ...files], python, engine, async () => {
      requests++;
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setTimeout(resolve, 2));
      active--;
      return data;
    });
    assert.equal(requests, python.readResource ? 10 : 11);
    assert.equal(peak, 4);
    assert.equal(staged.size, 11);
    assert.equal(staged.get('/resources/project/0'), data);
  }
});

test('a failed batch drains late reads before the engine can be reused', async () => {
  const files = Array.from({ length: 12 }, (_, i) => 'resource/' + i);
  let requests = 0, drained = 0;
  await assert.rejects(stageResources(files, {}, { putFile: () => assert.fail('stale write') }, async (path, signal) => {
    requests++;
    if (path === files[0]) throw Error('missing file');
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.ok(signal.aborted);
    drained++;
    return Uint8Array.of(0);
  }), /missing file/);
  assert.equal(requests, 4);
  assert.equal(drained, 3);
});

test('a failed script load does not poison future attempts on the same page', async t => {
  let count = 0;
  const url = project + 'runtime-assets/engine/engine.js';
  globalThis.document = {
    createElement: () => ({ remove() {} }),
    head: { append(script) {
      assert.equal(script.src, url);
      if (++count === 1) script.onerror();
      else script.onload();
    } },
  };
  t.after(() => { delete globalThis.document; delete globalThis.createMaaEngine; });
  await assert.rejects(browserModule(url), /引擎脚本.*engine.js/);
  globalThis.createMaaEngine = () => {};
  assert.equal(await browserModule(url), globalThis.createMaaEngine);
  assert.equal(count, 2);
});
