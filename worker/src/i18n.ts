import { FALLBACK_LOCALE, Locale, matchLocale, parseAcceptLanguage, pickLocale } from "../../shared/locale";
import type { Env } from "./env";

/**
 * Text the Worker sends to Telegram users.
 * - Per-user text (API errors shown in the Mini App, admin button toasts) follows the user's language.
 * - Shared text (the comment button, the discussion reply, the anonymous name, the admin log) uses DEFAULT_LOCALE,
 *   because everyone sees the same message.
 */

const zhTW = {
  // API errors, shown in the Mini App
  openFromTelegram: "請從 Telegram 開啟此頁面",
  authFailed: "驗證失敗，請關閉後重新開啟",
  noPost: "請從貼文留言區的「匿名留言」按鈕開啟",
  postClosed: "這篇貼文目前不開放匿名留言",
  banned: "頻道管理員已停止你的匿名留言權限。如有疑問請直接聯絡頻道管理員。",
  membershipCheckFailed: "無法確認留言權限，請稍後再試",
  restricted: "你在這個頻道的討論群組已被限制發言，無法匿名留言。",
  joinGroup: "請先加入這個頻道的討論群組，才能留言。",
  notMember: "你目前不是這個頻道的成員，無法留言。",
  badRequest: "格式錯誤",
  empty: "留言不能是空的",
  tooLong: (max: number) => `留言最多 ${max} 字`,
  rateLimited: (seconds: number) => `留言太頻繁，請 ${seconds} 秒後再試`,
  gone: "這篇貼文已被刪除",
  sendFailed: "送出失敗，請稍後再試",
  unavailable: "系統暫時無法處理，請稍後再試",
  // Nickname errors
  nicknameInvalid: "暱稱格式錯誤",
  nicknameTooLong: (max: number) => `暱稱最多 ${max} 字`,
  nicknameBadChars: "暱稱含有不支援的字元",
  nicknameHashAt: "暱稱不能包含 # 或 @",
  nicknameUrl: "暱稱不能包含網址",
  nicknameReserved: "這個暱稱無法使用，請換一個",
  // Shared messages
  anonymousName: "匿名",
  commentButton: "匿名留言",
  discussionPrompt: "點下方按鈕即可匿名留言",
  // Admin log (shared) and its button toasts (per-user)
  logTitle: "新匿名留言",
  logWhereMulti: (channelId: string, postId: number) => `頻道 ${channelId} · 貼文 #${postId}`,
  logWhere: (postId: number) => `貼文 #${postId}`,
  logNickname: (author: string) => `暱稱：${author}`,
  logNoNickname: (author: string) => `暱稱：（未設定，顯示為${author}）`,
  logCommenter: (name: string) => `留言者：${name}`,
  noName: "（沒有名字）",
  noUsername: "（沒有 username）",
  viewComments: "查看留言",
  deleteComment: "刪除留言",
  ban: "封鎖此人",
  unban: "解除封鎖",
  deletedBy: (name: string) => `已由 ${name} 刪除留言`,
  alreadyDeleted: (name: string) => `${name} 嘗試刪除，但留言已不存在`,
  bannedBy: (name: string) => `已由 ${name} 封鎖此人`,
  unbannedBy: (name: string) => `已由 ${name} 解除封鎖`,
  cannotDo: "無法執行",
  deleteFailed: "刪除失敗：請確認 bot 在討論群組有「刪除訊息」權限",
  // Private message to a commenter when their comment gets a reply (per-user)
  replyNotice: (name: string) => `${name} 回覆了你的匿名留言：`,
  replyNoticeNoName: "有人回覆了你的匿名留言",
  viewReply: "查看回覆",
};

export type Messages = typeof zhTW;

