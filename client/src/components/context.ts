import { createContext, useContext } from "react";
import { t as translate, type Key, type Lang } from "../lib/i18n";

export interface LangContext {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: Key, vars?: Record<string, string | number>) => string;
}

export const LangCtx = createContext<LangContext>({
  lang: "en",
  setLang: () => {},
  t: (key, vars) => translate("en", key, vars),
});

export const useLang = () => useContext(LangCtx);
