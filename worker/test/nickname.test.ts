import { describe, expect, it } from "vitest";
import { displayName, normalizeNickname } from "../src/nickname";
import { makeEnv } from "./helpers";

const env = makeEnv();
const ok = (v: unknown) => normalizeNickname(v, env);

describe("normalizeNickname", () => {
  it("accepts normal names and trims / collapses spaces", () => {
    expect(ok("  小藍  ")).toEqual({ ok: true, nickname: "小藍" });
    expect(ok("Blue   Sky")).toEqual({ ok: true, nickname: "Blue Sky" });
    expect(ok("robot 迷")).toEqual({ ok: true, nickname: "robot 迷" });
  });

  it("treats empty / missing as no nickname", () => {
    expect(ok("")).toEqual({ ok: true, nickname: "" });
    expect(ok("   ")).toEqual({ ok: true, nickname: "" });
    expect(ok(undefined)).toEqual({ ok: true, nickname: "" });
  });

  it("enforces length in characters", () => {
    expect(ok("😀".repeat(16)).ok).toBe(true);
    expect(ok("a".repeat(17)).ok).toBe(false);
  });

  it("rejects tag spoofing, mentions, links and control characters", () => {
    expect(ok("小藍 #3F2A").ok).toBe(false);
    expect(ok("@someone").ok).toBe(false);
    expect(ok("看 t.me/xyz").ok).toBe(false);
    expect(ok("https://x").ok).toBe(false);
    expect(ok("a‮b").ok).toBe(false);
    expect(ok(123).ok).toBe(false);
  });

  it("accepts emoji ZWJ sequences but not ZWJ between letters", () => {
    for (const n of ["👩‍💻", "👩🏽‍💻 小藍", "👨‍👩‍👧", "🏳️‍🌈"]) expect(ok(n).ok, n).toBe(true);
    expect(ok("管\u200d理員").ok).toBe(false);
    expect(ok("a\u200db").ok).toBe(false);
  });

  it("rejects reserved names", () => {
    for (const n of ["管理員", "頻道管理員小藍", "Admin", "the bot", "官方帳號", "匿名", "mychannel"]) {
      expect(ok(n).ok, n).toBe(false);
    }
    const custom = makeEnv();
    custom.RESERVED_NICKNAMES = "小編, 站長";
    expect(normalizeNickname("我是小編", custom).ok).toBe(false);
  });

  it("normalizes full-width characters before checking", () => {
    expect(ok("ＡＤＭＩＮ").ok).toBe(false);
    expect(ok("＃1234").ok).toBe(false);
  });
});

describe("displayName", () => {
  it("adds the tag only when a nickname is set", () => {
    expect(displayName(env, "小藍", "3F2A")).toBe("小藍 #3F2A");
    expect(displayName(env, "", "3F2A")).toBe("匿名");
  });
});
