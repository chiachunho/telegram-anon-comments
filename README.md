# Telegram Channel Anonymous Comments (Mini App)

**English** | [繁體中文](README.zh-TW.md)

Lets channel readers comment anonymously through a Telegram Mini App. The bot posts each comment to the post's comment thread on the reader's behalf.

```
Channel post ──(auto-forward)──▶ Discussion group
                                    │ The bot records "post ID → group message ID" (KV)
                                    │ and replies with a message carrying the
                                    │ "匿名留言" (Comment anonymously) button
                                    │ (the first comment in the thread)
                                    ▼
https://t.me/<bot>/<app>?startapp=<channelID>_<postID>&mode=compact
   ▼
Mini App (web/) ── Authorization: tma <initData> ──▶ Worker /api/comment
                                                       │ Verify the initData signature, rate limit
                                                       ▼
                                   sendMessage as a reply to the forwarded
                                   message in the discussion group
                                   → the comment appears under the original post
```

- The button is a plain URL button pointing to the Mini App's direct link (group messages cannot carry `web_app` buttons).
- The post ID comes from the **Telegram-signed `start_param`**, so the frontend cannot tamper with it.
- User identity is verified by the HMAC on `initData`, so no captcha is needed. Rate limiting uses an HMAC of the user ID; raw IDs are never stored.
- The web page and the API are served by the same Cloudflare Worker (Workers Static Assets), so there is no CORS to deal with.
- Commenters can set a **nickname**, shown in bold as `Nickname #3F2A`. `#3F2A` is derived from the account and fixed per person, so nobody can impersonate someone else's nickname. Without a nickname the name shows as "匿名" (Anonymous), and comments cannot be linked to each other.
- Optional **admin log group** (`ADMIN_CHAT_ID`): every comment is logged there with the real account, with "Delete comment" and "Ban this user" buttons.
- **Reply notifications (opt-in).** Commenters can tick "有人回覆時私訊通知我" (DM me when someone replies) before sending. When someone replies to that comment in the discussion group, the bot sends them a private message quoting the reply, with a "查看回覆" (View reply) button. Ticking the box asks for Telegram's permission for the bot to message them. Only direct replies to the comment count. Turn the feature off with `REPLY_NOTIFICATIONS = "off"`.
- The Mini App follows the user's Telegram theme colors (including dark mode).
- **Traditional Chinese and English.** The Mini App and its error messages follow each user: the language they pick in the top-right menu (saved in Telegram CloudStorage, so it follows them across devices), otherwise the device / browser language, otherwise the Telegram app language, otherwise `DEFAULT_LOCALE`. Text everyone sees the same copy of (the button and prompt in the comment thread, the anonymous name, the admin log) uses `DEFAULT_LOCALE` (`zh-TW` by default).

> Quoted UI strings in this document are given in Chinese with an English translation.

## Project structure

```
worker/   Cloudflare Worker (TypeScript)
  src/index.ts     Routing
  src/webhook.ts   Telegram webhook: records ID mappings, posts the button in the comment thread, /enable
  src/api.ts       /api/post, /api/comment
  src/admin.ts     Admin log group: logging, deleting comments, banning
  src/membership.ts  Applies Telegram restrictions (group bans/mutes, private channel subscription)
  src/nickname.ts  Nickname validation and display
  src/i18n.ts      Worker text in each language, and which language to use
  src/identity.ts  Hashes and codes derived from the user ID
  src/replyNotify.ts  Reply notifications: the opt-in record and the private message
  src/initData.ts  Mini App initData verification
  src/debug.ts     GET /debug/health health check (requires DEBUG_TOKEN)
  test/            vitest tests
web/      Mini App (TypeScript)
  src/app.ts       Frontend logic, compiled by esbuild to public/app.js at deploy time
  src/i18n.ts      Mini App text in each language, and the language choice
  src/storage.ts   Per-user settings (nickname, language) in Telegram CloudStorage
  src/telegram.d.ts  Telegram Mini App API types
  public/          index.html, style.css (plus the compiled app.js, not committed)
shared/
  api.ts           API types shared by the Worker and the Mini App
  locale.ts        Supported languages and language tag matching
```

Everything is TypeScript. `wrangler deploy` / `wrangler dev` run `npm run build:web` first to compile the frontend.

## Deployment

For the full walkthrough (creating the bot, the Mini App, the Cloudflare Worker, the webhook, a verification checklist and troubleshooting), see **[DEPLOYMENT.md](DEPLOYMENT.md)**.

