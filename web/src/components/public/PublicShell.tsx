"use client";
// The frame of the pages that open outside the app, without signing in.
import { useEffect, useState, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";
import { SamaLogo } from "@/components/premium/Icon3D";
import { useTr } from "@/components/premium/i18n";
import "@/components/shop/shop.css";
import "@/components/premium/premium.css";

/** The same top bar, logo, name and edges as the app itself, so a customer knows whose page this is. */
export function PublicShell({ children }: { children: ReactNode }) {
  const tr = useTr();
  const [dark, setDark] = useState(false);
  useEffect(() => { setDark(document.documentElement.dataset.theme === "dark"); }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    try { localStorage.setItem("sama-appearance", next ? "dark" : "light"); } catch { /* kept for this visit only */ }
  };
  return (
    <div dir="rtl" className="sama premium">
      <header className="p-topbar">
        <div className="mx-auto flex w-full max-w-xl items-center justify-between gap-3">
          <SamaLogo size={46} withText oneLine textTone={dark ? "light" : "dark"} />
          <button type="button" className="p-icon-btn !h-11 !w-11" onClick={toggle} aria-label={dark ? tr("الوضع الفاتح", "Light mode") : tr("الوضع الليلي", "Dark mode")}>
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-xl px-2 pb-10 pt-2">{children}</main>
    </div>
  );
}

export function Notice({ title, body, children }: { title: string; body: string; children?: ReactNode }) {
  return (
    <section className="p-card p-6 text-center">
      <h1 className="text-[19px] font-bold">{title}</h1>
      <p className="mt-2 text-[14px] leading-7 text-[var(--p-muted)]">{body}</p>
      {children && <div className="mt-4">{children}</div>}
    </section>
  );
}
