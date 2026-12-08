# Telegram 頻道匿名留言（Mini App）

[English](README.md) | **繁體中文**

讓頻道讀者透過 Telegram Mini App 匿名留言，留言由 bot 代為發到貼文的留言區。

```
頻道貼文 ──(自動轉發)──▶ 討論群組
                             │ bot 記下「貼文 ID → 群組訊息 ID」(KV)，
                             │ 並回覆一則附「匿名留言」按鈕的訊息（留言區第一則）
                             ▼
https://t.me/<bot>/<app>?startapp=<頻道ID>_<貼文ID>&mode=compact
   ▼
Mini App（web/）── Authorization: tma <initData> ──▶ Worker /api/comment
                                                       │ 驗證 initData 簽章、限流
                                                       ▼
                                   sendMessage 回覆討論群組那則轉發訊息
                                   → 留言出現在原貼文底下
```

- 按鈕是一般 URL 按鈕，連到 Mini App 的直連網址（群組訊息不能放 `web_app` 按鈕）。
- 貼文 ID 從 **Telegram 簽名過的 `start_param`** 取得，前端無法竄改。
- 使用者身分由 `initData` 的 HMAC 驗證，不需要 captcha；限流用使用者 ID 的 HMAC，不存原始 ID。
- 網頁與 API 由同一個 Cloudflare Worker 提供（Workers Static Assets），不用處理 CORS。
- 留言者可以設定**暱稱**，顯示為粗體的 `暱稱 #3F2A`。`#3F2A` 由帳號算出、每人固定，別人無法冒用同一個暱稱；不填則顯示「匿名」，每則留言彼此無法串連。
- 選用的**管理員記錄群組**（`ADMIN_CHAT_ID`）：每則留言都會在這裡記錄真實帳號，並提供「刪除留言」「封鎖此人」按鈕。
- **回覆通知（自願勾選）。** 留言者送出前可以勾選「有人回覆時私訊通知我」。之後有人在討論群組回覆這則留言，bot 會私訊他，附上回覆內容和「查看回覆」按鈕。勾選時會向 Telegram 請求允許 bot 傳訊息給他。只有直接回覆這則留言才算。設定 `REPLY_NOTIFICATIONS = "off"` 可關閉此功能。
- Mini App 的配色跟著使用者的 Telegram 主題（含深色模式）。
- **繁體中文與英文。** Mini App 和它的錯誤訊息依每個人顯示：先看使用者在右上角選的語言（存在 Telegram CloudStorage，換裝置也跟著），沒有就看裝置／瀏覽器語言，再來是 Telegram App 語言，最後是 `DEFAULT_LOCALE`。所有人看到同一份的文字（留言區的按鈕與提示、匿名名稱、管理員記錄）用 `DEFAULT_LOCALE`（預設 `zh-TW`）。

## 專案結構

```
worker/   Cloudflare Worker（TypeScript）
  src/index.ts     路由
  src/webhook.ts   Telegram webhook：記錄 ID 對應、在留言區放按鈕、/enable
  src/api.ts       /api/post、/api/comment
  src/admin.ts     管理員記錄群組：記錄、刪除留言、封鎖
  src/membership.ts  套用 Telegram 的限制（群組封鎖／禁言、私人頻道訂閱）
  src/nickname.ts  暱稱驗證與顯示
  src/i18n.ts      Worker 各語言的文字，以及要用哪個語言
  src/identity.ts  由使用者 ID 衍生的 hash 與代碼
  src/replyNotify.ts  回覆通知：自願勾選的記錄與私訊
  src/initData.ts  Mini App initData 驗證
  src/debug.ts     GET /debug/health 健康檢查（需 DEBUG_TOKEN）
  test/            vitest 測試
web/      Mini App（TypeScript）
  src/app.ts       前端邏輯，部署時由 esbuild 編譯成 public/app.js
  src/i18n.ts      Mini App 各語言的文字與語言選擇
  src/storage.ts   使用者個人設定（暱稱、語言），存在 Telegram CloudStorage
  src/telegram.d.ts  Telegram Mini App API 型別
  public/          index.html、style.css（以及編譯產物 app.js，不進 git）
shared/
  api.ts           Worker 與 Mini App 共用的 API 型別
  locale.ts        支援的語言與語言標籤比對
```

全部程式都是 TypeScript。`wrangler deploy` / `wrangler dev` 會先自動執行 `npm run build:web` 編譯前端。

## 部署

完整步驟（建立 bot、Mini App、Cloudflare Worker、webhook、驗證清單與疑難排解）請見 **[DEPLOYMENT.zh-TW.md](DEPLOYMENT.zh-TW.md)**。

