export interface Env {
  POSTS: KVNamespace;
  ASSETS?: Fetcher;

  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  /** Optional: enables GET /debug/health when set */
  DEBUG_TOKEN?: string;

  CHANNEL_ID: string;
  CHANNEL_USERNAME?: string;
  MINI_APP_LINK: string;
  /** Language of shared messages and the fallback for users whose language isn't supported: "zh-TW" (default) or "en" */
  DEFAULT_LOCALE?: string;
  BUTTON_TEXT?: string;
  ANONYMOUS_NAME?: string;
  ADMIN_CHAT_ID?: string;
  RESERVED_NICKNAMES?: string;
  MAX_LENGTH?: string;
  RATE_LIMIT_SECONDS?: string;
  INIT_DATA_MAX_AGE?: string;
  /** "off" turns off private messages to commenters when their comment gets a reply; on by default */
  REPLY_NOTIFICATIONS?: string;
  /** Days a reply notification record is kept; empty = 30, "0" = no expiry */
  REPLY_NOTIFY_RETENTION_DAYS?: string;
}

export interface PostRef {
  chat_id: number;
  message_id: number;
}

export function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * List of channel IDs served. CHANNEL_ID can be a single ID or several comma-separated IDs (e.g. production + test channels).
 * The first is the "primary channel": CHANNEL_USERNAME applies only to it, and old-format links point to it by default.
 */
export function channelIds(env: Env): string[] {
  return env.CHANNEL_ID.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function isChannel(env: Env, chatId: number | string | undefined): boolean {
  return chatId !== undefined && channelIds(env).includes(String(chatId));
}

function primaryChannel(env: Env): string {
  return channelIds(env)[0] ?? "";
}

/** -1001234567890 → 1234567890 (for t.me/c links and startapp) */
function internalId(channelId: string): string {
  return channelId.replace(/^-100/, "");
}

/** Link to a channel post */
export function postUrl(env: Env, channelId: string, postId: number): string {
  const username = env.CHANNEL_USERNAME?.replace(/^@/, "");
  if (username && channelId === primaryChannel(env)) return `https://t.me/${username}/${postId}`;
  return `https://t.me/c/${internalId(channelId)}/${postId}`;
}

/**
 * Link that opens a post's comment thread: t.me/c/<discussion group>/<thread ID>?thread=<thread ID>
 * (thread ID = the ID of the auto-forwarded message in the discussion group).
 * Of the formats tested, only this one opens the comment thread correctly; `t.me/c/<channel>/<post>?comment=…` and `?thread=` on a channel link do not work.
 */
export function threadUrl(discussionChatId: number, threadId: number): string {
  return `https://t.me/c/${internalId(String(discussionChatId))}/${threadId}?thread=${threadId}`;
}

/** Link to one message inside a post's comment thread, e.g. a reply to an anonymous comment */
export function replyUrl(discussionChatId: number, messageId: number, threadId: number): string {
  return `https://t.me/c/${internalId(String(discussionChatId))}/${messageId}?thread=${threadId}`;
}

/**
 * Mini App direct link, startapp = <internal channel ID>_<post ID>.
 * mode=compact opens the Mini App at half-screen height instead of the
 * full-height default for direct links (Bot API 7.6+); the user can still drag it up.
 */
export function miniAppLink(env: Env, channelId: string, postId: number): string {
  const url = new URL(env.MINI_APP_LINK);
  url.searchParams.set("startapp", `${internalId(channelId)}_${postId}`);
  url.searchParams.set("mode", "compact");
  return url.toString();
}

export interface PostTarget {
  channelId: string;
  postId: number;
}

/**
 * Parse the Mini App's start_param.
 * - New format `1234567890_42`: internal channel ID + post ID
 * - Old format `42`: post ID only, refers to the primary channel (compatible with buttons added before multi-channel support)
 * Returns null if the channel is not in the CHANNEL_ID list.
 */
export function parseStartParam(env: Env, param: string | undefined): PostTarget | null {
  if (!param) return null;
  let m = param.match(/^(\d{1,15})_(\d{1,12})$/);
  if (m) {
    const channelId = `-100${m[1]}`;
    return isChannel(env, channelId) ? { channelId, postId: Number(m[2]) } : null;
  }
  m = param.match(/^(\d{1,12})$/);
  if (m && primaryChannel(env)) return { channelId: primaryChannel(env), postId: Number(m[1]) };
  return null;
}

export function postKey(channelId: string, postId: number): string {
  return `post:${channelId}:${postId}`;
}

/** Key format from before multi-channel support; belongs to the primary channel only */
export function legacyPostKey(env: Env, channelId: string, postId: number): string | null {
  return channelId === primaryChannel(env) ? `post:${postId}` : null;
}

export function adminChatId(env: Env): string | null {
  const id = env.ADMIN_CHAT_ID?.trim();
  return id ? id : null;
}
