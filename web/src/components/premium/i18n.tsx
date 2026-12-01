"use client";
// Shared language primitive for the Premium interface.
// Arabic stays the default. Strings are written inline as pairs so each translation sits next to
// the code that shows it: tr("بيع", "Sell").
import { createContext, useCallback, useContext } from "react";

export type Lang = "ar" | "en";
export const LANG_KEY = "sama-lang";

export const LangContext = createContext<Lang>("ar");

export function useLang(): Lang {
  return useContext(LangContext);
}

export type Tr = (ar: string, en: string) => string;

export function useTr(): Tr {
  const lang = useLang();
  return useCallback((ar: string, en: string) => (lang === "en" ? en : ar), [lang]);
}

export function dirFor(lang: Lang): "rtl" | "ltr" {
  return lang === "en" ? "ltr" : "rtl";
}

/** Plural-aware day count used in subscription and trial messages. */
export function daysText(lang: Lang, n: number): string {
  if (lang === "en") return `${n} ${n === 1 ? "day" : "days"}`;
  return `${n} ${n === 1 ? "يوم" : n === 2 ? "يومان" : n <= 10 ? "أيام" : "يوماً"}`;
}
