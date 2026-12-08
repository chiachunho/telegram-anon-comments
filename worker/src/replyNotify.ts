import type { Locale } from "../../shared/locale";
import { matchLocale } from "../../shared/locale";
import { hmacSha256 } from "./crypto";
import { Env, replyUrl } from "./env";
import { defaultLocale, messages } from "./i18n";
import { Message, Telegram, TelegramError } from "./telegram";

/**
 * Reply notifications: when someone replies to an anonymous comment in the discussion group,
 * the bot sends the commenter a private message.
 *
 * Only comments whose author ticked "notify me" in the Mini App are recorded. The record maps the
 * comment's message in the discussion group to the commenter's Telegram user ID, so unlike every
 * other key in KV it can be traced back to an account. It is encrypted with a key derived from
 * BOT_TOKEN, which keeps it unreadable to someone who only sees the KV data, but not to whoever
 * holds BOT_TOKEN. It expires after REPLY_NOTIFY_RETENTION_DAYS (30 by default, 0 = never), and is removed
 * earlier when the comment is deleted from the admin log, or when a private message to the commenter
 * fails because they blocked the bot or never allowed it.
 */

interface Subscription {
  /** Telegram user ID of the commenter */
  u: number;
  /** Language of the notification */
  l: Locale;
  /** Comment thread ID in the discussion group, used for the link when the reply doesn't carry one */
  t: number;
}

export const replyKey = (chatId: number, messageId: number) => `reply:${chatId}:${messageId}`;

/** Bot user ID: the part of the token before the colon */
export function botId(env: Env): number {
  return Number(env.BOT_TOKEN.split(":")[0]);
}

/** Reply notifications are on unless REPLY_NOTIFICATIONS is "off" */
export function replyNotificationsEnabled(env: Env): boolean {
  return (env.REPLY_NOTIFICATIONS ?? "").trim().toLowerCase() !== "off";
}

async function aesKey(env: Env): Promise<CryptoKey> {
  const raw = await hmacSha256(env.BOT_TOKEN, "reply-notify:aes-gcm");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

export async function encryptSubscription(env: Env, sub: Subscription): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(sub));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), data));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toBase64(out);
}

export async function decryptSubscription(env: Env, value: string): Promise<Subscription | null> {
  try {
    const bytes = fromBase64(value);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12) }, await aesKey(env), bytes.slice(12));
    const sub = JSON.parse(new TextDecoder().decode(plain)) as Subscription;
    if (!Number.isSafeInteger(sub.u) || !Number.isSafeInteger(sub.t)) return null;
    return { u: sub.u, t: sub.t, l: matchLocale(sub.l) ?? defaultLocale(env) };
  } catch {
    // Wrong key (BOT_TOKEN changed) or corrupted value
    return null;
  }
}

const DEFAULT_RETENTION_DAYS = 30;

/**
 * How long a record is kept, in seconds, or null for no expiry.
 * Empty or invalid → 30 days; "0" → no expiry. Fractions are allowed, but KV's minimum TTL is 60 seconds.
 */
export function retentionSeconds(env: Env): number | null {
  const raw = (env.REPLY_NOTIFY_RETENTION_DAYS ?? "").trim();
  const days = raw === "" ? NaN : Number(raw);
  if (days === 0) return null;
  const d = Number.isFinite(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS;
  return Math.max(60, Math.round(d * 86400));
}

/** Record that the author of this comment wants a private message when it gets a reply */
export async function subscribe(env: Env, chatId: number, messageId: number, sub: Subscription): Promise<void> {
  const ttl = retentionSeconds(env);
  await env.POSTS.put(replyKey(chatId, messageId), await encryptSubscription(env, sub), ttl === null ? {} : { expirationTtl: ttl });
}

export async function unsubscribe(env: Env, chatId: number, messageId: number): Promise<void> {
  await env.POSTS.delete(replyKey(chatId, messageId));
}

/** Longest quote of the reply included in the notification */
const QUOTE_MAX = 300;

function quote(text: string): string {
  const chars = [...text.trim()];
  return chars.length > QUOTE_MAX ? `${chars.slice(0, QUOTE_MAX - 1).join("")}…` : chars.join("");
}

/** Name of whoever replied, as other group members see it */
function replierName(msg: Message): string {
  if (msg.sender_chat) return msg.sender_chat.title ?? "";
  return [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ");
}

/**
 * A group message that replies to one of the bot's anonymous comments: tell the commenter, if they asked.
 * Errors other than "can't message this user" are only logged, so a reply is never retried by Telegram.
 */
export async function notifyReply(msg: Message, env: Env, tg: Telegram): Promise<void> {
  const target = msg.reply_to_message;
  if (!target || target.from?.id !== botId(env) || !replyNotificationsEnabled(env)) return;

  const key = replyKey(msg.chat.id, target.message_id);
  const raw = await env.POSTS.get(key);
  if (!raw) return;
  const sub = await decryptSubscription(env, raw);
  if (!sub) {
    await env.POSTS.delete(key);
    return;
  }
  // The commenter replying under their own comment with their real account
  if (msg.from?.id === sub.u && !msg.sender_chat) return;

  const m = messages(sub.l);
  const name = replierName(msg);
  const header = name ? m.replyNotice(name) : m.replyNoticeNoName;
  const body = msg.text ?? msg.caption;
  const text = body ? `${header}\n\n${quote(body)}` : header;
  try {
    await tg.call("sendMessage", {
      chat_id: sub.u,
      text,
      link_preview_options: { is_disabled: true },
      reply_markup: {
        inline_keyboard: [[{ text: m.viewReply, url: replyUrl(msg.chat.id, msg.message_id, msg.message_thread_id ?? sub.t) }]],
      },
    });
  } catch (err) {
    // 403: the user blocked the bot or never allowed it to message them; 400 chat not found: the account is gone.
    // Either way no later message can get through, so forget the subscription.
    if (err instanceof TelegramError && (err.code === 403 || (err.code === 400 && /chat not found/i.test(err.description)))) {
      await env.POSTS.delete(key);
      return;
    }
    console.error("reply notification failed", err instanceof Error ? err.message : err);
  }
}
