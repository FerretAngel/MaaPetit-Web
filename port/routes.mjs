/** 本地网页的图标和通知接口，只有通知请求需要加载 QQ 依赖。 */
import { readFileSync } from "node:fs";
const icons = JSON.parse(
  readFileSync(
    new URL("../client/src/data/aggregatorWikiIcons.json", import.meta.url),
  ),
);
const pending = new Map();
/**
 * 读取已登记的聚合站图标并检查响应格式。
 * @param {string} path 图标在站点中的相对路径。
 * @returns {Promise<{type: string, bytes: Buffer}>} 文件类型和图像内容。
 */
async function getIcon(path) {
  const response = await fetch(
    "https://patchwiki.biligame.com/images/xbgd/" + path,
    { redirect: "error", signal: AbortSignal.timeout(15000) },
  );
  const type = response.headers.get("content-type")?.split(";")[0];
  if (!response.ok || !["image/png", "image/jpeg", "image/webp"].includes(type))
    throw Error("invalid image");
  return { type, bytes: Buffer.from(await response.arrayBuffer()) };
}
/**
 * 校验请求来源，处理本地网页的图标和通知请求。
 * @param {import("node:http").IncomingMessage} req 请求。
 * @param {import("node:http").ServerResponse} res 响应。
 * @param {number} port 本地监听端口。
 * @returns {Promise<import("node:http").ServerResponse | void>} 已结束的响应。
 */
export async function handleApi(req, res, port) {
  const origin = "http://" + req.headers.host;
  if (!["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host))
    return res.writeHead(403).end();
  const url = new URL(req.url, origin);
  if (url.pathname === "/api/aggregator/icon" && req.method === "GET") {
    const path = icons[url.searchParams.get("name")];
    if (
      typeof path !== "string" ||
      !/^\w\/\w\w\/[\w-]+\.(png|webp|jpe?g)$/.test(path)
    )
      return res.writeHead(404).end();
    if (!pending.has(path))
      pending.set(
        path,
        getIcon(path).finally(() => pending.delete(path)),
      );
    const { bytes, type } = await pending.get(path);
    return res
      .writeHead(200, {
        "Content-Type": type,
        "Cache-Control": "private,max-age=604800",
      })
      .end(bytes);
  }
  if (!url.pathname.startsWith("/api/notifications/"))
    return res.writeHead(404).end();
  if (
    req.method !== "POST" ||
    req.headers.origin !== origin ||
    req.headers["content-type"]?.split(";")[0] !== "application/json"
  )
    return res.writeHead(403).end();
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) return res.writeHead(413).end();
    parts.push(chunk);
  }
  const { qq } = await import("./qq.mjs").catch((error) => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    return {};
  });
  if (!qq)
    return res.writeHead(503, { "Content-Type": "application/json" }).end(
      JSON.stringify({ error: "QQ 通知依赖未安装，请在项目根目录运行 npm ci --prefix port" }),
    );
  const result = await qq(
    url.pathname.slice("/api/notifications/".length),
    JSON.parse(Buffer.concat(parts)),
  );
  res
    .writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    })
    .end(JSON.stringify(result));
}
