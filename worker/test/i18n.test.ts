import { describe, expect, it } from "vitest";
import { matchLocale, parseAcceptLanguage, pickLocale } from "../../shared/locale";
import { handleComment, handlePost } from "../src/api";
import { handleWebhook } from "../src/webhook";
import { normalizeNickname, displayName } from "../src/nickname";
import { Telegram } from "../src/telegram";
import { ADMIN_CHAT_ID, CHANNEL_ID, GROUP_ID, WEBHOOK_SECRET, apiTelegram, fakeTelegram, makeEnv, userInit, userInitWith } from "./helpers";

describe("locale matching", () => {
  it("maps Chinese and English tags, rejects the rest", () => {
    for (const tag of ["zh", "zh-TW", "zh-hant", "zh-Hans-CN", "zh_CN", "ZH-HK"]) expect(matchLocale(tag), tag).toBe("zh-TW");
    for (const tag of ["en", "en-US", "EN-gb"]) expect(matchLocale(tag), tag).toBe("en");
    for (const tag of ["ja", "fr-FR", "", undefined, null, "zhx", "eng"]) expect(matchLocale(tag), String(tag)).toBeNull();
  });

  it("picks the first supported candidate, else the fallback", () => {
    expect(pickLocale(["ja", "en-US", "zh"], "zh-TW")).toBe("en");
    expect(pickLocale(["ja", undefined], "en")).toBe("en");
  });

  it("parses Accept-Language in order, ignoring q-values and *", () => {
    expect(parseAcceptLanguage("fr-FR,en;q=0.8, zh-TW;q=0.5,*")).toEqual(["fr-FR", "en", "zh-TW"]);
    expect(parseAcceptLanguage(null)).toEqual([]);
  });
});

async function seeded(defaultLocale?: string) {
  const env = makeEnv();
  if (defaultLocale) env.DEFAULT_LOCALE = defaultLocale;
  await env.POSTS.put("post:10", JSON.stringify({ chat_id: GROUP_ID, message_id: 500 }));
  return env;
}

async function emptyComment(env: ReturnType<typeof makeEnv>, init: string, acceptLanguage?: string) {
  const headers: Record<string, string> = { authorization: `tma ${init}` };
  if (acceptLanguage) headers["accept-language"] = acceptLanguage;
  const res = await handleComment(
    new Request("https://x/api/comment", { method: "POST", headers, body: JSON.stringify({ text: "  " }) }),
    env,
    new Telegram("t", apiTelegram().fetcher),
  );
  expect(res.status).toBe(400);
  return ((await res.json()) as { message: string }).message;
}

describe("API error language", () => {
  it("follows Accept-Language (the Mini App's choice) first", async () => {
    const env = await seeded();
    const telegramZh = await userInitWith("10", { id: 42, first_name: "T", language_code: "zh-hant" });
    expect(await emptyComment(env, telegramZh, "en")).toBe("The comment can't be empty");
  });

  it("falls back to the Telegram language, then DEFAULT_LOCALE", async () => {
    const env = await seeded();
    const telegramEn = await userInitWith("10", { id: 42, first_name: "T", language_code: "en" });
    expect(await emptyComment(env, telegramEn, "ja")).toBe("The comment can't be empty");
    const telegramJa = await userInitWith("10", { id: 42, first_name: "T", language_code: "ja" });
    expect(await emptyComment(env, telegramJa, "ja")).toBe("留言不能是空的");
    expect(await emptyComment(await seeded("en"), telegramJa, "ja")).toBe("The comment can't be empty");
  });

  it("localizes errors before initData is verified", async () => {
    const res = await handlePost(new Request("https://x/api/post", { headers: { "accept-language": "en-US" } }), await seeded(), new Telegram("t", apiTelegram().fetcher));
    expect(res.status).toBe(401);
    expect(((await res.json()) as { message: string }).message).toBe("Please open this page from Telegram");
  });

  it("localizes nickname errors", async () => {
    const env = await seeded();
    const res = await handleComment(
      new Request("https://x/api/comment", {
        method: "POST",
        headers: { authorization: `tma ${await userInit("10")}`, "accept-language": "en" },
        body: JSON.stringify({ text: "hi", nickname: "@x" }),
      }),
      env,
      new Telegram("t", apiTelegram().fetcher),
    );
    expect(((await res.json()) as { message: string }).message).toBe("Nicknames can't contain # or @");
  });

  it("reports DEFAULT_LOCALE to the Mini App", async () => {
    const env = await seeded("en");
    const res = await handlePost(new Request("https://x/api/post", { headers: { authorization: `tma ${await userInit("10")}` } }), env, new Telegram("t", apiTelegram().fetcher));
    expect(await res.json()).toMatchObject({ defaultLocale: "en", anonymousName: "Anonymous" });
  });
});

