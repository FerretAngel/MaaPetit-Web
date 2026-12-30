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
 * @returns {Promise<string>} 带部署子目录的测试地址。
 */
async function servePages(t) {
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
    const file = files.get(
      decodeURIComponent(new URL(req.url, "http://localhost").pathname),
    );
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
    const base = published || (await servePages(t));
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
    }
    assert.deepEqual(errors, []);
  },
);
