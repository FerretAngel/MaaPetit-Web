// Exercise the production server in a fresh browser context. Test fixtures
// are intercepted locally and never copied into the served distribution.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright-core";
import ts from "../client/node_modules/typescript/lib/typescript.js";

const base = "http://127.0.0.1:18856";
const root = new URL("../", import.meta.url);
const remote = "web-adapters/remote-io/";
const files = new Set([
  "port/audio/tests/browser-audio.html",
  "port/audio/tests/browser-audio.mjs",
  "tests/test_fishing_audio.py",
  "src/maapetit/__init__.py",
  "src/maapetit/agent/__init__.py",
  "src/maapetit/agent/fishing_audio.py",
  "src/maapetit/agent/game_audio.py",
  "tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png",
  remote + "tests/browser-synthetic.html",
  remote + "vendor/crossdesk/control.js",
  remote + "vendor/crossdesk/thin-config.js",
]);
const modules = new Set(
  [
    "tests/browser-synthetic.ts",
    "controller",
    "crossdesk-peer",
    "track-frame",
    "types",
  ].map((f) => remote + f),
);

test("local production browser", { timeout: 180000 }, async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    chromiumSandbox: true,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ locale: "zh-CN" });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    const path = url.pathname
      .slice(1)
      .replace("runtime-assets/audio/tests/", "port/audio/tests/");
    if (files.has(path))
      return route.fulfill({ path: fileURLToPath(new URL(path, root)) });
    if (modules.has(path)) {
      const source = await readFile(
        new URL(path.endsWith(".ts") ? path : path + ".ts", root),
        "utf8",
      );
      const body = ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText;
      return route.fulfill({ contentType: "text/javascript", body });
    }
    if (path === "runtime-assets/runtime/tests/fixture-harness.mjs") {
      return route.fulfill({
        path: fileURLToPath(
          new URL("runtime/tests/fixture-harness.mjs", import.meta.url),
        ),
        contentType: "text/javascript",
      });
    }
    return route.continue();
  });
  await t.test("WebUI and original InspectUI task", async () => {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.getByRole("checkbox").first().waitFor({ timeout: 15000 });
    assert.ok(await page.evaluate(() => crossOriginIsolated));
    await page.getByRole("checkbox").first().check();
    await page
      .getByRole("button", { name: "同意并继续" })
      .click({ timeout: 5000 });
    await page
      .getByRole("button", { name: "稍后再选" })
      .click({ timeout: 5000 });
    await page
      .getByRole("heading", { name: "连接 CrossDesk" })
      .waitFor({ timeout: 5000 });
    await page.locator('input[name="password"]').waitFor({ timeout: 5000 });
    const result = await page.evaluate(async () => {
      const { originalFixtureSequence } =
        await import("/runtime-assets/runtime/tests/fixture-harness.mjs");
      const data = await originalFixtureSequence({
        url: "/tests/fixtures/glenn_sell/glenn_sell_1_blackband_3star.png",
        tasks: [
          {
            entry: "MaaPetit_InspectUI",
            overrides: {
              MaaPetit_InspectUI: {
                custom_action_param: { save_snapshot: true },
              },
            },
          },
        ],
      });
      return {
        prepared: data.prepared.status,
        status: data.outcomes[0].status,
        captured: data.operations.some((e) => e.type === "capture"),
      };
    });
    assert.deepEqual(result, { prepared: 3000, status: 3000, captured: true });
    assert.deepEqual(errors, []);
    await page.close();
  });
  for (const path of [
    remote + "tests/browser-synthetic.html",
    "runtime-assets/audio/tests/browser-audio.html",
  ]) {
    await t.test(path, async () => {
      const page = await context.newPage();
      await page.goto(base + "/" + path);
      if (path.includes("audio")) await page.locator("#run").click();
      await page.waitForSelector("#result[data-done=true]", { timeout: 45000 });
      const result = await page.locator("#result").textContent();
      assert.ok(JSON.parse(result).pass, result);
      console.log(result);
      await page.close();
    });
  }
});
