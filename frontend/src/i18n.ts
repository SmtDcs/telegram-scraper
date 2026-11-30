export type Lang = "tr" | "en";
export type UiMode = "simple" | "pro";

const LANG_KEY = "teleharvest_lang";
const MODE_KEY = "teleharvest_ui_mode";

export function getStoredLang(): Lang {
  try {
    const v = localStorage.getItem(LANG_KEY);
    return v === "en" ? "en" : "tr";
  } catch {
    return "tr";
  }
}

export function setStoredLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // ignore
  }
}

export function getStoredUiMode(): UiMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "pro" ? "pro" : "simple";
  } catch {
    return "simple";
  }
}

export function setStoredUiMode(mode: UiMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode);
  } catch {
    // ignore
  }
}

export function t(lang: Lang, tr: string, en: string): string {
  return lang === "en" ? en : tr;
}

export const SIMPLE_TABS = new Set([
  "overview",
  "messages",
  "discover",
  "ai",
  "jobs",
  "accounts",
]);