Pushes to `main` are deployed automatically by GitHub Actions (`.github/workflows/ci.yml`). The required secrets and variables are listed in [DEPLOYMENT.md step 12](DEPLOYMENT.md#12-automatic-deployment-with-github-actions). Setting up an environment where Claude Code can query logs and health status directly is covered in [step 13](DEPLOYMENT.md#13-letting-claude-help-debug).

Setup needs no local machine: everything is done in a browser, the Telegram app and the Cloudflare and GitHub dashboards. Quick summary:

1. Create a bot with @BotFather, and add it as an admin of the channel (edit messages) and of the discussion group
2. Create a Cloudflare API token, and set the GitHub secrets (`CLOUDFLARE_API_TOKEN`, `BOT_TOKEN`) and variables (`CLOUDFLARE_ACCOUNT_ID`, `WORKER_URL`, `PROD_CHANNEL_ID`)
3. Create the Mini App with @BotFather `/newapp` pointing at the Worker URL, and put the direct link in the `MINI_APP_LINK` variable
4. Run the **CI / Deploy** workflow: it creates the KV namespace, deploys the Worker with its secrets and sets the webhook
5. (Optional) Create an admin log group, put its ID in the `ADMIN_CHAT_ID` variable, and run the workflow again

Deploying by hand with `wrangler` from your own machine is also covered in DEPLOYMENT.md.

## Administration

- **Older posts**: posts published before the bot went live have no ID mapping. In the discussion group, find the auto-forwarded message for that post,
  **reply to it** as an admin with `/enable`. The bot adds the mapping, replies in the comment thread with the button message, and removes the buttons that older versions added to the post (the command message is deleted automatically).
- **Admin log group** (when `ADMIN_CHAT_ID` is set): one log entry per comment, with "刪除留言" (Delete comment), "封鎖此人" (Ban this user) and "解除封鎖" (Unban) buttons.
- **The entry point lives in the comment thread**: channel posts themselves get no inline buttons, because when a post has inline buttons the Telegram apps hide the native comments entry and the live comment count. The anonymous comment button is the first message in the comment thread (the bot's reply); albums work the same way.
- **Closing comments on a post**: `npx wrangler kv key delete --binding POSTS post:<postID>`.

## Anonymity and abuse prevention

- Comments are anonymous only to **other Telegram users**.
  - **Without `ADMIN_CHAT_ID`**: the Worker does not record who commented. KV stores only an HMAC of the user ID (for rate limiting and bans).
  - **With `ADMIN_CHAT_ID`**: the real account behind each comment is kept in the admin log group, and the Mini App clearly tells users that channel admins can see who commented.
  - **Reply notifications**: when a commenter opts in, KV keeps a record linking that comment to their user ID, because the bot needs it to message them. The record is encrypted with a key derived from `BOT_TOKEN`, which stops someone who can only read the KV data, but not whoever holds `BOT_TOKEN` (the deployer). It expires after `REPLY_NOTIFY_RETENTION_DAYS` (30 days by default; `0` keeps it until it is removed), and is removed earlier when the comment is deleted from the admin log, or when a message to the commenter fails because they blocked the bot. Replies after it expires send no notification. The Mini App says this under the send button when the box is ticked. Comments without the box ticked leave no such record.
  - The deployer can still change the code to record identities; readers have to trust the deployer.
- The nickname `#code` is the first 4 characters of `HMAC(BOT_TOKEN, user ID)` and cannot be reversed into an account. Comments with a nickname can be linked together, which is the point of a nickname; people who don't want that can leave it empty.
- Nicknames are **not stored on the server**: they live in the user's own Telegram CloudStorage (synced across all devices with the account) and are sent by the Mini App with each comment. The server only validates them, never stores them. On older Telegram versions without CloudStorage, it falls back to that device's localStorage.
- Nicknames may not contain `#`, `@`, URLs, control characters or reserved words (管理員 "admin", 官方 "official", admin…). Add more with `RESERVED_NICKNAMES`.
- Comments are sent as plain text: no `parse_mode` is set, the bold name is applied with `entities`, so `*`, `<b>` and the like in a comment are not turned into formatting. Link previews are disabled too.
- Rate limit: one comment per person every `RATE_LIMIT_SECONDS` seconds.
- Admins can delete comments, ban and unban users from the log group; a banned user who opens the Mini App sees a message explaining they can no longer comment.
- Telegram's own restrictions still apply, even though the bot sends the comment: before each comment the Worker asks Telegram (`getChatMember`) whether the user is banned or muted in the discussion group, whether they need to join the group first (when the group requires joining to send messages), and, for a **private channel**, whether they are still subscribed. If any check fails, the comment is refused. If Telegram can't answer, the comment is refused too.

## Development

```bash
cd worker
npm test            # Unit tests
npm run typecheck   # Type checking for the Worker and the frontend
npm run build:web   # Compile the frontend only (wrangler deploy / dev run this automatically)
npx wrangler dev    # Local development; the Mini App must be opened from Telegram over an HTTPS URL, e.g. via a cloudflared tunnel
```
