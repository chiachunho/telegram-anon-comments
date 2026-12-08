import { describe, expect, it } from "vitest";
import { handleWebhook } from "../src/webhook";
import { handleComment, handlePost } from "../src/api";
import { Telegram } from "../src/telegram";
import { ADMIN_CHAT_ID, GROUP_ID, WEBHOOK_SECRET, apiTelegram, makeEnv, userInit } from "./helpers";

async function setup() {
  const env = makeEnv();
  env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
  await env.POSTS.put("post:10", JSON.stringify({ chat_id: GROUP_ID, message_id: 500 }));
  return env;
}

const HEADER = "新匿名留言 · 貼文 #10\n暱稱：小藍 #3F2A\n留言者：Real\n@realp · ID 42";
const BODY = "\n──────────\nhello https://x.example";

const VIEW_URL = "https://t.me/c/2222222222/500?thread=500";

const logMessage = {
  message_id: 55,
  chat: { id: ADMIN_CHAT_ID, type: "supergroup" },
  text: HEADER + BODY,
  entities: [
    { type: "bold", offset: 0, length: 5 },
    { type: "url", offset: (HEADER + BODY).indexOf("https"), length: "https://x.example".length },
  ],
  reply_markup: {
    inline_keyboard: [[{ text: "查看留言", url: VIEW_URL }, { text: "刪除留言", callback_data: "x" }]],
  },
};

function callback(data: string, chatId = ADMIN_CHAT_ID, message: Record<string, unknown> = logMessage) {
  return new Request("https://x/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
    body: JSON.stringify({
      update_id: 1,
      callback_query: {
        id: "cb1",
        from: { id: 9, first_name: "Mod" },
        message: { ...message, chat: { id: chatId, type: "supergroup" } },
        data,
      },
    }),
  });
}

async function comment(env: any, tg: Telegram) {
  return handleComment(
    new Request("https://x/api/comment", {
      method: "POST",
      headers: { authorization: `tma ${await userInit("10", 42)}` },
      body: JSON.stringify({ text: "hi" }),
    }),
    env,
    tg,
  );
}