describe("shared text uses DEFAULT_LOCALE", () => {
  it("anonymous name follows DEFAULT_LOCALE unless ANONYMOUS_NAME is set", () => {
    const env = makeEnv();
    env.DEFAULT_LOCALE = "en";
    expect(displayName(env, "", "3F2A")).toBe("Anonymous");
    env.ANONYMOUS_NAME = "Ghost";
    expect(displayName(env, "", "3F2A")).toBe("Ghost");
  });

  it("reserves the anonymous name of every language", () => {
    const env = makeEnv();
    for (const n of ["匿名", "Anonymous", "anonymous"]) expect(normalizeNickname(n, env).ok, n).toBe(false);
  });

  it("discussion reply and button follow DEFAULT_LOCALE, BUTTON_TEXT still wins", async () => {
    const channel = { id: Number(CHANNEL_ID), type: "channel" };
    const update = {
      update_id: 1,
      message: {
        message_id: 500,
        chat: { id: GROUP_ID, type: "supergroup" },
        sender_chat: channel,
        is_automatic_forward: true,
        forward_origin: { type: "channel", chat: channel, message_id: 10 },
      },
    };
    const send = async (env: ReturnType<typeof makeEnv>) => {
      const { calls, fetcher } = fakeTelegram();
      await handleWebhook(
        new Request("https://x/telegram", { method: "POST", headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET }, body: JSON.stringify(update) }),
        env,
        new Telegram("t", fetcher),
      );
      return calls[0].body;
    };
    const env = makeEnv();
    env.DEFAULT_LOCALE = "en";
    const body = await send(env);
    expect(body.text).toBe("Tap the button below to comment anonymously");
    expect(body.reply_markup.inline_keyboard[0][0].text).toBe("Comment anonymously");
    env.BUTTON_TEXT = "Say it";
    expect((await send(env)).reply_markup.inline_keyboard[0][0].text).toBe("Say it");
  });

  it("admin log is in DEFAULT_LOCALE; button errors follow the presser's language", async () => {
    const env = await seeded("en");
    env.ADMIN_CHAT_ID = String(ADMIN_CHAT_ID);
    const { calls, fetcher } = apiTelegram();
    await handleComment(
      new Request("https://x/api/comment", { method: "POST", headers: { authorization: `tma ${await userInit("10")}` }, body: JSON.stringify({ text: "hi" }) }),
      env,
      new Telegram("t", fetcher),
    );
    const log = calls.find((c) => c.body.chat_id === String(ADMIN_CHAT_ID))!.body;
    expect(log.text).toContain("New anonymous comment · Post #10");
    expect(log.text).toContain("Nickname: (none, shown as Anonymous)");
    expect(log.reply_markup.inline_keyboard.flat().map((b: { text: string }) => b.text)).toEqual(["View comments", "Delete comment", "Ban this user"]);
    expect(log.entities[0]).toEqual({ type: "bold", offset: 0, length: "New anonymous comment".length });

    // Forged callback data → "can't do that" in the presser's language
    const toast = async (language_code?: string) => {
      const tg = fakeTelegram();
      await handleWebhook(
        new Request("https://x/telegram", {
          method: "POST",
          headers: { "x-telegram-bot-api-secret-token": WEBHOOK_SECRET },
          body: JSON.stringify({
            update_id: 2,
            callback_query: {
              id: "cb",
              from: { id: 9, first_name: "Mod", language_code },
              message: { message_id: 55, chat: { id: ADMIN_CHAT_ID, type: "supergroup" }, text: "x" },
              data: "zz",
            },
          }),
        }),
        env,
        new Telegram("t", tg.fetcher),
      );
      return tg.calls.find((c) => c.method === "answerCallbackQuery")!.body.text;
    };
    expect(await toast("zh-hant")).toBe("無法執行");
    expect(await toast(undefined)).toBe("Can't do that");
  });
});
