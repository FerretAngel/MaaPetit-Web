/** 为 Vite 开发服务和浏览器发行包生成同一份公开文件清单。 */
import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repo = fileURLToPath(new URL("../", import.meta.url));

/**
 * 校验并收集本地生成的运行时文件，全部就绪后才公开给浏览器。
 * @returns {Promise<Map<string, string>>} 运行时 URL 到文件的映射。
 */
async function runtimeAssets() {
  const pyodide = path.resolve(process.env.MAAPETIT_PYODIDE_DIR ?? path.join(repo, ".local/pyodide"));
  const digestFile = process.env.MAAPETIT_PYODIDE_SHA256 ?? path.join(repo, "port/runtime/pyodide.sha256");
  const files = new Map();
  for (const name of ["manifest.json", "python.zip"])
    files.set("/runtime-assets/" + name, path.join(repo, "port/runtime/assets", name));
  for (const name of ["engine.js", "engine.wasm"])
    files.set("/runtime-assets/engine/" + name, path.join(repo, "port/engine/wasm", name));
  for (const name of [
    "ort.wasm.min.mjs",
    "ort.webgpu.min.mjs",
    "ort-wasm-simd-threaded.asyncify.mjs",
    "ort-wasm-simd-threaded.asyncify.wasm",
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
  ]) {
    const relative = "engine/node_modules/onnxruntime-web/dist/" + name;
    files.set("/runtime-assets/" + relative, path.join(repo, "port", relative));
  }

  // 先检查构建产物，再读取较大的 Pyodide 文件。
  for (const file of files.values()) {
    if (!(await lstat(file)).isFile()) throw Error("Expected a regular browser asset: " + file);
  }
  const hashes = (await readFile(digestFile, "utf8")).trim().split("\n");
  for (const line of hashes) {
    const [sha, name] = line.split(/\s+/);
    const file = path.join(pyodide, name);
    if (!(await lstat(file)).isFile()) throw Error("Expected a regular browser asset: " + file);
    const data = await readFile(file);
    if (createHash("sha256").update(data).digest("hex") !== sha)
      throw Error("Pyodide dependency mismatch: " + name);
    files.set("/runtime-assets/pyodide/" + name, file);
  }
  return files;
}

/**
 * 收集项目资源和浏览器适配器。只有开发预览允许缺少本地构建产物。
 * @param {object} [options] 开发服务选项。
 * @param {(message: string) => void} [options.onMissingRuntime] 运行时缺失时的提示回调。
 * @returns {Promise<Map<string, string>>} 公开 URL 到本地文件的映射。
 */
export async function browserAssets({ onMissingRuntime } = {}) {
  const files = new Map();
  /**
   * 递归列出白名单下的普通文件，跳过测试和构建脚本。
   * @param {string} source 仓库中的文件或目录。
   * @param {string} target 对应的公开路径。
   * @returns {Promise<void>} 文件已加入清单。
   */
  async function add(source, target) {
    const absolute = path.resolve(repo, source);
    const info = await lstat(absolute);
    if (info.isFile()) {
      files.set("/" + target, absolute);
      return;
    }
    if (!info.isDirectory())
      throw Error("Expected a regular browser asset: " + source);
    for (const name of await readdir(absolute)) {
      if (["tests", "scripts", ".git", "__pycache__"].includes(name)) continue;
      await add(path.join(absolute, name), target + "/" + name);
    }
  }
  for (const name of [
    "interface.json",
    "tasks",
    "options",
    "resource",
    "README.md",
    "README.en.md",
    "CHANGELOG.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "licenses",
  ]) {
    await add(name, "maapetit-project/" + name);
  }
  for (const name of ["index.mjs", "model-host.mjs", "ort-bridge"])
    await add("port/engine/src/" + name, "runtime-assets/engine/src/" + name);
  for (const name of ["index.mjs", "assets.mjs", "python.mjs", "worker.js"])
    await add("port/runtime/" + name, "runtime-assets/runtime/" + name);
  for (const name of ["audio-host.mjs", "pcm-worklet.js"])
    await add("port/audio/" + name, "runtime-assets/audio/" + name);
  await add("web-adapters/remote-io/vendor/crossdesk", "crossdesk-client");

  try {
    for (const [url, file] of await runtimeAssets()) files.set(url, file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const message = `缺少 ${path.basename(error.path)}，请在 client 目录运行 pnpm setup:browser 后重新启动。`;
    if (!onMissingRuntime) throw Error(message, { cause: error });
    onMissingRuntime(message);
  }
  return files;
}
