import type { ApiError, ApiErrorCode, CommentRequest, CommentResult, PostInfo } from "../../shared/api";
import type { Locale } from "../../shared/locale";
import { Env, PostRef, PostTarget, adminChatId, legacyPostKey, num, parseStartParam, postKey, postUrl, threadUrl } from "./env";
import { InitData, validateInitData } from "./initData";
import { Telegram, TelegramError } from "./telegram";
import { banKey, rateKey, userHash, userTag } from "./identity";
import { NICKNAME_MAX, displayName, normalizeNickname } from "./nickname";
import { sendAdminLog } from "./admin";
import { ChannelInfo, checkMembership } from "./membership";
import { Messages, anonymousName, defaultLocale, messages, requestLocale } from "./i18n";
import { replyNotificationsEnabled, subscribe } from "./replyNotify";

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

type Auth = { init: InitData; target: PostTarget; m: Messages; locale: Locale } | Response;

/**
 * Verify the user from `Authorization: tma <initData>` and get the channel and post IDs from the signed start_param.
 * Messages follow the language the Mini App sends in Accept-Language, then the user's Telegram language.
 */
async function authenticate(request: Request, env: Env): Promise<Auth> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^tma (.+)$/);
  const early = messages(requestLocale(env, request));
  if (!match) return fail(401, "unauthorized", early.openFromTelegram);
  const init = await validateInitData(match[1], env.BOT_TOKEN, num(env.INIT_DATA_MAX_AGE, 86400));
  if (!init) return fail(401, "unauthorized", early.authFailed);
  const locale = requestLocale(env, request, init.user.language_code);
  const m = messages(locale);
  const target = parseStartParam(env, init.startParam);
  if (!target) return fail(400, "no_post", m.noPost);
  return { init, target, m, locale };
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

/**
 * Refuse users Telegram itself would not let comment (see membership.ts).
 * Returns the channel's info when allowed, or the error response. Bot API failures fail closed.
 */
async function membershipError(env: Env, tg: Telegram, m: Messages, userId: number, t: PostTarget, post: PostRef): Promise<Response | ChannelInfo> {
  let r;
  try {
    r = await checkMembership(tg, userId, t.channelId, post.chat_id);
  } catch (err) {
    console.error("membership check failed", err instanceof Error ? err.message : err);
    return fail(502, "telegram_error", m.membershipCheckFailed);
  }
  if (r.ok) return r.channel;
  if (r.reason === "restricted") return fail(403, "blocked", m.restricted);
  if (r.reason === "join_group") return fail(403, "not_member", m.joinGroup);
  return fail(403, "not_member", m.notMember);
}

export async function handlePost(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;
  const { m } = auth;
  const hash = await userHash(env, auth.init.user.id);
  if (await env.POSTS.get(banKey(hash))) return fail(403, "blocked", m.banned);
  const post = await getPost(env, auth.target);
  if (!post) return fail(404, "not_found", m.postClosed);
  const allowed = await membershipError(env, tg, m, auth.init.user.id, auth.target, post);
  if (allowed instanceof Response) return allowed;
  return json({
    ok: true,
    postId: auth.target.postId,
    postUrl: postUrl(env, auth.target.channelId, auth.target.postId),
    maxLength: num(env.MAX_LENGTH, 1000),
    tag: await userTag(env, auth.init.user.id),
    nicknameMax: NICKNAME_MAX,
    anonymousName: anonymousName(env),
    adminCanSee: adminChatId(env) !== null,
    defaultLocale: defaultLocale(env),
    replyNotifications: replyNotificationsEnabled(env),
  } satisfies PostInfo);
}

export async function handleComment(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;
  const user = auth.init.user;
  const { m } = auth;

  let body: { [K in keyof CommentRequest]?: unknown };
  try {
    body = await request.json();
  } catch {
    return fail(400, "bad_request", m.badRequest);
  }
  const text = typeof body.text === "string" ? body.text.replace(/\r\n/g, "\n").trim() : "";
  const maxLength = num(env.MAX_LENGTH, 1000);
  if (!text) return fail(400, "empty", m.empty);
  if ([...text].length > maxLength) return fail(400, "too_long", m.tooLong(maxLength));

  const nick = normalizeNickname(body.nickname, env, m);
  if (!nick.ok) return fail(400, "bad_nickname", nick.message);

  const hash = await userHash(env, user.id);
  if (await env.POSTS.get(banKey(hash))) return fail(403, "blocked", m.banned);

  const post = await getPost(env, auth.target);
  if (!post) return fail(404, "not_found", m.postClosed);

  const channel = await membershipError(env, tg, m, user.id, auth.target, post);
  if (channel instanceof Response) return channel;

  // Rate limiting: KV stores only an HMAC of the user ID, never the raw ID
  const limit = num(env.RATE_LIMIT_SECONDS, 30);
  const rlKey = rateKey(hash);
  const now = Date.now();
  const last = Number(await env.POSTS.get(rlKey));
  if (last && now - last < limit * 1000) {
    const wait = Math.ceil((limit * 1000 - (now - last)) / 1000);
    return fail(429, "rate_limited", m.rateLimited(wait));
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
      return fail(410, "gone", m.gone);
    }
    console.error("sendMessage failed", err instanceof Error ? err.message : err);
    return fail(502, "telegram_error", m.sendFailed);
  }

  // Only when the commenter asked for it; this is the one record in KV that links a comment to an account (see replyNotify.ts).
  // A failure here must not turn a sent comment into an error.
  let notifyReplies = body.notifyReplies === true && replyNotificationsEnabled(env);
  if (notifyReplies) {
    try {
      await subscribe(env, post.chat_id, sent.message_id, { u: user.id, l: auth.locale, t: post.message_id });
    } catch (err) {
      notifyReplies = false;
      console.error("reply subscription failed", err instanceof Error ? err.message : err);
    }
  }

  await sendAdminLog(env, tg, {
    channelId: auth.target.channelId,
    channelTitle: channel.title,
    postId: auth.target.postId,
    postUrl: channel.username
      ? `https://t.me/${channel.username}/${auth.target.postId}`
      : postUrl(env, auth.target.channelId, auth.target.postId),
    commentChatId: post.chat_id,
    commentMessageId: sent.message_id,
    threadId: post.message_id,
    author,
    nickname: nick.nickname,
    user,
    text,
    notifyReplies,
  });

  // Nicknames aren't stored on the server; return the normalized value for the Mini App to save in the user's Telegram CloudStorage
  return json({
    ok: true,
    postUrl: postUrl(env, auth.target.channelId, auth.target.postId),
    threadUrl: threadUrl(post.chat_id, post.message_id),
    author,
    nickname: nick.nickname,
    notifyReplies,
  } satisfies CommentResult);
}

/** Return a readable message when the API hits an unexpected error (e.g. over the KV daily write quota) */
export function internalError(env: Env, request: Request, err: unknown): Response {
  console.error("api error", err instanceof Error ? err.message : err);
  return fail(503, "unavailable", messages(requestLocale(env, request)).unavailable);
}
