/** 构建浏览器发行包，向隔离脚本注入公开任务资源的内容摘要。 */
import { browserAssets } from "./browser-assets.mjs";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  writeFile,
  stat,
} from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dest = path.resolve(
  repo,
  "client",
  process.env.MAAPETIT_BUILD_DIR ?? "dist-browser",
);
const assets = await browserAssets();
const build = spawnSync(
  "pnpm",
  [
    "exec",
    "vite",
    "build",
    "--mode",
    "browser-local",
    "--outDir",
    dest,
    "--emptyOutDir",
  ],
  { cwd: path.join(repo, "client"), stdio: "inherit" },
);
if (build.status !== 0) process.exit(build.status ?? 1);
for (const [url, source] of assets) {
  const target = path.join(dest, url);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
}
const files = [];
/**
 * 递归收集实际发布的文件。
 * @param {string} dir 相对于发行包根目录的路径。
 * @returns {Promise<void>} 收集完成。
 */
async function list(dir) {
  for (const name of await readdir(path.join(dest, dir))) {
    const rel = path.join(dir, name);
    if ((await stat(path.join(dest, rel))).isDirectory()) await list(rel);
    else files.push(rel);
  }
}
await list("");
const hashes = [];
const cache = {};
for (const filename of files.sort()) {
  const name = filename.split(path.sep).join("/");
  if (name === "index.html") continue;
  const digest = createHash("sha256")
    .update(await readFile(path.join(dest, filename)))
    .digest("hex");
  hashes.push(digest + "  " + name);
  // 只从构建白名单中选择公开运行时及原始资源，不扫描用户工作区或 API。
  if (assets.has("/" + name) && /^(runtime-assets|maapetit-project\/resource)\//.test(name)) {
    cache[name] = digest;
  }
}

// 资源内容变化会使浏览器更新 Service Worker，未变化的摘要可跨版本复用。
const workerName = "pages-isolation.js";
const worker = await readFile(new URL(workerName, import.meta.url), "utf8")
  + "\nconst pagesMode = " + Boolean(process.env.MAAPETIT_PAGES_BASE) + ";"
  + "\nconst runtimeDigests = " + JSON.stringify(cache) + ";\n";
await writeFile(path.join(dest, workerName), worker);
const workerHash = createHash("sha256").update(worker).digest("hex");
hashes.push(workerHash + "  " + workerName);

// 用入口 HTML 指明本轮发布的脚本，避免浏览器延迟检查固定文件名的更新。
const html = path.join(dest, "index.html");
const index = (await readFile(html, "utf8")).replace(
  "</head>",
  `<meta name="maapetit-worker" content="${workerHash}"></head>`,
);
await writeFile(html, index);
hashes.push(createHash("sha256").update(index).digest("hex") + "  index.html");
hashes.sort((a, b) => a.slice(66).localeCompare(b.slice(66), "en"));
await writeFile(path.join(dest, "BUILD-SHA256.txt"), hashes.join("\n") + "\n");
console.log("Browser local production assets:", hashes.length, dest);
