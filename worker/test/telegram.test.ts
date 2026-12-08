import { afterEach, describe, expect, it, vi } from "vitest";
import { Telegram, TelegramError } from "../src/telegram";

describe("Telegram client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls the global fetch without rebinding `this` (Workers throws Illegal invocation otherwise)", async () => {
    let receivedThis: unknown = "not called";
    vi.stubGlobal(
      "fetch",
      function (this: unknown) {
        receivedThis = this;
        return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { id: 1 } })));
      },
    );
    const tg = new Telegram("123:abc");
    await expect(tg.call("getMe", {})).resolves.toEqual({ id: 1 });
    // Called correctly, this is undefined (strict mode) or globalThis, never the Telegram instance
    expect(receivedThis === undefined || receivedThis === globalThis).toBe(true);
  });

  it("raises TelegramError with the API description", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), { status: 401 })),
    );
    const err: any = await new Telegram("x").call("getMe", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TelegramError);
    expect(err.code).toBe(401);
  });
});
