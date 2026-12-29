// Local static distribution launcher, shared with the browser preview.
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { browserHttp } from "./browser-http.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../client",
  process.env.MAAPETIT_BUILD_DIR ?? "dist-browser",
);
const port = Number(process.env.PORT ?? 18856);
createServer(browserHttp({ root })).listen(port, "127.0.0.1", () => {
  console.log("MaaPetit WebUI http://127.0.0.1:" + port);
});
