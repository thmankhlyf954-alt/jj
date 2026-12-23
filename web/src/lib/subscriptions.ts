// باقات الاشتراك (الترحيل 0064): ما يراه المحل، وأدوات مالك المنصة. المبالغ bigint بالسنت.
import type { SupabaseClient } from "@supabase/supabase-js";

export type Package = {
  code: string; nameAr: string; nameEn: string; planCode: string; months: number;
  priceMinor: bigint; currency: string; badgeAr: string | null; badgeEn: string | null;
  sort: number; active: boolean; maxBranches: number | null; maxMembers: number | null;
};
export type Offer = { packages: Package[]; whatsapp: string | null; note: string | null };
export type PlanLimit = { code: string; name: string; maxBranches: number; maxMembers: number };

/** Months of a package that never ends (0097). */
export const LIFETIME = 1200;
/** Any end from 2099 on means «for ever» (a lifetime package, or a far date set by hand). */
const farEnd = (end: string) => new Date(end).getUTCFullYear() >= 2099;

type Raw = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? null : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : v == null ? null : Number(v));

export function toPackage(r: Raw): Package {
  const price = str(r.price_minor) ?? "0";
  return {
    code: String(r.code), nameAr: String(r.name_ar ?? ""), nameEn: String(r.name_en ?? ""),
    planCode: String(r.plan_code ?? "shop"), months: Number(r.months ?? 1),
    priceMinor: /^\d{1,12}$/.test(price) ? BigInt(price) : 0n, currency: String(r.currency ?? "USD"),
    badgeAr: str(r.badge_ar), badgeEn: str(r.badge_en), sort: num(r.sort) ?? 0, active: r.active !== false,
    maxBranches: num(r.max_branches), maxMembers: num(r.max_members),
  };
}

/** Price per month, rounded half away from zero (for «$1.42 / month»). */
export function perMonthMinor(p: Pick<Package, "priceMinor" | "months">): bigint {
  const m = BigInt(p.months);
  return (p.priceMinor * 2n + m) / (2n * m);
}

/** Whole-percent saving (rounded) against paying the shortest package repeatedly; 0 if none. */
export function savingPercent(p: Package, all: Package[]): number {
  const same = all.filter((x) => x.currency === p.currency);
  const base = same.reduce<Package | null>((b, x) => (!b || x.months < b.months ? x : b), null);
  if (!base || base.months >= p.months || p.months === LIFETIME) return 0;
  const full = (base.priceMinor * BigInt(p.months)) / BigInt(base.months);
  if (full <= 0n || p.priceMinor >= full) return 0;
  return Number(((full - p.priceMinor) * 100n + full / 2n) / full);
}

/** The package with the lowest price per month (marked «best value» when no badge is set); a one-time price has none. */
export function bestValue(all: Package[]): string | null {
  let best: Package | null = null;
  for (const p of all) if (p.months !== LIFETIME) if (!best || perMonthMinor(p) < perMonthMinor(best)) best = p;
  return best && all.length > 1 ? best.code : null;
}

