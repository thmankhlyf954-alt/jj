// تنبيه التحديث في تطبيق أندرويد: كل دمج في main ينشر نسخة موقّعة بالمفتاح الدائم على
// GitHub Releases (v1.0.<رقم البناء>) ويكتب رقمها في قاعدة بياناتنا. التطبيق يسأل خادمنا أولاً
// (ثم GitHub احتياطياً) مرة كل ساعة وعند العودة للتطبيق، فإن وُجدت أحدث يعرض زر «تحديث».

// The source repository can be private: releases (the APK) and the site are published to this
// public distribution repository, so customers download and update without a GitHub account.
export const REPO = "thmankhlyf954-alt/thmankhlyf954-alt.github.io";
export const LATEST_APK = `https://github.com/${REPO}/releases/latest/download/sama.apk`;
const CHECK_KEY = "sama-update-check";
const EVERY_MS = 60 * 60 * 1000;

/** This build's number (set by the Android workflow for signed releases), or null. */
export function currentBuild(raw: string | undefined = process.env.NEXT_PUBLIC_APP_BUILD): number | null {
  const n = Number(raw);
  return raw && /^\d{1,7}$/.test(raw) && n > 0 ? n : null;
}

/**
 * The version line shown under the shop name: «الإصدار 1.0.62» in the Android app, the web build's
 * short commit on the site, and nothing in a local build.
 */
export function versionLabel(
  tr: (ar: string, en: string) => string,
  build: number | null = currentBuild(), commit: string | undefined = process.env.NEXT_PUBLIC_APP_COMMIT,
): string {
  if (build !== null) return tr(`الإصدار 1.0.${build}`, `Version 1.0.${build}`);
  const c = commit && /^[0-9a-f]{7,40}$/i.test(commit) ? commit.slice(0, 7) : "";
  return c ? tr(`نسخة الويب · ${c}`, `Web · ${c}`) : "";
}

/** The build number of a release tag such as "v1.0.45"; null for anything else. */
export function buildOfTag(tag: unknown): number | null {
  const m = typeof tag === "string" ? /^v1\.0\.(\d{1,7})$/.exec(tag.trim()) : null;
  return m ? Number(m[1]) : null;
}

export type UpdateInfo = { latest: number; url: string };

/** A newer published build than this one, or null. */
export function newerBuild(current: number | null, latestTag: unknown): UpdateInfo | null {
  const latest = buildOfTag(latestTag);
  return current !== null && latest !== null && latest > current ? { latest, url: LATEST_APK } : null;
}

type Cached = { at: number; tag: string | null };

async function latestFromServer(): Promise<number | null> {
  try {
    const { supabase } = await import("./supabase");
    const { data, error } = await supabase.rpc("get_latest_build");
    return !error && typeof data === "number" && data > 0 ? data : null;
  } catch { return null; }
}

async function latestFromGitHub(): Promise<number | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return null;
    return buildOfTag(((await res.json()) as { tag_name?: unknown }).tag_name);
  } catch { return null; }
}

/**
 * The newest build: our server first, GitHub as a fallback; at most once an hour unless
 * force is set. A failed check is not cached, so the next launch or resume asks again. Never throws.
 */
export async function checkForUpdate(now = Date.now(), current = currentBuild(), force = false): Promise<UpdateInfo | null> {
  if (current === null) return null;
  let cached: Cached | null = null;
  try { cached = JSON.parse(localStorage.getItem(CHECK_KEY) ?? "null") as Cached | null; } catch { cached = null; }
  if (!force && cached && now - cached.at < EVERY_MS) return newerBuild(current, cached.tag);
  const latest = (await latestFromServer()) ?? (await latestFromGitHub());
  if (latest === null) return cached ? newerBuild(current, cached.tag) : null;
  const tag = `v1.0.${latest}`;
  try { localStorage.setItem(CHECK_KEY, JSON.stringify({ at: now, tag })); } catch { /* optional */ }
  return newerBuild(current, tag);
}
