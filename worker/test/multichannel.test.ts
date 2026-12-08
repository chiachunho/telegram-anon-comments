import { describe, expect, it } from "vitest";
import { handleWebhook } from "../src/webhook";
import { handleComment, handlePost } from "../src/api";
import { handleDebug } from "../src/debug";
import { parseStartParam } from "../src/env";
import { Telegram } from "../src/telegram";
import { ADMIN_CHAT_ID, CHANNEL_ID, GROUP_ID, WEBHOOK_SECRET, apiTelegram, fakeTelegram, makeEnv, signInitData } from "./helpers";

const PROD = CHANNEL_ID; // -1001111111111
const TEST = "-1004444444444";
const TEST_GROUP = -1005555555555;

function multiEnv() {
  const env = makeEnv();
  env.CHANNEL_ID = `${PROD}, ${TEST}`;
  return env;
}

function hook(update: unknown) {
  return new Request("https://x/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
    body: JSON.stringify({ update_id: 1, ...(update as object) }),
  });
}

const testChannel = { id: Number(TEST), type: "channel" };
const forward = (channel: { id: number }, postId: number, groupId: number, msgId: number) => ({
  message_id: msgId,
  chat: { id: groupId, type: "supergroup" },
  is_automatic_forward: true,
  forward_origin: { type: "channel", chat: channel, message_id: postId },
});

async function init(startParam: string, userId = 42) {
  return signInitData({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id: userId, first_name: "U" }),
    start_param: startParam,
  });
}

describe("multiple channels", () => {
  it("parses start params for every configured channel and rejects others", () => {
    const env = multiEnv();
    expect(parseStartParam(env, "1111111111_5")).toEqual({ channelId: PROD, postId: 5 });
    expect(parseStartParam(env, "4444444444_5")).toEqual({ channelId: TEST, postId: 5 });
    expect(parseStartParam(env, "9999999999_5")).toBeNull();
    // Old format has only the post ID → primary channel (the first)
    expect(parseStartParam(env, "5")).toEqual({ channelId: PROD, postId: 5 });
    expect(parseStartParam(env, "abc")).toBeNull();
  });

  it("replies with the button in the test channel's discussion group", async () => {
    const { calls, fetcher } = fakeTelegram();
    await handleWebhook(hook({ message: forward(testChannel, 7, TEST_GROUP, 200) }), multiEnv(), new Telegram("t", fetcher));
    expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
    expect(calls[0].body.chat_id).toBe(TEST_GROUP);
    expect(calls[0].body.reply_markup.inline_keyboard).toEqual([[{ text: "匿名留言", url: "https://t.me/my_bot/comment?startapp=4444444444_7&mode=compact" }]]);
  });

  it("keeps the same post id in different channels apart", async () => {
    const env = multiEnv();
    const tg = new Telegram("t", fakeTelegram().fetcher);
    await handleWebhook(hook({ message: forward({ id: Number(PROD) }, 7, GROUP_ID, 100) }), env, tg);
    await handleWebhook(hook({ message: forward(testChannel, 7, TEST_GROUP, 200) }), env, tg);
    expect(JSON.parse(env.POSTS.store.get(`post:${PROD}:7`)!)).toEqual({ chat_id: GROUP_ID, message_id: 100 });
    expect(JSON.parse(env.POSTS.store.get(`post:${TEST}:7`)!)).toEqual({ chat_id: TEST_GROUP, message_id: 200 });
  });

  it("posts a comment into the right discussion group", async () => {
    const env = multiEnv();
    env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
    await env.POSTS.put(`post:${PROD}:7`, JSON.stringify({ chat_id: GROUP_ID, message_id: 100 }));
    await env.POSTS.put(`post:${TEST}:7`, JSON.stringify({ chat_id: TEST_GROUP, message_id: 200 }));
    const { calls, fetcher } = apiTelegram();
    const res = await handleComment(
      new Request("https://x/api/comment", { method: "POST", headers: { authorization: `tma ${await init("4444444444_7")}` }, body: JSON.stringify({ text: "hi" }) }),
      env,
      new Telegram("t", fetcher),
    );
    expect(res.status).toBe(200);
    // CHANNEL_USERNAME applies only to the primary channel
    expect(((await res.json()) as any).postUrl).toBe("https://t.me/c/4444444444/7");
    expect(calls[0].body.chat_id).toBe(TEST_GROUP);
    expect(calls[0].body.reply_parameters.message_id).toBe(200);
    // The log names the channel, and "查看留言" (View comments) links to the test channel
    const log = calls[1].body;
    expect(log.text).toContain(`頻道 ${TEST} · 貼文 #7`);
    expect(log.reply_markup.inline_keyboard[0][0].url).toBe("https://t.me/c/5555555555/200?thread=200");
  });

  it("primary channel still links via CHANNEL_USERNAME and reads legacy keys", async () => {
    const env = multiEnv();
    await env.POSTS.put("post:7", JSON.stringify({ chat_id: GROUP_ID, message_id: 100 }));
    const res = await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${await init("7")}` } }), env, new Telegram("t", apiTelegram().fetcher));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).postUrl).toBe("https://t.me/mychannel/7");
    // Old keys don't belong to the test channel
    const other = await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${await init("4444444444_7")}` } }), env, new Telegram("t", apiTelegram().fetcher));
    expect(other.status).toBe(404);
  });

  it("/enable checks admin rights on the post's own channel", async () => {
    const env = multiEnv();
    const asked: string[] = [];
    const { fetcher } = fakeTelegram((c) => {
      if (c.method === "getChatMember") {
        asked.push(String(c.body.chat_id));
        return { ok: true, result: { status: "administrator" } };
      }
      return { ok: true, result: { message_id: 1 } };
    });
    const msg = {
      message_id: 900,
      chat: { id: TEST_GROUP, type: "supergroup" },
      from: { id: 7, is_bot: false },
      text: "/enable",
      reply_to_message: forward(testChannel, 3, TEST_GROUP, 300),
    };
    await handleWebhook(hook({ message: msg }), env, new Telegram("t", fetcher));
    expect(asked).toEqual([TEST]);
    expect(env.POSTS.store.has(`post:${TEST}:3`)).toBe(true);
  });

  it("health check covers every channel", async () => {
    const env = multiEnv();
    env.DEBUG_TOKEN = "dbg";
    const { fetcher } = fakeTelegram(({ method, body }) => {
      if (method === "getMe") return { ok: true, result: { id: 1, username: "my_bot" } };
      if (method === "getChat") return { ok: true, result: { id: body.chat_id, type: "channel", linked_chat_id: -1 } };
      return { ok: true, result: {} };
    });
    const res = await handleDebug(new Request("https://x/debug/health", { headers: { "x-debug-token": "dbg" } }), env, new Telegram("t", fetcher));
    const names = ((await res.json()) as any).checks.map((c: any) => c.name);
    expect(names).toContain(`[${PROD}] CHANNEL_ID is a channel`);
    expect(names).toContain(`[${TEST}] CHANNEL_ID is a channel`);
  });
});
