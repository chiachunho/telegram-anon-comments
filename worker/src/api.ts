import type { ApiError, ApiErrorCode, CommentRequest, CommentResult, PostInfo } from "../../shared/api";
import { Env, PostRef, PostTarget, adminChatId, legacyPostKey, num, parseStartParam, postKey, postUrl, threadUrl } from "./env";
import { InitData, validateInitData } from "./initData";
import { Telegram, TelegramError } from "./telegram";
import { banKey, rateKey, userHash, userTag } from "./identity";
import { NICKNAME_MAX, displayName, normalizeNickname } from "./nickname";
import { sendAdminLog } from "./admin";
import { checkMembership } from "./membership";

/**
 * Comment format: the first line is the bold nickname, the comment text starts on the second line.
 * Bold is applied via entities (UTF-16 offsets), not parse_mode, so the comment text is always plain text.
 */
export function formatComment(author: string, body: string) {
  return {
    text: `${author}\n${body}`,
    entities: [{ type: "bold", offset: 0, length: author.length }],
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function fail(status: number, error: ApiErrorCode, message: string): Response {
  return json({ ok: false, error, message } satisfies ApiError, status);
}

type Auth = { init: InitData; target: PostTarget } | Response;

/** Verify the user from `Authorization: tma <initData>` and get the channel and post IDs from the signed start_param */
async function authenticate(request: Request, env: Env): Promise<Auth> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^tma (.+)$/);
  if (!match) return fail(401, "unauthorized", "請從 Telegram 開啟此頁面");
  const init = await validateInitData(match[1], env.BOT_TOKEN, num(env.INIT_DATA_MAX_AGE, 86400));
  if (!init) return fail(401, "unauthorized", "驗證失敗，請關閉後重新開啟");
  const target = parseStartParam(env, init.startParam);
  if (!target) return fail(400, "no_post", "請從貼文留言區的「匿名留言」按鈕開啟");
  return { init, target };
}

async function getPost(env: Env, t: PostTarget): Promise<PostRef | null> {
  let raw = await env.POSTS.get(postKey(t.channelId, t.postId));
  const legacy = legacyPostKey(env, t.channelId, t.postId);
  if (!raw && legacy) raw = await env.POSTS.get(legacy);
  return raw ? (JSON.parse(raw) as PostRef) : null;
}

async function forgetPost(env: Env, t: PostTarget): Promise<void> {
  await env.POSTS.delete(postKey(t.channelId, t.postId));
  const legacy = legacyPostKey(env, t.channelId, t.postId);
  if (legacy) await env.POSTS.delete(legacy);
}

const BLOCKED_MESSAGE ="頻道管理員已停止你的匿名留言權限。如有疑問請直接聯絡頻道管理員。";

/**
 * Refuse users Telegram itself would not let comment (see membership.ts).
 * Returns null when allowed. Bot API failures fail closed.
 */
async function membershipError(env: Env, tg: Telegram, userId: number, t: PostTarget, post: PostRef): Promise<Response | null> {
  let m;
  try {
    m = await checkMembership(tg, userId, t.channelId, post.chat_id);
  } catch (err) {
    console.error("membership check failed", err instanceof Error ? err.message : err);
    return fail(502, "telegram_error", "無法確認留言權限，請稍後再試");
  }
  if (m.ok) return null;
  if (m.reason === "restricted") return fail(403, "blocked", "你在這個頻道的討論群組已被限制發言，無法匿名留言。");
  if (m.reason === "join_group") return fail(403, "not_member", "請先加入這個頻道的討論群組，才能留言。");
  return fail(403, "not_member", "你目前不是這個頻道的成員，無法留言。");
}

