// The same public file list feeds Vite development and the static distribution.
import { createHash } from "node:crypto";
import { readFile, readdir, lstat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
const repo = fileURLToPath(new URL("../", import.meta.url));

/** Validate the Python distribution and map public URLs to local files. */
export async function browserAssets() {
  const pyodide =
    process.env.MAAPETIT_PYODIDE_DIR ?? path.join(repo, ".local/pyodide");
  const digestFile =
    process.env.MAAPETIT_PYODIDE_SHA256 ??
    path.join(repo, "port/runtime/pyodide.sha256");
  const pythonHashes = (await readFile(digestFile, "utf8"))
    .trim()
    .split("\n")
    .map((line) => line.split(/\s+/));
  for (const [sha, name] of pythonHashes) {
    const data = await readFile(path.join(pyodide, name));
    if (createHash("sha256").update(data).digest("hex") !== sha)
      throw Error("Pyodide dependency mismatch: " + name);
  }

  const files = new Map();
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
  for (const name of ["manifest.json", "python.zip"])
    await add("port/runtime/assets/" + name, "runtime-assets/" + name);
  for (const [, name] of pythonHashes)
    await add(path.join(pyodide, name), "runtime-assets/pyodide/" + name);
  for (const name of ["engine.js", "engine.wasm"])
    await add("port/engine/wasm/" + name, "runtime-assets/engine/" + name);
  for (const name of ["index.mjs", "model-host.mjs", "ort-bridge"])
    await add("port/engine/src/" + name, "runtime-assets/engine/src/" + name);
  for (const name of ["index.mjs", "python.mjs", "worker.js"])
    await add("port/runtime/" + name, "runtime-assets/runtime/" + name);
  for (const name of ["audio-host.mjs", "pcm-worklet.js"])
    await add("port/audio/" + name, "runtime-assets/audio/" + name);
  for (const name of [
    "ort.wasm.min.mjs",
    "ort-wasm-simd-threaded.mjs",
    "ort-wasm-simd-threaded.wasm",
  ]) {
    await add(
      "port/engine/node_modules/onnxruntime-web/dist/" + name,
      "runtime-assets/engine/node_modules/onnxruntime-web/dist/" + name,
    );
  }
  await add("web-adapters/remote-io/vendor/crossdesk", "crossdesk-client");
  return files;
}
