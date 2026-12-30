/** 提供隔离的浏览器运行环境，直接返回 Worker、WASM 和项目资源。 */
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

/**
 * 开发时仅接管白名单资源，预览时从构建目录读取。
 * @param {object} options 服务配置。
 * @param {string} [options.root] 静态产物根目录。
 * @param {Map<string,string>} [options.assets] 开发资源清单。
 * @param {string} [options.runtimeError] 开发环境中运行时未就绪的原因。
 * @returns {Function} 本地 HTTP 请求处理器。
 */
export function browserHttp({ root, assets, runtimeError }) {
  // 账号页也需要项目文件列表，预览时可直接从源码白名单生成。
  const previewManifest = runtimeError && JSON.stringify({
    files: [...assets.keys()]
      .filter((url) => /^\/maapetit-project\/(interface\.json$|(?:resource|tasks|options)\/)/.test(url))
      .map((url) => url.slice("/maapetit-project/".length)),
    runtimeError,
  });
  /**
   * 按请求路径分发本地 API、静态资源和 Vite 请求。
   * @param {import("node:http").IncomingMessage} req 请求。
   * @param {import("node:http").ServerResponse} res 响应。
   * @param {Function} [next] 后续 Vite 中间件。
   * @returns {Promise<void>} 请求处理完成。
   */
  return async (req, res, next) => {
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // 预览与开发共用回环端口，提醒上一版生产 Worker 放行热更新。
    if (assets) res.setHeader("X-MaaPetit-Development", "1");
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
      if (previewManifest && pathname === "/runtime-assets/manifest.json") {
        res.writeHead(200, { "Content-Type": "application/json" }).end(previewManifest);
        return;
      }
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
  /**
   * 挂载源码预览服务，并在任务引擎缺失时提示恢复命令。
   * @param {import("vite").ViteDevServer} server 开发服务器。
   * @returns {Promise<void>} 中间件已注册。
   */
  async configureServer(server) {
    let runtimeError;
    const assets = await browserAssets({
      onMissingRuntime(message) {
        runtimeError = message;
        server.config.logger.warn("仅预览网页，无法执行自动化任务。" + message);
      },
    });
    server.middlewares.use(browserHttp({ assets, runtimeError }));
  },
  /**
   * 使用与独立启动器相同的静态资源服务。
   * @param {import("vite").PreviewServer} server 预览服务器。
   * @returns {void}
   */
  configurePreviewServer(server) {
    server.middlewares.use(browserHttp({ root: server.config.build.outDir }));
  },
};
