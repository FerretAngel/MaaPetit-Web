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
async function list(dir) {
  for (const name of await readdir(path.join(dest, dir))) {
    const rel = path.join(dir, name);
    if ((await stat(path.join(dest, rel))).isDirectory()) await list(rel);
    else files.push(rel);
  }
}
await list("");
const hashes = [];
for (const name of files.sort())
  hashes.push(
    createHash("sha256")
      .update(await readFile(path.join(dest, name)))
      .digest("hex") +
      "  " +
      name,
  );
await writeFile(path.join(dest, "BUILD-SHA256.txt"), hashes.join("\n") + "\n");
console.log("Browser local production assets:", files.length, dest);
