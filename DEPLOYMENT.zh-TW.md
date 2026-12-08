# 部署指南

[English](DEPLOYMENT.md) | **繁體中文**

從零開始部署到 Cloudflare Workers，大約 20–30 分鐘。

有兩種部署方式，Telegram 端的設定（第 2、3、4、6、8 步）兩者都要做：

- **用 GitHub Actions 全程在雲端完成（建議）**：只需要瀏覽器、Telegram App，以及 Cloudflare 和 GitHub 的後台，不用在自己電腦上執行任何東西。每次 push 到 `main` 都會自動部署，第一次執行時建立 KV namespace，並上傳 secrets、設定 webhook。照[第 12 步](#12-用-github-actions-自動部署)做，取代第 5、7 步。
- **手動**：照第 5、7 步在自己電腦上執行 `wrangler`。

服務本身一律跑在 Cloudflare 上，你的電腦不需要一直開著。

部署完成後的樣子：

- 頻道每篇新貼文的留言區第一則，會是 bot 附上「匿名留言」按鈕的回覆（貼文本身不加按鈕，原生的留言入口與留言數照常顯示）
- 點按鈕會在 Telegram 裡打開 Mini App，送出的留言由 bot 發到該貼文的留言區，送出後自動帶回留言串
- （選用）每則留言的真實帳號會記錄在管理員群組，可以刪除留言或封鎖

## 目錄

1. [事前準備](#1-事前準備)
2. [建立 bot](#2-建立-bot)
3. [設定頻道與討論群組](#3-設定頻道與討論群組)
4. [取得頻道 ID](#4-取得頻道-id)
5. [部署 Worker](#5-部署-worker)
6. [建立 Mini App](#6-建立-mini-app)
7. [設定 webhook](#7-設定-webhook)
8. [（選用）管理員記錄群組](#8-選用管理員記錄群組)
9. [驗證](#9-驗證)
10. [更新與維運](#10-更新與維運)
11. [疑難排解](#11-疑難排解)
12. [用 GitHub Actions 自動部署](#12-用-github-actions-自動部署)
13. [讓 Claude 協助除錯](#13-讓-claude-協助除錯)

---

## 1. 事前準備

| 需要 | 說明 |
|---|---|
| Telegram 帳號 | 必須是頻道的擁有者，或有「新增管理員」權限的管理員 |
| 一個 Telegram 頻道 | 公開或私人都可以 |
| 一個討論群組 | 用來掛頻道的留言，可以是新建的超級群組 |
| Cloudflare 帳號 | 免費方案就夠一般頻道使用，額度見下方說明 |
| Node.js 20 以上 | 只有手動部署需要，用來跑 `wrangler`。用 GitHub Actions 不需要 |

> **免費方案的額度**：Workers 每天 10 萬次請求；KV 每天 10 萬次讀取、1,000 次寫入。
> 每篇新貼文寫入 1 次，每則留言寫入 1 次（限流紀錄），所以**每天大約 1,000 則留言 + 貼文**是上限。
> 超過時當天的寫入會失敗，留言送不出去，隔天 UTC 0 點重置。量大的頻道建議升級 Workers Paid（每月 5 美元）。

手動部署的話，把專案抓下來並安裝依賴（用 GitHub Actions 的話跳過這步，改成把 repo fork 或推到你自己的 GitHub 帳號）：

```bash
git clone <這個 repo 的網址>
cd telegram-anon-comments/worker
npm ci
```

下面的指令都在 `worker/` 目錄執行。

---

## 2. 建立 bot

1. 在 Telegram 打開 [@BotFather](https://t.me/BotFather)，輸入 `/newbot`。
2. 依指示輸入 bot 的顯示名稱和 username（結尾必須是 `bot`，例如 `my_comment_bot`）。
3. BotFather 會回傳一組 **bot token**，格式像 `123456789:AAH...`。

> bot token 等同 bot 的密碼，不要貼到聊天室、commit 進 git 或寫進 `wrangler.toml`。外洩的話到 BotFather 用 `/revoke` 換一組新的，換完要重做[第 5 步的 secret 設定](#55-設定-secrets)和[第 7 步](#7-設定-webhook)（用 GitHub Actions 的話：更新 `BOT_TOKEN` secret 後重跑 workflow，見 [12.5](#125-之後的維運)）。

建議順便設定（非必要）：

- `/setdescription`、`/setuserpic`：讓 bot 看起來比較正式
- `/setjoingroups` → `Disable`：避免 bot 被別人拉進其他群組。**等第 3 步和第 8 步把 bot 加進需要的群組之後再關**，關了之後就無法再把 bot 加進任何群組

---

## 3. 設定頻道與討論群組

### 3.1 綁定討論群組

頻道 → 編輯 → **討論（Discussion）** → 選擇或建立一個群組。

綁定之後，每篇頻道貼文都會自動轉發到這個群組，貼文底下就會出現「留言」入口。bot 正是靠這則自動轉發的訊息知道要把留言掛在哪裡。

### 3.2 把 bot 加為頻道管理員

頻道 → 管理員 → 新增管理員 → 搜尋 bot 的 username。

權限只需要開：

- ✅ **編輯其他人的訊息**（Edit messages of others）：`/enable` 移除舊版加在貼文上的按鈕時需要；健康檢查也會檢查這項

其他權限都可以關掉。

### 3.3 把 bot 加為討論群組管理員

討論群組 → 管理員 → 新增管理員 → 搜尋 bot。

需要的權限：

- ✅ **刪除訊息**：管理員記錄裡的「刪除留言」按鈕、以及 `/enable` 執行完刪除指令訊息都需要
- 「傳送訊息」是群組成員預設就有的權限，不用另外開

> 為什麼要設成管理員：Telegram bot 預設開啟「隱私模式」，在群組裡只收得到指令和回覆 bot 的訊息。設成管理員後才收得到所有訊息，包括頻道自動轉發的那則。
> 另一個做法是到 BotFather 用 `/setprivacy` → `Disable` 關掉隱私模式，但設成管理員比較簡單。

---

## 4. 取得頻道 ID

頻道 ID 是 `-100` 開頭的數字。最可靠的方式是直接問 Telegram：

1. 確認 bot 已經是頻道管理員（3.2）。
2. 在頻道隨便發一篇貼文（之後可以刪掉）。
3. 用瀏覽器打開這個網址（把 `<BOT_TOKEN>` 換成你的 token）：

   ```
   https://api.telegram.org/bot<BOT_TOKEN>/getUpdates
   ```

   （或執行 `curl -s "<那個網址>" | python3 -m json.tool`）找到 `channel_post.chat.id`：

   ```json
   "channel_post": {
     "chat": { "id": -1001234567890, "title": "你的頻道", "type": "channel" },
     ...
   }
   ```

`-1001234567890` 就是 `CHANNEL_ID`。

> `getUpdates` 只有在 **還沒設定 webhook** 時能用。如果已經設過，先用瀏覽器打開
> `https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook`，查完再設回去（第 7 步，或重跑 GitHub Actions workflow）。

---

## 5. 部署 Worker

### 5.1 登入 Cloudflare

```bash
npx wrangler login
```

會開瀏覽器授權。在沒有瀏覽器的環境（例如 CI），改用 API token：建立一個有 `Workers Scripts:Edit` 和 `Workers KV Storage:Edit` 權限的 token，設成環境變數 `CLOUDFLARE_API_TOKEN`。

### 5.2 KV namespace

不用做任何事：`wrangler.toml` 的 `[[kv_namespaces]]` 沒有 `id`，第一次 `wrangler deploy` 會自動建立名為 `telegram-anon-comments-posts` 的 namespace 並綁到 Worker。之後的部署會沿用 Worker 上已有的 binding，檔案裡沒有 `id` 也一樣。這是 Wrangler 的[自動建立資源](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning)功能（Wrangler 4.45 以上，目前仍是 beta）。

在自己電腦上執行時，Wrangler 會把新的 `id` 寫回 `wrangler.toml`，要保留或捨棄這個變更都可以。GitHub Actions 不會把它寫到任何地方；沒設 `KV_NAMESPACE_ID` 時，每次部署都會透過 Cloudflare API 找名為 `telegram-anon-comments-posts` 的 namespace 並固定使用它的 `id`，所以就算 Worker 被刪掉重建，也會接回同一個 namespace。這個 `id` 會顯示在該次執行的 summary 頁面。

想改用已經存在的 namespace，就在 `binding = "POSTS"` 下面加上它的 `id`。可以在 Cloudflare 後台的 **Workers KV** 頁面建立（**Create instance**），或執行 `npx wrangler kv namespace create POSTS`。

### 5.3 填寫設定

編輯 `wrangler.toml` 的 `[vars]`：

| 變數 | 必填 | 說明 | 範例 |
|---|---|---|---|
| `CHANNEL_ID` | ✅ | 第 4 步取得的頻道 ID。要同時服務多個頻道（例如正式＋測試）就用逗號分隔，第一個是主要頻道 | `-1001234567890` 或 `-100111,-100222` |
| `CHANNEL_USERNAME` | | **主要頻道**若是公開頻道，填它的 username（不含 `@`），用來產生「回到貼文」連結。私人頻道留空。其他頻道一律用 `t.me/c/...` 連結 | `mychannel` |
| `MINI_APP_LINK` | ✅ | Mini App 直連網址。第 6 步才會拿到，先保留預設值 | `https://t.me/my_comment_bot/comment` |
| `DEFAULT_LOCALE` | | 所有人看到同一份的文字（留言區的按鈕與提示、匿名名稱、管理員記錄）用的語言，也是使用者語言不支援時的備援：`zh-TW` 或 `en`。Mini App 本身依每個人的語言顯示 | `zh-TW`（預設） |
| `BUTTON_TEXT` | | 留言區按鈕的文字。留空則用 `DEFAULT_LOCALE` 的文字 | `匿名留言` / `Comment anonymously` |
| `ANONYMOUS_NAME` | | 沒有暱稱時，留言第一行顯示的粗體名稱。留空則用 `DEFAULT_LOCALE` 的文字 | `匿名` / `Anonymous` |
| `ADMIN_CHAT_ID` | | 管理員記錄群組的 ID，見[第 8 步](#8-選用管理員記錄群組)。留空則完全匿名、沒有記錄 | `-1009876543210` |
| `RESERVED_NICKNAMES` | | 額外禁止的暱稱字詞，逗號分隔。內建已擋管理員、官方、admin、bot、各語言的匿名名稱（匿名、Anonymous）、頻道 username 等 | `小編,站長` |
| `MAX_LENGTH` | | 留言字數上限（以字元計，emoji 算一個字） | `1000` |
| `RATE_LIMIT_SECONDS` | | 同一個人兩則留言的最短間隔（秒） | `30` |
| `INIT_DATA_MAX_AGE` | | Mini App 打開後多久內可以送出（秒）。超過要重新打開 | `86400` |
| `REPLY_NOTIFICATIONS` | | 設為 `off` 會隱藏「有人回覆時私訊通知我」勾選框，也不會發送回覆通知；其他值都視為開啟。留言者勾選後，KV 會保存這則留言與其帳號的加密對應（見 README 的匿名性段落） | 開啟（預設）／`off` |
| `REPLY_NOTIFY_RETENTION_DAYS` | | 上述記錄保存幾天，超過後有人回覆就不會通知。留空或格式錯誤用 30；`0` 表示不到期。可用小數，但 Cloudflare KV 最短只能設 60 秒到期 | `30`（預設） |

### 5.4 第一次部署

```bash
npx wrangler deploy
```

成功後會顯示 Worker 網址，例如：

```
https://telegram-anon-comments.<你的子網域>.workers.dev
```

記下這個網址，下一步會用到。用瀏覽器打開應該會看到「請從 Telegram 開啟」，代表網頁已經上線。

> 想用自己的網域：Cloudflare 後台 → Workers & Pages → 這個 Worker → Settings → Domains & Routes → Add → Custom domain。之後的步驟都改用自訂網域。

### 5.5 設定 secrets

```bash
npx wrangler secret put BOT_TOKEN
# 貼上第 2 步的 bot token

openssl rand -hex 32
# 產生一組亂數，複製起來
npx wrangler secret put WEBHOOK_SECRET
# 貼上剛剛的亂數
```

`WEBHOOK_SECRET` 用來確認打到 `/telegram` 的請求真的來自 Telegram，第 7 步會用到同一個值，先存在密碼管理器裡。

secret 設定完會立即生效，不用重新部署。

---

## 6. 建立 Mini App

1. 回到 [@BotFather](https://t.me/BotFather)，輸入 `/newapp`。
2. 選擇你的 bot。
3. 依序輸入：
   - **Title**：例如「匿名留言」
   - **Description**：例如「匿名留言給頻道貼文」
   - **Photo**：640×360 的圖片（必填，隨便一張即可，之後可改）
   - **GIF**：輸入 `/empty` 跳過
   - **Web App URL**：第 5.4 步的 Worker 網址，例如 `https://telegram-anon-comments.<你的子網域>.workers.dev/`
   - **Short name**：網址用的短名稱，例如 `comment`
4. BotFather 會回傳直連網址：`https://t.me/<bot_username>/comment`

把這個網址填進 `wrangler.toml` 的 `MINI_APP_LINK`，然後重新部署：

```bash
npx wrangler deploy
```

> Mini App 必須建在**同一個 bot** 底下。Mini App 打開時，Telegram 用這個 bot 的 token 簽名使用者資料，Worker 也用 `BOT_TOKEN` 驗證；不是同一個 bot 的話，留言會一直顯示「驗證失敗」。

之後要改 Mini App 網址：BotFather `/myapps` → 選 app → Edit Web App URL。

---

## 7. 設定 webhook

告訴 Telegram 把 bot 收到的更新送到 Worker：

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H 'content-type: application/json' \
  -d '{
    "url": "https://<Worker 網址>/telegram",
    "secret_token": "<WEBHOOK_SECRET>",
    "allowed_updates": ["message", "callback_query"],
    "max_connections": 1,
    "drop_pending_updates": true
  }'
```

應該回傳 `{"ok":true,"result":true,"description":"Webhook was set"}`。

各參數的用途：

| 參數 | 用途 |
|---|---|
| `secret_token` | Telegram 每次請求都會帶在 `X-Telegram-Bot-Api-Secret-Token` header，Worker 比對不符就拒絕 |
| `allowed_updates` | 只收需要的更新類型，減少請求量。`callback_query` 是管理員記錄裡的按鈕 |
| `max_connections: 1` | 讓更新依序處理，避免同一個相簿的多張圖被同時處理、重複回覆 |
| `drop_pending_updates` | 丟掉第 4 步測試時累積的舊更新 |

確認狀態：

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/getWebhookInfo"
```

`pending_update_count` 應該是 `0`，而且沒有 `last_error_message`。

---

## 8. （選用）管理員記錄群組

設定之後，每則匿名留言都會在一個**只有管理員的私人群組**留下記錄：

```
我的頻道 · 貼文 #123 · 小藍 #3F2A · 🔔 回覆通知
王小明 · ID 12345678
──────────
留言內容…
[查看留言] [刪除留言]
[封鎖此人]
```

- 第一行是留言公開顯示的樣子：頻道與貼文（點了會開啟該貼文），以及顯示的名稱（沒設暱稱就是「匿名」）。留言者勾選回覆私訊通知時才會出現「🔔 回覆通知」。
- 第二行是真實帳號：名字是 mention 連結，點了開啟對方的個人資料，後面附上 user ID。Telegram 不一定對每個帳號都能開啟個人資料（例如受對方隱私設定影響），但 ID 一定會顯示。
- **查看留言**：打開討論群組裡這篇貼文的留言串
- **刪除留言**：bot 刪除討論群組裡的留言，並在記錄分隔線上方以粗體加註「已由 某某 刪除留言」（留言內容在分隔線下方，留言者無法偽造這行）
- **封鎖此人 / 解除封鎖**：被封鎖的人打開 Mini App 會看到「你已無法在此頻道留言」

> **群組裡的每個人都能看到留言者身分、也都能按這些按鈕**，所以只邀請你信任的管理員。
> 設定之後，Mini App 送出按鈕下方會自動改為告知「頻道管理員可看到留言者身分以處理濫用」。

步驟：

1. 建立一個新的 Telegram 群組，例如「匿名留言紀錄」，只邀請管理員。
2. 把 bot 加進群組（一般成員即可，不用設為管理員）。
3. 在群組裡傳送 `/chatid@<bot_username>`，bot 會回覆群組 ID，例如 `-1009876543210`。

   > 要加上 `@<bot_username>`：bot 不是群組管理員時，只收得到明確指定給它的指令。
   > 如果 bot 沒有回應，確認第 7 步的 webhook 已經設定好。
   > 一般群組之後如果升級成超級群組（例如調整「新成員可見聊天記錄」），ID 會改變，記錄會停止，要重新查一次並更新。

4. 把 ID 填進 `wrangler.toml` 的 `ADMIN_CHAT_ID`，重新部署：

   ```bash
   npx wrangler deploy
   ```

5. 確認第 7 步的 `allowed_updates` 有包含 `callback_query`，否則按鈕按了沒反應。

不想要記錄了：把 `ADMIN_CHAT_ID` 改回空字串並重新部署。已經在群組裡的記錄要自己刪除。

---

## 9. 驗證

照順序測一次：

- [ ] **按鈕**：在頻道發一篇純文字貼文 → 貼文本身沒有按鈕、底下照常顯示留言入口；打開留言區，第一則是 bot 的「點下方按鈕即可匿名留言」
- [ ] **留言數**：bot 的回覆也算一則，所以新貼文會顯示「1 則留言」
- [ ] **ID 對應**：在 Cloudflare 後台打開 **Workers KV** → `telegram-anon-comments-posts` → **KV Pairs**（或執行 `npx wrangler kv key list --binding POSTS --remote`），應該看到 `post:<頻道 ID>:<貼文 ID>`
- [ ] **開啟 Mini App**：點按鈕 → Telegram 內開啟留言頁，顏色跟你的 Telegram 主題一致
- [ ] **送出留言**：暱稱留空，輸入文字送出 → 顯示「已送出」
- [ ] **留言出現**：打開貼文留言區，看到 bot 發的留言，第一行是粗體「匿名」
- [ ] **暱稱**：再打開一次 Mini App，填暱稱（例如「小藍」）送出 → 留言第一行是粗體「小藍 #XXXX」。關掉重開，暱稱會自動帶出（存在你的 Telegram CloudStorage，換裝置也會帶出）
- [ ] **保留字**：暱稱填「管理員」→ 送出時提示無法使用
- [ ] **限流**：30 秒內再送一則 → 顯示「留言太頻繁」
- [ ] **相簿**：發一篇多張圖的相簿 → 留言區第一則一樣是 bot 回覆的按鈕，只會出現一次
- [ ] **深色主題**：把 Telegram 切成夜間模式再打開 Mini App，頁面跟著變深色

有設定管理員記錄群組的話，再測：

- [ ] **記錄**：每則留言都在記錄群組出現一筆，帳號正確
- [ ] **說明文字**：Mini App 送出按鈕下方顯示「頻道管理員可看到留言者身分」
- [ ] **刪除**：按「刪除留言」→ 討論群組裡的留言消失，記錄加註「已由 某某 刪除留言」
- [ ] **封鎖**：按「封鎖此人」→ 用那個帳號打開 Mini App，顯示「你已無法在此頻道留言」；按「解除封鎖」後恢復
- [ ] **Telegram 限制**：在討論群組把測試帳號禁言或封鎖 → 用那個帳號打開 Mini App，顯示「你已無法在此頻道留言」。私人頻道的話，退出頻道的帳號也無法再留言

都通過就完成了。可以把第 4 步的測試貼文刪掉。

### 讓 bot 上線前的舊貼文也能留言

bot 沒收過舊貼文的自動轉發，所以不知道對應。到討論群組找到那篇貼文的轉發訊息：

1. 以**頻道**管理員身分**回覆**那則轉發訊息（只是討論群組管理員不行）
2. 輸入 `/enable`

bot 會補上對應、在留言區回覆附按鈕的訊息，並刪掉你的指令訊息。


> 舊版會在貼文上加「匿名留言」「查看留言」按鈕，讓原生的留言入口消失。對這些貼文用 `/enable` 會把這兩顆按鈕拿掉（貼文上其他按鈕保留），留言入口就會恢復。
---

## 10. 更新與維運

### 更新程式

有設定 [GitHub Actions](#12-用-github-actions-自動部署) 的話，push 到 `main` 就會自動部署。手動部署：

```bash
git pull
cd worker
npm ci
npm test
npm run typecheck
npx wrangler deploy   # 會先自動編譯前端（web/src/app.ts）
```

webhook 和 secrets 通常不用重設。

> **從沒有管理員記錄的舊版升級**：重新執行一次[第 7 步](#7-設定-webhook)的 `setWebhook`，把 `callback_query` 加進 `allowed_updates`。

### 看即時 log

Cloudflare 後台 → **Workers & Pages** → 這個 Worker → **Logs**（`wrangler.toml` 已開啟 `[observability]`）。在自己電腦上也可以執行：

```bash
npx wrangler tail
```

程式刻意不在 log 記錄留言內容和使用者 ID，只會看到錯誤訊息，例如 `add button failed`、`sendMessage failed`、`admin log failed`。

### 常用 KV 操作

在 Cloudflare 後台可以瀏覽 key（**Workers KV** → 這個 namespace → **KV Pairs**）。下面的指令需要在自己電腦或 [Claude 環境](#13-讓-claude-協助除錯)裡有 `wrangler`：

```bash
# 列出所有開放留言的貼文
npx wrangler kv key list --binding POSTS --remote --prefix post:

# 關閉某篇貼文的匿名留言（按鈕仍在，但打開會顯示不開放）
npx wrangler kv key delete --binding POSTS --remote post:<頻道ID>:<貼文ID>
```

KV 裡的 key：

| key | 內容 | 保存 |
|---|---|---|
| `post:<頻道ID>:<貼文ID>` | `{chat_id, message_id}`：討論群組裡對應的轉發訊息 | 永久，貼文被刪會自動清除 |
| `post:<貼文ID>` | 舊格式（支援多頻道之前），只屬於主要頻道，仍可讀取 | 同上 |
| `mg:<頻道ID>:<相簿ID>` | 相簿是否已處理過 | 1 天 |
| `rl:<使用者 hash>` | 上次留言的時間，用來限流 | `RATE_LIMIT_SECONDS`，最少 60 秒（KV 的下限） |
| `ban:<使用者 hash>` | 被封鎖的使用者 | 永久，解除封鎖時刪除 |

「使用者 hash」是 `HMAC(BOT_TOKEN, 使用者 ID)`，KV 裡不會出現原始的使用者 ID。

暱稱不在 KV 裡：它存在每個使用者自己的 Telegram CloudStorage，伺服器不保存。

> 換了 `BOT_TOKEN`（例如 `/revoke`）之後，hash 和暱稱代碼都會改變：所有人的 `#代碼` 會變、封鎖名單會失效（暱稱本身不受影響）。

### 回滾

Cloudflare 後台 → **Workers & Pages** → 這個 Worker → **Deployments** → 該版本的 **⋯** 選單 → **Rollback**（[文件](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)）。或用 `wrangler`：

```bash
npx wrangler deployments list   # 找到要回去的版本
npx wrangler rollback <version-id>
```

### 停用

用瀏覽器打開 `https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook` 停止接收更新，再到 Cloudflare 後台刪除 Worker 和 KV namespace。或用 `wrangler`：

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/deleteWebhook"   # 停止接收更新
npx wrangler delete                                            # 刪除 Worker
npx wrangler kv namespace delete --binding POSTS               # 刪除資料
```

已經加在貼文上的按鈕不會自動消失，點了會打不開。

---

## 11. 疑難排解

先跑 `getWebhookInfo`（第 7 步）和 `npx wrangler tail`，大部分問題都能從這兩個看出來。

| 症狀 | 可能原因 | 解法 |
|---|---|---|
| 新貼文的留言區沒有 bot 的按鈕 | bot 不是討論群組管理員，收不到自動轉發 | 檢查 3.3 |
| | webhook 沒設好 | `getWebhookInfo` 看 `url` 和 `last_error_message` |
| | `CHANNEL_ID` 填錯 | 用第 4 步重查。注意要有 `-100` 開頭 |
| `getWebhookInfo` 顯示 `403 Forbidden` | Telegram 送的 `secret_token` 跟 Worker 的 `WEBHOOK_SECRET` 不同 | 重新執行第 7 步，用同一個值 |
| 打開 Mini App 顯示「這篇貼文目前不開放匿名留言」 | KV 裡沒有這篇的對應：bot 不是討論群組管理員，收不到自動轉發 | 檢查 3.3，再用 `/enable` 補上 |
| | 貼文是 bot 上線前發的 | 用 `/enable` 補上 |
| 顯示「驗證失敗，請關閉後重新開啟」 | `BOT_TOKEN` 跟 Mini App 所屬的 bot 不同 | 檢查第 6 步的說明 |
| | Mini App 打開太久（超過 `INIT_DATA_MAX_AGE`） | 關掉重開 |
| 顯示「請從貼文留言區的「匿名留言」按鈕開啟」 | 從 bot 選單或沒帶 `startapp` 的連結打開 | 必須從留言區的按鈕進入。檢查 `MINI_APP_LINK` 是否正確 |
| 顯示「送出失敗，請稍後再試」 | bot 在討論群組沒有發言權限（例如群組設為只有管理員能發言） | 確認 bot 是群組管理員 |
| 顯示「這篇貼文已被刪除」 | 討論群組裡那則轉發訊息被刪了，留言無處可掛 | 無法復原，這篇不能再留言 |
| 送出時顯示「系統暫時無法處理」，log 有 KV 錯誤 | 超過 KV 免費方案每日 1,000 次寫入 | 等隔天重置，或升級 Workers Paid |
| 暱稱提示「這個暱稱無法使用」 | 含有保留字（管理員、官方、admin、bot、匿名、頻道 username…） | 換一個暱稱；或檢查 `RESERVED_NICKNAMES` 是否設得太廣 |
| 管理員記錄群組沒有收到記錄 | `ADMIN_CHAT_ID` 填錯、bot 不在群組裡、群組升級成超級群組後 ID 變了，或誤填成討論群組／頻道（為了不公開留言者身分，這時會直接略過記錄） | 在記錄群組傳 `/chatid@<bot_username>` 重查；`wrangler tail` 看有沒有 `admin log failed` 或 `admin log skipped` |
| 記錄的按鈕按了沒反應 | `allowed_updates` 沒有 `callback_query` | 重新執行第 7 步 |
| 按「刪除留言」顯示「刪除失敗」 | bot 在討論群組沒有「刪除訊息」權限 | 檢查 3.3，修好後再按一次 |
| `/chatid` 沒有回應 | 沒加 `@<bot_username>`，或 webhook 沒設定 | 傳 `/chatid@<bot_username>`；檢查第 7 步 |
| `wrangler deploy` 說找不到 KV namespace | `KV_NAMESPACE_ID`（或 `wrangler.toml` 的 `id`）指向這個帳號裡不存在的 namespace | 改正，或拿掉讓 Wrangler 自動建立（5.2） |
| 部署在建立 KV namespace 時失敗 | Cloudflare API token 沒有 `Workers KV Storage: Edit` 權限 | 幫 token 加上這個權限（12.1） |
| `getUpdates` 回傳 `Conflict: can't use getUpdates method while webhook is active` | 已經設過 webhook | 先 `deleteWebhook`，查完再設回去 |

---

## 12. 用 GitHub Actions 自動部署

`.github/workflows/ci.yml` 做兩件事：

| 觸發 | 做什麼 |
|---|---|
| 任何 push、PR | 型別檢查、測試、編譯前端、`wrangler deploy --dry-run` |
| push 到 `main`、手動執行（Actions → CI / Deploy → Run workflow） | 檢查通過後：部署 Worker（第一次執行時建立 KV namespace，並上傳 secrets）→ 設定 Telegram webhook → 確認網站與 API 正常回應 → 有 `DEBUG_TOKEN` 時跑一次[健康檢查](#131-健康檢查端點) |

secrets 和 variables 沒設齊時，部署工作會**跳過**並顯示警告，列出缺少哪些，不會失敗。

### 12.1 建立 Cloudflare API token

Cloudflare 後台 → 右上角頭像 → **My Profile** → **API Tokens** → **Create Token** → 選 **Edit Cloudflare Workers** 範本：

- **Account Resources**：選你的帳號
- **Zone Resources**：沒有自訂網域的話選 **All zones from an account** 即可

確認權限清單裡有 **Workers KV Storage: Edit**（第一次部署要用它建立 KV namespace）。建立後複製 token（只會顯示一次）。

Account ID 在 Cloudflare 後台 → **Workers & Pages** 頁面右側。

### 12.2 設定 GitHub secrets 與 variables

GitHub repo → **Settings** → **Secrets and variables** → **Actions**。

**Secrets**（Secrets 分頁 → New repository secret）：

| 名稱 | 必填 | 值 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✅ | 12.1 建立的 token |
| `BOT_TOKEN` | ✅ | BotFather 給的 bot token |
| `WEBHOOK_SECRET` | | Telegram 每次呼叫 webhook 時附上的亂數。不設的話 workflow 會由 `BOT_TOKEN` 推導一組（SHA-256 的 hex）。要自己設的話只能用 `A-Z a-z 0-9 _ -`，例如用密碼管理器或 `openssl rand -hex 32` 產生 |
| `DEBUG_TOKEN` | | 啟用 `/debug/health` 健康檢查，`openssl rand -hex 32`。見[第 13 步](#13-讓-claude-協助除錯) |

**Variables**（Variables 分頁 → New repository variable）：

| 名稱 | 必填 | 值 | 對應 |
|---|---|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare 帳號 ID | |
| `KV_NAMESPACE_ID` | | 不設的話第一次部署會建立 `telegram-anon-comments-posts`，之後的部署會依名稱找到它（見 [5.2](#52-kv-namespace)）。要用其他名稱的 namespace 才設；**已經用它部署的話請保留** | 加到 `wrangler.toml` 當作 `id` |
| `WORKER_URL` | ✅ | Worker 網址，例如 `https://telegram-anon-comments.<子網域>.workers.dev` | 用來設定 webhook 和檢查 |
| `PROD_CHANNEL_ID` | ✅ | 正式頻道 ID（`-100` 開頭），主要頻道 | 組成 `CHANNEL_ID` |
| `TEST_CHANNEL_ID` | | 測試頻道 ID | 組成 `CHANNEL_ID` |
| `MINI_APP_LINK` | ✅ | `https://t.me/<bot>/<app>` | `[vars]` |
| `CHANNEL_USERNAME` | | 公開頻道 username | `[vars]` |
| `ADMIN_CHAT_ID` | | 管理員記錄群組 ID | `[vars]` |
| `DEFAULT_LOCALE`、`BUTTON_TEXT`、`ANONYMOUS_NAME`、`RESERVED_NICKNAMES`、`MAX_LENGTH`、`RATE_LIMIT_SECONDS`、`INIT_DATA_MAX_AGE`、`REPLY_NOTIFICATIONS`、`REPLY_NOTIFY_RETENTION_DAYS` | | 見 [5.3](#53-填寫設定) | `[vars]` |

部署時 `CHANNEL_ID` = `PROD_CHANNEL_ID,TEST_CHANNEL_ID`（沒設的略過），**同一個 Worker、同一個 bot 同時服務兩個頻道**，兩邊的留言區都會有按鈕、都能留言。兩個都沒設時，退回使用舊的 `CHANNEL_ID` variable。

`[vars]` 那一欄的 variable 會在部署時用 `wrangler deploy --var` 覆蓋 `wrangler.toml` 的預設值；沒設定的就沿用 `wrangler.toml`。所以 repo 裡的 `wrangler.toml` 可以保持範例值，不用 commit 真實設定。

> 這些值都不是機密，放 variables 方便日後查看修改。真正的機密（token）一律放 secrets。

### 12.3 第一次部署的順序

每一步都在瀏覽器或 Telegram App 裡完成。`WORKER_URL` 和 `MINI_APP_LINK` 互相依賴（Mini App 要填 Worker 網址），建議：

1. 在 Telegram 做第 2–4 步（bot、頻道與群組設定、頻道 ID）。
2. 建立 Cloudflare API token（12.1），記下 Account ID。
3. Worker 網址的格式固定是 `https://telegram-anon-comments.<你的 workers.dev 子網域>.workers.dev`（子網域在 Cloudflare 後台 Workers & Pages 頁面看得到），先填 `WORKER_URL`。
4. 第 6 步建立 Mini App，Web App URL 填同一個網址，拿到 `MINI_APP_LINK`。
5. 填 12.2 的 secrets / variables。`KV_NAMESPACE_ID` 和 `WEBHOOK_SECRET` 可以不設。
6. Actions → **CI / Deploy** → **Run workflow**（選 `main`）。第一次執行會建立 KV namespace、上傳 secrets、設定 webhook。
7. 第 9 步的驗證清單。

### 12.4 測試頻道

`TEST_CHANNEL_ID` 指向的頻道和正式頻道跑**同一個 Worker、同一版程式**，適合用來試按鈕、留言、管理員功能，而不打擾正式頻道的讀者。它不是隔離的預備環境：新版程式部署後兩個頻道同時生效。

測試頻道也要做第 3 步的設定：

1. 綁定一個**自己的**討論群組（不能和正式頻道共用）。
2. 把同一個 bot 加為測試頻道管理員（編輯訊息）與測試討論群組管理員（刪除訊息）。

注意：

- 管理員記錄群組、封鎖名單、限流、暱稱代碼兩個頻道**共用**。記錄會標出是哪個頻道（`頻道 -100… · 貼文 #…`）。
- 在測試頻道被封鎖的人，在正式頻道也無法留言。
- 部署後跑健康檢查（`/debug/health`），每個頻道的項目都會以 `[頻道 ID]` 開頭分開列出。

### 12.5 之後的維運

- **改設定**（例如 `ADMIN_CHAT_ID`）：改 GitHub variable → Actions 手動執行一次。
- **換 bot token**：改 `BOT_TOKEN` secret → 手動執行一次（會重新上傳 secret 並重設 webhook；推導出來的 `WEBHOOK_SECRET` 會跟著換）。
- **拿掉 `DEBUG_TOKEN`**：刪除 GitHub secret 不會刪掉 Cloudflare 上的 secret，要另外到 Cloudflare 後台刪除（這個 Worker → **Settings** → **Variables and Secrets**，[文件](https://developers.cloudflare.com/workers/configuration/secrets/)），或執行 `npx wrangler secret delete DEBUG_TOKEN`。
- **拿掉某個 variable**：下次部署就會恢復成 `wrangler.toml` 的預設值。

---

## 13. 讓 Claude 協助除錯

目標：在 Claude Code（claude.ai/code）開一個 session，直接說「幫我看看為什麼按鈕沒出現」，Claude 就能自己查 log、KV、webhook 狀態。

### 13.1 健康檢查端點

設定 `DEBUG_TOKEN` 後，Worker 會開放 `GET /debug/health`（需帶 `X-Debug-Token` header，否則回 404）：

```bash
curl -H "x-debug-token: <DEBUG_TOKEN>" https://<WORKER_URL>/debug/health
```

一次檢查並列出每一項的結果：

- bot token 是否有效
- webhook 是否指向這個 Worker、`allowed_updates` 是否完整、有沒有積壓或錯誤
- 頻道是否綁定討論群組
- bot 在頻道是否為管理員且能編輯訊息、在討論群組是否為管理員且能刪除訊息
- `ADMIN_CHAT_ID` 是否誤填成頻道或討論群組、bot 是否在記錄群組裡
- `MINI_APP_LINK` 是否屬於這個 bot
- `DEFAULT_LOCALE` 是否為支援的語言
- KV 能否讀取、目前有幾篇貼文開放留言

回應只有設定與權限狀態，不含 bot token、留言內容或使用者資料。全部通過回 200，否則回 500。

### 13.2 Claude 環境要設定的東西

在 claude.ai/code 為這個 repo 建一個**專用環境**（不要改 Default 環境，那會影響你所有的 session）。

**1. 網路（Allowed hosts）**

| 主機 | 用途 |
|---|---|
| `api.cloudflare.com` | `wrangler kv`、`wrangler deployments`、查詢 Workers Logs |
| 你的 Worker 主機，例如 `telegram-anon-comments.<子網域>.workers.dev` | 呼叫 `/debug/health`、測試 API |

套件 registry（npm）預設就允許，不用加。

**2. 環境變數（非機密）**

| 名稱 | 值 |
|---|---|
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 帳號 ID |
| `CLOUDFLARE_API_TOKEN` | `placeholder`（任意假值。wrangler 沒有這個變數會改走瀏覽器登入；真正的 token 由下面的 network secret 在請求時替換） |
| `WORKER_URL` | Worker 網址 |

**3. Network secrets（機密，由代理在請求時注入，Claude 看不到值）**

| 主機 | Header | 值 |
|---|---|---|
| `api.cloudflare.com` | `Authorization: Bearer …` | 一組**給 Claude 用的** Cloudflare API token（見下方） |
| Worker 主機 | `X-Debug-Token` | `DEBUG_TOKEN` 的值 |

給 Claude 的 Cloudflare token 建議和 CI 的分開，權限只開讀取：Create Token → **Create Custom Token** →

- Account › **Workers Scripts** › Read
- Account › **Workers KV Storage** › Read（要讓 Claude 能修 KV 資料就改成 Edit）
- Account › **Workers Observability** › Read（查 Workers Logs；權限名稱以 Cloudflare 建立 token 的頁面為準）

這樣 Claude 能看 log 和資料，但不能部署或改設定；需要部署時走 GitHub Actions。

**4. Setup script**

```bash
if [ -d telegram-anon-comments/worker ]; then (cd telegram-anon-comments/worker && npm ci); fi
```

> **不需要也不建議把 `BOT_TOKEN` 給 Claude 環境**：Telegram Bot API 把 token 放在網址裡，代理沒辦法安全注入；需要查 Telegram 端狀態時用 `/debug/health`。

> **Claude 環境不能用 `wrangler tail`**：即時 log 串流走 WebSocket，Claude 雲端環境的網路代理不支援。所以改用 Workers Logs（`wrangler.toml` 已開啟 `[observability]`）：錯誤訊息會保存在 Cloudflare，Claude 透過一般的 HTTPS API 查詢。在你自己的電腦上 `npx wrangler tail` 照常可用。
>
> 查詢 Workers Logs 的 API 還沒在這個專案實際跑過，第一次請 Claude 查 log 時會一併確認端點與權限名稱，有出入再更新這份文件。

### 13.3 設定好之後 Claude 能做的事

| 你說 | Claude 會 |
|---|---|
| 「健康檢查一下」 | `curl $WORKER_URL/debug/health` 並解讀結果 |
| 「看一下 log」「剛剛留言失敗」 | 透過 Cloudflare API 查 Workers Logs 裡最近的錯誤訊息 |
| 「這篇貼文為什麼不能留言」 | `npx wrangler kv key get --binding POSTS --remote post:<頻道 ID>:<貼文 ID>` |
| 「上一版部署是什麼時候」「回滾」 | `npx wrangler deployments list`（回滾需要 Edit 權限的 token，或請你在 Actions 重跑舊版） |
| 「修這個 bug」 | 改程式、跑測試、推到分支；merge 到 `main` 後由 GitHub Actions 部署 |

