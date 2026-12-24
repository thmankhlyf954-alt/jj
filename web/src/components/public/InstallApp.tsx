"use client";
// Ways into the app for someone who does not have it yet: the Android download at sign-in on the
// website, and one line for shop owners under the page a customer sees their debt on.
import { useEffect, useState } from "react";
import { Download, Store } from "lucide-react";
import { LATEST_APK } from "@/lib/app-update";
import { canInstallApk } from "@/lib/install";
import { isNative } from "@/lib/native-share";
import { siteUrl } from "@/lib/site";
import { useTr } from "@/components/premium/i18n";

/** Hidden inside the Android app itself, and on iPhone and iPad where the file cannot be installed. */
export function InstallApp({ className = "" }: { className?: string }) {
  const tr = useTr();
  const [show, setShow] = useState(false);
  useEffect(() => setShow(canInstallApk(isNative(), navigator.userAgent, navigator.maxTouchPoints)), []);
  if (!show) return null;
  return (
    <div className={className}>
      <a href={LATEST_APK} rel="noopener" className="btn btn-soft w-full !min-h-12 text-[15px]">
        <Download className="h-5 w-5" aria-hidden /> {tr("نزّل تطبيق أندرويد", "Get the Android app")}
      </a>
      <p className="mt-1.5 text-center text-[12.5px] leading-5 text-[var(--p-muted)]">{tr("إن سألك الهاتف، فاسمح بالتثبيت من المتصفح.", "If your phone asks, allow installing from the browser.")}</p>
    </div>
  );
}

/** For a customer who owns a shop too. Opens the app's first page; the debt link itself is not passed on. */
export function ShopOwnerLine() {
  const tr = useTr();
  const [home, setHome] = useState("");
  useEffect(() => setHome(siteUrl("/", false, window.location.origin)), []);
  if (!home) return null;
  return (
    <a href={home} rel="noopener noreferrer" className="p-card mt-4 flex min-h-14 items-center gap-3 px-3 py-2.5">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--p-royal)] text-white"><Store className="h-5 w-5" aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <b className="block text-[15px]">{tr("عندك محل؟", "Do you own a shop?")}</b>
        <span className="block text-[13px] leading-5 text-[var(--p-muted)]">{tr("سجّل ديونك وبيعك بهذا التطبيق. جرّبه مجاناً.", "Keep your debts and sales in this app. Try it free.")}</span>
      </span>
    </a>
  );
}
