"use client";
// The platform's own pages, shown at sign-in and in «Contact us».
import { openExternal } from "@/lib/native-share";
import { useTr } from "@/components/premium/i18n";

export const INSTAGRAM_URL = "https://www.instagram.com/llmhasbt566/";
export const FACEBOOK_URL = "https://www.facebook.com/122104669593586989";

export function SocialLinks({ className = "" }: { className?: string }) {
  const tr = useTr();
  const items = [
    { name: tr("إنستغرام", "Instagram"), url: INSTAGRAM_URL, bg: "linear-gradient(45deg,#C2410C,#C13584 55%,#6D28D9)",
      icon: <g fill="none" stroke="#fff" strokeWidth="2"><rect x="3.5" y="3.5" width="17" height="17" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17" cy="7" r=".6" fill="#fff" /></g> },
    { name: tr("فيسبوك", "Facebook"), url: FACEBOOK_URL, bg: "#1464D2",
      icon: <path fill="none" stroke="#fff" strokeWidth="3" d="M16.5 4.5H15a3.5 3.5 0 0 0-3.5 3.5v13M7.5 12.5h8" /> },
  ];
  return (
    <nav className={`flex flex-wrap items-center justify-center gap-2 ${className}`} aria-label={tr("صفحاتنا", "Our pages")}>
      <span className="w-full text-center text-[13px] text-[var(--p-muted)]">{tr("تابعنا وراسلنا:", "Follow and message us:")}</span>
      {items.map((i) => (
        <a key={i.url} href={i.url} target="_blank" rel="noopener noreferrer" onClick={(e) => { e.preventDefault(); openExternal(i.url); }}
          className="inline-flex min-h-11 items-center gap-2 rounded-full border border-[var(--p-line)] bg-[var(--p-surface)] py-1.5 pe-4 ps-1.5 text-[14px] font-bold">
          <span className="grid h-8 w-8 place-items-center rounded-full" style={{ background: i.bg }}><svg width="19" height="19" viewBox="0 0 24 24" aria-hidden>{i.icon}</svg></span>
          {i.name}
        </a>
      ))}
    </nav>
  );
}