/** wa.me link with a ready message; null without a usable number. */
export function whatsappLink(phone: string | null, text: string): string | null {
  // wa.me wants the international number without + or the 00 prefix.
  const digits = (phone ?? "").replace(/[^\d]/g, "").replace(/^00/, "");
  if (digits.length < 6) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/** «12.5» → 1250 cents; null if not a valid non-negative amount with up to 2 decimals. */
export function parsePrice(text: string): bigint | null {
  const t = text.trim().replace(/,/g, "");
  const m = t.match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0");
}

export function priceText(minor: bigint): string {
  const whole = minor / 100n, cents = minor % 100n;
  return cents === 0n ? whole.toString() : `${whole}.${cents.toString().padStart(2, "0")}`;
}

function fail(msg: string, detail?: string): never {
  throw new Error(detail ? `${msg}: ${detail}` : msg);
}

export async function fetchOffer(sb: SupabaseClient): Promise<Offer> {
  const { data, error } = await sb.rpc("get_subscription_offer");
  if (error) fail("تعذر تحميل الباقات", error.message);
  const d = (data ?? {}) as Raw;
  return { packages: ((d.packages as Raw[]) ?? []).map(toPackage), whatsapp: str(d.whatsapp), note: str(d.note) };
}

export type Payment = { at: string; packageCode: string | null; months: number; priceMinor: bigint; currency: string; source: "code" | "manual"; periodEnd: string };

export async function fetchPayments(sb: SupabaseClient, orgId: string): Promise<Payment[]> {
  const { data, error } = await sb.from("subscription_payments")
    .select("created_at, package_code, months, price_minor, currency, source, period_end")
    .eq("org_id", orgId).order("created_at", { ascending: false }).limit(50);
  if (error) return [];
  return ((data ?? []) as Raw[]).map((r) => ({
    at: String(r.created_at), packageCode: str(r.package_code), months: Number(r.months),
    priceMinor: BigInt(String(r.price_minor ?? "0")), currency: String(r.currency), source: r.source === "manual" ? "manual" : "code",
    periodEnd: String(r.period_end),
  }));
}

/* ---------------- مالك المنصة ---------------- */
export type OwnerShop = {
  orgId: string; name: string; createdAt: string; planCode: string | null; periodEnd: string | null;
  members: number; entries: number; lastPackage: string | null; lastPaidAt: string | null; paidMinor: bigint; ownerEmail: string | null;
  /** One of the owner's own test shops (0098): kept out of every figure. */
  test: boolean;
};
export type SalesSummary = { monthMinor: bigint; yearMinor: bigint; totalMinor: bigint; payments: number; active: number; trial: number; expired: number; expiring7d: number; codesUnused: number };

export async function ownerPackages(sb: SupabaseClient): Promise<{ packages: Package[]; plans: PlanLimit[]; whatsapp: string | null; note: string | null; trialDays: number; ownerEmails: string[] }> {
  const { data, error } = await sb.rpc("owner_list_packages");
  if (error) fail("تعذر تحميل الباقات", error.message);
  const d = (data ?? {}) as Raw;
  return {
    packages: ((d.packages as Raw[]) ?? []).map(toPackage),
    plans: ((d.plans as Raw[]) ?? []).map((p) => ({ code: String(p.code), name: String(p.name), maxBranches: Number(p.max_branches), maxMembers: Number(p.max_members) })),
    whatsapp: str(d.whatsapp), note: str(d.note),
    trialDays: Number(d.trial_days ?? 3), ownerEmails: Array.isArray(d.owner_emails) ? (d.owner_emails as unknown[]).map(String) : [],
  };
}

export async function ownerSetTrialDays(sb: SupabaseClient, days: number): Promise<void> {
  if (!Number.isInteger(days) || days < 1 || days > 90) fail("مدة التجربة من 1 إلى 90 يوماً");
  const { error } = await sb.rpc("owner_set_trial_days", { p_days: days });
  if (error) fail("لم تُحفظ مدة التجربة", error.message);
}

export async function ownerSavePackage(sb: SupabaseClient, p: Package): Promise<void> {
  const { error } = await sb.rpc("owner_save_package", {
    p_code: p.code, p_name_ar: p.nameAr, p_name_en: p.nameEn, p_plan: p.planCode, p_months: p.months,
    p_price_minor: p.priceMinor.toString(), p_badge_ar: p.badgeAr ?? "", p_badge_en: p.badgeEn ?? "", p_sort: p.sort, p_active: p.active,
  });
  if (error) fail("لم تُحفظ الباقة", error.message);
}

export async function ownerSetSupport(sb: SupabaseClient, whatsapp: string, note: string): Promise<void> {
  const t = whatsapp.trim().replace(/[\s\-()]/g, "");
  const clean = t.startsWith("00") ? `+${t.slice(2)}` : t;
  const { error } = await sb.rpc("owner_set_support", { p_whatsapp: clean, p_note: note });
  if (error) fail("لم يُحفظ رقم التواصل", error.message);
}

export async function ownerIssuePackageCodes(sb: SupabaseClient, pkg: string, count: number): Promise<string[]> {
  const { data, error } = await sb.rpc("owner_issue_package_code", { p_package: pkg, p_count: count });
  if (error || !Array.isArray(data)) fail("تعذر إصدار الأكواد", error?.message);
  return data as string[];
}

export async function ownerShops(sb: SupabaseClient): Promise<OwnerShop[]> {
  const [{ data, error }, tests] = await Promise.all([sb.rpc("owner_subscriptions"), sb.rpc("owner_test_shops")]);
  if (error) fail("تعذر تحميل المحلات", error.message);
  if (tests.error) fail("تعذر تحميل المحلات", tests.error.message);
  const test = new Set(((tests.data ?? []) as unknown[]).map(String));
  return ((data ?? []) as Raw[]).map((r) => ({
    orgId: String(r.org_id), name: String(r.org_name ?? ""), createdAt: String(r.created_at), planCode: str(r.plan_code),
    periodEnd: str(r.period_end), members: Number(r.members ?? 0), entries: Number(r.entries ?? 0),
    lastPackage: str(r.last_package), lastPaidAt: str(r.last_paid_at), paidMinor: BigInt(String(r.paid_minor ?? "0")), ownerEmail: str(r.owner_email),
    test: test.has(String(r.org_id)),
  }));
}

export async function ownerSummary(sb: SupabaseClient): Promise<SalesSummary> {
  const { data, error } = await sb.rpc("owner_sales_summary");
  if (error) fail("تعذر تحميل الملخص", error.message);
  const d = (data ?? {}) as Raw;
  const big = (v: unknown) => BigInt(String(v ?? "0"));
  return {
    monthMinor: big(d.month_minor), yearMinor: big(d.year_minor), totalMinor: big(d.total_minor), payments: Number(d.payments ?? 0),
    active: Number(d.active ?? 0), trial: Number(d.trial ?? 0), expired: Number(d.expired ?? 0), expiring7d: Number(d.expiring_7d ?? 0), codesUnused: Number(d.codes_unused ?? 0),
  };
}

export async function ownerGrant(sb: SupabaseClient, orgId: string, pkg: string, note: string): Promise<string> {
  const { data, error } = await sb.rpc("owner_grant_subscription", { p_org: orgId, p_package: pkg, p_note: note });
  if (error) fail("لم يُمدَّد الاشتراك", error.message);
  return String(data);
}

export async function ownerMarkTest(sb: SupabaseClient, orgId: string, test: boolean): Promise<void> {
  const { error } = await sb.rpc("owner_mark_test", { p_org: orgId, p_test: test });
  if (error) fail("لم تُحفظ العلامة", error.message);
}

export async function ownerSetEnd(sb: SupabaseClient, orgId: string, end: Date, note: string): Promise<void> {
  const { error } = await sb.rpc("owner_set_subscription_end", { p_org: orgId, p_end: end.toISOString(), p_note: note });
  if (error) fail("لم يُعدَّل تاريخ الانتهاء", error.message);
}

export type ShopStatus = "active" | "trial" | "expiring" | "expired" | "unlimited";
export function shopStatus(s: Pick<OwnerShop, "planCode" | "periodEnd">, now = Date.now()): ShopStatus {
  if (!s.periodEnd || farEnd(s.periodEnd)) return "unlimited";
  const left = new Date(s.periodEnd).getTime() - now;
  if (left <= 0) return "expired";
  if (left <= 7 * 86_400_000) return "expiring";
  return s.planCode === "free" ? "trial" : "active";
}
