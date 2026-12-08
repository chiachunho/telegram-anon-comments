/**
 * Per-user settings stored on the user's side (nickname, language); the server never stores them.
 *
 * Prefers Telegram CloudStorage (Bot API 6.9+): stored in the user's Telegram account,
 * so it follows them across phones and computers. Older Telegram versions without CloudStorage fall back to localStorage (this device only).
 */

/** CloudStorage sometimes never calls back on some clients; after this long, treat it as not saved */
const TIMEOUT_MS = 1500;

function cloud(tg: TelegramWebApp): CloudStorage | null {
  if (!tg.CloudStorage) return null;
  if (tg.isVersionAtLeast && !tg.isVersionAtLeast("6.9")) return null;
  return tg.CloudStorage;
}

export function local(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Read a value; resolves to "" when missing, failed or timed out */
export function loadItem(tg: TelegramWebApp, key: string): Promise<string> {
  const cs = cloud(tg);
  if (!cs) return Promise.resolve(local()?.getItem(key) ?? "");

  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(""), TIMEOUT_MS);
    try {
      cs.getItem(key, (error, value) => {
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
 * Save a value ("" removes it). Resolves once saved (or timed out), so the caller can wait for the save before closing the Mini App.
 * Failures are ignored; the user just has to enter the value again next time.
 */
export function saveItem(tg: TelegramWebApp, key: string, value: string): Promise<void> {
  const cs = cloud(tg);
  if (!cs) {
    try {
      const ls = local();
      if (value) ls?.setItem(key, value);
      else ls?.removeItem(key);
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
      if (value) cs.setItem(key, value, done);
      else cs.removeItem(key, done);
    } catch {
      done();
    }
  });
}
