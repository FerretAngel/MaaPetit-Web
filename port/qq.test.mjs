import test from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { qq } from "./qq.mjs";
import { notifyRun } from "../client/src/browser-host/qqNotification.ts";
import { trackFrame } from "../web-adapters/remote-io/track-frame.ts";
test("QR binding is single-use and delivery respects outcome and channel toggles", async (t) => {
  let key,
    sent = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    if (url === "/api/notifications/qq/send")
      return Response.json(await qq("qq/send", body));
    if (url.endsWith("/create_bind_task")) {
      key = Buffer.from(body.key, "base64");
      return Response.json({ data: { task_id: "fixture" } });
    }
    if (url.endsWith("/poll_bind_result")) {
      assert.equal(body.task_id, "fixture");
      const iv = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key, iv);
      const secret = Buffer.concat([
        iv,
        cipher.update("testSecret"),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64");
      return Response.json({
        data: {
          status: 2,
          bot_appid: "123",
          user_openid: "testUser",
          bot_encrypt_secret: secret,
        },
      });
    }
    if (url.endsWith("/getAppAccessToken")) {
      assert.equal(body.clientSecret, "testSecret");
      return Response.json({ access_token: "testToken" });
    }
    assert.equal(url, "https://api.sgroup.qq.com/v2/users/testUser/messages");
    assert.equal(init.headers.Authorization, "QQBot testToken");
    sent.push(body);
    return Response.json({ id: "confirmed" });
  });
  const { sessionId, qrImage } = await qq("qq/start", {});
  assert.match(qrImage, /^data:image\/png/);
  const reply = await qq("qq/poll", { sessionId });
  assert.equal(reply.state, "bound");
  assert.equal((await qq("qq/poll", { sessionId })).state, "expired");
  const config = { ...reply, id: "channel", type: "qqBot" };
  const settings = {
    externalNotification: {
      delivery: {
        enable: true,
        sendWhenError: true,
        sendWhenComplete: true,
        sendWhenStopped: false,
      },
      configs: [config],
    },
  };
  assert.equal((await qq("test", { config })).success, true);
  await notifyRun({ settings }, "completed", ["task"]);
  await notifyRun({ settings }, "stopped", ["task"]);
  config.format = "markdown";
  await notifyRun({ settings }, "failed", ["task"]);
  config.enabled = false;
  await notifyRun({ settings }, "completed", ["task"]);
  assert.equal(sent.length, 3);
  assert.match(sent[1].content, /已完成/);
  assert.match(sent[2].markdown.content, /失败/);
});
test("track capture frees a late frame and returns fresh frames", async () => {
  let resolve,
    closed = false;
  globalThis.ImageCapture = class {
    grabFrame() {
      return new Promise((r) => {
        resolve = r;
      });
    }
  };
  try {
    const capture = trackFrame({}, 5);
    assert.equal(await capture, null);
    resolve({
      close() {
        closed = true;
      },
    });
    await Promise.resolve();
    assert.ok(closed);
    const next = trackFrame({}, 100);
    const bitmap = {};
    resolve(bitmap);
    assert.equal(await next, bitmap);
  } finally {
    delete globalThis.ImageCapture;
  }
});
