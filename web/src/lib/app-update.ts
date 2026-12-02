// تنبيه التحديث في تطبيق أندرويد: كل دمج في main ينشر نسخة موقّعة بالمفتاح الدائم على
// GitHub Releases (v1.0.<رقم البناء>). التطبيق يعرف رقم بنائه، ويسأل مرة كل 12 ساعة عن آخر نسخة،
// فإن وُجدت أحدث يعرض زر «تحديث» يفتح رابط التنزيل الدائم في المتصفح.

export const REPO = "thmankhlyf954-alt/jj";
export const LATEST_APK = `https://github.com/${REPO}/releases/latest/download/sama.apk`;
const CHECK_KEY = "sama-update-check";
const EVERY_MS = 12 * 60 * 60 * 1000;

/** This build's number (set by the Android workflow for signed releases), or null. */
export function currentBuild(raw: string | undefined = process.env.NEXT_PUBLIC_APP_BUILD): number | null {
  const n = Number(raw);
  return raw && /^\d{1,7}$/.test(raw) && n > 0 ? n : null;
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

/** Asks GitHub for the latest release at most every 12 hours; never throws. */
export async function checkForUpdate(now = Date.now(), current = currentBuild()): Promise<UpdateInfo | null> {
  if (current === null) return null;
  let cached: Cached | null = null;
  try { cached = JSON.parse(localStorage.getItem(CHECK_KEY) ?? "null") as Cached | null; } catch { cached = null; }
  if (cached && now - cached.at < EVERY_MS) return newerBuild(current, cached.tag);
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) return null;
    const tag = ((await res.json()) as { tag_name?: unknown }).tag_name;
    try { localStorage.setItem(CHECK_KEY, JSON.stringify({ at: now, tag: typeof tag === "string" ? tag : null })); } catch { /* optional */ }
    return newerBuild(current, tag);
  } catch { return null; }
}
