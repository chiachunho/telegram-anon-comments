/**
 * Nicknames live only on the user's side; the server never stores them.
 *
 * Prefers Telegram CloudStorage (Bot API 6.9+): stored in the user's Telegram account,
 * so it follows them across phones and computers. Older Telegram versions without CloudStorage fall back to localStorage (this device only).
 */

const KEY = "nickname";
/** CloudStorage sometimes never calls back on some clients; after this long, treat it as not saved */
const TIMEOUT_MS = 1500;

function cloud(tg: TelegramWebApp): CloudStorage | null {
  if (!tg.CloudStorage) return null;
  if (tg.isVersionAtLeast && !tg.isVersionAtLeast("6.9")) return null;
  return tg.CloudStorage;
}

function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadNickname(tg: TelegramWebApp): Promise<string> {
  const cs = cloud(tg);
  if (!cs) return Promise.resolve(local()?.getItem(KEY) ?? "");

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(""), TIMEOUT_MS);
    try {
      cs.getItem(KEY, (error, value) => {
        clearTimeout(timer);
        resolve(error ? "" : (value ?? ""));
      });
    } catch {
      clearTimeout(timer);
      resolve("");
    }
  });
}

/**
 * Resolves once saved (or timed out), so the caller can wait for the save before closing the Mini App.
 * A failed save doesn't affect the comment; the user just has to enter the nickname again next time.
 */
export function saveNickname(tg: TelegramWebApp, nickname: string): Promise<void> {
  const cs = cloud(tg);
  if (!cs) {
    try {
      const ls = local();
      if (nickname) ls?.setItem(KEY, nickname);
      else ls?.removeItem(KEY);
    } catch {
      // Ignore
    }
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      if (nickname) cs.setItem(KEY, nickname, done);
      else cs.removeItem(KEY, done);
    } catch {
      done();
    }
  });
}
