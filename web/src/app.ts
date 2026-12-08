import type { ApiError, ApiErrorCode, CommentRequest, CommentResult, PostInfo } from "../../shared/api";
import { loadNickname, saveNickname } from "./nicknameStore";

type View = "loading" | "error" | "form" | "done";
const VIEWS: View[] = ["loading", "error", "form", "done"];

class ApiFailure extends Error {
  constructor(
    message: string,
    public code: ApiErrorCode | "network" | "unknown",
  ) {
    super(message);
  }
}

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} not found`);
  return node as T;
}

const ui = {
  nickname: el<HTMLInputElement>("nickname"),
  tag: el("tag"),
  nicknameHelp: el("nickname-help"),
  text: el<HTMLTextAreaElement>("text"),
  counter: el("counter"),
  postLink: el<HTMLAnchorElement>("post-link"),
  submit: el<HTMLButtonElement>("submit"),
  caption: el("caption"),
  errorTitle: el("error-title"),
  errorMessage: el("error-message"),
  errorBadge: el("error-badge"),
  back: el<HTMLButtonElement>("back"),
  again: el<HTMLButtonElement>("again"),
};

const state = {
  maxLength: 1000,
  postUrl: "",
  tag: "",
  anonymousName: "匿名",
  nicknameMax: 16,
  sending: false,
  /** Nickname last saved to CloudStorage; not rewritten if unchanged */
  savedNickname: "",
};

function showError(message: string, { title = "無法留言", danger = false } = {}) {
  ui.errorTitle.textContent = title;
  ui.errorMessage.textContent = message;
  ui.errorBadge.classList.toggle("danger", danger);
  for (const v of VIEWS) el(v).hidden = v !== "error";
}

function showFailure(err: unknown) {
  const f = err instanceof ApiFailure ? err : new ApiFailure("發生錯誤", "unknown");
  if (f.code === "blocked") showError(f.message, { title: "你已無法在此頻道留言", danger: true });
  else showError(f.message);
}

/** Same normalization as the server (NFKC, collapsed whitespace) so the preview matches what is shown */
function currentNickname(): string {
  return ui.nickname.value.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function commentLength(): number {
  return [...ui.text.value.trim()].length;
}

function start(tg: TelegramWebApp) {
  function show(name: View) {
    for (const v of VIEWS) el(v).hidden = v !== name;
    if (!tg.MainButton) return;
    if (name === "form") {
      tg.MainButton.setText("送出");
      tg.MainButton.show();
      updateButton();
    } else {
      tg.MainButton.hide();
    }
  }

  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(path, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), authorization: `tma ${tg.initData}` },
      });
    } catch {
      throw new ApiFailure("網路連線失敗，請稍後再試", "network");
    }
    const data = (await res.json().catch(() => null)) as (T & { ok: true }) | ApiError | null;
    if (!data) throw new ApiFailure("伺服器錯誤", "unknown");
    if (!res.ok || !data.ok) {
      const e = data as ApiError;
      throw new ApiFailure(e.message || "發生錯誤", e.error ?? "unknown");
    }
    return data;
  }

  function updateNickname(e?: Event) {
    // maxlength counts UTF-16 units (an emoji counts as two) while the server counts characters; don't truncate mid-composition so the IME isn't interrupted
    if (!(e instanceof InputEvent && e.isComposing)) {
      const chars = [...ui.nickname.value];
      if (chars.length > state.nicknameMax) ui.nickname.value = chars.slice(0, state.nicknameMax).join("");
    }
    const nick = currentNickname();
    ui.tag.hidden = !nick;
    ui.nicknameHelp.textContent = nick
      ? `留言會顯示為「${nick} #${state.tag}」。#${state.tag} 是你專屬的代碼，別人無法冒用同一個暱稱。`
      : `不填就顯示為「${state.anonymousName}」，你的每則留言彼此無法被串在一起。`;
  }

  function updateButton() {
    const n = commentLength();
    ui.counter.textContent = `${n} / ${state.maxLength}`;
    ui.counter.classList.toggle("over", n > state.maxLength);
    const ok = n > 0 && n <= state.maxLength && !state.sending;
    if (tg.MainButton) {
      if (ok) tg.MainButton.enable();
      else tg.MainButton.disable();
      tg.MainButton.setParams({
        color: ok ? tg.themeParams.button_color : tg.themeParams.hint_color,
        text_color: tg.themeParams.button_text_color,
      });
    }
    ui.submit.disabled = !ok;
  }

  async function submit() {
    const n = commentLength();
    if (state.sending || n === 0 || n > state.maxLength) return;
    state.sending = true;
    tg.MainButton?.showProgress(false);
    updateButton();
    try {
      const body: CommentRequest = { text: ui.text.value, nickname: currentNickname() };
      const result = await api<CommentResult>("/api/comment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      tg.HapticFeedback?.notificationOccurred("success");
      // Remember the nickname only after a successful comment (the server-normalized version); close only after saving so the save isn't cut off
      if (result.nickname !== state.savedNickname) {
        await saveNickname(tg, result.nickname);
        state.savedNickname = result.nickname;
      }
      ui.nickname.value = result.nickname;
      updateNickname();
      ui.text.value = "";
      // After sending, take the user to this post's comment thread and close the Mini App.
      // The "已送出" (Sent) screen only shows when close() has no effect (e.g. opened in a browser)
      show("done");
      tg.openTelegramLink(result.threadUrl);
      tg.close();
    } catch (err) {
      tg.HapticFeedback?.notificationOccurred("error");
      const f = err instanceof ApiFailure ? err : new ApiFailure("發生錯誤", "unknown");
      if (f.code === "blocked" || f.code === "not_member" || f.code === "gone" || f.code === "not_found") showFailure(f);
      else tg.showAlert(f.message);
    } finally {
      state.sending = false;
      tg.MainButton?.hideProgress();
      updateButton();
    }
  }

  /** Make the Telegram chrome (header, background, bottom bar) use the same theme colors as the page */
  function applyTheme() {
    document.documentElement.dataset.tg = tg.colorScheme;
    try {
      tg.setHeaderColor("bg_color");
      tg.setBackgroundColor("bg_color");
      tg.setBottomBarColor?.("bg_color");
    } catch {
      // Not supported by older Telegram versions; ignore
    }
  }

  function openPost() {
    if (state.postUrl) tg.openTelegramLink(state.postUrl);
    tg.close();
  }

  async function init() {
    tg.ready();
    tg.expand();
    applyTheme();
    tg.onEvent?.("themeChanged", applyTheme);

    // Use the on-page button when older Telegram versions have no MainButton
    if (!tg.MainButton) ui.submit.hidden = false;
    tg.MainButton?.onClick(submit);
    ui.submit.addEventListener("click", submit);
    ui.text.addEventListener("input", updateButton);
    ui.nickname.addEventListener("input", updateNickname);
    ui.nickname.addEventListener("compositionend", () => updateNickname());
    ui.nickname.addEventListener("keydown", (e) => {
      // In IMEs like Zhuyin or Cangjie, Enter picks a candidate, so it must not move to the next field
      if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        ui.text.focus();
      }
    });
    ui.back.addEventListener("click", openPost);
    ui.again.addEventListener("click", () => show("form"));
    ui.postLink.addEventListener("click", (e) => {
      e.preventDefault();
      if (state.postUrl) tg.openTelegramLink(state.postUrl);
    });

    try {
      const [data, saved] = await Promise.all([api<PostInfo>("/api/post"), loadNickname(tg)]);
      state.maxLength = data.maxLength;
      state.postUrl = data.postUrl;
      state.tag = data.tag;
      state.anonymousName = data.anonymousName;
      state.nicknameMax = data.nicknameMax;
      // The real length is counted in characters by updateNickname; this only leaves room for emoji (two UTF-16 units each)
      ui.nickname.maxLength = data.nicknameMax * 2;
      ui.nickname.placeholder = data.anonymousName;
      ui.nickname.value = saved;
      state.savedNickname = saved;
      ui.tag.textContent = `#${data.tag}`;
      ui.caption.textContent = data.adminCanSee
        ? "留言由 bot 代為發出、不會公開你的帳號，但頻道管理員可看到留言者身分以處理濫用。"
        : "留言由 bot 代為發出，不會公開你的帳號。";
      updateNickname();
      show("form");
      ui.text.focus();
    } catch (err) {
      showFailure(err);
    }
  }

  void init();
}

const tg = window.Telegram?.WebApp;
if (tg?.initData) start(tg);
else showError("請從頻道貼文留言區的「匿名留言」按鈕開啟。", { title: "請從 Telegram 開啟" });
