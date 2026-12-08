import { hmacSha256, toHex } from "../src/crypto";
import type { Env } from "../src/env";

export const BOT_TOKEN = "123456:TEST-TOKEN";
export const WEBHOOK_SECRET = "hook-secret";
export const CHANNEL_ID = "-1001111111111";
export const GROUP_ID = -1002222222222;

export class MemoryKV {
  store = new Map<string, string>();
  async get(key: string) {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.store.set(key, value);
  }
  async delete(key: string) {
    this.store.delete(key);
  }
  async list({ prefix = "", limit = 1000 }: { prefix?: string; limit?: number } = {}) {
    const keys = [...this.store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((name) => ({ name }));
    return { keys, list_complete: true };
  }
}

export function makeEnv(kv = new MemoryKV()): Env & { POSTS: MemoryKV } {
  return {
    POSTS: kv as unknown as KVNamespace & MemoryKV,
    BOT_TOKEN,
    WEBHOOK_SECRET,
    CHANNEL_ID,
    CHANNEL_USERNAME: "mychannel",
    MINI_APP_LINK: "https://t.me/my_bot/comment",
    MAX_LENGTH: "20",
    RATE_LIMIT_SECONDS: "30",
  } as Env & { POSTS: MemoryKV };
}

export async function signInitData(fields: Record<string, string>, token = BOT_TOKEN): Promise<string> {
  const dcs = Object.entries(fields)
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");
  const secret = await hmacSha256("WebAppData", token);
  const hash = toHex(await hmacSha256(secret, dcs));
  return new URLSearchParams({ ...fields, hash }).toString();
}

export function userInit(startParam: string | undefined, userId = 42, authDate = Math.floor(Date.now() / 1000)) {
  const fields: Record<string, string> = {
    auth_date: String(authDate),
    query_id: "AAA",
    user: JSON.stringify({ id: userId, first_name: "Test" }),
  };
  if (startParam !== undefined) fields.start_param = startParam;
  return signInitData(fields);
}

export function userInitWith(startParam: string, user: Record<string, unknown>) {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify(user),
    start_param: startParam,
  };
  return signInitData(fields);
}

export interface Call {
  method: string;
  body: any;
}

/** Fake Telegram Bot API: records calls and returns success or a given error */
export const ADMIN_CHAT_ID = -1003333333333;

export function fakeTelegram(responder: (call: Call) => any = () => ({ ok: true, result: { message_id: 777 } })) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    const method = String(url).split("/").pop()!;
    const call = { method, body: JSON.parse(String(init.body)) };
    calls.push(call);
    return new Response(JSON.stringify(responder(call)));
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}
