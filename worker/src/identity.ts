import { hmacSha256, toHex } from "./crypto";
import type { Env } from "./env";

/**
 * Identifiers derived from the Telegram user ID, using BOT_TOKEN as the HMAC key,
 * so the user ID can't be recovered from these values without the token.
 */
async function derive(env: Env, purpose: string, userId: number): Promise<string> {
  return toHex(await hmacSha256(env.BOT_TOKEN, `${purpose}:${userId}`));
}

/** User hash used in KV keys (rate limiting, bans) */
export async function userHash(env: Env, userId: number): Promise<string> {
  return (await derive(env, "user", userId)).slice(0, 32);
}

/** The 4-character code after a nickname, e.g. 3F2A. Always the same for the same person. */
export async function userTag(env: Env, userId: number): Promise<string> {
  return (await derive(env, "tag", userId)).slice(0, 4).toUpperCase();
}

export const rateKey = (hash: string) => `rl:${hash}`;
export const banKey = (hash: string) => `ban:${hash}`;
