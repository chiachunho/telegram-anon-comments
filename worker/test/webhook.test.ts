import { describe, expect, it } from "vitest";
import { handleWebhook } from "../src/webhook";
import { Telegram } from "../src/telegram";
import { CHANNEL_ID, GROUP_ID, WEBHOOK_SECRET, fakeTelegram, makeEnv } from "./helpers";

const channel = { id: Number(CHANNEL_ID), type: "channel" };
const group = { id: GROUP_ID, type: "supergroup" };

function req(update: unknown, secret = WEBHOOK_SECRET) {
  return new Request("https://x/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
}

function autoForward(postId: number, groupMsgId: number, extra: object = {}) {
  return {
    message_id: groupMsgId,
    chat: group,
    sender_chat: channel,
    is_automatic_forward: true,
    forward_origin: { type: "channel", chat: channel, message_id: postId },
    ...extra,
  };
}

describe("webhook", () => {
  it("rejects bad secret", async () => {
    const { fetcher } = fakeTelegram();
    const res = await handleWebhook(req({ update_id: 1 }, "nope"), makeEnv(), new Telegram("t", fetcher));
    expect(res.status).toBe(403);
  });

  const COMMENT_BUTTON = { text: "匿名留言", url: "https://t.me/my_bot/comment?startapp=1111111111_10&mode=compact" };

  it("never touches the channel post; replies in the comments with the button", async () => {
    const env = makeEnv();
    const { calls, fetcher } = fakeTelegram();
    const tg = new Telegram("t", fetcher);
    // Channel posts themselves are left alone (keeps the native comments entry and count)
    await handleWebhook(req({ update_id: 1, channel_post: { message_id: 10, chat: channel, text: "hi" } }), env, tg);
    expect(calls).toHaveLength(0);

    await handleWebhook(req({ update_id: 2, message: autoForward(10, 500) }), env, tg);
    expect(JSON.parse(env.POSTS.store.get(`post:${CHANNEL_ID}:10`)!)).toEqual({ chat_id: GROUP_ID, message_id: 500 });
    expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
    expect(calls[0].body.chat_id).toBe(GROUP_ID);
    expect(calls[0].body.reply_parameters.message_id).toBe(500);
    expect(calls[0].body.reply_markup.inline_keyboard).toEqual([[COMMENT_BUTTON]]);
  });

  it("ignores forwards from other channels", async () => {
    const { calls, fetcher } = fakeTelegram();
    const tg = new Telegram("t", fetcher);
    await handleWebhook(req({ update_id: 3, message: { ...autoForward(3, 700), forward_origin: { type: "channel", chat: { id: -100999, type: "channel" }, message_id: 3 } } }), makeEnv(), tg);
    expect(calls).toHaveLength(0);
  });

  it("/enable removes buttons the old version added, keeping others", async () => {
    const env = makeEnv();
    const { calls, fetcher } = fakeTelegram((c) =>
      c.method === "getChatMember" ? { ok: true, result: { status: "administrator" } } : { ok: true, result: {} },
    );
    const old = {
      inline_keyboard: [
        [{ text: "官網", url: "https://example.com" }],
        [
          { text: "匿名留言", url: "https://t.me/my_bot/comment?startapp=5" },
          { text: "查看留言", url: "https://t.me/c/2222222222/300?thread=300" },
        ],
      ],
    };
    const msg = { message_id: 900, chat: group, from: { id: 7, is_bot: false }, text: "/enable", reply_to_message: autoForward(5, 300, { reply_markup: old }) };
    await handleWebhook(req({ update_id: 1, message: msg }), env, new Telegram("t", fetcher));
    const edit = calls.find((c) => c.method === "editMessageReplyMarkup")!.body;
    expect(edit.reply_markup.inline_keyboard).toEqual([[{ text: "官網", url: "https://example.com" }]]);
  });

  it("/enable clears the keyboard entirely when only our buttons were there", async () => {
    const env = makeEnv();
    const { calls, fetcher } = fakeTelegram((c) =>
      c.method === "getChatMember" ? { ok: true, result: { status: "administrator" } } : { ok: true, result: {} },
    );
    const old = { inline_keyboard: [[{ text: "匿名留言", url: "https://t.me/my_bot/comment?startapp=5" }]] };
    const msg = { message_id: 900, chat: group, from: { id: 7, is_bot: false }, text: "/enable", reply_to_message: autoForward(5, 300, { reply_markup: old }) };
    await handleWebhook(req({ update_id: 1, message: msg }), env, new Telegram("t", fetcher));
    const edit = calls.find((c) => c.method === "editMessageReplyMarkup")!.body;
    expect(edit).toEqual({ chat_id: CHANNEL_ID, message_id: 5 });
  });

  it("handles albums once and replies with a button in the group", async () => {
    const env = makeEnv();
    const { calls, fetcher } = fakeTelegram();
    const tg = new Telegram("t", fetcher);
    await handleWebhook(req({ update_id: 1, message: autoForward(20, 600, { media_group_id: "g1" }) }), env, tg);
    await handleWebhook(req({ update_id: 2, message: autoForward(21, 601, { media_group_id: "g1" }) }), env, tg);
    expect(env.POSTS.store.has(`post:${CHANNEL_ID}:20`)).toBe(true);
    expect(env.POSTS.store.has(`post:${CHANNEL_ID}:21`)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("sendMessage");
    expect(calls[0].body.reply_parameters.message_id).toBe(600);
    expect(calls[0].body.reply_markup.inline_keyboard[0][0].url).toBe("https://t.me/my_bot/comment?startapp=1111111111_20&mode=compact");
  });

  it("/enable lets an admin enable an old post", async () => {
    const env = makeEnv();
    const { calls, fetcher } = fakeTelegram((c) =>
      c.method === "getChatMember" ? { ok: true, result: { status: "administrator" } } : { ok: true, result: {} },
    );
    const msg = { message_id: 900, chat: group, from: { id: 7, is_bot: false }, text: "/enable", reply_to_message: autoForward(5, 300) };
    await handleWebhook(req({ update_id: 1, message: msg }), env, new Telegram("t", fetcher));
    expect(env.POSTS.store.has(`post:${CHANNEL_ID}:5`)).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(["getChatMember", "sendMessage", "deleteMessage"]);
  });

  it("/enable is ignored for non-admins", async () => {
    const env = makeEnv();
    const { fetcher } = fakeTelegram((c) =>
      c.method === "getChatMember" ? { ok: true, result: { status: "member" } } : { ok: true, result: {} },
    );
    const msg = { message_id: 900, chat: group, from: { id: 7, is_bot: false }, text: "/enable", reply_to_message: autoForward(5, 300) };
    await handleWebhook(req({ update_id: 1, message: msg }), env, new Telegram("t", fetcher));
    expect(env.POSTS.store.has(`post:${CHANNEL_ID}:5`)).toBe(false);
  });
});
