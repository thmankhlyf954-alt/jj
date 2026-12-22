"use client";
// The frame of the pages that open outside the app, without signing in.
import type { ReactNode } from "react";
import { SamaLogo } from "@/components/premium/Icon3D";
import "@/components/shop/shop.css";
import "@/components/premium/premium.css";

export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div dir="rtl" className="sama premium">
      <main className="mx-auto max-w-xl px-4 pb-10 pt-[max(env(safe-area-inset-top),16px)]">
        <div className="mb-4 flex justify-center text-[var(--p-text)]"><SamaLogo size={34} /></div>
        {children}
      </main>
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
