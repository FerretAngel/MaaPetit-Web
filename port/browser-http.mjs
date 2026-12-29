// Serve the browser runtime unchanged, including workers and WASM with isolation headers.
import { browserAssets } from "./browser-assets.mjs";
import { handleApi } from "./routes.mjs";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";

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

/** In development only the listed assets bypass Vite. Preview serves the build directory. */
export function browserHttp({ root, assets }) {
  return async (req, res, next) => {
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

    let filename;
    if (assets) {
      if (
        !/^\/(runtime-assets|maapetit-project|crossdesk-client)\//.test(
          pathname,
        )
      )
        return next();
      filename = assets.get(pathname);
      if (!filename) return res.writeHead(404).end("Not Found");
    } else {
      if (pathname === "/") pathname = "/index.html";
      filename = path.resolve(root, "." + pathname);
      if (!filename.startsWith(root + path.sep)) {
        res.writeHead(400).end();
        return;
      }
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
  };
}

export const browserPlugin = {
  name: "maapetit-browser-local",
  async configureServer(server) {
    server.middlewares.use(browserHttp({ assets: await browserAssets() }));
  },
  configurePreviewServer(server) {
    server.middlewares.use(browserHttp({ root: server.config.build.outDir }));
  },
};
