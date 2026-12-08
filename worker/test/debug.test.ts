import { describe, expect, it } from "vitest";
import { handleDebug, handleDebugPosts } from "../src/debug";
import { Telegram } from "../src/telegram";
import { ADMIN_CHAT_ID, CHANNEL_ID, GROUP_ID, fakeTelegram, makeEnv } from "./helpers";

const BOT_ID = 999;

function healthyTelegram(over: Record<string, unknown> = {}) {
  return fakeTelegram(({ method, body }) => {
    if (method in over) return over[method];
    switch (method) {
      case "getMe":
        return { ok: true, result: { id: BOT_ID, username: "my_bot" } };
      case "getWebhookInfo":
        return {
          ok: true,
          result: { url: "https://w.example/telegram", pending_update_count: 0, allowed_updates: ["message", "callback_query"] },
        };
      case "getChat":
        return String(body.chat_id) === CHANNEL_ID
          ? { ok: true, result: { id: Number(CHANNEL_ID), type: "channel", title: "C", linked_chat_id: GROUP_ID } }
          : { ok: true, result: { id: Number(body.chat_id), type: "supergroup", title: "Admins" } };
      case "getChatMember":
        return String(body.chat_id) === CHANNEL_ID
          ? { ok: true, result: { status: "administrator", can_edit_messages: true } }
          : { ok: true, result: { status: "administrator", can_delete_messages: true } };
    }
    return { ok: true, result: {} };
  });
}

function env(extra: Record<string, string> = {}) {
  const e = makeEnv();
  e.DEBUG_TOKEN = "dbg";
  e.MINI_APP_LINK = "https://t.me/my_bot/comment";
  Object.assign(e, extra);
  return e;
}

const req = (token?: string) =>
  new Request("https://w.example/debug/health", { headers: token ? { "x-debug-token": token } : {} });

describe("/debug/health", () => {
  it("is hidden without DEBUG_TOKEN or with a wrong token", async () => {
    const tg = new Telegram("t", healthyTelegram().fetcher);
    const off = makeEnv();
    expect((await handleDebug(req("dbg"), off, tg)).status).toBe(404);
    expect((await handleDebug(req(), env(), tg)).status).toBe(404);
    expect((await handleDebug(req("nope"), env(), tg)).status).toBe(404);
  });

  it("reports a healthy setup", async () => {
    const res = await handleDebug(req("dbg"), env({ ADMIN_CHAT_ID: String(ADMIN_CHAT_ID) }), new Telegram("t", healthyTelegram().fetcher));
    const body: any = await res.json();
    expect(body.checks.filter((c: any) => !c.ok)).toEqual([]);
    expect(res.status).toBe(200);
    // Must not leak the bot token
    expect(JSON.stringify(body)).not.toContain("TEST-TOKEN");
  });

  it("flags common misconfigurations", async () => {
    const tg = new Telegram(
      "t",
      healthyTelegram({
        getWebhookInfo: { ok: true, result: { url: "https://old.example/telegram", pending_update_count: 50, allowed_updates: ["message"], last_error_message: "Wrong response from the webhook: 403 Forbidden" } },
        getChatMember: { ok: true, result: { status: "member" } },
      }).fetcher,
    );
    const res = await handleDebug(req("dbg"), env({ ADMIN_CHAT_ID: String(GROUP_ID), MINI_APP_LINK: "https://t.me/other_bot/comment" }), tg);
    expect(res.status).toBe(500);
    const failed = ((await res.json()) as any).checks.filter((c: any) => !c.ok).map((c: any) => c.name);
    expect(failed).toEqual(
      expect.arrayContaining([
        "webhook points to this Worker",
        "webhook allowed_updates",
        "webhook has no backlog",
        "webhook has no recent errors",
        "bot is a channel admin that can edit messages",
        "bot is a discussion group admin",
        "ADMIN_CHAT_ID is not a channel or discussion group",
        "MINI_APP_LINK points to this bot's Mini App",
      ]),
    );
  });

  it("reports an invalid bot token", async () => {
    const tg = new Telegram("t", fakeTelegram(() => ({ ok: false, error_code: 401, description: "Unauthorized" })).fetcher);
    const body: any = await (await handleDebug(req("dbg"), env(), tg)).json();
    expect(body.checks[0]).toMatchObject({ name: "bot token is valid", ok: false });
  });
});

describe("/debug/posts", () => {
  it("lists post mappings only with the debug token", async () => {
    const e = env();
    await e.POSTS.put("post:-100123:7", JSON.stringify({ chat_id: -100456, message_id: 9 }));
    await e.POSTS.put("rl:abc", "1");
    expect((await handleDebugPosts(new Request("https://w.example/debug/posts"), e)).status).toBe(404);
    const body: any = await (await handleDebugPosts(req("dbg"), e)).json();
    expect(body.posts).toEqual([{ key: "post:-100123:7", ref: { chat_id: -100456, message_id: 9 } }]);
  });
});
