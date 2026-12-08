import { Env, adminChatId, channelIds } from "./env";
import { timingSafeEqual } from "./crypto";
import { Telegram } from "./telegram";
import { LOCALES, matchLocale } from "../../shared/locale";

/**
 * GET /debug/health: checks in one go whether the whole deployment is configured correctly.
 *
 * Only enabled when the DEBUG_TOKEN secret is set, and requires the `X-Debug-Token` header.
 * The response contains no bot token, comment text or user data, only configuration and permission status.
 */

interface Check {
  name: string;
  ok: boolean;
  detail?: unknown;
}

type ChatMember = { status: string; can_edit_messages?: boolean; can_delete_messages?: boolean };
type Chat = { id: number; type: string; title?: string; username?: string; linked_chat_id?: number };

export async function handleDebug(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const token = env.DEBUG_TOKEN;
  const given = request.headers.get("x-debug-token") ?? "";
  // Return 404 when disabled or the token doesn't match, so the endpoint's existence isn't revealed
  if (!token || !timingSafeEqual(given, token)) return new Response("not found", { status: 404 });

  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok, detail });
  const call = async <T>(method: string, body: Record<string, unknown> = {}): Promise<T | { error: string }> => {
    try {
      return await tg.call<T>(method, body);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  };
  const isErr = (v: unknown): v is { error: string } => typeof v === "object" && v !== null && "error" in v;

  // bot
  const me = await call<{ id: number; username: string }>("getMe");
  add("bot token is valid", !isErr(me), isErr(me) ? me.error : { username: me.username });
  const botId = isErr(me) ? null : me.id;

  // language of shared messages
  add("DEFAULT_LOCALE is supported", !env.DEFAULT_LOCALE || matchLocale(env.DEFAULT_LOCALE) !== null, {
    DEFAULT_LOCALE: env.DEFAULT_LOCALE ?? "",
    supported: LOCALES,
  });

  // webhook
  const wh = await call<{
    url: string;
    pending_update_count: number;
    last_error_date?: number;
    last_error_message?: string;
    allowed_updates?: string[];
    max_connections?: number;
  }>("getWebhookInfo");
  if (isErr(wh)) {
    add("webhook", false, wh.error);
  } else {
    const expectedUrl = new URL("/telegram", request.url).toString();
    add("webhook points to this Worker", wh.url === expectedUrl, { url: wh.url, expected: expectedUrl });
    const needed = ["message", "callback_query"];
    const allowed = wh.allowed_updates ?? [];
    add("webhook allowed_updates", needed.every((u) => allowed.includes(u)), { allowed_updates: allowed, needed });
    add("webhook has no backlog", wh.pending_update_count < 10, { pending_update_count: wh.pending_update_count });
    add("webhook has no recent errors", !wh.last_error_message, {
      last_error_message: wh.last_error_message,
      last_error_at: wh.last_error_date ? new Date(wh.last_error_date * 1000).toISOString() : undefined,
    });
  }

  // Channels (checked once per CHANNEL_ID)
  const channels = channelIds(env);
  add("CHANNEL_ID is set", channels.length > 0, { channels });
  const discussionIds: string[] = [];
  for (const channelId of channels) {
    const label = channels.length > 1 ? `[${channelId}] ` : "";
    const channel = await call<Chat>("getChat", { chat_id: channelId });
    add(`${label}CHANNEL_ID is a channel`, !isErr(channel) && channel.type === "channel", isErr(channel) ? channel.error : { title: channel.title, type: channel.type });
    const discussionId = !isErr(channel) ? channel.linked_chat_id : undefined;
    add(`${label}channel has a linked discussion group`, discussionId !== undefined, { linked_chat_id: discussionId });
    if (discussionId !== undefined) discussionIds.push(String(discussionId));

    if (botId) {
      const m = await call<ChatMember>("getChatMember", { chat_id: channelId, user_id: botId });
      add(
        `${label}bot is a channel admin that can edit messages`,
        !isErr(m) && m.status === "administrator" && m.can_edit_messages === true,
        isErr(m) ? m.error : { status: m.status, can_edit_messages: m.can_edit_messages },
      );

      if (discussionId !== undefined) {
        const g = await call<ChatMember>("getChatMember", { chat_id: discussionId, user_id: botId });
        add(`${label}bot is a discussion group admin`, !isErr(g) && g.status === "administrator", isErr(g) ? g.error : { status: g.status });
        add(
          `${label}bot can delete discussion group messages`,
          !isErr(g) && g.can_delete_messages === true,
          isErr(g) ? g.error : { can_delete_messages: g.can_delete_messages },
        );
      }
    }
  }

  // Admin log group
  const admin = adminChatId(env);
  if (!admin) {
    add("admin log group", true, "disabled (ADMIN_CHAT_ID is empty)");
  } else {
    const safe = !channels.includes(admin) && !discussionIds.includes(admin);
    add("ADMIN_CHAT_ID is not a channel or discussion group", safe, { admin_chat_id: admin });
    const a = await call<Chat>("getChat", { chat_id: admin });
    add("bot is in the admin log group", !isErr(a), isErr(a) ? a.error : { title: a.title, type: a.type });
  }

  // Mini App link
  let linkOk = false;
  try {
    const u = new URL(env.MINI_APP_LINK);
    const parts = u.pathname.split("/").filter(Boolean);
    linkOk = u.hostname === "t.me" && parts.length === 2 && (isErr(me) || parts[0].toLowerCase() === me.username.toLowerCase());
  } catch {
    linkOk = false;
  }
  add("MINI_APP_LINK points to this bot's Mini App", linkOk, { mini_app_link: env.MINI_APP_LINK });

  // KV
  try {
    const list = await env.POSTS.list({ prefix: "post:", limit: 1000 });
    add("KV is readable", true, { posts: list.keys.length, more: !list.list_complete });
  } catch (err) {
    add("KV is readable", false, err instanceof Error ? err.message : String(err));
  }

  const ok = checks.every((c) => c.ok);
  return new Response(JSON.stringify({ ok, checks }, null, 2), {
    status: ok ? 200 : 500,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** GET /debug/posts: list recorded post → discussion group message mappings (IDs only, no comments or user data) */
export async function handleDebugPosts(request: Request, env: Env): Promise<Response> {
  const token = env.DEBUG_TOKEN;
  const given = request.headers.get("x-debug-token") ?? "";
  if (!token || !timingSafeEqual(given, token)) return new Response("not found", { status: 404 });

  const list = await env.POSTS.list({ prefix: "post:", limit: 100 });
  const posts = await Promise.all(
    list.keys.map(async ({ name }) => ({ key: name, ref: JSON.parse((await env.POSTS.get(name)) ?? "null") })),
  );
  return new Response(JSON.stringify({ posts, more: !list.list_complete }, null, 2), {
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

