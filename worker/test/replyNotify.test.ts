import { describe, expect, it } from "vitest";
import { handleComment } from "../src/api";
import { handleWebhook } from "../src/webhook";
import { Telegram } from "../src/telegram";
import { decryptSubscription, replyKey, retentionSeconds } from "../src/replyNotify";
import { ADMIN_CHAT_ID, Call, GROUP_ID, WEBHOOK_SECRET, apiTelegram, fakeTelegram, makeEnv, userInit, userInitWith } from "./helpers";

const BOT_ID = 123456;
const COMMENT_ID = 777;
const group = { id: GROUP_ID, type: "supergroup", title: "Discussion" };

async function seeded() {
  const env = makeEnv();
  await env.POSTS.put("post:10", JSON.stringify({ chat_id: GROUP_ID, message_id: 500 }));
  return env;
}

async function comment(env: ReturnType<typeof makeEnv>, notifyReplies?: unknown, lang = "zh-TW") {
  const { calls, fetcher } = apiTelegram();
  const res = await handleComment(
    new Request("https://x/api/comment", {
      method: "POST",
      headers: { authorization: `tma ${await userInit("10")}`, "content-type": "application/json", "accept-language": lang },
      body: JSON.stringify({ text: "hello", notifyReplies }),
    }),
    env,
    new Telegram("t", fetcher),
  );
  return { res, calls };
}

function webhook(message: unknown) {
  return new Request("https://x/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 1, message }),
  });
}

function replyTo(messageId: number, extra: Record<string, unknown> = {}) {
  return {
    message_id: 900,
    chat: group,
    from: { id: 7, first_name: "Amy", last_name: "Lin" },
    text: "I agree",
    message_thread_id: 500,
    reply_to_message: { message_id: messageId, chat: group, from: { id: BOT_ID, is_bot: true }, text: "匿名\nhello" },
    ...extra,
  };
}

describe("reply notifications: recording", () => {
  it("records nothing unless the commenter opts in", async () => {
    for (const value of [undefined, false, "true", 1]) {
      const env = await seeded();
      const { res } = await comment(env, value);
      expect(((await res.json()) as { notifyReplies: boolean }).notifyReplies).toBe(false);
      expect([...env.POSTS.store.keys()].some((k) => k.startsWith("reply:"))).toBe(false);
    }
  });

  it("stores an encrypted record keyed by the comment's message", async () => {
    const env = await seeded();
    const { res } = await comment(env, true, "en");
    expect(((await res.json()) as { notifyReplies: boolean }).notifyReplies).toBe(true);
    const raw = env.POSTS.store.get(replyKey(GROUP_ID, COMMENT_ID))!;
    expect(raw).toBeTruthy();
    expect(raw).not.toContain("42");
    expect(await decryptSubscription(env, raw)).toEqual({ u: 42, l: "en", t: 500 });
  });

  it("expires after 30 days by default, or REPLY_NOTIFY_RETENTION_DAYS; 0 keeps it forever", async () => {
    const env = await seeded();
    await comment(env, true);
    expect(env.POSTS.ttls.get(replyKey(GROUP_ID, COMMENT_ID))).toBe(30 * 86400);

    const days = (v: string) => retentionSeconds({ ...env, REPLY_NOTIFY_RETENTION_DAYS: v });
    expect(days("")).toBe(30 * 86400);
    expect(days("7")).toBe(7 * 86400);
    expect(days("abc")).toBe(30 * 86400);
    expect(days("-1")).toBe(30 * 86400);
    expect(days("0.0001")).toBe(60);
    expect(days("0")).toBeNull();

    const forever = await seeded();
    forever.REPLY_NOTIFY_RETENTION_DAYS = "0";
    await comment(forever, true);
    expect(forever.POSTS.ttls.get(replyKey(GROUP_ID, COMMENT_ID))).toBeUndefined();
  });

  it("records nothing when REPLY_NOTIFICATIONS is off", async () => {
    const env = await seeded();
    env.REPLY_NOTIFICATIONS = "off";
    const { res } = await comment(env, true);
    expect(((await res.json()) as { notifyReplies: boolean }).notifyReplies).toBe(false);
    expect(env.POSTS.store.has(replyKey(GROUP_ID, COMMENT_ID))).toBe(false);
  });
});

