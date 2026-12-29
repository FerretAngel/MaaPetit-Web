import { handleApi } from "./routes.mjs";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../client",
  process.env.MAAPETIT_BUILD_DIR ?? "dist-browser",
);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".zip": "application/zip",
  ".whl": "application/zip",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};
createServer(async (req, res) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("X-Content-Type-Options", "nosniff");
  let pathname;
  try {
    pathname = decodeURIComponent(
      new URL(req.url, "http://localhost").pathname,
    );
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (pathname.startsWith("/api/"))
    return handleApi(req, res, req.socket.localPort).catch(() =>
      res.writeHead(502).end("Upstream unavailable"),
    );
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end();
    return;
  }
  if (
    pathname.includes("\\") ||
    pathname.includes("\0") ||
    pathname.split("/").some((s) => s === "..")
  ) {
    res.writeHead(400).end();
    return;
  }
  if (pathname === "/") pathname = "/index.html";
  const filename = path.resolve(root, "." + pathname);
  if (!filename.startsWith(root + path.sep)) {
    res.writeHead(400).end();
    return;
  }
  try {
    const info = await stat(filename);
    if (!info.isFile()) throw Error("not file");
    res.setHeader(
      "Content-Type",
      types[path.extname(filename)] ?? "application/octet-stream",
    );
    res.setHeader("Content-Length", info.size);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    createReadStream(filename).pipe(res);
  } catch {
    res
      .writeHead(404, { "Content-Type": "text/plain; charset=utf-8" })
      .end("Not Found");
  }
}).listen(Number(process.env.PORT ?? 18856), "127.0.0.1", () =>
  console.log(
    "MaaPetit original WebUI local: http://127.0.0.1:" +
      String(process.env.PORT ?? 18856),
  ),
);
