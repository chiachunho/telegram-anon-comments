import { Env, adminChatId, channelIds, isChannel, threadUrl } from "./env";
import { banKey, userHash } from "./identity";
import { CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup, MessageEntity, Telegram, TelegramError, User } from "./telegram";

/**
 * Admin log group (ADMIN_CHAT_ID):
 * every anonymous comment gets a log entry here, with the commenter's real account and "刪除留言" (Delete comment) / "封鎖此人" (Ban this user) buttons.
 * Anyone who can see this group can use the buttons, so only admins should be invited.
 */

export interface CommentRecord {
  channelId: string;
  postId: number;
  /** The comment the bot posted in the discussion group */
  commentChatId: number;
  commentMessageId: number;
  /** ID of this post's comment thread in the discussion group (the auto-forwarded message) */
  threadId: number;
  author: string;
  nickname: string;
  user: User;
  text: string;
}

function personName(user: User): string {
  return [user.first_name, user.last_name].filter(Boolean).join(" ") || "（沒有名字）";
}

const TITLE = "新匿名留言";
const SEPARATOR = "──────────";
/** Telegram's per-message length limit */
const MESSAGE_MAX = 4096;
/** Limit for the log entry itself, leaving room for status lines added later by the buttons */
const LOG_MAX = 3600;

/** Truncate by UTF-16 length (without splitting surrogate pairs), ending with … when cut */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const ch of text) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

export function buildLog(env: Env, r: CommentRecord) {
  // Name the channel when serving more than one
  const where = channelIds(env).length > 1 ? `頻道 ${r.channelId} · 貼文 #${r.postId}` : `貼文 #${r.postId}`;
  const header = [
    `${TITLE} · ${where}`,
    `暱稱：${r.nickname ? r.author : `（未設定，顯示為${r.author}）`}`,
    `留言者：${personName(r.user)}`,
    `${r.user.username ? `@${r.user.username}` : "（沒有 username）"} · ID ${r.user.id}`,
    SEPARATOR,
  ].join("\n");
  // Comments can be long (with a large MAX_LENGTH); with the header they could exceed Telegram's 4096-character limit
  const text = `${header}\n${truncate(r.text, LOG_MAX - header.length - 1)}`;
  const entities: MessageEntity[] = [{ type: "bold", offset: 0, length: TITLE.length }];
  return { text, entities };
}

/**
 * Add a status line to a log entry. The status goes above the divider: below it is the comment text,
 * where the commenter could type something like "已由 某某 刪除留言" (Comment deleted by Someone), but can't write above the divider.
 * Header lines (nickname, name) contain no line breaks, so the first "\ndivider\n" is the real divider.
 */
export function addStatus(text: string, entities: MessageEntity[], status: string) {
  let at = text.indexOf(`\n${SEPARATOR}\n`);
  if (at < 0) at = text.length;
  const insert = `\n${status}`;
  return {
    text: text.slice(0, at) + insert + text.slice(at),
    entities: [
      ...entities.map((e) => (e.offset >= at ? { ...e, offset: e.offset + insert.length } : e)),
      { type: "bold", offset: at + 1, length: status.length },
    ],
  };
}

interface LogRef {
  postId: number;
  commentChatId: number;
  commentMessageId: number;
  userId: number;
  /** Link for "查看留言" (View comments); callback data has no room for the channel ID, so updates reuse the link from the existing button */
  viewUrl?: string;
}

export function logKeyboard(r: LogRef, state: { deleted: boolean; banned: boolean }): { inline_keyboard: InlineKeyboardButton[][] } {
  const row1: InlineKeyboardButton[] = r.viewUrl ? [{ text: "查看留言", url: r.viewUrl }] : [];
  if (!state.deleted) {
    row1.push({ text: "刪除留言", callback_data: `d:${r.commentChatId}:${r.commentMessageId}:${r.postId}:${r.userId}` });
  }
  const row2: InlineKeyboardButton[] = [
    state.banned
      ? { text: "解除封鎖", callback_data: `u:${r.userId}:${r.postId}:${r.commentChatId}:${r.commentMessageId}:${state.deleted ? 1 : 0}` }
      : { text: "封鎖此人", callback_data: `b:${r.userId}:${r.postId}:${r.commentChatId}:${r.commentMessageId}:${state.deleted ? 1 : 0}` },
  ];
  return { inline_keyboard: [row1, row2] };
}