const en: Messages = {
  openFromTelegram: "Please open this page from Telegram",
  authFailed: "Verification failed. Close this page and open it again",
  noPost: "Please open this from the “Comment anonymously” button in the post's comments",
  postClosed: "Anonymous comments are not open on this post",
  banned: "The channel admins have turned off anonymous comments for you. Contact them directly if you have questions.",
  membershipCheckFailed: "Couldn't check whether you can comment. Please try again later",
  restricted: "You are restricted in this channel's discussion group, so you can't comment anonymously.",
  joinGroup: "Join this channel's discussion group first to comment.",
  notMember: "You aren't a member of this channel, so you can't comment.",
  badRequest: "Invalid request",
  empty: "The comment can't be empty",
  tooLong: (max) => `Comments can be at most ${max} characters`,
  rateLimited: (seconds) => `You're commenting too often. Try again in ${seconds} s`,
  gone: "This post has been deleted",
  sendFailed: "Couldn't send. Please try again later",
  unavailable: "The service can't handle this right now. Please try again later",
  nicknameInvalid: "Invalid nickname",
  nicknameTooLong: (max) => `Nicknames can be at most ${max} characters`,
  nicknameBadChars: "The nickname contains unsupported characters",
  nicknameHashAt: "Nicknames can't contain # or @",
  nicknameUrl: "Nicknames can't contain links",
  nicknameReserved: "This nickname isn't available. Please choose another",
  anonymousName: "Anonymous",
  commentButton: "Comment anonymously",
  discussionPrompt: "Tap the button below to comment anonymously",
  logTitle: "New anonymous comment",
  logWhereMulti: (channelId, postId) => `Channel ${channelId} · Post #${postId}`,
  logWhere: (postId) => `Post #${postId}`,
  logNickname: (author) => `Nickname: ${author}`,
  logNoNickname: (author) => `Nickname: (none, shown as ${author})`,
  logCommenter: (name) => `Commenter: ${name}`,
  noName: "(no name)",
  noUsername: "(no username)",
  viewComments: "View comments",
  deleteComment: "Delete comment",
  ban: "Ban this user",
  unban: "Unban",
  deletedBy: (name) => `Comment deleted by ${name}`,
  alreadyDeleted: (name) => `${name} tried to delete it, but the comment no longer exists`,
  bannedBy: (name) => `Banned by ${name}`,
  unbannedBy: (name) => `Unbanned by ${name}`,
  cannotDo: "Can't do that",
  deleteFailed: "Delete failed: make sure the bot has the “Delete messages” permission in the discussion group",
  replyNotice: (name) => `${name} replied to your anonymous comment:`,
  replyNoticeNoName: "Someone replied to your anonymous comment",
  viewReply: "View reply",
};

const MESSAGES: Record<Locale, Messages> = { "zh-TW": zhTW, en };

export function messages(locale: Locale): Messages {
  return MESSAGES[locale];
}

/** DEFAULT_LOCALE: the language of shared messages, and of per-user text when the user's language isn't supported */
export function defaultLocale(env: Env): Locale {
  return matchLocale(env.DEFAULT_LOCALE) ?? FALLBACK_LOCALE;
}

/** Messages for text everyone sees (posts, discussion group, admin log) */
export function sharedMessages(env: Env): Messages {
  return messages(defaultLocale(env));
}

/** Language for one user: the given language tags in order (first match wins), otherwise DEFAULT_LOCALE */
export function userLocale(env: Env, ...tags: (string | null | undefined)[]): Locale {
  return pickLocale(tags, defaultLocale(env));
}

/** Language of an API request: the Mini App sends its chosen language in Accept-Language */
export function requestLocale(env: Env, request: Request, telegramLanguage?: string): Locale {
  return userLocale(env, ...parseAcceptLanguage(request.headers.get("accept-language")), telegramLanguage);
}

/** Name shown for comments without a nickname; ANONYMOUS_NAME overrides the DEFAULT_LOCALE default */
export function anonymousName(env: Env): string {
  return env.ANONYMOUS_NAME || sharedMessages(env).anonymousName;
}

/** Anonymous names in every language, all reserved as nicknames */
export function allAnonymousNames(): string[] {
  return Object.values(MESSAGES).map((m) => m.anonymousName);
}
