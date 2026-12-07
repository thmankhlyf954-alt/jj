// Google sign-in inside the Android app. The web flow sends the whole page to Google and back; an
// app cannot do that, so Google opens in a browser tab over the app and comes back through the deep
// link com.sama.business://login-callback?code=… (declared in AndroidManifest by the APK workflow,
// and listed in Supabase → Authentication → URL Configuration → Redirect URLs). The code is then
// exchanged for a session on this device (PKCE: the verifier never left the app).
import type { SupabaseClient } from "@supabase/supabase-js";

export const NATIVE_REDIRECT = "com.sama.business://login-callback";

export type NativeOAuthResult = { ok: true } | { ok: false; cancelled: boolean; message: string };

/** Reads the result Supabase put on the deep link: a code to exchange, or an error description. */
export function parseCallback(url: string): { code: string } | { error: string } | null {
  if (!url.startsWith(NATIVE_REDIRECT)) return null;
  let u: URL;
  try { u = new URL(url); } catch { return { error: "bad callback" }; }
  const hash = new URLSearchParams(u.hash.replace(/^#/, ""));
  const get = (k: string) => u.searchParams.get(k) ?? hash.get(k);
  const err = get("error_description") ?? get("error");
  if (err) return { error: err };
  const code = get("code");
  return code ? { code } : { error: "no code" };
}

export async function nativeGoogleSignIn(sb: SupabaseClient): Promise<NativeOAuthResult> {
  const [{ App }, { Browser }] = await Promise.all([import("@capacitor/app"), import("@capacitor/browser")]);
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: NATIVE_REDIRECT, skipBrowserRedirect: true, queryParams: { prompt: "select_account" } },
  });
  if (error || !data?.url) return { ok: false, cancelled: false, message: error?.message ?? "no url" };

  return new Promise<NativeOAuthResult>((resolve) => {
    let done = false;
    let exchanging = false;
    const handles: Array<{ remove: () => Promise<void> }> = [];
    const finish = (r: NativeOAuthResult) => {
      if (done) return;
      done = true;
      for (const h of handles) void h.remove();
      void Browser.close().catch(() => { /* already closed */ });
      resolve(r);
    };
    void App.addListener("appUrlOpen", async ({ url }) => {
      const res = parseCallback(url);
      if (!res) return;
      if ("error" in res) return finish({ ok: false, cancelled: false, message: res.error });
      exchanging = true;
      const { error: ex } = await sb.auth.exchangeCodeForSession(res.code);
      finish(ex ? { ok: false, cancelled: false, message: ex.message } : { ok: true });
    }).then((h) => { if (done) void h.remove(); else handles.push(h); });
    // Closing the tab without finishing is a cancel. The deep link arrives before this event when
    // sign-in succeeded, so a short wait lets it win.
    void Browser.addListener("browserFinished", () => {
      setTimeout(() => { if (!exchanging) finish({ ok: false, cancelled: true, message: "cancelled" }); }, 1500);
    }).then((h) => { if (done) void h.remove(); else handles.push(h); });
    void Browser.open({ url: data.url, presentationStyle: "popover" }).catch((e: unknown) =>
      finish({ ok: false, cancelled: false, message: e instanceof Error ? e.message : String(e) }));
  });
}
