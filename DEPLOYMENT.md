# Deployment guide

**English** | [繁體中文](DEPLOYMENT.zh-TW.md)

Deploying to Cloudflare Workers from scratch takes about 20–30 minutes.

There are two ways to deploy. The Telegram-side setup (steps 2, 3, 4, 6 and 8) is required for both:

- **Entirely in the cloud with GitHub Actions (recommended)**: you only need a browser, the Telegram app and the Cloudflare and GitHub dashboards; nothing runs on your own machine. Every push to `main` deploys, creates the KV namespace on the first run, uploads the secrets and sets the webhook. Follow [step 12](#12-automatic-deployment-with-github-actions) instead of steps 5 and 7.
- **Manual**: run `wrangler` on your own machine as in steps 5 and 7.

The service itself always runs on Cloudflare; your machine never needs to stay on.

What you get when it's done:

- The first message in the comment thread of every new channel post is the bot's reply with the "匿名留言" (Comment anonymously) button. The post itself gets no button, so the native comments entry and comment count still show.
- Tapping the button opens the Mini App inside Telegram. The submitted comment is posted by the bot to that post's comment thread, and the user is taken back to the thread afterwards.
- (Optional) The real account behind each comment is logged in an admin group, where you can delete comments or ban users.

> The bot's and Mini App's user-facing text is in Traditional Chinese. Quoted UI strings below are given in Chinese with an English translation.

## Contents

1. [Prerequisites](#1-prerequisites)
2. [Create the bot](#2-create-the-bot)
3. [Set up the channel and discussion group](#3-set-up-the-channel-and-discussion-group)
4. [Get the channel ID](#4-get-the-channel-id)
5. [Deploy the Worker](#5-deploy-the-worker)
6. [Create the Mini App](#6-create-the-mini-app)
7. [Set the webhook](#7-set-the-webhook)
8. [(Optional) Admin log group](#8-optional-admin-log-group)
9. [Verify](#9-verify)
10. [Updates and operations](#10-updates-and-operations)
11. [Troubleshooting](#11-troubleshooting)
12. [Automatic deployment with GitHub Actions](#12-automatic-deployment-with-github-actions)
13. [Letting Claude help debug](#13-letting-claude-help-debug)

---

## 1. Prerequisites

| What | Notes |
|---|---|
| Telegram account | Must be the channel owner, or an admin with the "Add new admins" permission |
| A Telegram channel | Public or private |
| A discussion group | Hosts the channel's comments; can be a newly created supergroup |
| Cloudflare account | The free plan is enough for a typical channel; see the limits below |
| Node.js 20 or later | Manual path only, to run `wrangler`. Not needed with GitHub Actions |

> **Free plan limits**: Workers allow 100,000 requests per day; KV allows 100,000 reads and 1,000 writes per day.
> Each new post costs 1 write and each comment costs 1 write (the rate-limit record), so **about 1,000 comments + posts per day** is the ceiling.
> Beyond that, writes fail for the rest of the day and comments cannot be sent; the quota resets at 00:00 UTC. Busy channels should upgrade to Workers Paid (USD 5/month).

For the manual path, get the project and install dependencies (the GitHub Actions path skips this; fork or push the repo to your own GitHub account instead):

```bash
git clone <this repo's URL>
cd telegram-anon-comments/worker
npm ci
```

All commands below are run in the `worker/` directory.

---

## 2. Create the bot

1. Open [@BotFather](https://t.me/BotFather) in Telegram and send `/newbot`.
2. Follow the prompts to enter the bot's display name and username (it must end in `bot`, e.g. `my_comment_bot`).
3. BotFather replies with a **bot token** that looks like `123456789:AAH...`.

> The bot token is the bot's password. Don't paste it in chats, commit it to git, or put it in `wrangler.toml`. If it leaks, use `/revoke` in BotFather to get a new one, then redo [the secret setup in step 5](#55-set-secrets) and [step 7](#7-set-the-webhook) (with GitHub Actions: update the `BOT_TOKEN` secret and rerun the workflow, see [12.5](#125-ongoing-maintenance)).

Recommended (optional):

- `/setdescription`, `/setuserpic`: make the bot look more official
- `/setjoingroups` → `Disable`: stops others from adding the bot to other groups. **Only turn this off after steps 3 and 8 have added the bot to the groups it needs**; once disabled, the bot cannot be added to any group.

---

## 3. Set up the channel and discussion group

### 3.1 Link a discussion group

Channel → Edit → **Discussion** → choose or create a group.

Once linked, every channel post is automatically forwarded to that group, and a "Comments" entry appears under the post. This auto-forwarded message is exactly how the bot knows where to attach comments.

### 3.2 Add the bot as a channel admin

Channel → Administrators → Add Admin → search for the bot's username.

The only permission needed:

- ✅ **Edit messages of others**: needed by `/enable` to remove buttons that older versions added to posts; the health check also checks it

All other permissions can be turned off.

### 3.3 Add the bot as a discussion group admin

Discussion group → Administrators → Add Admin → search for the bot.

Permissions needed:

- ✅ **Delete messages**: needed by the "Delete comment" button in the admin log and for `/enable` to delete its command message
- "Send messages" is a default member permission and needs no extra setting

> Why it must be an admin: Telegram bots have "privacy mode" on by default, so in groups they only receive commands and replies to the bot. As an admin, the bot receives every message, including the channel's auto-forward.
> Alternatively, turn privacy mode off with BotFather `/setprivacy` → `Disable`, but making the bot an admin is simpler.

---

## 4. Get the channel ID

The channel ID is a number starting with `-100`. The most reliable way is to ask Telegram directly:

1. Make sure the bot is already a channel admin (3.2).
2. Publish any post in the channel (you can delete it later).
3. Open this URL in a browser (replace `<BOT_TOKEN>` with your token):

   ```
   https://api.telegram.org/bot<BOT_TOKEN>/getUpdates
   ```

   (or run `curl -s "<that URL>" | python3 -m json.tool`) and find `channel_post.chat.id`:

   ```json
   "channel_post": {
     "chat": { "id": -1001234567890, "title": "Your channel", "type": "channel" },
     ...
   }
   ```

`-1001234567890` is your `CHANNEL_ID`.

> `getUpdates` only works while **no webhook is set**. If you already set one, open
> `https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook` first, then set it again afterwards (step 7, or rerun the GitHub Actions workflow).

---

## 5. Deploy the Worker

### 5.1 Log in to Cloudflare

```bash
npx wrangler login
```

This opens a browser to authorize. In environments without a browser (e.g. CI), use an API token instead: create a token with `Workers Scripts:Edit` and `Workers KV Storage:Edit` permissions and set it as the `CLOUDFLARE_API_TOKEN` environment variable.

### 5.2 The KV namespace

Nothing to do: `[[kv_namespaces]]` in `wrangler.toml` has no `id`, so the first `wrangler deploy` creates a namespace named `telegram-anon-comments-posts` and binds it to the Worker. Later deploys keep the binding already on the Worker, even without an `id` in the file. This is Wrangler's [automatic resource provisioning](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning) (Wrangler 4.45 or later; still in beta).

On your own machine, Wrangler offers to write the new `id` back into `wrangler.toml`; you can keep or discard that change. GitHub Actions doesn't write it anywhere. Instead, when `KV_NAMESPACE_ID` is unset, each deploy looks up the namespace named `telegram-anon-comments-posts` through the Cloudflare API and pins its `id`, so the same namespace is used even if the Worker is deleted and recreated. The run's summary page shows the `id`.

To use a namespace you already have instead, add its `id` under `binding = "POSTS"`. You can create one on the **Workers KV** page of the Cloudflare dashboard (**Create instance**) or with `npx wrangler kv namespace create POSTS`.

### 5.3 Fill in the settings

Edit `[vars]` in `wrangler.toml`:

| Variable | Required | Description | Example |
|---|---|---|---|
| `CHANNEL_ID` | ✅ | The channel ID from step 4. To serve several channels (e.g. production + test), separate them with commas; the first is the primary channel | `-1001234567890` or `-100111,-100222` |
| `CHANNEL_USERNAME` | | If the **primary channel** is public, its username (without `@`), used to build "back to post" links. Leave empty for private channels. Other channels always use `t.me/c/...` links | `mychannel` |
| `MINI_APP_LINK` | ✅ | The Mini App direct link. You only get it in step 6, so keep the default for now | `https://t.me/my_comment_bot/comment` |
| `DEFAULT_LOCALE` | | Language of text everyone sees (the button and prompt in the comment thread, the anonymous name, the admin log) and the fallback for users whose language isn't supported: `zh-TW` or `en`. The Mini App itself follows each user's language | `zh-TW` (default) |
| `BUTTON_TEXT` | | Text of the button in the comment thread. Empty uses the `DEFAULT_LOCALE` text | `匿名留言` / `Comment anonymously` |
| `ANONYMOUS_NAME` | | Bold name shown on the first line of a comment without a nickname. Empty uses the `DEFAULT_LOCALE` text | `匿名` / `Anonymous` |
| `ADMIN_CHAT_ID` | | ID of the admin log group, see [step 8](#8-optional-admin-log-group). Leave empty for full anonymity with no log | `-1009876543210` |
| `RESERVED_NICKNAMES` | | Extra banned nickname words, comma-separated. Built in: 管理員 (admin), 官方 (official), admin, bot, the anonymous name in every language (匿名, Anonymous), the channel username, etc. | `小編,站長` |
| `MAX_LENGTH` | | Maximum comment length (in characters; an emoji counts as one) | `1000` |
| `RATE_LIMIT_SECONDS` | | Minimum interval between two comments by the same person (seconds) | `30` |
| `INIT_DATA_MAX_AGE` | | How long after opening the Mini App a comment can still be sent (seconds). After that, reopen it | `86400` |
| `REPLY_NOTIFICATIONS` | | `off` hides the "有人回覆時私訊通知我" (DM me when someone replies) checkbox and sends no reply notifications. Anything else leaves them on. When a commenter ticks it, KV keeps an encrypted record linking that comment to their account (see the README's anonymity section) | on (default) / `off` |
| `REPLY_NOTIFY_RETENTION_DAYS` | | Days that record is kept; replies after that send no notification. Empty or invalid uses 30. `0` keeps records with no expiry. Fractions work, but Cloudflare KV can't expire anything sooner than 60 seconds | `30` (default) |

### 5.4 First deploy

```bash
npx wrangler deploy
```

On success it prints the Worker URL, e.g.:

```
https://telegram-anon-comments.<your-subdomain>.workers.dev
```

Note this URL; you need it in the next step. Opening it in a browser should show "請從 Telegram 開啟" (Please open from Telegram), meaning the page is live.

> To use your own domain: Cloudflare dashboard → Workers & Pages → this Worker → Settings → Domains & Routes → Add → Custom domain. Use the custom domain in all later steps.

### 5.5 Set secrets

```bash
npx wrangler secret put BOT_TOKEN
# Paste the bot token from step 2

openssl rand -hex 32
# Generates a random value; copy it
npx wrangler secret put WEBHOOK_SECRET
# Paste the random value
```

`WEBHOOK_SECRET` confirms that requests to `/telegram` really come from Telegram. Step 7 uses the same value, so keep it in your password manager.

Secrets take effect immediately; no redeploy needed.

---

## 6. Create the Mini App

1. Go back to [@BotFather](https://t.me/BotFather) and send `/newapp`.
2. Choose your bot.
3. Enter, in order:
   - **Title**: e.g. "匿名留言" (Anonymous comments)
   - **Description**: e.g. "Comment anonymously on channel posts"
   - **Photo**: a 640×360 image (required; any image will do, you can change it later)
   - **GIF**: send `/empty` to skip
   - **Web App URL**: the Worker URL from step 5.4, e.g. `https://telegram-anon-comments.<your-subdomain>.workers.dev/`
   - **Short name**: the short name used in the URL, e.g. `comment`
4. BotFather replies with the direct link: `https://t.me/<bot_username>/comment`

Put this link in `MINI_APP_LINK` in `wrangler.toml`, then redeploy:

```bash
npx wrangler deploy
```

> The Mini App must belong to the **same bot**. When the Mini App opens, Telegram signs the user data with that bot's token, and the Worker verifies it with `BOT_TOKEN`. If they are different bots, comments will always fail with "驗證失敗" (Verification failed).

To change the Mini App URL later: BotFather `/myapps` → choose the app → Edit Web App URL.

---

## 7. Set the webhook

Tell Telegram to send the bot's updates to the Worker:

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H 'content-type: application/json' \
  -d '{
    "url": "https://<Worker URL>/telegram",
    "secret_token": "<WEBHOOK_SECRET>",
    "allowed_updates": ["message", "callback_query"],
    "max_connections": 1,
    "drop_pending_updates": true
  }'
```

It should return `{"ok":true,"result":true,"description":"Webhook was set"}`.

What each parameter does:

| Parameter | Purpose |
|---|---|
| `secret_token` | Telegram sends it in the `X-Telegram-Bot-Api-Secret-Token` header on every request; the Worker rejects requests where it doesn't match |
| `allowed_updates` | Receive only the update types needed, to cut request volume. `callback_query` is for the buttons in the admin log |
| `max_connections: 1` | Process updates one at a time, so the photos of one album aren't handled concurrently and replied to twice |
| `drop_pending_updates` | Discard old updates that piled up while testing in step 4 |

Check the status:

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"
```

`pending_update_count` should be `0`, with no `last_error_message`.

---

## 8. (Optional) Admin log group

Once set up, every anonymous comment leaves a log entry in a **private, admins-only group**:

```
我的頻道 · 貼文 #123 · 小藍 #3F2A · 🔔 回覆通知   (My channel · Post #123 · 小藍 #3F2A · 🔔 Reply DMs)
王小明 · ID 12345678
──────────
Comment text…
[查看留言] [刪除留言]              ([View comments] [Delete comment])
[封鎖此人]                        ([Ban this user])
```

- The first line is how the comment appears publicly: the channel and post, linked to the post, then the name shown (匿名 "Anonymous" when there is no nickname). 🔔 回覆通知 (Reply DMs) appears only when the commenter asked for a private message on replies.
- The second line is the real account: the name is a mention that opens their profile, followed by their user ID. Telegram may not open the profile for every account (e.g. depending on their privacy settings); the ID is always there.
- **查看留言 (View comments)**: opens this post's comment thread in the discussion group
- **刪除留言 (Delete comment)**: the bot deletes the comment in the discussion group and adds a bold "已由 某某 刪除留言" (Comment deleted by Someone) note above the log's divider line (the comment text sits below the divider, so the commenter cannot fake this line)
- **封鎖此人 / 解除封鎖 (Ban this user / Unban)**: a banned user who opens the Mini App sees "你已無法在此頻道留言" (You can no longer comment in this channel)

> **Everyone in the group can see who commented and can press these buttons**, so only invite admins you trust.
> Once this is set, the note under the Mini App's send button automatically changes to say that channel admins can see the commenter's identity in order to handle abuse.

Steps:

1. Create a new Telegram group, e.g. "匿名留言紀錄" (Anonymous comment log), and invite only admins.
2. Add the bot to the group (a regular member is enough; it doesn't need to be an admin).
3. Send `/chatid@<bot_username>` in the group. The bot replies with the group ID, e.g. `-1009876543210`.

   > The `@<bot_username>` suffix is required: when the bot is not a group admin, it only receives commands explicitly addressed to it.
   > If the bot doesn't respond, make sure the webhook from step 7 is set.
   > If a basic group is later upgraded to a supergroup (e.g. by changing "Chat history for new members"), its ID changes and logging stops; look up the ID again and update it.

4. Put the ID in `ADMIN_CHAT_ID` in `wrangler.toml` and redeploy:

   ```bash
   npx wrangler deploy
   ```

5. Make sure `allowed_updates` from step 7 includes `callback_query`, otherwise the buttons do nothing.

To stop logging: set `ADMIN_CHAT_ID` back to an empty string and redeploy. Existing log entries in the group have to be deleted by hand.

---

## 9. Verify

Test in this order:

- [ ] **Button**: publish a text-only post in the channel → the post itself has no button and the comments entry shows as usual; open the comment thread and the first message is the bot's "點下方按鈕即可匿名留言" (Tap the button below to comment anonymously)
- [ ] **Comment count**: the bot's reply counts as a comment, so new posts show "1 comment"
- [ ] **ID mapping**: in the Cloudflare dashboard, open **Workers KV** → `telegram-anon-comments-posts` → **KV Pairs** (or run `npx wrangler kv key list --binding POSTS --remote`); you should see `post:<channelID>:<postID>`
- [ ] **Open the Mini App**: tap the button → the comment page opens inside Telegram, with colors matching your Telegram theme
- [ ] **Send a comment**: leave the nickname empty, type something, send → shows "已送出" (Sent)
- [ ] **Comment appears**: open the post's comment thread; the bot's comment is there, with a bold "匿名" (Anonymous) on the first line
- [ ] **Nickname**: open the Mini App again, enter a nickname (e.g. "小藍"), send → the first line is a bold "小藍 #XXXX". Close and reopen; the nickname is filled in automatically (it is stored in your Telegram CloudStorage, so it carries over to other devices too)
- [ ] **Reserved words**: enter "管理員" (admin) as the nickname → sending shows that it can't be used
- [ ] **Rate limit**: send another comment within 30 seconds → shows "留言太頻繁" (Commenting too often)
- [ ] **Album**: publish an album with several photos → the first message in the comment thread is still the bot's button reply, and it appears only once
- [ ] **Dark theme**: switch Telegram to night mode and open the Mini App; the page turns dark too

If you set up the admin log group, also test:

- [ ] **Log**: every comment produces an entry in the log group with the correct account
- [ ] **Notice text**: the note under the Mini App's send button says channel admins can see who commented
- [ ] **Delete**: press "刪除留言" (Delete comment) → the comment disappears from the discussion group and the log entry gets "已由 某某 刪除留言" (Comment deleted by Someone)
- [ ] **Ban**: press "封鎖此人" (Ban this user) → opening the Mini App with that account shows "你已無法在此頻道留言" (You can no longer comment in this channel); after "解除封鎖" (Unban) it works again
- [ ] **Telegram restrictions**: mute or ban a test account in the discussion group → opening the Mini App with it shows "你已無法在此頻道留言" (You can no longer comment in this channel). For a private channel, an account that left the channel can no longer comment either

If everything passes, you're done. You can delete the test post from step 4.

### Enabling comments on posts from before the bot went live

The bot never saw the auto-forwards of older posts, so it has no mapping for them. In the discussion group, find that post's forwarded message:

1. As a **channel** admin, **reply** to the forwarded message (being only a discussion group admin is not enough)
2. Send `/enable`

The bot adds the mapping, replies in the comment thread with the button message, and deletes your command message.

> Older versions added "匿名留言" (Comment anonymously) and "查看留言" (View comments) buttons to posts, which made the native comments entry disappear. Running `/enable` on those posts removes those two buttons (other buttons on the post are kept), and the comments entry comes back.

---

## 10. Updates and operations

### Updating the code

If [GitHub Actions](#12-automatic-deployment-with-github-actions) is set up, pushing to `main` deploys automatically. To deploy by hand:

```bash
git pull
cd worker
npm ci
npm test
npm run typecheck
npx wrangler deploy   # Compiles the frontend (web/src/app.ts) first
```

The webhook and secrets usually don't need to be reset.

> **Upgrading from an older version without the admin log**: run `setWebhook` from [step 7](#7-set-the-webhook) again to add `callback_query` to `allowed_updates`.

### Live logs

Cloudflare dashboard → **Workers & Pages** → this Worker → **Logs** (`[observability]` is enabled in `wrangler.toml`). On your own machine you can also run:

```bash
npx wrangler tail
```

The code deliberately does not log comment text or user IDs; you will only see error messages such as `add button failed`, `sendMessage failed`, `admin log failed`.

### Common KV operations

Keys can be browsed in the Cloudflare dashboard (**Workers KV** → the namespace → **KV Pairs**). The commands below need `wrangler` on your machine or in a [Claude environment](#13-letting-claude-help-debug):

```bash
# List all posts open for comments
npx wrangler kv key list --binding POSTS --remote --prefix post:

# Close anonymous comments on a post (the button stays, but opening it shows comments are closed)
npx wrangler kv key delete --binding POSTS --remote post:<channelID>:<postID>
```

Keys in KV:

| Key | Content | Retention |
|---|---|---|
| `post:<channelID>:<postID>` | `{chat_id, message_id}`: the matching forwarded message in the discussion group | Permanent; removed automatically when the post is deleted |
| `post:<postID>` | Old format (from before multi-channel support), primary channel only, still readable | Same as above |
| `mg:<channelID>:<albumID>` | Whether an album has already been handled | 1 day |
| `rl:<user hash>` | Time of the last comment, for rate limiting | `RATE_LIMIT_SECONDS`, at least 60 seconds (KV's minimum) |
| `ban:<user hash>` | Banned users | Permanent; deleted on unban |

The "user hash" is `HMAC(BOT_TOKEN, user ID)`; raw user IDs never appear in KV.

Nicknames are not in KV: they live in each user's own Telegram CloudStorage and are not stored on the server.

> After changing `BOT_TOKEN` (e.g. with `/revoke`), hashes and nickname codes change: everyone's `#code` changes and the ban list stops working (nicknames themselves are unaffected).

### Rollback

Cloudflare dashboard → **Workers & Pages** → this Worker → **Deployments** → the version's **⋯** menu → **Rollback** ([docs](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)). Or with `wrangler`:

```bash
npx wrangler deployments list   # Find the version to go back to
npx wrangler rollback <version-id>
```

### Decommissioning

Open `https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook` to stop receiving updates, then delete the Worker and the KV namespace in the Cloudflare dashboard. Or with `wrangler`:

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook"   # Stop receiving updates
npx wrangler delete                                            # Delete the Worker
npx wrangler kv namespace delete --binding POSTS               # Delete the data
```

Buttons already posted do not disappear automatically; tapping them will fail to open.

---

## 11. Troubleshooting

Start with `getWebhookInfo` (step 7) and `npx wrangler tail`; most problems show up in one of the two.

| Symptom | Likely cause | Fix |
|---|---|---|
| No bot button in a new post's comment thread | The bot is not a discussion group admin and doesn't receive the auto-forward | Check 3.3 |
| | Webhook not set correctly | Check `url` and `last_error_message` in `getWebhookInfo` |
| | Wrong `CHANNEL_ID` | Look it up again with step 4. It must start with `-100` |
| `getWebhookInfo` shows `403 Forbidden` | The `secret_token` Telegram sends differs from the Worker's `WEBHOOK_SECRET` | Rerun step 7 with the same value |
| The Mini App shows "這篇貼文目前不開放匿名留言" (Anonymous comments are not open on this post) | No mapping for this post in KV: the bot is not a discussion group admin and doesn't receive the auto-forward | Check 3.3, then fill it in with `/enable` |
| | The post was published before the bot went live | Fill it in with `/enable` |
| Shows "驗證失敗，請關閉後重新開啟" (Verification failed, please close and reopen) | `BOT_TOKEN` is not the bot that owns the Mini App | See the note in step 6 |
| | The Mini App has been open too long (over `INIT_DATA_MAX_AGE`) | Close and reopen |
| Shows "請從貼文留言區的「匿名留言」按鈕開啟" (Please open from the "Comment anonymously" button in the post's comment thread) | Opened from the bot menu or a link without `startapp` | It must be opened from the button in the comment thread. Check that `MINI_APP_LINK` is correct |
| Shows "送出失敗，請稍後再試" (Sending failed, please try again later) | The bot can't post in the discussion group (e.g. the group allows only admins to post) | Make sure the bot is a group admin |
| Shows "這篇貼文已被刪除" (This post has been deleted) | The forwarded message in the discussion group was deleted, so comments have nowhere to attach | Can't be recovered; this post can no longer take comments |
| Sending shows "系統暫時無法處理" (The system can't process this right now) and the log has KV errors | Over the KV free plan's 1,000 writes per day | Wait for the daily reset, or upgrade to Workers Paid |
| Nickname shows "這個暱稱無法使用" (This nickname can't be used) | Contains a reserved word (管理員, 官方, admin, bot, 匿名, the channel username…) | Pick another nickname, or check whether `RESERVED_NICKNAMES` is too broad |
| The admin log group gets no entries | Wrong `ADMIN_CHAT_ID`, the bot isn't in the group, the group was upgraded to a supergroup and its ID changed, or the discussion group / channel was entered by mistake (in that case logging is skipped so commenter identities aren't exposed) | Send `/chatid@<bot_username>` in the log group to look it up again; check `wrangler tail` for `admin log failed` or `admin log skipped` |
| Log buttons do nothing | `allowed_updates` lacks `callback_query` | Rerun step 7 |
| "刪除留言" (Delete comment) shows "刪除失敗" (Delete failed) | The bot lacks the "Delete messages" permission in the discussion group | Check 3.3, then press the button again |
| `/chatid` gets no response | Missing `@<bot_username>`, or webhook not set | Send `/chatid@<bot_username>`; check step 7 |
| `wrangler deploy` says the KV namespace can't be found | `KV_NAMESPACE_ID` (or the `id` in `wrangler.toml`) points to a namespace that doesn't exist in this account | Correct it, or remove it to let Wrangler create one (5.2) |
| The deploy fails while provisioning the KV namespace | The Cloudflare API token lacks `Workers KV Storage: Edit` | Add that permission to the token (12.1) |
| `getUpdates` returns `Conflict: can't use getUpdates method while webhook is active` | A webhook is already set | `deleteWebhook` first, then set it again afterwards |

---

## 12. Automatic deployment with GitHub Actions

`.github/workflows/ci.yml` does two things:

| Trigger | What it does |
|---|---|
| Any push or PR | Type checking, tests, frontend build, `wrangler deploy --dry-run` |
| Push to `main`, or manual run (Actions → CI / Deploy → Run workflow) | After the checks pass: deploy the Worker (creating the KV namespace on the first run, uploading the secrets) → set the Telegram webhook → confirm the site and API respond → if `DEBUG_TOKEN` is set, run the [health check](#131-health-check-endpoint) once |

If secrets or variables are missing, the deploy job is **skipped** with a warning listing what's missing; it does not fail.

### 12.1 Create a Cloudflare API token

Cloudflare dashboard → avatar at top right → **My Profile** → **API Tokens** → **Create Token** → choose the **Edit Cloudflare Workers** template:

- **Account Resources**: choose your account
- **Zone Resources**: without a custom domain, **All zones from an account** is fine

Check that the permission list includes **Workers KV Storage: Edit** (the first deploy uses it to create the KV namespace). Copy the token after creating it (it is shown only once).

The Account ID is on the right side of the **Workers & Pages** page in the Cloudflare dashboard.

### 12.2 Set GitHub secrets and variables

GitHub repo → **Settings** → **Secrets and variables** → **Actions**.

**Secrets** (Secrets tab → New repository secret):

| Name | Required | Value |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✅ | The token from 12.1 |
| `BOT_TOKEN` | ✅ | The bot token from BotFather |
| `WEBHOOK_SECRET` | | Random value that Telegram sends with each webhook request. Leave it unset and the workflow derives one from `BOT_TOKEN` (a SHA-256 hex digest). If you set it, use only `A-Z a-z 0-9 _ -`, e.g. from a password manager or `openssl rand -hex 32` |
| `DEBUG_TOKEN` | | Enables the `/debug/health` health check, `openssl rand -hex 32`. See [step 13](#13-letting-claude-help-debug) |

**Variables** (Variables tab → New repository variable):

| Name | Required | Value | Maps to |
|---|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare account ID | |
| `KV_NAMESPACE_ID` | | Leave unset to have the first deploy create `telegram-anon-comments-posts` and later deploys find it by name (see [5.2](#52-the-kv-namespace)). Set it to use a namespace with another name; **if you already deploy with it, keep it** | Added as the `id` in `wrangler.toml` |
| `WORKER_URL` | ✅ | Worker URL, e.g. `https://telegram-anon-comments.<subdomain>.workers.dev` | Used to set the webhook and to check |
| `PROD_CHANNEL_ID` | ✅ | Production channel ID (starts with `-100`), the primary channel | Forms `CHANNEL_ID` |
| `TEST_CHANNEL_ID` | | Test channel ID | Forms `CHANNEL_ID` |
| `MINI_APP_LINK` | ✅ | `https://t.me/<bot>/<app>` | `[vars]` |
| `CHANNEL_USERNAME` | | Public channel username | `[vars]` |
| `ADMIN_CHAT_ID` | | Admin log group ID | `[vars]` |
| `DEFAULT_LOCALE`, `BUTTON_TEXT`, `ANONYMOUS_NAME`, `RESERVED_NICKNAMES`, `MAX_LENGTH`, `RATE_LIMIT_SECONDS`, `INIT_DATA_MAX_AGE`, `REPLY_NOTIFICATIONS`, `REPLY_NOTIFY_RETENTION_DAYS` | | See [5.3](#53-fill-in-the-settings) | `[vars]` |

At deploy time `CHANNEL_ID` = `PROD_CHANNEL_ID,TEST_CHANNEL_ID` (unset ones are skipped), so **one Worker and one bot serve both channels**: both comment threads get the button and both accept comments. If neither is set, it falls back to the old `CHANNEL_ID` variable.

Variables in the `[vars]` column override the defaults in `wrangler.toml` at deploy time via `wrangler deploy --var`; unset ones keep the `wrangler.toml` value. So the `wrangler.toml` in the repo can keep example values and real settings never need to be committed.

> None of these values are secret; keeping them as variables makes them easy to view and change later. Real secrets (tokens) always go in secrets.

### 12.3 Order for the first deploy

Every step happens in a browser or the Telegram app. `WORKER_URL` and `MINI_APP_LINK` depend on each other (the Mini App needs the Worker URL). Suggested order:

1. Do steps 2–4 in Telegram (bot, channel and group setup, channel ID).
2. Create the Cloudflare API token (12.1) and note the Account ID.
3. The Worker URL always has the form `https://telegram-anon-comments.<your workers.dev subdomain>.workers.dev` (the subdomain is shown on the Workers & Pages page in the Cloudflare dashboard), so fill in `WORKER_URL` first.
4. Create the Mini App as in step 6 with the same URL as the Web App URL, and get `MINI_APP_LINK`.
5. Fill in the secrets and variables from 12.2. `KV_NAMESPACE_ID` and `WEBHOOK_SECRET` can stay unset.
6. Actions → **CI / Deploy** → **Run workflow** (choose `main`). The first run creates the KV namespace, uploads the secrets and sets the webhook.
7. Go through the checklist in step 9.

### 12.4 Test channel

The channel in `TEST_CHANNEL_ID` runs on **the same Worker and the same code version** as the production channel. It's handy for trying buttons, comments and admin features without disturbing production readers. It is not an isolated staging environment: a new deploy takes effect in both channels at once.

The test channel needs the step 3 setup too:

1. Link it to **its own** discussion group (it cannot share the production channel's).
2. Add the same bot as an admin of the test channel (edit messages) and of the test discussion group (delete messages).

Note:

- The admin log group, ban list, rate limit and nickname codes are **shared** by both channels. Log entries show which channel they came from (`頻道 -100… · 貼文 #…`, i.e. "Channel -100… · Post #…").
- Someone banned in the test channel can't comment in the production channel either.
- After deploying, run the health check (`/debug/health`); each channel's items are listed separately, prefixed with `[channel ID]`.

### 12.5 Ongoing maintenance

- **Changing settings** (e.g. `ADMIN_CHAT_ID`): change the GitHub variable → run the workflow manually once.
- **Changing the bot token**: change the `BOT_TOKEN` secret → run the workflow manually once (it re-uploads the secret and resets the webhook; a derived `WEBHOOK_SECRET` changes with it).
- **Removing `DEBUG_TOKEN`**: deleting the GitHub secret does not delete the secret on Cloudflare; also delete it in the Cloudflare dashboard (this Worker → **Settings** → **Variables and Secrets**, [docs](https://developers.cloudflare.com/workers/configuration/secrets/)) or run `npx wrangler secret delete DEBUG_TOKEN`.
- **Removing a variable**: the next deploy reverts it to the `wrangler.toml` default.

---

## 13. Letting Claude help debug

Goal: open a session in Claude Code (claude.ai/code), say "find out why the button didn't show up", and Claude can check logs, KV and webhook status on its own.

### 13.1 Health check endpoint

With `DEBUG_TOKEN` set, the Worker exposes `GET /debug/health` (requires the `X-Debug-Token` header, otherwise it returns 404):

```bash
curl -H "x-debug-token: <DEBUG_TOKEN>" https://<WORKER_URL>/debug/health
```

It checks and reports the result of each item in one go:

- Whether the bot token is valid
- Whether the webhook points to this Worker, whether `allowed_updates` is complete, and whether there is a backlog or errors
- Whether the channel has a linked discussion group
- Whether the bot is a channel admin that can edit messages, and a discussion group admin that can delete messages
- Whether `ADMIN_CHAT_ID` was mistakenly set to the channel or the discussion group, and whether the bot is in the log group
- Whether `MINI_APP_LINK` belongs to this bot
- Whether `DEFAULT_LOCALE` is a supported language
- Whether KV is readable, and how many posts are currently open for comments

The response contains only configuration and permission status, no bot token, comment text or user data. It returns 200 if everything passes, 500 otherwise.

### 13.2 What to configure in the Claude environment

In claude.ai/code, create a **dedicated environment** for this repo (don't change the Default environment; that affects all your sessions).

**1. Network (Allowed hosts)**

| Host | Purpose |
|---|---|
| `api.cloudflare.com` | `wrangler kv`, `wrangler deployments`, querying Workers Logs |
| Your Worker host, e.g. `telegram-anon-comments.<subdomain>.workers.dev` | Calling `/debug/health`, testing the API |

Package registries (npm) are allowed by default; no need to add them.

**2. Environment variables (non-secret)**

| Name | Value |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |
| `CLOUDFLARE_API_TOKEN` | `placeholder` (any dummy value. Without this variable wrangler falls back to browser login; the real token is substituted at request time by the network secret below) |
| `WORKER_URL` | Worker URL |

**3. Network secrets (secret; injected by the proxy at request time, Claude never sees the values)**

| Host | Header | Value |
|---|---|---|
| `api.cloudflare.com` | `Authorization: Bearer …` | A Cloudflare API token **for Claude** (see below) |
| Worker host | `X-Debug-Token` | The value of `DEBUG_TOKEN` |

Keep Claude's Cloudflare token separate from the CI one, with read-only permissions: Create Token → **Create Custom Token** →

- Account › **Workers Scripts** › Read
- Account › **Workers KV Storage** › Read (change to Edit if Claude should be able to fix KV data)
- Account › **Workers Observability** › Read (for Workers Logs; go by the permission name shown on Cloudflare's token creation page)

That way Claude can read logs and data but cannot deploy or change settings; deploys go through GitHub Actions.

**4. Setup script**

```bash
if [ -d telegram-anon-comments/worker ]; then (cd telegram-anon-comments/worker && npm ci); fi
```

> **Giving `BOT_TOKEN` to the Claude environment is neither needed nor recommended**: the Telegram Bot API puts the token in the URL, which the proxy can't inject safely. Use `/debug/health` to check the Telegram side.

> **`wrangler tail` doesn't work in the Claude environment**: the live log stream uses WebSockets, which the Claude cloud environment's network proxy doesn't support. Use Workers Logs instead (`[observability]` is already enabled in `wrangler.toml`): error messages are kept on Cloudflare, and Claude queries them through the regular HTTPS API. `npx wrangler tail` still works as usual on your own machine.
>
> The API for querying Workers Logs hasn't actually been exercised in this project yet. The first time you ask Claude to check logs, it will confirm the endpoint and permission names, and this document will be updated if anything differs.

### 13.3 What Claude can do once this is set up

| You say | Claude will |
|---|---|
| "Run a health check" | `curl $WORKER_URL/debug/health` and interpret the result |
| "Check the logs", "a comment just failed" | Query recent error messages in Workers Logs through the Cloudflare API |
| "Why can't this post take comments?" | `npx wrangler kv key get --binding POSTS --remote post:<channelID>:<postID>` |
| "When was the last deploy?", "Roll back" | `npx wrangler deployments list` (rolling back needs a token with Edit permission, or have you rerun an older version in Actions) |
| "Fix this bug" | Change the code, run the tests, push to a branch; after merging to `main`, GitHub Actions deploys it |
