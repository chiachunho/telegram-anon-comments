import { Env, PostRef, PostTarget, isChannel, miniAppLink, postKey } from "./env";
import { InlineKeyboardButton, Message, Telegram, Update } from "./telegram";
import { timingSafeEqual } from "./crypto";
import { handleCallback } from "./admin";
import { sharedMessages } from "./i18n";
import { notifyReply } from "./replyNotify";

export async function handleWebhook(request: Request, env: Env, tg: Telegram): Promise<Response> {
  const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!env.WEBHOOK_SECRET || !timingSafeEqual(secret, env.WEBHOOK_SECRET)) {
    return new Response("forbidden", { status: 403 });
  }

  let update: Update;
  try {
    update = await request.json();
  } catch {
    return new Response("bad request", { status: 400 });
  }

  try {
    if (update.message) await onGroupMessage(update.message, env, tg);
    else if (update.callback_query) await handleCallback(update.callback_query, env, tg);
  } catch (err) {
    // Always return 200 so Telegram doesn't keep resending the same update
    console.error("webhook error", err instanceof Error ? err.message : err);
  }
  return new Response("ok");
}

/**
 * The anonymous comment entry lives only in the first message of the comment thread (the bot's reply), never as an inline button on the channel post:
 * when a post has inline buttons, the Telegram apps hide the native comments entry and the live comment count.
 */
function commentButton(env: Env, t: PostTarget): InlineKeyboardButton {
  return { text: env.BUTTON_TEXT || sharedMessages(env).commentButton, url: miniAppLink(env, t.channelId, t.postId) };
}

/**
 * Buttons older versions added to posts: "匿名留言" (links to the Mini App) and "查看留言" (View comments).
 * Those versions were Chinese only, so the literal text stays here regardless of DEFAULT_LOCALE.
 */
function isOurRow(env: Env, row: InlineKeyboardButton[]): boolean {
  return row.some((b) => typeof b.url === "string" && (b.url.startsWith(env.MINI_APP_LINK) || b.text === "查看留言"));
}

/** Remove the buttons older versions added to a post so the native comments entry comes back; other buttons on the post are kept */
async function removeOurButtons(t: PostTarget, fwd: Message, env: Env, tg: Telegram): Promise<void> {
  const rows = fwd.reply_markup?.inline_keyboard ?? [];
  const kept = rows.filter((row) => !isOurRow(env, row));
  if (kept.length === rows.length) return;
  await tg
    .call("editMessageReplyMarkup", {
      chat_id: t.channelId,
      message_id: t.postId,
      ...(kept.length ? { reply_markup: { inline_keyboard: kept } } : {}),
    })
    .catch((err) => console.error("remove buttons failed", err instanceof Error ? err.message : err));
}

/** Reply to the auto-forwarded message in the discussion group with the comment button, as the first message of the comment thread (in DEFAULT_LOCALE) */
async function replyWithButton(fwd: Message, t: PostTarget, env: Env, tg: Telegram) {
  await tg.call("sendMessage", {
    chat_id: fwd.chat.id,
    text: sharedMessages(env).discussionPrompt,
    reply_parameters: { message_id: fwd.message_id },
    reply_markup: { inline_keyboard: [[commentButton(env, t)]] },
  });
}

/** Message auto-forwarded from the channel into the discussion group → source channel and post */
function channelOrigin(env: Env, msg: Message | undefined): PostTarget | null {
  if (!msg?.is_automatic_forward) return null;
  const origin = msg.forward_origin;
  if (origin?.type !== "channel" || !isChannel(env, origin.chat?.id) || !origin.message_id) return null;
  return { channelId: String(origin.chat!.id), postId: origin.message_id };
}

async function savePost(env: Env, t: PostTarget, fwd: Message) {
  const ref: PostRef = { chat_id: fwd.chat.id, message_id: fwd.message_id };
  await env.POSTS.put(postKey(t.channelId, t.postId), JSON.stringify(ref));
}

async function onGroupMessage(msg: Message, env: Env, tg: Telegram) {
  const target = channelOrigin(env, msg);
  if (target) {
    if (msg.media_group_id) {
      // Each photo in an album is forwarded separately; only handle the first
      const mgKey = `mg:${target.channelId}:${msg.media_group_id}`;
      if (await env.POSTS.get(mgKey)) return;
      await env.POSTS.put(mgKey, String(target.postId), { expirationTtl: 86400 });
      await savePost(env, target, msg);
      await replyWithButton(msg, target, env, tg);
      return;
    }
    await savePost(env, target, msg);
    await replyWithButton(msg, target, env, tg);
    return;
  }

  if (msg.reply_to_message) await notifyReply(msg, env, tg);

  if (msg.text && /^\/enable(@\w+)?(\s|$)/.test(msg.text)) {
    await onEnableCommand(msg, env, tg);
  } else if (msg.text && /^\/chatid(@\w+)?\s*$/.test(msg.text)) {
    // Used to look up the group ID when setting ADMIN_CHAT_ID
    await tg.call("sendMessage", {
      chat_id: msg.chat.id,
      text: String(msg.chat.id),
      reply_parameters: { message_id: msg.message_id },
    });
  }
}

/**
 * An admin replies /enable to an older post's forwarded message in the discussion group:
 * enables comments on posts from before the bot went live, and removes buttons older versions added to the post.
 */
async function onEnableCommand(msg: Message, env: Env, tg: Telegram) {
  const fwd = msg.reply_to_message;
  const t = channelOrigin(env, fwd);
  if (!fwd || !t) return;
  if (!(await isAdmin(msg, t.channelId, env, tg))) return;

  await savePost(env, t, fwd);
  await removeOurButtons(t, fwd, env, tg);
  await replyWithButton(fwd, t, env, tg);
  await tg.call("deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id }).catch(() => {});
}

/** Whether the sender is an admin of the channel this post belongs to */
async function isAdmin(msg: Message, channelId: string, env: Env, tg: Telegram): Promise<boolean> {
  // Posting as that channel, or as an anonymous admin of this discussion group
  if (msg.sender_chat && (String(msg.sender_chat.id) === channelId || msg.sender_chat.id === msg.chat.id)) return true;
  if (!msg.from) return false;
  try {
    const member = await tg.call<{ status: string }>("getChatMember", { chat_id: channelId, user_id: msg.from.id });
    return member.status === "creator" || member.status === "administrator";
  } catch {
    return false;
  }
}
