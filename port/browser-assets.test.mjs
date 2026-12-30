/** 检查本地运行时缺失时的开发预览和正式构建行为。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { browserAssets } from "./browser-assets.mjs";
import { browserPlugin } from "./browser-http.mjs";
import { createBrowserRuntimeHost } from "./runtime/index.mjs";

test("缺少运行时仍可预览项目，禁止执行任务和生成残缺发行包", async (t) => {
  // 即使在已构建的工作区也要覆盖未安装依赖的情况。
  const original = process.env.MAAPETIT_PYODIDE_DIR;
  process.env.MAAPETIT_PYODIDE_DIR = "missing-pyodide-for-test";
  t.after(() => {
    if (original === undefined) delete process.env.MAAPETIT_PYODIDE_DIR;
    else process.env.MAAPETIT_PYODIDE_DIR = original;
  });
  await assert.rejects(browserAssets(), /pnpm setup:browser/);

  const use = t.mock.fn();
  const warn = t.mock.fn();
  await browserPlugin.configureServer({ middlewares: { use }, config: { logger: { warn } } });
  assert.match(warn.mock.calls[0].arguments[0], /仅预览网页/);
  const handler = use.mock.calls[0].arguments[0];
  const response = {
    setHeader() {},
    writeHead(status) {
      assert.equal(status, 200);
      return this;
    },
    end: t.mock.fn(),
  };
  await handler({ method: "GET", url: "/runtime-assets/manifest.json" }, response);
  const manifest = JSON.parse(response.end.mock.calls[0].arguments[0]);
  assert.ok(manifest.files.includes("interface.json"));
  assert.ok(manifest.files.includes("resource/i18n/zh_cn.json"));

  // 在创建 Worker 前给出可操作的恢复提示。
  t.mock.method(globalThis, "fetch", async () => Response.json(manifest));
  await assert.rejects(createBrowserRuntimeHost({ remote: {}, storage: {} }), /pnpm setup:browser/);
});
