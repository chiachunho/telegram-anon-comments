import type { ApiError, ApiErrorCode, CommentRequest, CommentResult, PostInfo } from "../../shared/api";
import type { Locale } from "../../shared/locale";
import { loadItem, saveItem } from "./storage";
import { LocaleSource, SUPPORTED, UiMessages, htmlLang, initialLocale, loadChosenLocale, saveChosenLocale, uiMessages } from "./i18n";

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
  lang: el<HTMLSelectElement>("lang"),
  notifyRow: el("notify-row"),
  notify: el<HTMLInputElement>("notify"),
};

const NICKNAME_KEY = "nickname";

const state = {
  maxLength: 1000,
  postUrl: "",
  tag: "",
  anonymousName: "",
  nicknameMax: 16,
  sending: false,
  /** Nickname last saved to CloudStorage; not rewritten if unchanged */
  savedNickname: "",
  adminCanSee: false,
  /** The deployment offers reply notifications (REPLY_NOTIFICATIONS isn't "off") */
  replyNotifications: false,
  /** The user has allowed the bot to message them, from initData or the requestWriteAccess popup */
  canDm: false,
  locale: "zh-TW" as Locale,
  localeSource: "fallback" as LocaleSource,
  /** How to redraw the error view in another language; API messages need a new request, see onLocaleChange */
  error: null as null | { fromApi: boolean; render: (t: UiMessages) => { title: string; message: string; danger: boolean } },
};

/** Text in the current language */
let t: UiMessages = uiMessages(state.locale);

function showError(
  render: (t: UiMessages) => { title?: string; message: string; danger?: boolean },
  fromApi = false,
) {
  state.error = { fromApi, render: (m) => ({ title: m.cantComment, danger: false, ...render(m) }) };
  const e = state.error.render(t);
  ui.errorTitle.textContent = e.title;
  ui.errorMessage.textContent = e.message;
  ui.errorBadge.classList.toggle("danger", e.danger);
  for (const v of VIEWS) el(v).hidden = v !== "error";
}

function showFailure(err: unknown) {
  const f = err instanceof ApiFailure ? err : null;
  if (!f) showError((m) => ({ message: m.genericError }));
  else if (f.code === "blocked") showError((m) => ({ message: f.message, title: m.blockedTitle, danger: true }), true);
  else showError(() => ({ message: f.message }), true);
}

/** Fill the static text in index.html (data-i18n / data-i18n-placeholder) */
function applyStaticText() {
  document.documentElement.lang = htmlLang(state.locale);
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    node.textContent = String(t[node.dataset.i18n as keyof UiMessages]);
  }
  for (const node of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-i18n-placeholder]")) {
    node.placeholder = String(t[node.dataset.i18nPlaceholder as keyof UiMessages]);
  }
  ui.lang.setAttribute("aria-label", t.languageLabel);
  if (state.error && !state.error.fromApi) {
    const e = state.error.render(t);
    ui.errorTitle.textContent = e.title;
    ui.errorMessage.textContent = e.message;
  }
}

