import { describe, expect, it } from "vitest";
import { formatComment, handleComment, handlePost } from "../src/api";
import { Telegram } from "../src/telegram";
import { ADMIN_CHAT_ID, GROUP_ID, fakeTelegram, makeEnv, userInit, userInitWith } from "./helpers";
import { userTag } from "../src/identity";

async function seeded() {
  const env = makeEnv();
  await env.POSTS.put("post:10", JSON.stringify({ chat_id: GROUP_ID, message_id: 500 }));
  return env;
}

async function commentReq(text: unknown, init?: string) {
  return new Request("https://x/api/comment", {
    method: "POST",
    headers: { authorization: `tma ${init ?? (await userInit("10"))}`, "content-type": "application/json" },
    body: JSON.stringify({ text }),
  });
}

describe("GET /api/post", () => {
  it("returns post info", async () => {
    const res = await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${await userInit("10")}` } }), await seeded());
    const env = await seeded();
    expect(await res.json()).toEqual({
      ok: true,
      postId: 10,
      postUrl: "https://t.me/mychannel/10",
      maxLength: 20,
      tag: await userTag(env, 42),
      nicknameMax: 16,
      anonymousName: "匿名",
      adminCanSee: false,
    });
  });

  it("401 without initData, 400 without start_param, 404 for unknown post", async () => {
    const env = await seeded();
    expect((await handlePost(new Request("https://x/api/post"), env)).status).toBe(401);
    const noStart = await userInit(undefined);
    expect((await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${noStart}` } }), env)).status).toBe(400);
    const unknown = await userInit("99");
    expect((await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${unknown}` } }), env)).status).toBe(404);
  });
});

describe("POST /api/comment", () => {
  it("sends a plain-text reply to the discussion message", async () => {
    const env = await seeded();
    const { calls, fetcher } = fakeTelegram();
    const res = await handleComment(await commentReq("  *hello* <b>  "), env, new Telegram("t", fetcher));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("sendMessage");
    expect(calls[0].body.chat_id).toBe(GROUP_ID);
    expect(calls[0].body.text).toBe("匿名\n*hello* <b>");
    expect(calls[0].body.entities).toEqual([{ type: "bold", offset: 0, length: 2 }]);
    expect(calls[0].body.parse_mode).toBeUndefined();
    expect(calls[0].body.reply_parameters.message_id).toBe(500);
    // The raw user id is not stored
    expect([...env.POSTS.store.keys()].some((k) => k.includes("42"))).toBe(false);
  });

  it("validates text", async () => {
    const env = await seeded();
    const tg = new Telegram("t", fakeTelegram().fetcher);
    expect((await handleComment(await commentReq("   "), env, tg)).status).toBe(400);
    expect((await handleComment(await commentReq(123), env, tg)).status).toBe(400);
    expect((await handleComment(await commentReq("x".repeat(21)), env, tg)).status).toBe(400);
    // Length is counted in characters (code points)
    expect((await handleComment(await commentReq("😀".repeat(20)), env, tg)).status).toBe(200);
  });

  it("rate limits per user", async () => {
    const env = await seeded();
    const tg = new Telegram("t", fakeTelegram().fetcher);
    expect((await handleComment(await commentReq("one"), env, tg)).status).toBe(200);
    expect((await handleComment(await commentReq("two"), env, tg)).status).toBe(429);
    const other = await userInit("10", 43);
    expect((await handleComment(await commentReq("three", other), env, tg)).status).toBe(200);
  });

  it("returns 410 and forgets the post when the discussion message is gone", async () => {
    const env = await seeded();
    const { fetcher } = fakeTelegram(() => ({ ok: false, error_code: 400, description: "Bad Request: message to be replied not found" }));
    const res = await handleComment(await commentReq("hi"), env, new Telegram("t", fetcher));
    expect(res.status).toBe(410);
    expect(env.POSTS.store.has("post:10")).toBe(false);
  });

  it("does not consume the rate limit when Telegram fails", async () => {
    const env = await seeded();
    let fail = true;
    const { fetcher } = fakeTelegram(() => (fail ? { ok: false, error_code: 500, description: "oops" } : { ok: true, result: {} }));
    const tg = new Telegram("t", fetcher);
    expect((await handleComment(await commentReq("hi"), env, tg)).status).toBe(502);
    fail = false;
    expect((await handleComment(await commentReq("hi"), env, tg)).status).toBe(200);
  });
});

describe("formatComment", () => {
  it("bolds the author using UTF-16 offsets", () => {
    const r = formatComment("小藍😀 #3F2A", "hi");
    expect(r.text).toBe("小藍😀 #3F2A\nhi");
    // 😀 takes 2 UTF-16 units
    expect(r.entities).toEqual([{ type: "bold", offset: 0, length: 10 }]);
  });
});

async function nickReq(text: string, nickname: unknown, init?: string) {
  return new Request("https://x/api/comment", {
    method: "POST",
    headers: { authorization: `tma ${init ?? (await userInit("10"))}`, "content-type": "application/json" },
    body: JSON.stringify({ text, nickname }),
  });
}

function getPost(init: string) {
  return new Request("https://x/api/post", { headers: { authorization: `tma ${init}` } });
}

describe("nicknames", () => {
  it("shows nickname + tag in bold and returns the normalized nickname", async () => {
    const env = await seeded();
    const { calls, fetcher } = fakeTelegram();
    const tag = await userTag(env, 42);
    const res = await handleComment(await nickReq("hi", "  小藍  "), env, new Telegram("t", fetcher));
    expect(res.status).toBe(200);
    expect(calls[0].body.text).toBe(`小藍 #${tag}\nhi`);
    expect(calls[0].body.entities).toEqual([{ type: "bold", offset: 0, length: `小藍 #${tag}`.length }]);
    const body: any = await res.json();
    expect(body.nickname).toBe("小藍");
    expect(body.threadUrl).toBe("https://t.me/c/2222222222/500?thread=500");
    expect(body.author).toBe(`小藍 #${tag}`);
  });

  it("does not store nicknames or raw user ids on the server", async () => {
    const env = await seeded();
    // Use a long ID that can't happen to appear in a hash or timestamp (a short "42" could be part of a timestamp or hex)
    const userId = 987654321987;
    const res = await handleComment(await nickReq("hi", "小藍", await userInit("10", userId)), env, new Telegram("t", fakeTelegram().fetcher));
    expect(res.status).toBe(200);
    const entries = [...env.POSTS.store.entries()];
    expect(entries.some(([k, v]) => k.includes("小藍") || v.includes("小藍"))).toBe(false);
    expect(entries.some(([k, v]) => k.includes(String(userId)) || v.includes(String(userId)))).toBe(false);
  });

  it("different users get different tags", async () => {
    const env = makeEnv();
    expect(await userTag(env, 42)).not.toBe(await userTag(env, 43));
    expect(await userTag(env, 42)).toMatch(/^[0-9A-F]{4}$/);
  });

  it("rejects invalid nicknames without sending", async () => {
    const env = await seeded();
    const { calls, fetcher } = fakeTelegram();
    const res = await handleComment(await nickReq("hi", "管理員"), env, new Telegram("t", fetcher));
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("admin log", () => {
  async function adminEnv() {
    const env = await seeded();
    env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
    return env;
  }

  it("is not sent when ADMIN_CHAT_ID is unset", async () => {
    const env = await seeded();
    const { calls, fetcher } = fakeTelegram();
    await handleComment(await commentReq("hi"), env, new Telegram("t", fetcher));
    expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
  });

  it("records the real account with delete / ban buttons", async () => {
    const env = await adminEnv();
    const { calls, fetcher } = fakeTelegram();
    const init = await userInitWith("10", { id: 42, first_name: "Real", last_name: "Person", username: "realp" });
    await handleComment(await nickReq("hello", "小藍", init), env, new Telegram("t", fetcher));
    expect(calls).toHaveLength(2);
    const log = calls[1].body;
    expect(log.chat_id).toBe(String(ADMIN_CHAT_ID));
    expect(log.text).toContain("貼文 #10");
    expect(log.text).toContain(`暱稱：小藍 #${await userTag(env, 42)}`);
    expect(log.text).toContain("留言者：Real Person");
    expect(log.text).toContain("@realp · ID 42");
    expect(log.text.endsWith("hello")).toBe(true);
    expect(log.parse_mode).toBeUndefined();
    const kb = log.reply_markup.inline_keyboard;
    expect(kb[0][0]).toEqual({ text: "查看留言", url: "https://t.me/c/2222222222/500?thread=500" });
    expect(kb[0][1].callback_data).toBe(`d:${GROUP_ID}:777:10:42`);
    expect(kb[1][0].callback_data).toBe(`b:42:10:${GROUP_ID}:777:0`);
    for (const b of kb.flat()) if (b.callback_data) expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
  });

  it("a failing admin log does not fail the comment", async () => {
    const env = await adminEnv();
    const { fetcher } = fakeTelegram((c) =>
      c.body.chat_id === String(ADMIN_CHAT_ID) ? { ok: false, error_code: 403, description: "Forbidden" } : { ok: true, result: { message_id: 1 } },
    );
    expect((await handleComment(await commentReq("hi"), env, new Telegram("t", fetcher))).status).toBe(200);
  });

  it("refuses to post the log into the discussion group or the channel", async () => {
    for (const id of [String(GROUP_ID), "-1001111111111"]) {
      const env = await seeded();
      env.ADMIN_CHAT_ID = id;
      const { calls, fetcher } = fakeTelegram();
      expect((await handleComment(await commentReq("hi"), env, new Telegram("t", fetcher))).status).toBe(200);
      expect(calls.map((c) => c.method)).toEqual(["sendMessage"]);
    }
  });

  it("truncates long comments so the log fits Telegram's limit", async () => {
    const env = await adminEnv();
    env.MAX_LENGTH = "4000";
    const { calls, fetcher } = fakeTelegram();
    const init = await userInitWith("10", { id: 42, first_name: "名".repeat(64), last_name: "姓".repeat(64), username: "u".repeat(32) });
    await handleComment(await nickReq("😀".repeat(2000), "小藍", init), env, new Telegram("t", fetcher));
    const log = calls[1].body.text as string;
    expect(log.length).toBeLessThanOrEqual(3600);
    expect(log.endsWith("😀…")).toBe(true);
  });

  it("GET /api/post tells the page that admins can see identities", async () => {
    const env = await adminEnv();
    const info: any = await (await handlePost(getPost(await userInit("10")), env)).json();
    expect(info.adminCanSee).toBe(true);
  });
});
