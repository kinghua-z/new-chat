import { create } from "zustand";
import { zh } from "./zh";
import { en } from "./en";
import type { TranslationKey } from "./zh";

type Lang = "zh" | "en";

const messages = { zh, en } as const;

interface I18nState {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: TranslationKey) => string;
}

const savedLang = (localStorage.getItem("lang") as Lang) || "zh";

export const useI18n = create<I18nState>((set, get) => ({
  lang: savedLang,
  setLang: (lang) => {
    localStorage.setItem("lang", lang);
    set({ lang });
  },
  t: (key) => messages[get().lang][key] ?? key,
}));

export function t(key: TranslationKey): string {
  return useI18n.getState().t(key);
}
