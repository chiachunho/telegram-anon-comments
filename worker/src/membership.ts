import type { Telegram } from "./telegram";

/**
 * Comments are sent by the bot, so Telegram's own restrictions on the user
 * (being banned or muted in the discussion group, having left a private channel)
 * would not apply unless we check them here.
 *
 * Mirrors what Telegram enforces for native comments:
 * - banned (`kicked`) from the discussion group, or restricted without `can_send_messages` → refuse
 * - not in the discussion group while it requires joining to send messages → refuse
 * - private channel (no username) and the user is not a subscriber → refuse
 *
 * Errors from the Bot API propagate to the caller (fail closed).
 */

type ChatMember = { status: string; is_member?: boolean; can_send_messages?: boolean };
type ChatInfo = { title?: string; username?: string; join_to_send_messages?: boolean };

/** The channel's title and username, from the getChat call the check makes anyway (used by the admin log) */
export type ChannelInfo = { title?: string; username?: string };

export type Membership = { ok: true; channel: ChannelInfo } | { ok: false; reason: "restricted" | "join_group" | "not_subscriber" };

const NOT_IN_CHAT = new Set(["left", "kicked"]);

export async function checkMembership(
  tg: Telegram,
  userId: number,
  channelId: string,
  discussionChatId: number,
): Promise<Membership> {
  const member = await tg.call<ChatMember>("getChatMember", { chat_id: discussionChatId, user_id: userId });
  if (member.status === "kicked") return { ok: false, reason: "restricted" };
  if (member.status === "restricted" && member.can_send_messages === false) return { ok: false, reason: "restricted" };

  const inGroup = member.status === "restricted" ? member.is_member !== false : !NOT_IN_CHAT.has(member.status);
  if (!inGroup) {
    const group = await tg.call<ChatInfo>("getChat", { chat_id: discussionChatId });
    if (group.join_to_send_messages) return { ok: false, reason: "join_group" };
  }

  const channel = await tg.call<ChatInfo>("getChat", { chat_id: channelId });
  if (!channel.username) {
    const sub = await tg.call<ChatMember>("getChatMember", { chat_id: channelId, user_id: userId });
    const subscribed = sub.status === "restricted" ? sub.is_member !== false : !NOT_IN_CHAT.has(sub.status);
    if (!subscribed) return { ok: false, reason: "not_subscriber" };
  }

  return { ok: true, channel: { title: channel.title, username: channel.username } };
}