/** Called after a comment is sent. Failures are only logged and don't affect the comment itself. */
export async function sendAdminLog(env: Env, tg: Telegram, r: CommentRecord): Promise<void> {
  const chatId = adminChatId(env);
  if (!chatId) return;
  // If ADMIN_CHAT_ID is mistakenly the discussion group or channel, the log would expose commenters' real accounts to everyone
  if (chatId === String(r.commentChatId) || isChannel(env, chatId)) {
    console.error("admin log skipped: ADMIN_CHAT_ID must be a private admin group, not the discussion group or the channel");
    return;
  }
  try {
    await tg.call("sendMessage", {
      chat_id: chatId,
      ...buildLog(env, r),
      link_preview_options: { is_disabled: true },
      reply_markup: logKeyboard(
        {
          postId: r.postId,
          commentChatId: r.commentChatId,
          commentMessageId: r.commentMessageId,
          userId: r.user.id,
          viewUrl: threadUrl(r.commentChatId, r.threadId),
        },
        { deleted: false, banned: false },
      ),
    });
  } catch (err) {
    const hint =
      err instanceof TelegramError && /upgraded to a supergroup/i.test(err.description)
        ? " (ADMIN_CHAT_ID is outdated: the group became a supergroup and got a new ID; run /chatid again)"
        : "";
    console.error("admin log failed", (err instanceof Error ? err.message : err) + hint);
  }
}

export async function isBanned(env: Env, userId: number): Promise<boolean> {
  return (await env.POSTS.get(banKey(await userHash(env, userId)))) !== null;
}

function existingUrl(markup: InlineKeyboardMarkup | undefined): string | undefined {
  return markup?.inline_keyboard.flat().find((b) => typeof b.url === "string")?.url;
}

/** Number of numeric fields in each button's callback_data */
const ARITY: Record<string, number> = { d: 4, b: 5, u: 5 };

/** Handle buttons in the admin log */
export async function handleCallback(q: CallbackQuery, env: Env, tg: Telegram): Promise<void> {
  const chatId = adminChatId(env);
  const msg = q.message;
  const answer = (text: string) => tg.call("answerCallbackQuery", { callback_query_id: q.id, text }).catch(() => {});

  // Only accept buttons from the admin log group
  if (!chatId || !msg || String(msg.chat.id) !== chatId || !q.data) {
    await answer("無法執行");
    return;
  }

  // callback_data can be forged by a modified client, so check field count and format
  const [action, ...rest] = q.data.split(":");
  const nums = rest.map(Number);
  if (!Object.hasOwn(ARITY, action) || nums.length !== ARITY[action] || nums.some((n) => !Number.isSafeInteger(n))) {
    await answer("無法執行");
    return;
  }

  let status: string;
  let ref: LogRef;
  const viewUrl = existingUrl(msg.reply_markup);
  let state: { deleted: boolean; banned: boolean };

  try {
    if (action === "d") {
      const [commentChatId, commentMessageId, postId, userId] = nums;
      // Only delete comments in the discussion group; never allow targeting the channel or the log group itself
      if (isChannel(env, commentChatId) || String(commentChatId) === chatId) {
        await answer("無法執行");
        return;
      }
      ref = { postId, commentChatId, commentMessageId, userId, viewUrl };
      try {
        await tg.call("deleteMessage", { chat_id: commentChatId, message_id: commentMessageId });
        status = `已由 ${personName(q.from)} 刪除留言`;
      } catch (err) {
        if (err instanceof TelegramError && /not found/i.test(err.description)) {
          status = `${personName(q.from)} 嘗試刪除，但留言已不存在`;
        } else {
          // Usually the bot lacks the "Delete messages" permission in the discussion group; keep the button so admins can retry after fixing it
          await answer("刪除失敗：請確認 bot 在討論群組有「刪除訊息」權限");
          return;
        }
      }
      // The comment is already deleted; update the log even if the ban state can't be read. Pressing "封鎖此人" (Ban) again just bans again
      const banned = await isBanned(env, userId).catch(() => false);
      state = { deleted: true, banned };
    } else {
      const [userId, postId, commentChatId, commentMessageId, deleted] = nums;
      ref = { postId, commentChatId, commentMessageId, userId, viewUrl };
      const key = banKey(await userHash(env, userId));
      if (action === "b") {
        await env.POSTS.put(key, JSON.stringify({ at: Date.now() }));
        status = `已由 ${personName(q.from)} 封鎖此人`;
      } else {
        await env.POSTS.delete(key);
        status = `已由 ${personName(q.from)} 解除封鎖`;
      }
      state = { deleted: deleted === 1, banned: action === "b" };
    }
  } catch (err) {
    // E.g. over the KV daily write quota; always answer, otherwise the button keeps spinning
    console.error("admin action failed", err instanceof Error ? err.message : err);
    await answer("系統暫時無法處理，請稍後再試");
    return;
  }

  await answer(status);
  const reply_markup = logKeyboard(ref, state);
  // If the original text is unavailable (inaccessible message) or the status would exceed the limit, update only the buttons so the log isn't overwritten or the edit fails
  const edited = msg.text === undefined ? null : addStatus(msg.text, msg.entities ?? [], status);
  const call =
    edited && edited.text.length <= MESSAGE_MAX
      ? tg.call("editMessageText", {
          chat_id: msg.chat.id,
          message_id: msg.message_id,
          ...edited,
          link_preview_options: { is_disabled: true },
          reply_markup,
        })
      : tg.call("editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup });
  await call.catch((err) => console.error("edit admin log failed", err instanceof Error ? err.message : err));
}
