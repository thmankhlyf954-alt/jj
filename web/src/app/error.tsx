"use client";
// Shown instead of a white screen when a screen fails. What was saved on the device stays there.
import { useEffect } from "react";
import { supabase } from "@/lib/supabase";

export default function ScreenError({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    void supabase.rpc("log_client_error", {
      p_message: `screen: ${error.message}`.slice(0, 500), p_stack: (error.stack ?? "").slice(0, 4000), p_path: location.pathname,
      p_build: process.env.NEXT_PUBLIC_APP_BUILD || null, p_org: null,
    }).then(() => undefined, () => undefined);
  }, [error]);
  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col items-center justify-center gap-4 p-6 text-center" role="alert">
      <h1 className="text-lg font-bold">حدث خطأ في هذه الشاشة</h1>
      <p className="text-sm leading-6">عملياتك المسجّلة والمحفوظة على الهاتف لم تتأثر. راجع آخر عملية قبل أن تعيدها.</p>
      <button type="button" className="btn btn-primary w-full" onClick={reset}>العودة إلى التطبيق</button>
      <button type="button" className="btn btn-soft w-full" onClick={() => location.reload()}>إعادة فتح التطبيق</button>
    </main>
  );
}
