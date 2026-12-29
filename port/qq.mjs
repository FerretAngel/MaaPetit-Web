import {
  randomBytes,
  randomInt,
  randomUUID,
  createDecipheriv,
} from "node:crypto";
import QRCode from "qrcode";
import WebSocket from "ws";
const api = "https://api.sgroup.qq.com";
const portal = "https://q.qq.com/lite/";
const sessions = new Map();
async function request(url, body, headers = {}) {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      "User-Agent": "MaaPetit QQ Official Bot",
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  const value = await res.json();
  if (
    !res.ok ||
    ["code", "retcode", "errcode", "errno"].some(
      (key) => Number(value[key] ?? 0) !== 0,
    )
  )
    throw Error("QQ rejected");
  return value;
}
async function authorize({ appId, appSecret }) {
  if (!/^\d{1,32}$/.test(appId) || !appSecret)
    throw Error("invalid credentials");
  const { access_token } = await request(
    "https://bots.qq.com/app/getAppAccessToken",
    { appId, clientSecret: appSecret },
  );
  if (!access_token) throw Error("auth");
  return { Authorization: "QQBot " + access_token, "X-Union-Appid": appId };
}
function reserve(data) {
  const sessionId = randomUUID();
  const timer = setTimeout(() => close(sessionId), 300000);
  timer.unref();
  sessions.set(sessionId, { ...data, timer, expires: Date.now() + 300000 });
  return sessionId;
}
function close(id) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  clearTimeout(s.timer);
  clearInterval(s.beat);
  s.socket?.terminate();
}
async function start() {
  const key = randomBytes(32);
  const { data } = await request(portal + "create_bind_task", {
    key: key.toString("base64"),
  });
  if (!data?.task_id) throw Error("missing task");
  const qrUrl =
    "https://q.qq.com/qqbot/openclaw/connect.html?task_id=" +
    encodeURIComponent(data.task_id) +
    "&_wv=2";
  const qrImage = await QRCode.toDataURL(qrUrl, { width: 260 });
  return { sessionId: reserve({ key, task_id: data.task_id }), qrUrl, qrImage };
}
async function poll(id) {
  const s = sessions.get(id);
  if (!s?.key || s.expires <= Date.now()) return { state: "expired" };
  const { data } = await request(portal + "poll_bind_result", {
    task_id: s.task_id,
  });
  if (Number(data.status) === 1) return { state: "scanned" };
  if (Number(data.status) === 3) {
    close(id);
    return { state: "expired" };
  }
  if (Number(data.status) !== 2) return { state: "waiting" };
  if (sessions.get(id) !== s) return { state: "expired" };
  close(id);
  const raw = Buffer.from(data.bot_encrypt_secret, "base64");
  const cipher = createDecipheriv("aes-256-gcm", s.key, raw.subarray(0, 12));
  cipher.setAuthTag(raw.subarray(-16));
  const appSecret = Buffer.concat([
    cipher.update(raw.subarray(12, -16)),
    cipher.final(),
  ])
    .toString()
    .trim();
  if (!appSecret || !data.bot_appid || !data.user_openid)
    throw Error("incomplete");
  return {
    state: "bound",
    appSecret,
    appId: String(data.bot_appid),
    userOpenid: data.user_openid,
  };
}
async function pair(id, credentials) {
  const s = sessions.get(id);
  let headers;
  try {
    headers = await authorize(credentials);
  } catch {
    s.state = "auth";
    return;
  }
  const { url } = await request(api + "/gateway", null, headers);
  const dest = new URL(url);
  if (
    dest.protocol !== "wss:" ||
    !/(^|\.)(sgroup|bots)\.qq\.com$/.test(dest.hostname) ||
    dest.username ||
    dest.password
  )
    throw Error("gateway");
  if (!sessions.has(id)) return;
  const socket = (s.socket = new WebSocket(dest, {
    headers,
    handshakeTimeout: 12000,
    maxPayload: 1024 * 1024,
  }));
  let seq = null,
    waiting = false;
  function fail() {
    clearInterval(s.beat);
    if (s.state !== "bound") s.state = "network";
    socket.terminate();
  }
  socket.on("error", fail).on("close", () => {
    clearInterval(s.beat);
    if (s.state !== "bound") s.state = "network";
  });
  socket.on("message", (raw) => {
    try {
      const e = JSON.parse(raw);
      seq = e.s ?? seq;
      if (e.op === 10) {
        const ms = e.d.heartbeat_interval;
        if (s.beat || !Number.isInteger(ms) || ms < 1000 || ms > 120000)
          return fail();
        socket.send(
          JSON.stringify({
            op: 2,
            d: {
              token: headers.Authorization,
              intents: 1 << 25,
              shard: [0, 1],
              properties: {
                $os: process.platform,
                $browser: "maapetit",
                $device: "maapetit",
              },
            },
          }),
        );
        s.beat = setInterval(() => {
          if (waiting || socket.readyState !== 1) return fail();
          waiting = true;
          socket.send(JSON.stringify({ op: 1, d: seq }));
        }, ms);
      } else if (e.op === 11) waiting = false;
      else if (e.op === 7 || e.op === 9) fail();
      else if (e.op === 0 && e.t === "READY") s.state = "waiting";
      else if (
        s.state === "waiting" &&
        e.op === 0 &&
        e.t === "C2C_MESSAGE_CREATE" &&
        e.d.content === s.code &&
        e.d.author?.user_openid
      ) {
        s.state = "bound";
        s.userOpenid = e.d.author.user_openid;
        socket.close();
      }
    } catch {
      fail();
    }
  });
}
export async function qq(path, body) {
  const id = body.sessionId;
  if (path === "qq/start") return start();
  if (path === "qq/poll") return poll(id);
  if (path === "qq/botkey/start") {
    const { credentials } = body;
    if (!credentials?.appId || !credentials.appSecret)
      return { state: "invalid" };
    if ([...sessions.values()].some((s) => s.appId === credentials.appId))
      return { state: "busy" };
    const code = String(randomInt(100000000)).padStart(8, "0");
    const sessionId = reserve({
      code,
      appId: credentials.appId,
      state: "connecting",
    });
    pair(sessionId, credentials).catch(() => {
      const s = sessions.get(sessionId);
      if (s) s.state = "network";
    });
    return { sessionId, code, state: "connecting" };
  }
  if (path === "qq/botkey/cancel") {
    close(id);
    return { state: "cancelled" };
  }
  if (path === "qq/botkey/poll") {
    const s = sessions.get(id);
    if (!s?.code) return { state: "expired" };
    if (!["waiting", "connecting"].includes(s.state)) close(id);
    return {
      state: s.state,
      remainingMs: Math.max(0, s.expires - Date.now()),
      userOpenid: s.userOpenid,
    };
  }
  if (path !== "test" && path !== "qq/send") throw Error("unsupported");
  const c = body.config;
  if (c?.type !== "qqBot" || !c.userOpenid) throw Error("invalid");
  const headers = await authorize(c);
  const content =
    path === "test"
      ? "MaaPetit 测试通知：QQ 机器人已连接。"
      : String(body.content);
  const msg =
    c.format === "markdown"
      ? { msg_type: 2, markdown: { content } }
      : { msg_type: 0, content };
  const receipt = await request(
    api + "/v2/users/" + encodeURIComponent(c.userOpenid) + "/messages",
    { ...msg, msg_seq: randomInt(1, 2147483647) },
    headers,
  );
  return {
    id: c.id,
    type: c.type,
    success: typeof receipt.id === "string" && !!receipt.id.trim(),
  };
}