push 到 `main` 會由 GitHub Actions 自動部署（`.github/workflows/ci.yml`），需要的 secrets / variables 見 [DEPLOYMENT.zh-TW.md 第 12 步](DEPLOYMENT.zh-TW.md#12-用-github-actions-自動部署)。讓 Claude Code 能直接查 log 與健康狀態的環境設定見[第 13 步](DEPLOYMENT.zh-TW.md#13-讓-claude-協助除錯)。

設定過程不需要本機：全部在瀏覽器、Telegram App，以及 Cloudflare 和 GitHub 後台完成。簡要流程：

1. @BotFather 建立 bot，把 bot 加為頻道管理員（編輯訊息）與討論群組管理員
2. 建立 Cloudflare API token，設定 GitHub secrets（`CLOUDFLARE_API_TOKEN`、`BOT_TOKEN`）與 variables（`CLOUDFLARE_ACCOUNT_ID`、`WORKER_URL`、`PROD_CHANNEL_ID`）
3. @BotFather `/newapp` 建立 Mini App 指向 Worker 網址，把直連網址填進 `MINI_APP_LINK` variable
4. 執行 **CI / Deploy** workflow：它會建立 KV namespace、連同 secrets 部署 Worker，並設定 webhook
5. （選用）建立管理員記錄群組，把 ID 填進 `ADMIN_CHAT_ID` variable，再執行一次 workflow

也可以在自己電腦上用 `wrangler` 手動部署，見 DEPLOYMENT.zh-TW.md。

## 管理

- **舊貼文**：bot 上線前的貼文沒有 ID 對應。到討論群組找到那則自動轉發的訊息，
  以管理員身分**回覆它**並輸入 `/enable`，bot 會補上對應、在留言區回覆附按鈕的訊息，並拿掉舊版加在貼文上的按鈕（指令訊息會自動刪除）。
- **管理員記錄群組**（有設定 `ADMIN_CHAT_ID` 時）：每則留言一筆記錄，可直接按「刪除留言」「封鎖此人」「解除封鎖」。
- **入口在留言區**：頻道貼文本身不加 inline 按鈕，因為貼文帶 inline 按鈕時 Telegram App 會隱藏原生的留言入口與即時留言數。匿名留言的按鈕放在留言區第一則（bot 的回覆），相簿也一樣。
- **關閉某篇的留言**：`npx wrangler kv key delete --binding POSTS post:<貼文ID>`。

## 匿名性與防濫用

- 留言只對 Telegram **其他使用者**匿名。
  - **沒設定 `ADMIN_CHAT_ID`**：Worker 不記錄留言者身分，KV 只存使用者 ID 的 HMAC（限流、封鎖用）。
  - **有設定 `ADMIN_CHAT_ID`**：每則留言的真實帳號會留在管理員記錄群組，Mini App 會明確告知使用者「頻道管理員可看到留言者身分」。
  - **回覆通知**：留言者勾選後，KV 會保存「這則留言 → 他的使用者 ID」的對應，bot 才能私訊他。這筆記錄以 `BOT_TOKEN` 衍生的金鑰加密，只拿到 KV 資料的人讀不出來，但持有 `BOT_TOKEN` 的人（部署者）可以。記錄在 `REPLY_NOTIFY_RETENTION_DAYS` 天後到期（預設 30 天；設 `0` 則不到期），在管理員記錄群組刪除該留言，或私訊因對方封鎖 bot 而失敗時也會提早刪除。到期後再有人回覆就不會通知。勾選時 Mini App 會在送出按鈕下方說明這點。沒勾選的留言不會留下這種記錄。
  - 部署者仍可修改程式記錄身分，讀者需信任部署者。
- 暱稱的 `#代碼` 是 `HMAC(BOT_TOKEN, 使用者 ID)` 的前 4 碼，無法反推出帳號。有暱稱的留言可以被串在一起，這是暱稱的用意；不想被串連的人可以不填。
- 暱稱**不存在伺服器**：存在使用者自己的 Telegram CloudStorage（跟著帳號同步到所有裝置），每次留言時由 Mini App 帶上，伺服器只驗證、不保存。舊版 Telegram 不支援 CloudStorage 時退回該裝置的 localStorage。
- 暱稱禁止 `#`、`@`、網址、控制字元和保留字（管理員、官方、admin…），可用 `RESERVED_NICKNAMES` 追加。
- 留言內容以純文字送出：不設 `parse_mode`，名稱的粗體用 `entities` 指定位置，留言裡的 `*`、`<b>` 等符號不會變成格式。也關閉了連結預覽。
- 限流：同一人 `RATE_LIMIT_SECONDS` 秒內只能留一則。
- 管理員可在記錄群組刪除留言、封鎖或解除封鎖；被封鎖的人打開 Mini App 會看到無法留言的說明。
- 雖然留言由 bot 發出，Telegram 本身的限制仍然有效：每次留言前，Worker 會向 Telegram（`getChatMember`）確認這個人是否在討論群組被封鎖或禁言、是否需要先加入群組（群組設定為「需加入才能發言」時），以及**私人頻道**的話是否仍是訂閱者。任一項不符就拒絕留言；Telegram 無法回應時也會拒絕。

## 開發

```bash
cd worker
npm test            # 單元測試
npm run typecheck   # Worker 與前端的型別檢查
npm run build:web   # 只編譯前端（wrangler deploy / dev 會自動執行）
npx wrangler dev    # 本機開發；Mini App 需透過 HTTPS 網址從 Telegram 開啟，可搭配 cloudflared tunnel
```
