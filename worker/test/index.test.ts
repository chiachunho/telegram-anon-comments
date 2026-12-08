import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { apiTelegram, makeEnv, userInit } from "./helpers";

describe("index", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns a readable 503 when storage fails (e.g. KV daily write quota)", async () => {
    // the membership check runs before the rate-limit write; let it pass
    vi.stubGlobal("fetch", apiTelegram().fetcher);
    const env = makeEnv();
    await env.POSTS.put("post:10", JSON.stringify({ chat_id: 1, message_id: 2 }));
    env.POSTS.put = async () => {
      throw new Error("KV put() limit exceeded for the day");
    };
    const res = await worker.fetch(
      new Request("https://x/api/comment", {
        method: "POST",
        headers: { authorization: `tma ${await userInit("10")}` },
        body: JSON.stringify({ text: "hi" }),
      }),
      env,
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).message).toBe("系統暫時無法處理，請稍後再試");
  });
});