describe("reply notifications: sending", () => {
  async function subscribed(lang = "zh-TW") {
    const env = await seeded();
    await comment(env, true, lang);
    return env;
  }

  it("messages the commenter with a quote and a link to the reply", async () => {
    const env = await subscribed();
    const { calls, fetcher } = fakeTelegram();
    await handleWebhook(webhook(replyTo(COMMENT_ID)), env, new Telegram("t", fetcher));
    expect(calls).toHaveLength(1);
    const body = calls[0].body;
    expect(calls[0].method).toBe("sendMessage");
    expect(body.chat_id).toBe(42);
    expect(body.text).toBe("Amy Lin 回覆了你的匿名留言：\n\nI agree");
    expect(body.parse_mode).toBeUndefined();
    expect(body.reply_markup.inline_keyboard).toEqual([[{ text: "查看回覆", url: "https://t.me/c/2222222222/900?thread=500" }]]);
  });

  it("uses the commenter's language and names a channel or group that replied", async () => {
    const env = await subscribed("en");
    const { calls, fetcher } = fakeTelegram();
    const msg = replyTo(COMMENT_ID, { sender_chat: { id: -100555, type: "channel", title: "Other channel" }, text: undefined, caption: "photo!" });
    await handleWebhook(webhook(msg), env, new Telegram("t", fetcher));
    expect(calls[0].body.text).toBe("Other channel replied to your anonymous comment:\n\nphoto!");
    expect(calls[0].body.reply_markup.inline_keyboard[0][0].text).toBe("View reply");
  });

  it("ignores replies to other messages, the commenter's own replies, and replies when turned off", async () => {
    const env = await subscribed();
    const { calls, fetcher } = fakeTelegram();
    const tg = new Telegram("t", fetcher);
    // A comment nobody subscribed to
    await handleWebhook(webhook(replyTo(778)), env, tg);
    // A reply to a message the bot did not send
    await handleWebhook(webhook({ ...replyTo(COMMENT_ID), reply_to_message: { message_id: COMMENT_ID, chat: group, from: { id: 8 } } }), env, tg);
    // The commenter replying under their own comment
    await handleWebhook(webhook(replyTo(COMMENT_ID, { from: { id: 42, first_name: "Me" } })), env, tg);
    env.REPLY_NOTIFICATIONS = "off";
    await handleWebhook(webhook(replyTo(COMMENT_ID)), env, tg);
    expect(calls).toHaveLength(0);
  });

  it("forgets the record when the commenter can't be messaged", async () => {
    const env = await subscribed();
    const { fetcher } = fakeTelegram(() => ({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }));
    await handleWebhook(webhook(replyTo(COMMENT_ID)), env, new Telegram("t", fetcher));
    expect(env.POSTS.store.has(replyKey(GROUP_ID, COMMENT_ID))).toBe(false);
  });

  it("keeps the record on temporary errors", async () => {
    const env = await subscribed();
    const { fetcher } = fakeTelegram(() => ({ ok: false, error_code: 429, description: "Too Many Requests: retry after 5" }));
    await handleWebhook(webhook(replyTo(COMMENT_ID)), env, new Telegram("t", fetcher));
    expect(env.POSTS.store.has(replyKey(GROUP_ID, COMMENT_ID))).toBe(true);
  });

  it("deleting the comment from the admin log forgets the record", async () => {
    const env = await subscribed();
    env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
    const { fetcher } = fakeTelegram((c: Call) => (c.method === "deleteMessage" ? { ok: true, result: true } : { ok: true, result: {} }));
    const req = new Request("https://x/telegram", {
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
      body: JSON.stringify({
        update_id: 2,
        callback_query: {
          id: "cb",
          from: { id: 9, first_name: "Mod" },
          data: `d:${GROUP_ID}:${COMMENT_ID}:10:42`,
          message: { message_id: 55, chat: { id: ADMIN_CHAT_ID, type: "supergroup" }, text: "log" },
        },
      }),
    });
    await handleWebhook(req, env, new Telegram("t", fetcher));
    expect(env.POSTS.store.has(replyKey(GROUP_ID, COMMENT_ID))).toBe(false);
  });
});

describe("reply notifications: admin log", () => {
  async function logText(notifyReplies: boolean, user: Record<string, unknown> = { id: 42, first_name: "Real" }) {
    const env = await seeded();
    env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
    const { calls, fetcher } = apiTelegram();
    await handleComment(
      new Request("https://x/api/comment", {
        method: "POST",
        headers: { authorization: `tma ${await userInitWith("10", user)}`, "content-type": "application/json" },
        body: JSON.stringify({ text: "hello", notifyReplies }),
      }),
      env,
      new Telegram("t", fetcher),
    );
    return calls.find((c) => c.body.chat_id === String(ADMIN_CHAT_ID))!.body.text as string;
  }

  it("marks comments whose author asked for reply DMs, and only those", async () => {
    expect(await logText(true)).toBe("貼文 #10 · 匿名 · 🔔 回覆通知\nReal · ID 42\n──────────\nhello");
    expect(await logText(false)).toBe("貼文 #10 · 匿名\nReal · ID 42\n──────────\nhello");
  });
});