export async function handlePost(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;
  const hash = await userHash(env, auth.init.user.id);
  if (await env.POSTS.get(banKey(hash))) return fail(403, "blocked", BLOCKED_MESSAGE);
  const post = await getPost(env, auth.target);
  if (!post) return fail(404, "not_found", "這篇貼文目前不開放匿名留言");
  const denied = await membershipError(env, tg, auth.init.user.id, auth.target, post);
  if (denied) return denied;
  return json({
    ok: true,
    postId: auth.target.postId,
    postUrl: postUrl(env, auth.target.channelId, auth.target.postId),
    maxLength: num(env.MAX_LENGTH, 1000),
    tag: await userTag(env, auth.init.user.id),
    nicknameMax: NICKNAME_MAX,
    anonymousName: env.ANONYMOUS_NAME || "匿名",
    adminCanSee: adminChatId(env) !== null,
  } satisfies PostInfo);
}

export async function handleComment(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;
  const user = auth.init.user;

  let body: { [K in keyof CommentRequest]?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(400, "bad_request", "格式錯誤");
  }
  const text = typeof body.text === "string" ? body.text.replace(/\r\n/g, "\n").trim() : "";
  const maxLength = num(env.MAX_LENGTH, 1000);
  if (!text) return fail(400, "empty", "留言不能是空的");
  if ([...text].length > maxLength) return fail(400, "too_long", `留言最多 ${maxLength} 字`);

  const nick = normalizeNickname(body.nickname, env);
  if (!nick.ok) return fail(400, "bad_nickname", nick.message);

  const hash = await userHash(env, user.id);
  if (await env.POSTS.get(banKey(hash))) return fail(403, "blocked", BLOCKED_MESSAGE);

  const post = await getPost(env, auth.target);
  if (!post) return fail(404, "not_found", "這篇貼文目前不開放匿名留言");

  const denied = await membershipError(env, tg, user.id, auth.target, post);
  if (denied) return denied;

  // Rate limiting: KV stores only an HMAC of the user ID, never the raw ID
  const limit = num(env.RATE_LIMIT_SECONDS, 30);
  const rlKey = rateKey(hash);
  const now = Date.now();
  const last = Number(await env.POSTS.get(rlKey));
  if (last && now - last < limit * 1000) {
    const wait = Math.ceil((limit * 1000 - (now - last)) / 1000);
    return fail(429, "rate_limited", `留言太頻繁，請 ${wait} 秒後再試`);
  }
  // KV TTLs are at least 60 seconds
  await env.POSTS.put(rlKey, String(now), { expirationTtl: Math.max(60, limit) });

  const author = displayName(env, nick.nickname, await userTag(env, user.id));
  let sent: { message_id: number };
  try {
    sent = await tg.call<{ message_id: number }>("sendMessage", {
      chat_id: post.chat_id,
      ...formatComment(author, text),
      reply_parameters: { message_id: post.message_id, allow_sending_without_reply: false },
      link_preview_options: { is_disabled: true },
    });
  } catch (err) {
    await env.POSTS.delete(rlKey);
    if (err instanceof TelegramError && err.code === 400 && /not found/i.test(err.description)) {
      await forgetPost(env, auth.target);
      return fail(410, "gone", "這篇貼文已被刪除");
    }
    console.error("sendMessage failed", err instanceof Error ? err.message : err);
    return fail(502, "telegram_error", "送出失敗，請稍後再試");
  }

  await sendAdminLog(env, tg, {
    channelId: auth.target.channelId,
    postId: auth.target.postId,
    commentChatId: post.chat_id,
    commentMessageId: sent.message_id,
    threadId: post.message_id,
    author,
    nickname: nick.nickname,
    user,
    text,
  });

  // Nicknames aren't stored on the server; return the normalized value for the Mini App to save in the user's Telegram CloudStorage
  return json({
    ok: true,
    postUrl: postUrl(env, auth.target.channelId, auth.target.postId),
    threadUrl: threadUrl(post.chat_id, post.message_id),
    author,
    nickname: nick.nickname,
  } satisfies CommentResult);
}

/** Return a readable message when the API hits an unexpected error (e.g. over the KV daily write quota) */
export function internalError(err: unknown): Response {
  console.error("api error", err instanceof Error ? err.message : err);
  return fail(503, "unavailable", "系統暫時無法處理，請稍後再試");
}
