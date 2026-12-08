/** API types shared by the Worker and the Mini App */

import type { Locale } from "./locale";

export interface ApiError {
  ok: false;
  error: ApiErrorCode;
  message: string;
}

export type ApiErrorCode =
  | "unauthorized"
  | "no_post"
  | "not_found"
  | "blocked"
  | "not_member"
  | "bad_request"
  | "empty"
  | "too_long"
  | "bad_nickname"
  | "rate_limited"
  | "gone"
  | "telegram_error"
  | "unavailable";

/** GET /api/post */
export interface PostInfo {
  ok: true;
  postId: number;
  postUrl: string;
  maxLength: number;
  tag: string;
  nicknameMax: number;
  anonymousName: string;
  adminCanSee: boolean;
  /** The deployment's DEFAULT_LOCALE; the Mini App uses it when neither the device nor Telegram language is supported */
  defaultLocale: Locale;
  /** Whether the Mini App may offer "DM me when someone replies" (REPLY_NOTIFICATIONS isn't "off") */
  replyNotifications: boolean;
}

/** Body of POST /api/comment */
export interface CommentRequest {
  text: string;
  nickname?: string;
  /** Send the commenter a private message when someone replies to this comment; off unless true */
  notifyReplies?: boolean;
}

/** Successful POST /api/comment */
export interface CommentResult {
  ok: true;
  postUrl: string;
  /** Link to this post's comment thread (discussion group); the Mini App takes the user there after sending */
  threadUrl: string;
  author: string;
  /** Nickname as normalized by the server (empty string = anonymous); the Mini App saves it back to CloudStorage */
  nickname: string;
  /** Whether reply notifications were turned on for this comment */
  notifyReplies: boolean;
}
