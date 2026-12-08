export interface InlineKeyboardButton {
  text: string;
  url?: string;
  [key: string]: unknown;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface Chat {
  id: number;
  type: string;
  username?: string;
  title?: string;
}

export interface User {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  /** IETF language tag of the user's Telegram app language; optional */
  language_code?: string;
}

export interface MessageEntity {
  type: string;
  offset: number;
  length: number;
  [key: string]: unknown;
}

export interface Message {
  message_id: number;
  chat: Chat;
  from?: User;
  entities?: MessageEntity[];
  sender_chat?: Chat;
  text?: string;
  caption?: string;
  /** In a discussion group: the comment thread this message belongs to */
  message_thread_id?: number;
  media_group_id?: string;
  is_automatic_forward?: boolean;
  forward_origin?: { type: string; chat?: Chat; message_id?: number };
  reply_to_message?: Message;
  reply_markup?: InlineKeyboardMarkup;
}

export interface CallbackQuery {
  id: string;
  from: User;
  message?: Message;
  data?: string;
}

export interface Update {
  update_id: number;
  message?: Message;
  channel_post?: Message;
  callback_query?: CallbackQuery;
}

export class TelegramError extends Error {
  constructor(public method: string, public code: number, public description: string) {
    super(`${method}: ${code} ${description}`);
  }
}

export class Telegram {
  /**
   * By default the global fetch is wrapped in an arrow function: in Workers, calling fetch with another object as `this`
   * (e.g. stored as a property and called as `this.fetcher(...)`) throws "Illegal invocation".
   */
  constructor(
    private token: string,
    private fetcher: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T> {
    const res = await this.fetcher(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; error_code?: number; description?: string };
    if (!data.ok) throw new TelegramError(method, data.error_code ?? res.status, data.description ?? "unknown error");
    return data.result as T;
  }
}
