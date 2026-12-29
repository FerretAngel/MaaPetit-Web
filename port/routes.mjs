import { readFileSync } from "node:fs";
import { qq } from "./qq.mjs";
const icons = JSON.parse(
  readFileSync(
    new URL("../client/src/data/aggregatorWikiIcons.json", import.meta.url),
  ),
);
const pending = new Map();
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
