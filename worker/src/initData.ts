import { hmacSha256, timingSafeEqual, toHex } from "./crypto";

export interface WebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface InitData {
  user: WebAppUser;
  authDate: number;
  startParam?: string;
}

/**
 * Verify a Telegram Mini App's initData.
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 * Returns null if verification fails.
 */
export async function validateInitData(
  initData: string,
  botToken: string,
  maxAgeSeconds: number,
  now: number = Math.floor(Date.now() / 1000),
): Promise<InitData | null> {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");

  const dataCheckString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join("\n");

  const secret = await hmacSha256("WebAppData", botToken);
  const expected = toHex(await hmacSha256(secret, dataCheckString));
  if (!timingSafeEqual(expected, hash.toLowerCase())) return null;

  const authDate = Number(params.get("auth_date"));
  if (!Number.isFinite(authDate) || now - authDate > maxAgeSeconds) return null;

  let user: WebAppUser;
  try {
    user = JSON.parse(params.get("user") ?? "");
  } catch {
    return null;
  }
  if (!user || typeof user.id !== "number") return null;

  return { user, authDate, startParam: params.get("start_param") ?? undefined };
}
