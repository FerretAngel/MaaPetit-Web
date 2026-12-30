/** 在无自定义响应头的静态站点运行任务，或在已部署的 Pages 上检查同一批资源。 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

const published = process.env.MAAPETIT_PAGES_URL
  ? new URL(process.env.MAAPETIT_PAGES_URL).href.replace(/\/?$/, "/")
  : undefined;
const prefix = process.env.MAAPETIT_PAGES_BASE ?? "/MaaPetit-Web/";
const fixture = "tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png";

/**
 * 仅公开构建清单和两个测试文件，不提供 API、路由回退或跨源隔离头。
 * @param {import("node:test").TestContext} t 测试结束时清理本地服务器。
 * @param {Map<string,string>} digests 本次部署的资源路径和摘要。
 * @param {string[]} downloads 真实 HTTP 请求，包含 Worker 发起的下载。
 * @returns {Promise<string>} 带部署子目录的测试地址。
 */
async function servePages(t, digests, downloads) {
  const dist = path.resolve(
    import.meta.dirname,
    "../client",
    process.env.MAAPETIT_BUILD_DIR ?? "dist-browser",
  );
  const files = new Map();
  const manifest = await readFile(path.join(dist, "BUILD-SHA256.txt"), "utf8");
  for (const line of manifest.trimEnd().split("\n")) {
    const name = line.slice(66);
    const file = path.resolve(dist, name);
    assert.ok(file.startsWith(dist + path.sep));
    files.set(prefix + name, file);
    if (/^(runtime-assets|maapetit-project\/resource)\//.test(name)) {
      digests.set(name, line.slice(0, 64));
    }
  }
  files.set(prefix, files.get(prefix + "index.html"));
  files.set(prefix + fixture, path.resolve(import.meta.dirname, "..", fixture));
  files.set(
    prefix + "runtime-assets/runtime/tests/fixture-harness.mjs",
    path.resolve(import.meta.dirname, "runtime/tests/fixture-harness.mjs"),
  );

  // 故意让 .mjs 和 .wasm 回退到默认 MIME，验证 Service Worker 的修正。
  const mime = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html; charset=utf-8",
    ".png": "image/png",
    ".json": "application/json",
    ".woff2": "font/woff2",
  };
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = files.get(pathname);
    const relative = pathname.slice(prefix.length);
    if (digests.has(relative)) downloads.push(relative);
    if (!file) return res.writeHead(404).end();
    res.setHeader(
      "Content-Type",
      mime[path.extname(file)] ?? "application/octet-stream",
    );
    createReadStream(file)
      .on("error", () => res.destroy())
      .pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}${prefix}`;
}

/**
 * 在实际打包的 WASM 和 Python 中执行检查任务，画面与输入均来自测试桩。
 * @param {string} imagePath 相对站点根目录的本地测试画面路径。
 * @returns {Promise<object>} 资源、任务及截图结果。
 */
async function inspectFixture(imagePath) {
  const { originalFixtureSequence } = await import(
    new URL("runtime-assets/runtime/tests/fixture-harness.mjs", location.href)
  );
  const data = await originalFixtureSequence({
    url: new URL(imagePath, location.href).href,
    tasks: [
      {
        entry: "MaaPetit_InspectUI",
        overrides: {
          MaaPetit_InspectUI: { custom_action_param: { save_snapshot: true } },
        },
      },
    ],
  });
  return {
    prepared: data.prepared.status,
    status: data.outcomes[0].status,
    captured: data.operations.some((event) => event.type === "capture"),
  };
}

/**
 * 等待异步数据库事务完成，不依赖帧回调对 Promise 的处理。
 * @param {import('playwright-core').Page} page 静态站点页面。
 * @param {string[]} expected 排序后的独立文件摘要。
 * @returns {Promise<void>} 数据已持久化。
 */
async function waitForCache(page, expected) {
  for (let attempt = 0; attempt < 360; attempt++) {
    if (await page.evaluate(cacheIsReady, expected)) return;
    await delay(250);
  }
  assert.fail('后台缓存未在预期时间内提交所有资源');
}

/**
 * 在页面上下文中检查缓存只包含发布清单的内容摘要。
 * @param {string[]} expected 排序后的唯一 SHA-256 列表。
 * @returns {Promise<boolean>} 所有资源已提交并回收旧内容。
 */
async function cacheIsReady(expected) {
  const name = 'MaaPetit-runtime:' + new URL('.', location.href);
  if (!(await indexedDB.databases()).some(db => db.name === name)) return false;
  const request = indexedDB.open(name);
  await new Promise(resolve => { request.onsuccess = resolve; });
  const db = request.result;
  const keys = db.transaction('assets').objectStore('assets').getAllKeys();
  await new Promise(resolve => { keys.onsuccess = resolve; });
  db.close();
  return JSON.stringify(keys.result) === JSON.stringify(expected);
}

/**
 * 在真实模型 Worker 中执行空白帧推理，覆盖 ORT 子模块与 WASM 的缓存路径。
 * @returns {Promise<boolean>} 返回了非空张量。
 */
async function inferFish() {
  const { createModelHost } = await import(new URL("runtime-assets/engine/src/model-host.mjs", location.href));
  const host = createModelHost({
    loadModel: async name => new Uint8Array(await (await fetch(name)).arrayBuffer()),
  });
  try {
    const model = "maapetit-project/resource/model/fish/fish_det.onnx";
    const { inputDims } = await host.describe(model);
    const input = new Float32Array(inputDims.reduce((a, b) => a * b));
    return (await host.infer(model, inputDims, input)).data.length > 0;
  } finally {
    await host.dispose();
  }
}

/**
 * 等待 Pages 节点同步到本次构建，避免刚部署时验证到上一版。
 * @param {import("playwright-core").APIRequestContext} request 独立浏览器上下文的请求客户端。
 * @returns {Promise<void>} 线上清单与部署前通过验收的产物一致。
 */
async function waitForDeployment(request) {
  const expected = process.env.MAAPETIT_MANIFEST_SHA;
  assert.match(expected, /^[0-9a-f]{64}$/);
  const manifest = new URL("BUILD-SHA256.txt", published);
  manifest.searchParams.set("build", expected);
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await request.get(manifest.href, { timeout: 10000 });
    if (
      response.ok() &&
      createHash("sha256")
        .update(await response.body())
        .digest("hex") === expected
    )
      return;
    await delay(5000);
  }
  assert.fail("线上 BUILD-SHA256.txt 与通过验收的构建不一致");
}

test(
  "Pages 首访、隔离、CrossDesk 和任务引擎",
  { timeout: 240000 },
  async (t) => {
    const digests = new Map(), downloads = [];
    const base = published || (await servePages(t, digests, downloads));
    const browser = await chromium.launch({
      channel: "chrome",
      executablePath: process.env.MAAPETIT_CHROME,
      chromiumSandbox: true,
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "zh-CN" });
    const errors = [];
    let visits = 0;
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) visits++;
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      if (response.status() >= 400)
        errors.push(response.status() + " " + response.url());
    });
    await page.route("**/*", (route) =>
      route.request().url().startsWith(base) ? route.continue() : route.abort(),
    );
    await page.routeWebSocket("**/*", (socket) => socket.close());

    // 使用全新浏览器环境，等待首次加载的隔离重载完成。
    if (published) await waitForDeployment(page.request);
    await page.goto(base, { waitUntil: "commit" });
    await page.waitForFunction(
      () => crossOriginIsolated && typeof SharedArrayBuffer === "function",
    );
    await page.getByRole("checkbox").first().waitFor();
    if (!published || visits > 1) {
      assert.equal(
        await page.evaluate(
          async () => (await navigator.serviceWorker.ready).scope,
        ),
        base,
      );
      assert.equal(visits, 2, "首次进入静态站点只应重载一次");
    }

    // 只统计构建白名单的网络流量。验证首次预取、不同调用方并发命中和增量恢复。
    if (!published) {
      const expected = [...new Set(digests.values())].sort();
      await page.evaluate(async () => {
        await Promise.all(Array.from({ length: 3 }, async () => {
          const model = await fetch('maapetit-project/resource/model/fish/fish_det.onnx');
          if (!model.ok) throw Error('缺少鱼影检测模型');
          if (!['cache', 'verified'].includes(model.headers.get('X-MaaPetit-Source'))) {
            throw Error('鱼影检测模型未通过缓存校验');
          }
          if (!(await model.arrayBuffer()).byteLength) throw Error('缺少模型响应体');
        }));
      });
      await waitForCache(page, expected);
      assert.deepEqual(downloads.map(name => digests.get(name)).sort(), expected);
      t.diagnostic('首次加载的独立资源数 ' + downloads.length);

      // 模拟浏览器仍能找到摘要，但磁盘上的 Blob 已损坏。应只修复这一份文件。
      downloads.length = 0;
      const model = 'maapetit-project/resource/model/fish/fish_det.onnx';
      const sources = await page.evaluate(async ({ model, digest }) => {
        const request = indexedDB.open('MaaPetit-runtime:' + new URL('.', location.href));
        await new Promise(resolve => { request.onsuccess = resolve; });
        const db = request.result;
        const tx = db.transaction('assets', 'readwrite');
        tx.objectStore('assets').put(new Blob(['truncated']), digest);
        await new Promise(resolve => { tx.oncomplete = resolve; });
        db.close();
        const results = [];
        for (let i = 0; i < 2; i++) {
          const response = await fetch(model);
          if ((await response.arrayBuffer()).byteLength <= 9) throw Error('损坏内容仍在使用');
          results.push(response.headers.get('X-MaaPetit-Source'));
        }
        return results;
      }, { model, digest: digests.get(model) });
      assert.deepEqual(sources, ['verified', 'cache']);
      assert.deepEqual(downloads, [model]);

      const missing = 'runtime-assets/engine/engine.js';
      await page.evaluate(async digest => {
        const request = indexedDB.open('MaaPetit-runtime:' + new URL('.', location.href));
        await new Promise(resolve => { request.onsuccess = resolve; });
        const db = request.result;
        const tx = db.transaction('assets', 'readwrite');
        tx.objectStore('assets').put(new Blob(['obsolete']), 'obsolete');
        tx.objectStore('assets').delete(digest);
        await new Promise(resolve => { tx.oncomplete = resolve; });
        db.close();
      }, digests.get(missing));
      downloads.length = 0;
      await page.reload();
      await page.getByRole("checkbox").first().waitFor();
      await waitForCache(page, expected);
      assert.deepEqual(downloads, [missing], '仅补齐缺失的资源并清理旧版本');
      downloads.length = 0;
      await page.reload();
      await page.getByRole("checkbox").first().waitFor();
    }

    // 加载实际客户端和运行时模块，但不连接外部设备。
    await page.evaluate(async () => {
      await import(new URL("runtime-assets/runtime/index.mjs", location.href));
      const frame = document.createElement("iframe");
      frame.src = "crossdesk-client/index.html";
      document.body.append(frame);
    });
    await page.waitForFunction(
      () =>
        typeof document.querySelector(
          'iframe[src="crossdesk-client/index.html"]',
        )?.contentWindow?.ThinCrossDeskPeer?.start === "function",
    );

    // 任务夹具只挂在临时回环服务，绝不上传到线上。
    if (!published) {
      assert.deepEqual(await page.evaluate(inspectFixture, fixture), {
        prepared: 3000,
        status: 3000,
        captured: true,
      });
      assert.ok(await page.evaluate(inferFish), "实际 ORT Worker 完成鱼影模型推理");
      assert.deepEqual(downloads, [], '暖缓存任务运行期间不应重新下载公开资源');
    }
    assert.deepEqual(errors, []);
  },
);
