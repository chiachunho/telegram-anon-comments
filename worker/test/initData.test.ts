import { describe, expect, it } from "vitest";
import { validateInitData } from "../src/initData";
import { BOT_TOKEN, signInitData, userInit } from "./helpers";

describe("validateInitData", () => {
  it("accepts correctly signed data", async () => {
    const res = await validateInitData(await userInit("123"), BOT_TOKEN, 86400);
    expect(res?.user.id).toBe(42);
    expect(res?.startParam).toBe("123");
  });

  it("rejects a wrong token", async () => {
    expect(await validateInitData(await userInit("123"), "999:OTHER", 86400)).toBeNull();
  });

  it("rejects tampered fields", async () => {
    const data = new URLSearchParams(await userInit("123"));
    data.set("start_param", "456");
    expect(await validateInitData(data.toString(), BOT_TOKEN, 86400)).toBeNull();
  });

  it("rejects expired data", async () => {
    const old = Math.floor(Date.now() / 1000) - 100000;
    expect(await validateInitData(await userInit("1", 42, old), BOT_TOKEN, 86400)).toBeNull();
  });

  it("rejects missing hash or user", async () => {
    expect(await validateInitData("auth_date=1", BOT_TOKEN, 86400)).toBeNull();
    const noUser = await signInitData({ auth_date: String(Math.floor(Date.now() / 1000)) });
    expect(await validateInitData(noUser, BOT_TOKEN, 86400)).toBeNull();
  });
});
