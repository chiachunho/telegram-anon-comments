/**
 * The subset of Telegram Mini App (telegram-web-app.js) types used here.
 * https://core.telegram.org/bots/webapps#initializing-mini-apps
 */

type ThemeColorKey = "bg_color" | "secondary_bg_color" | "bottom_bar_bg_color";

interface ThemeParams {
  bg_color?: string;
  text_color?: string;
  hint_color?: string;
  link_color?: string;
  button_color?: string;
  button_text_color?: string;
  secondary_bg_color?: string;
}

interface BottomButton {
  setText(text: string): BottomButton;
  show(): BottomButton;
  hide(): BottomButton;
  enable(): BottomButton;
  disable(): BottomButton;
  showProgress(leaveActive?: boolean): BottomButton;
  hideProgress(): BottomButton;
  setParams(params: { text?: string; color?: string; text_color?: string }): BottomButton;
  onClick(callback: () => void): BottomButton;
}

/** Bot API 6.9+. One store per user per bot, synced across all devices with the Telegram account */
interface CloudStorage {
  getItem(key: string, callback: (error: string | null, value?: string) => void): CloudStorage;
  setItem(key: string, value: string, callback?: (error: string | null, stored?: boolean) => void): CloudStorage;
  removeItem(key: string, callback?: (error: string | null, removed?: boolean) => void): CloudStorage;
}

interface HapticFeedback {
  notificationOccurred(type: "error" | "success" | "warning"): HapticFeedback;
}

interface WebAppUser {
  id: number;
  /** IETF language tag of the user's Telegram app language; optional */
  language_code?: string;
  /** True if the user has allowed the bot to message them (Bot API 6.9+) */
  allows_write_to_pm?: boolean;
}

interface TelegramWebApp {
  initData: string;
  /** Unverified copy of initData; only used for display choices such as the language, never for anything trusted */
  initDataUnsafe?: { user?: WebAppUser };
  colorScheme: "light" | "dark";
  /** e.g. "ios", "android", "tdesktop", "macos", "weba" */
  platform?: string;
  themeParams: ThemeParams;
  /** May be missing in older Telegram versions */
  MainButton?: BottomButton;
  HapticFeedback?: HapticFeedback;
  CloudStorage?: CloudStorage;
  isVersionAtLeast?(version: string): boolean;
  ready(): void;
  expand(): void;
  close(): void;
  onEvent?(event: "themeChanged", callback: () => void): void;
  setHeaderColor(color: ThemeColorKey | string): void;
  setBackgroundColor(color: ThemeColorKey | string): void;
  setBottomBarColor?(color: ThemeColorKey | string): void;
  showAlert(message: string, callback?: () => void): void;
  /** Bot API 6.9+. Native popup asking the user to let the bot message them */
  requestWriteAccess?(callback?: (granted: boolean) => void): void;
  openTelegramLink(url: string): void;
}

interface Window {
  Telegram?: { WebApp?: TelegramWebApp };
}
