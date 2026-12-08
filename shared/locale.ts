/** Languages supported by the Worker and the Mini App, and how a language tag maps onto them */

export const LOCALES = ["zh-TW", "en"] as const;
export type Locale = (typeof LOCALES)[number];

export const FALLBACK_LOCALE: Locale = "zh-TW";

/**
 * Map an IETF language tag (Telegram's language_code, navigator.language, Accept-Language) to a supported locale.
 * Every Chinese variant maps to zh-TW, since it is the only Chinese dictionary. Returns null for anything else.
 */
export function matchLocale(tag: string | null | undefined): Locale | null {
  const t = tag?.trim().toLowerCase();
  if (!t) return null;
  if (t === "zh" || t.startsWith("zh-") || t.startsWith("zh_")) return "zh-TW";
  if (t === "en" || t.startsWith("en-") || t.startsWith("en_")) return "en";
  return null;
}

/** The first candidate that matches a supported locale, otherwise the fallback */
export function pickLocale(candidates: readonly (string | null | undefined)[], fallback: Locale): Locale {
  for (const c of candidates) {
    const l = matchLocale(c);
    if (l) return l;
  }
  return fallback;
}

/** Language tags of an Accept-Language header, in the order given (q-values are ignored) */
export function parseAcceptLanguage(header: string | null | undefined): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part) => part.split(";")[0].trim())
    .filter((tag) => tag && tag !== "*");
}
