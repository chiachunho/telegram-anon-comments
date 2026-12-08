import type { Env } from "./env";
import { Messages, allAnonymousNames, anonymousName, sharedMessages } from "./i18n";

export const NICKNAME_MAX = 16;

const DEFAULT_RESERVED = [
  "管理員", "管理员", "管理者", "版主", "官方", "客服", "頻道主", "频道主",
  "admin", "administrator", "moderator", "official", "owner", "telegram", "bot",
];

const EMOJI_ZWJ = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]️?)‍(?=\p{Extended_Pictographic})/gu;

export type NicknameResult = { ok: true; nickname: string } | { ok: false; message: string };

/**
 * Validate and normalize a nickname. An empty string means no nickname (shown as anonymous).
 * Error messages come from `m`, the requesting user's language.
 * Rejects: control characters and line breaks, `#` (prevents forged codes), `@` and URLs (prevents impersonating accounts or spam), reserved words.
 */
export function normalizeNickname(input: unknown, env: Env, m: Messages = sharedMessages(env)): NicknameResult {
  if (input === undefined || input === null) return { ok: true, nickname: "" };
  if (typeof input !== "string") return { ok: false, message: m.nicknameInvalid };

  const nickname = input.normalize("NFKC").replace(/\s+/gu, " ").trim();
  if (!nickname) return { ok: true, nickname: "" };

  if ([...nickname].length > NICKNAME_MAX) return { ok: false, message: m.nicknameTooLong(NICKNAME_MAX) };
  // ZWJ (U+200D) is in Cf, but emoji sequences like 👩‍💻 need it; only allow ZWJ between emoji,
  // ZWJ between regular text is still rejected (otherwise "管‍理員" could bypass reserved words)
  const withoutEmojiZwj = nickname.replace(EMOJI_ZWJ, "");
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/u.test(withoutEmojiZwj)) return { ok: false, message: m.nicknameBadChars };
  if (/[#@]/.test(nickname)) return { ok: false, message: m.nicknameHashAt };
  if (/(https?:|www\.|t\.me\/|\.(com|net|org|io|me|tw)\b)/i.test(nickname)) {
    return { ok: false, message: m.nicknameUrl };
  }

  const lower = nickname.toLowerCase();
  const compact = lower.replace(/\s/g, "");
  const reserved = [
    ...DEFAULT_RESERVED,
    // Anonymous names of every language, so a nickname can't pass as an anonymous comment
    anonymousName(env),
    ...allAnonymousNames(),
    env.CHANNEL_USERNAME?.replace(/^@/, "") ?? "",
    ...(env.RESERVED_NICKNAMES ?? "").split(","),
  ]
    .map((w) => w.trim().toLowerCase().replace(/\s/g, ""))
    .filter(Boolean);
  // Alphanumeric reserved words match whole words (so "robot" isn't blocked by "bot"); other text matches as a substring
  const hit = reserved.some((w) =>
    /^[a-z0-9_]+$/.test(w)
      ? new RegExp(`(^|[^a-z0-9])${w}($|[^a-z0-9])`).test(lower) || compact === w
      : compact.includes(w),
  );
  if (hit) return { ok: false, message: m.nicknameReserved };

  return { ok: true, nickname };
}

export function displayName(env: Env, nickname: string, tag: string): string {
  return nickname ? `${nickname} #${tag}` : anonymousName(env);
}
