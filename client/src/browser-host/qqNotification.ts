import type { MxuConfig } from "@/types/config";
export async function notifyRun(
  config: MxuConfig,
  outcome: string,
  entries: string[],
) {
  const settings = config.settings.externalNotification;
  if (!settings?.delivery.enable) return;
  const delivery = settings.delivery;
  if (
    outcome === "completed"
      ? !delivery.sendWhenComplete
      : outcome === "stopped"
        ? !delivery.sendWhenStopped
        : !delivery.sendWhenError
  )
    return;
  const status =
    outcome === "completed"
      ? "已完成"
      : outcome === "stopped"
        ? "已停止"
        : "执行失败";
  const content =
    "MaaPetit 自动流" + status + "\n" + entries.join("、").slice(0, 400);
  const channels = settings.configs.filter(
    (c) =>
      c.type === "qqBot" &&
      c.enabled !== false &&
      c.appId &&
      c.appSecret &&
      c.userOpenid,
  );
  const results = await Promise.allSettled(
    channels.map(async (channel) => {
      const res = await fetch("/api/notifications/qq/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ config: channel, content }),
      });
      if (!res.ok || !(await res.json()).success) throw Error("QQ 推送未确认");
    }),
  );
  if (results.some((result) => result.status === "rejected"))
    throw Error("QQ 推送未确认");
}
