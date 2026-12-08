import { FALLBACK_LOCALE, LOCALES, Locale, matchLocale } from "../../shared/locale";
import { loadItem, local, saveItem } from "./storage";

/** Mini App text. Messages from the API come from the server in the language sent in Accept-Language. */

const zhTW = {
  langName: "繁體中文",
  languageLabel: "語言",
  title: "匿名留言",
  loading: "載入中…",
  cantComment: "無法留言",
  nicknameLabel: "暱稱（選填）",
  textLabel: "留言內容",
  textPlaceholder: "想說什麼？",
  viewPost: "查看原貼文",
  send: "送出",
  sentTitle: "已送出",
  sentMessage: "你的留言已經出現在貼文底下了。",
  backToPost: "回到貼文",
  again: "再留一則",
  genericError: "發生錯誤",
  blockedTitle: "你已無法在此頻道留言",
  networkError: "網路連線失敗，請稍後再試",
  serverError: "伺服器錯誤",
  nicknameHelpSet: (nick: string, tag: string) => `顯示為「${nick} #${tag}」，#${tag} 是你的專屬代碼。`,
  nicknameHelpEmpty: (anonymousName: string) => `不填則顯示為「${anonymousName}」，每則留言互不關聯。`,
  captionAdminCanSee: "由 bot 代發，不公開帳號；管理員可查看留言者以處理濫用。",
  caption: "由 bot 代發，不公開帳號。",
  openFromTelegramTitle: "請從 Telegram 開啟",
  openFromTelegram: "請從頻道貼文留言區的「匿名留言」按鈕開啟。",
};

export type UiMessages = typeof zhTW;

const en: UiMessages = {
  langName: "English",
  languageLabel: "Language",
  title: "Anonymous comment",
  loading: "Loading…",
  cantComment: "Can't comment",
  nicknameLabel: "Nickname (optional)",
  textLabel: "Comment",
  textPlaceholder: "What's on your mind?",
  viewPost: "View post",
  send: "Send",
  sentTitle: "Sent",
  sentMessage: "Your comment is now under the post.",
  backToPost: "Back to post",
  again: "Comment again",
  genericError: "Something went wrong",
  blockedTitle: "You can no longer comment in this channel",
  networkError: "Network error. Please try again later",
  serverError: "Server error",
  nicknameHelpSet: (nick, tag) => `Shows as “${nick} #${tag}”. #${tag} is your own code.`,
  nicknameHelpEmpty: (anonymousName) => `Leave empty to show as “${anonymousName}”; your comments stay unlinked.`,
  captionAdminCanSee: "Posted by the bot, account hidden. Admins can see who wrote it to handle abuse.",
  caption: "Posted by the bot, account hidden.",
  openFromTelegramTitle: "Open from Telegram",
  openFromTelegram: "Open this from the “Comment anonymously” button in a channel post's comments.",
};

const MESSAGES: Record<Locale, UiMessages> = { "zh-TW": zhTW, en };

export function uiMessages(locale: Locale): UiMessages {
  return MESSAGES[locale];
}

export const SUPPORTED: readonly Locale[] = LOCALES;

/** BCP 47 tag for <html lang> */
export function htmlLang(locale: Locale): string {
  return locale === "zh-TW" ? "zh-Hant-TW" : locale;
}

const KEY = "locale";

/** Where the current language came from; only a "fallback" choice gives way to the deployment's DEFAULT_LOCALE */
export type LocaleSource = "chosen" | "device" | "telegram" | "fallback";

/**
 * Pick the language without waiting for anything:
 * the user's own choice (cached on this device) > device / browser language > Telegram app language > fallback.
 */
export function initialLocale(tg: TelegramWebApp | undefined): { locale: Locale; source: LocaleSource } {
  let cached: string | null = null;
  try {
    cached = local()?.getItem(KEY) ?? null;
  } catch {
    // Storage blocked; ignore
  }
  const chosen = matchLocale(cached);
  if (chosen) return { locale: chosen, source: "chosen" };
  const device = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of device) {
    const l = matchLocale(tag);
    if (l) return { locale: l, source: "device" };
  }
  const telegram = matchLocale(tg?.initDataUnsafe?.user?.language_code);
  if (telegram) return { locale: telegram, source: "telegram" };
  return { locale: FALLBACK_LOCALE, source: "fallback" };
}

/** The user's choice saved in Telegram CloudStorage (follows them across devices); null when none */
export async function loadChosenLocale(tg: TelegramWebApp): Promise<Locale | null> {
  return matchLocale(await loadItem(tg, KEY));
}

/** Remember the user's choice in CloudStorage, and on this device so the next open shows it right away */
export async function saveChosenLocale(tg: TelegramWebApp | undefined, locale: Locale): Promise<void> {
  try {
    local()?.setItem(KEY, locale);
  } catch {
    // Ignore
  }
  if (tg) await saveItem(tg, KEY, locale);
}