function fillLanguageMenu() {
  ui.lang.replaceChildren(
    ...SUPPORTED.map((l) => {
      const option = document.createElement("option");
      option.value = l;
      option.textContent = uiMessages(l).langName;
      return option;
    }),
  );
  ui.lang.value = state.locale;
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
    if (name !== "error") state.error = null;
    for (const v of VIEWS) el(v).hidden = v !== name;
    if (!tg.MainButton) return;
    if (name === "form") {
      tg.MainButton.setText(t.send);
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
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          authorization: `tma ${tg.initData}`,
          // The server answers in this language
          "accept-language": state.locale,
        },
      });
    } catch {
      throw new ApiFailure(t.networkError, "network");
    }
    const data = (await res.json().catch(() => null)) as (T & { ok: true }) | ApiError | null;
    if (!data) throw new ApiFailure(t.serverError, "unknown");
    if (!res.ok || !data.ok) {
      const e = data as ApiError;
      throw new ApiFailure(e.message || t.genericError, e.error ?? "unknown");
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
      const body: CommentRequest = {
        text: ui.text.value,
        nickname: currentNickname(),
        notifyReplies: !ui.notifyRow.hidden && ui.notify.checked && state.canDm,
      };
      const result = await api<CommentResult>("/api/comment", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      tg.HapticFeedback?.notificationOccurred("success");
      // Remember the nickname only after a successful comment (the server-normalized version); close only after saving so the save isn't cut off
      if (result.nickname !== state.savedNickname) {
        await saveItem(tg, NICKNAME_KEY, result.nickname);
        state.savedNickname = result.nickname;
      }
      ui.nickname.value = result.nickname;
      updateNickname();
      ui.text.value = "";
      // Notifications are opt-in for each comment
      ui.notify.checked = false;
      renderCaption();
      // After sending, take the user to this post's comment thread and close the Mini App.
      // The "已送出" (Sent) screen only shows when close() has no effect (e.g. opened in a browser)
      show("done");
      tg.openTelegramLink(result.threadUrl);
      tg.close();
    } catch (err) {
      tg.HapticFeedback?.notificationOccurred("error");
      const f = err instanceof ApiFailure ? err : new ApiFailure(t.genericError, "unknown");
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
    // On iOS the MainButton floats over the bottom of the web view (seen in compact mode),
    // so reserve room for it or it covers the last rows of the form
    if (tg.MainButton && tg.platform === "ios") {
      document.documentElement.style.setProperty("--bottom-reserve", "88px");
    }
    // No tg.expand(): the link opens in compact (half-height) mode and expanding would undo it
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
    state.canDm = tg.initDataUnsafe?.user?.allows_write_to_pm === true;
    ui.notify.addEventListener("change", onNotifyChange);
    ui.back.addEventListener("click", openPost);
    ui.again.addEventListener("click", () => show("form"));
    ui.postLink.addEventListener("click", (e) => {
      e.preventDefault();
      if (state.postUrl) tg.openTelegramLink(state.postUrl);
    });

    // A language chosen on another device; the local cache already applied may be older
    void loadChosenLocale(tg).then((chosen) => {
      if (!chosen || userPicked) return;
      void saveChosenLocale(undefined, chosen);
      if (chosen !== state.locale) setLocale(chosen, "chosen");
    });

    await load();
  }

  function renderCaption() {
    const base = state.adminCanSee ? t.captionAdminCanSee : t.caption;
    ui.caption.textContent = ui.notify.checked && !ui.notifyRow.hidden ? `${base} ${t.captionNotify}` : base;
  }

  /** Offer the checkbox when the deployment allows it and the bot already may, or can ask to, message the user */
  function setupNotify() {
    const canAsk = typeof tg.requestWriteAccess === "function" && (!tg.isVersionAtLeast || tg.isVersionAtLeast("6.9"));
    ui.notifyRow.hidden = !(state.replyNotifications && (state.canDm || canAsk));
    ui.notify.checked = false;
  }

  /** Ticking the box asks for permission to message the user first, if they haven't given it */
  function onNotifyChange() {
    if (ui.notify.checked && !state.canDm) {
      tg.requestWriteAccess?.((granted) => {
        if (granted) {
          state.canDm = true;
        } else {
          ui.notify.checked = false;
          tg.showAlert(t.notifyDenied);
        }
        renderCaption();
      });
    }
    renderCaption();
  }

  async function load() {
    show("loading");
    const asked = state.locale;
    try {
      const [data, saved] = await Promise.all([api<PostInfo>("/api/post"), loadItem(tg, NICKNAME_KEY)]);
      state.maxLength = data.maxLength;
      state.postUrl = data.postUrl;
      state.tag = data.tag;
      state.anonymousName = data.anonymousName;
      state.nicknameMax = data.nicknameMax;
      state.adminCanSee = data.adminCanSee;
      state.replyNotifications = data.replyNotifications;
      setupNotify();
      // Neither the device nor Telegram language is supported: use the deployment's default
      if (state.localeSource === "fallback" && data.defaultLocale !== state.locale) setLocale(data.defaultLocale, "fallback");
      // The real length is counted in characters by updateNickname; this only leaves room for emoji (two UTF-16 units each)
      ui.nickname.maxLength = data.nicknameMax * 2;
      ui.nickname.placeholder = data.anonymousName;
      ui.nickname.value = saved;
      state.savedNickname = saved;
      ui.tag.textContent = `#${data.tag}`;
      renderCaption();
      updateNickname();
      show("form");
      ui.text.focus();
    } catch (err) {
      // The language changed while the request was in flight: ask again so the message matches
      if (state.locale !== asked) return load();
      showFailure(err);
    }
  }

  onLocaleChange = () => {
    if (!el("form").hidden) {
      tg.MainButton?.setText(t.send);
      updateNickname();
      renderCaption();
    } else if (!el("error").hidden && state.error?.fromApi && !state.sending) {
      // Error messages come from the server in the old language; fetch them again
      void load();
    }
  };

  void init();
}

let onLocaleChange: () => void = () => {};
/** Set once the user picks a language here, so a slower CloudStorage read doesn't override it */
let userPicked = false;

function setLocale(locale: Locale, source: LocaleSource) {
  state.locale = locale;
  state.localeSource = source;
  t = uiMessages(locale);
  ui.lang.value = locale;
  applyStaticText();
  onLocaleChange();
}

const tg = window.Telegram?.WebApp;
const first = initialLocale(tg);
setLocale(first.locale, first.source);
fillLanguageMenu();
ui.lang.addEventListener("change", () => {
  const locale = ui.lang.value as Locale;
  userPicked = true;
  setLocale(locale, "chosen");
  void saveChosenLocale(tg, locale);
});

if (tg?.initData) start(tg);
else showError((m) => ({ title: m.openFromTelegramTitle, message: m.openFromTelegram }));