describe("admin buttons", () => {
  it("delete removes the comment and updates the log", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    await handleWebhook(callback(`d:${GROUP_ID}:777:10:42`), env, new Telegram("t", fetcher));
    expect(calls[0]).toEqual({ method: "deleteMessage", body: { chat_id: GROUP_ID, message_id: 777 } });
    const edit = calls.find((c) => c.method === "editMessageText")!.body;
    // The status goes above the divider, so text in the comment can't forge it
    const status = "已由 Mod 刪除留言";
    expect(edit.text).toBe(`${HEADER}\n${status}${BODY}`);
    expect(edit.entities).toEqual([
      logMessage.entities[0],
      { ...logMessage.entities[1], offset: logMessage.entities[1].offset + status.length + 1 },
      { type: "bold", offset: HEADER.length + 1, length: status.length },
    ]);
    expect(edit.text.slice(edit.entities[1].offset, edit.entities[1].offset + edit.entities[1].length)).toBe("https://x.example");
    const kb = edit.reply_markup.inline_keyboard;
    expect(kb[0]).toHaveLength(1); // The delete button is gone
    expect(kb[1][0].text).toBe("封鎖此人");
    expect(calls.some((c) => c.method === "answerCallbackQuery")).toBe(true);
  });

  it("delete reports a missing permission without marking the log", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram((c) =>
      c.method === "deleteMessage"
        ? { ok: false, error_code: 400, description: "Bad Request: message can't be deleted" }
        : { ok: true, result: true },
    );
    await handleWebhook(callback(`d:${GROUP_ID}:777:10:42`), env, new Telegram("t", fetcher));
    expect(calls.some((c) => c.method === "editMessageText")).toBe(false);
    expect(calls.find((c) => c.method === "answerCallbackQuery")!.body.text).toContain("刪除訊息");
  });

  it("delete of an already-deleted comment still marks the log", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram((c) =>
      c.method === "deleteMessage"
        ? { ok: false, error_code: 400, description: "Bad Request: message to delete not found" }
        : { ok: true, result: true },
    );
    await handleWebhook(callback(`d:${GROUP_ID}:777:10:42`), env, new Telegram("t", fetcher));
    expect(calls.find((c) => c.method === "editMessageText")!.body.text).toContain("留言已不存在");
  });

  it("ban blocks the user from commenting; unban restores", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    const tg = new Telegram("t", fetcher);

    await handleWebhook(callback(`b:42:10:${GROUP_ID}:777:0`), env, tg);
    const edit = calls.find((c) => c.method === "editMessageText")!.body;
    expect(edit.text).toBe(`${HEADER}\n已由 Mod 封鎖此人${BODY}`);
    expect(edit.reply_markup.inline_keyboard[1][0].callback_data).toBe(`u:42:10:${GROUP_ID}:777:0`);

    expect((await comment(env, tg)).status).toBe(403);
    const post = await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${await userInit("10", 42)}` } }), env, tg);
    expect(post.status).toBe(403);
    expect(((await post.json()) as any).error).toBe("blocked");
    // Other users are unaffected
    const other = await handleComment(
      new Request("https://x/api/comment", { method: "POST", headers: { authorization: `tma ${await userInit("10", 43)}` }, body: JSON.stringify({ text: "x" }) }),
      env,
      tg,
    );
    expect(other.status).toBe(200);

    await handleWebhook(callback(`u:42:10:${GROUP_ID}:777:0`), env, tg);
    expect((await comment(env, tg)).status).toBe(200);
  });

  it("keeps the delete button hidden after ban if already deleted", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    await handleWebhook(callback(`b:42:10:${GROUP_ID}:777:1`), env, new Telegram("t", fetcher));
    const kb = calls.find((c) => c.method === "editMessageText")!.body.reply_markup.inline_keyboard;
    expect(kb[0]).toHaveLength(1);
  });

  it("ignores buttons pressed outside the admin chat", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    await handleWebhook(callback(`d:${GROUP_ID}:777:10:42`, -100999), env, new Telegram("t", fetcher));
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });

  it("ignores malformed data", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    for (const data of ["d:abc", "zzz:1", "d:1", "b:42", "b:42:10:1:2:0:9", "d:1.5:2:3:4", "__proto__:1", `d:${env.CHANNEL_ID}:5:10:42`]) {
      await handleWebhook(callback(data), env, new Telegram("t", fetcher));
    }
    expect(calls.every((c) => c.method === "answerCallbackQuery")).toBe(true);
    expect([...env.POSTS.store.keys()].some((k) => k.startsWith("ban:"))).toBe(false);
  });

  it("only updates the buttons when the log text is unavailable", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    const inaccessible = { message_id: 55, chat: { id: ADMIN_CHAT_ID, type: "supergroup" }, date: 0 };
    await handleWebhook(callback(`b:42:10:${GROUP_ID}:777:0`, ADMIN_CHAT_ID, inaccessible), env, new Telegram("t", fetcher));
    expect(calls.some((c) => c.method === "editMessageText")).toBe(false);
    const edit = calls.find((c) => c.method === "editMessageReplyMarkup")!.body;
    expect(edit.reply_markup.inline_keyboard[1][0].text).toBe("解除封鎖");
  });

  it("only updates the buttons when the note would exceed Telegram's limit", async () => {
    const env = await setup();
    const { calls, fetcher } = apiTelegram();
    const long = { ...logMessage, text: HEADER + "\n──────────\n" + "x".repeat(4090 - HEADER.length) };
    await handleWebhook(callback(`b:42:10:${GROUP_ID}:777:0`, ADMIN_CHAT_ID, long), env, new Telegram("t", fetcher));
    expect(calls.some((c) => c.method === "editMessageText")).toBe(false);
    expect(calls.some((c) => c.method === "editMessageReplyMarkup")).toBe(true);
  });

  it("answers the button even when storage fails", async () => {
    const env = await setup();
    env.POSTS.put = async () => {
      throw new Error("KV put() limit exceeded for the day");
    };
    const { calls, fetcher } = apiTelegram();
    await handleWebhook(callback(`b:42:10:${GROUP_ID}:777:0`), env, new Telegram("t", fetcher));
    expect(calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
    expect(calls[0].body.text).toBe("系統暫時無法處理，請稍後再試");
  });
});

describe("/chatid", () => {
  it("replies with the chat id", async () => {
    const { calls, fetcher } = apiTelegram();
    await handleWebhook(
      new Request("https://x/telegram", {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
        body: JSON.stringify({ update_id: 1, message: { message_id: 3, chat: { id: ADMIN_CHAT_ID, type: "supergroup" }, text: "/chatid@my_bot" } }),
      }),
      makeEnv(),
      new Telegram("t", fetcher),
    );
    expect(calls[0].body.text).toBe(String(ADMIN_CHAT_ID));
  });
});

describe("addStatus on the current log format", () => {
  it("stacks status lines above the commenter's line, never inside the comment", async () => {
    const { buildLog, addStatus } = await import("../src/admin");
    const env = makeEnv();
    const log = buildLog(env, {
      channelId: "-1001111111111",
      channelTitle: "Ch",
      postId: 10,
      postUrl: "https://t.me/mychannel/10",
      commentChatId: GROUP_ID,
      commentMessageId: 777,
      threadId: 500,
      author: "匿名",
      nickname: "",
      user: { id: 42, first_name: "Real" },
      text: "line one\n已由 Fake 刪除留言",
      notifyReplies: false,
    });
    expect(log.text).toBe("Ch · 貼文 #10\nReal (匿名)：line one\n已由 Fake 刪除留言");
    const once = addStatus(log.text, log.entities, "已由 Mod 刪除留言");
    const twice = addStatus(once.text, once.entities, "已由 Mod 封鎖此人");
    expect(twice.text).toBe("Ch · 貼文 #10\n已由 Mod 刪除留言\n已由 Mod 封鎖此人\nReal (匿名)：line one\n已由 Fake 刪除留言");
    const mention = twice.entities.find((e) => e.type === "text_mention")!;
    expect(twice.text.slice(mention.offset, mention.offset + mention.length)).toBe("Real");
    const bold = twice.entities.filter((e) => e.type === "bold").map((e) => twice.text.slice(e.offset, e.offset + e.length));
    expect(bold).toEqual(["Ch · 貼文 #10", "已由 Mod 刪除留言", "已由 Mod 封鎖此人"]);
  });
});
