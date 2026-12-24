"use client";
// Customers & suppliers (العملاء والموردون): a directory of names with their outstanding balance.
// Reads only through the existing, tested data functions (listContacts, listBalances, addContact).
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { FileText, Phone, Plus, Search, Truck, UserPlus, Users } from "lucide-react";
import { saveWait } from "@/lib/save-wait";
import { supabase } from "@/lib/supabase";
import { Money as FxMoney } from "@/components/premium/fx";
import { openExternal } from "@/lib/native-share";
import { dialCodeFor, normalizePhone, whatsappLink } from "@/lib/share";
import { addContactAnyway, listBalances, listContacts, type ShopContact, type ShopContext } from "@/lib/shop";
import { useTr, type Tr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";
import { StatementSheet, type StatementContact } from "./StatementSheet";
import { ReturnSheet } from "./ReturnSheet";
import { canReturn } from "./roles";

type Side = "customers" | "suppliers";
type SortKey = "name" | "balance";
type Row = ShopContact & { balance: bigint; wa: string | null; tel: string | null };

const GREEN = "var(--p-green, #18B879)";
const RED = "var(--p-red, #E84B59)";

/** Arabic-Indic and Persian digits → ASCII, so "٠٩٩" matches "099". */
function asciiDigits(s: string): string {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x0660 && cp <= 0x0669) out += String(cp - 0x0660);
    else if (cp >= 0x06f0 && cp <= 0x06f9) out += String(cp - 0x06f0);
    else out += ch;
  }
  return out;
}
const digitsOnly = (s: string) => asciiDigits(s).replace(/[^0-9]/g, "");

const TONES = ["#1f3158", "#8a5a00", "#1f7a56", "#a33a3a", "#3d5a80", "#6b4e9b"];
function tone(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TONES[h % TONES.length];
}
function Initial({ name, size = 40 }: { name: string; size?: number }) {
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-xl font-bold text-white" style={{ width: size, height: size, background: tone(name), fontSize: size * 0.42 }}>
      {(name.trim()[0] ?? "؟").toUpperCase()}
    </span>
  );
}

/** An amount with its equivalent in the other currency under it. */
function Money({ ctx, value, className = "", style }: { ctx: ShopContext; value: bigint; className?: string; style?: CSSProperties }) {
  return <span style={style}><FxMoney ctx={ctx} minor={value} className={className} /></span>;
}

function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 fill-[#1f9d6b]" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.5-4-4.6-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-2 1-2.3.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1 2.2 1.4 2.5 1.5.3.2.5.1.7-.1l.9-1.1c.2-.3.4-.2.7-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.2Z" /></svg>
  );
}

function StatementButton({ row, tr, onOpen, wide }: { row: Row; tr: Tr; onOpen: (r: Row) => void; wide?: boolean }) {
  return (
    <button type="button" onClick={() => onOpen(row)} className={`btn btn-soft !min-h-9 ${wide ? "!px-3 text-sm" : "!px-2.5"}`}
      aria-label={tr(`كشف حساب ${row.name}`, `Statement for ${row.name}`)} title={tr("كشف الحساب", "Statement")}>
      <FileText className="h-4 w-4" />{wide && tr("كشف الحساب", "Statement")}
    </button>
  );
}

function Actions({ row, tr, greeting }: { row: Row; tr: Tr; greeting: string }) {
  if (!row.tel && !row.wa) return null;
  return (
    <span className="inline-flex gap-1.5">
      {row.tel && (
        <button type="button" onClick={() => openExternal(`tel:${row.tel}`)} className="btn btn-soft !min-h-9 !px-2.5" aria-label={tr(`اتصال بـ ${row.name}`, `Call ${row.name}`)} title={tr("اتصال", "Call")}>
          <Phone className="h-4 w-4" />
        </button>
      )}
      {row.wa && (
        <button type="button" onClick={() => openExternal(whatsappLink(row.wa, greeting))} className="btn btn-soft !min-h-9 !px-2.5" aria-label={tr(`واتساب ${row.name}`, `WhatsApp ${row.name}`)} title={tr("واتساب", "WhatsApp")}>
          <WhatsAppIcon />
        </button>
      )}
    </span>
  );
}

export function ContactsScreen({ ctx, notify, onDone }: { ctx: ShopContext; notify: Notify; onDone: () => void }): React.JSX.Element {
  const tr = useTr();
  const errText = useCallback((e: unknown) => (e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong")), [tr]);

  const [side, setSide] = useState<Side>("customers");
  const [contacts, setContacts] = useState<ShopContact[] | null>(null);
  const [balances, setBalances] = useState<Map<string, bigint> | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [statement, setStatement] = useState<StatementContact | null>(null);
  const [returning, setReturning] = useState<{ id: string; kind: "sales" | "purchase" } | null>(null);
  const [version, setVersion] = useState(0);
  const req = useRef(0);

  const kind = side === "customers" ? "customer" : "supplier";
  const balanceSide = side === "customers" ? "receivable" : "payable";
  const openStatement = useCallback((r: Row) => setStatement({ id: r.id, name: r.name, phone: r.phone, side: balanceSide }), [balanceSide]);

  const loadContacts = useCallback(async () => {
    const id = ++req.current;
    setContacts(null);
    try {
      const list = await listContacts(supabase, ctx, kind);
      if (id === req.current) setContacts(list);
    } catch (e) {
      if (id === req.current) setContacts([]);
      notify("err", errText(e));
    }
  }, [ctx, kind, notify, errText]);
  useEffect(() => { void loadContacts(); }, [loadContacts]);

  // Balances for both sides are loaded once; keyed by side + contact (a "both" contact can have each).
  useEffect(() => {
    let live = true;
    listBalances(supabase, ctx)
      .then((rows) => { if (live) setBalances(new Map(rows.map((b) => [`${b.side}:${b.contactId}`, b.amount]))); })
      .catch((e) => { if (live) { setBalances(new Map()); notify("err", errText(e)); } });
    return () => { live = false; };
  }, [ctx, notify, errText, version]);

  const dial = dialCodeFor(ctx.currency);
  const rows: Row[] = useMemo(() => (contacts ?? []).map((c) => {
    const tel = c.phone ? asciiDigits(c.phone).replace(/[^0-9+]/g, "") : "";
    return { ...c, balance: balances?.get(`${balanceSide}:${c.id}`) ?? 0n, tel: tel || null, wa: normalizePhone(c.phone, dial) };
  }), [contacts, balances, balanceSide, dial]);

  const total = rows.reduce((t, r) => t + r.balance, 0n);
  const owing = rows.filter((r) => r.balance > 0n).length;

  const shown = useMemo(() => {
    const q = asciiDigits(query.trim()).toLowerCase();
    const qDigits = digitsOnly(query);
    const list = q ? rows.filter((r) => r.name.toLowerCase().includes(q) || (qDigits.length > 0 && !!r.phone && digitsOnly(r.phone).includes(qDigits))) : rows.slice();
    if (sort === "balance") list.sort((a, b) => (a.balance > b.balance ? -1 : a.balance < b.balance ? 1 : a.name.localeCompare(b.name)));
    return list;
  }, [rows, query, sort]);

  const greeting = (n: string) => `مرحباً ${n}، معك ${ctx.orgName}.`;
  const amountColor = (v: bigint) => (v === 0n ? "var(--muted)" : side === "customers" ? GREEN : RED);
  const loading = contacts === null || balances === null;

  const closeStatement = useCallback(() => setStatement(null), []);

  function closeSheet() { if (!busy) { setAdding(false); setName(""); setPhone(""); } }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) { notify("err", tr("اكتب الاسم", "Enter a name")); return; }
    setBusy(true);
    try {
      const got = await addContactAnyway(supabase, ctx, name, kind, phone, saveWait());
      notify("ok", got.offline
        ? tr(`حُفظ ${name.trim()} على الجهاز وسيُرسل عند عودة الإنترنت`, `${name.trim()} saved on this device; it will be sent when the internet is back`)
        : side === "customers" ? tr(`أُضيف العميل ${name.trim()}`, `Customer ${name.trim()} added`) : tr(`أُضيف المورد ${name.trim()}`, `Supplier ${name.trim()} added`));
      setAdding(false); setName(""); setPhone("");
      void loadContacts();
      onDone();
    } catch (err) { notify("err", errText(err)); }
    setBusy(false);
  }

  const sideLabel = side === "customers" ? tr("العملاء", "Customers") : tr("الموردون", "Suppliers");
  const SideIcon = side === "customers" ? Users : Truck;

  return (
    <div className="space-y-3 pt-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-xl font-bold">{tr("العملاء والموردون", "Customers & Suppliers")}</h2>
        <button type="button" onClick={() => setAdding(true)} className="btn btn-primary">
          <Plus className="h-4 w-4" />{tr("إضافة", "Add")}
        </button>
      </div>

      <div className="seg" role="group" aria-label={tr("النوع", "Type")}>
        <button type="button" aria-pressed={side === "customers"} onClick={() => setSide("customers")}>{tr("العملاء", "Customers")}</button>
        <button type="button" aria-pressed={side === "suppliers"} onClick={() => setSide("suppliers")}>{tr("الموردون", "Suppliers")}</button>
      </div>

      <div className="flex gap-2">
        <label className="relative flex-1">
          <span className="sr-only">{tr("بحث", "Search")}</span>
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" />
          <input className="field !ps-9" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("ابحث بالاسم أو رقم الهاتف", "Search by name or phone")} />
        </label>
        <select className="field !w-auto" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label={tr("الترتيب", "Sort")}>
          <option value="name">{tr("حسب الاسم", "By name")}</option>
          <option value="balance">{tr("الأعلى رصيداً", "Highest balance")}</option>
        </select>
      </div>

      <div className="tile flex items-center gap-3 px-4 py-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[var(--night)] text-white"><SideIcon className="h-5 w-5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{sideLabel} <span className="num" dir="ltr">{loading ? "…" : rows.length}</span></span>
          <span className="block text-xs text-[var(--muted)]">
            {side === "customers" ? tr("الديون", "Debts") : tr("عليك لهم", "You owe them")}
            {!loading && owing > 0 && <> · <span className="num" dir="ltr">{owing}</span> {tr("برصيد مفتوح", "with open balance")}</>}
          </span>
        </span>
        {loading ? <span className="text-sm text-[var(--muted)]">…</span>
          : <Money ctx={ctx} value={total} className="text-2xl font-bold" style={{ color: amountColor(total) }} />}
      </div>

      {loading ? (
        <p className="py-10 text-center text-[var(--muted)]" role="status">{tr("جارِ التحميل…", "Loading…")}</p>
      ) : !rows.length ? (
        <div className="tile flex flex-col items-center gap-2 px-6 py-10 text-center">
          <UserPlus className="h-8 w-8 text-[var(--muted)]" aria-hidden />
          <p className="font-semibold">{side === "customers" ? tr("لا عملاء بعد", "No customers yet") : tr("لا موردون بعد", "No suppliers yet")}</p>
          <p className="max-w-sm text-sm leading-6 text-[var(--muted)]">
            {side === "customers"
              ? tr("أضف عميلاً لتتابع ما له وما عليه، أو اختر «دَين» عند البيع فيُضاف تلقائياً.", "Add a customer to track what they owe, or choose “Credit” at checkout and they are added automatically.")
              : tr("أضف مورداً لتتابع ما عليك له، أو اختر «دَين» عند الشراء فيُضاف تلقائياً.", "Add a supplier to track what you owe, or choose “Credit” when buying and they are added automatically.")}
          </p>
          <button type="button" onClick={() => setAdding(true)} className="btn btn-primary mt-2"><Plus className="h-4 w-4" />{tr("إضافة", "Add")}</button>
        </div>
      ) : !shown.length ? (
        <p className="py-8 text-center text-[var(--muted)]">{tr("لا نتائج تطابق البحث. جرّب جزءاً من الاسم أو آخر أرقام الهاتف.", "No matches. Try part of the name or the last digits of the phone.")}</p>
      ) : (
        <>
          {/* Desktop: table */}
          <div className="tile hidden max-h-[70vh] overflow-auto lg:block">
            <table className="w-full border-separate border-spacing-0 text-[15px]">
              <thead>
                <tr className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  <th scope="col" className="sticky top-0 z-10 border-b border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-start font-semibold">{tr("الاسم", "Name")}</th>
                  <th scope="col" className="sticky top-0 z-10 border-b border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-start font-semibold">{tr("الهاتف", "Phone")}</th>
                  <th scope="col" className="sticky top-0 z-10 border-b border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-end font-semibold">{tr("الرصيد", "Balance")}</th>
                  <th scope="col" className="sticky top-0 z-10 border-b border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-end font-semibold">{tr("إجراءات", "Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="transition-colors hover:bg-[var(--page)]">
                    <td className="border-b border-[var(--line)] px-4 py-2.5">
                      <span className="flex items-center gap-3">
                        <Initial name={r.name} size={34} />
                        <button type="button" onClick={() => openStatement(r)} className="min-w-0 truncate text-start font-semibold hover:underline" title={tr("كشف الحساب", "Statement")}>{r.name}</button>
                        {r.kind === "both" && <span className="chip bg-[var(--page)] px-2 py-0.5 text-[11px] text-[var(--muted)]">{tr("عميل ومورد", "Both")}</span>}
                      </span>
                    </td>
                    <td className="border-b border-[var(--line)] px-4 py-2.5 text-[var(--muted)]">
                      {r.phone ? <span className="num" dir="ltr">{r.phone}</span> : "—"}
                    </td>
                    <td className="border-b border-[var(--line)] px-4 py-2.5 text-end">
                      <Money ctx={ctx} value={r.balance} className="font-bold" style={{ color: amountColor(r.balance) }} />
                    </td>
                    <td className="border-b border-[var(--line)] px-4 py-2.5 text-end">
                      <span className="inline-flex items-center gap-1.5">
                        <StatementButton row={r} tr={tr} onOpen={openStatement} wide />
                        <Actions row={r} tr={tr} greeting={greeting(r.name)} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phone / tablet: cards */}
          <ul className="space-y-2 lg:hidden">
            {shown.map((r) => (
              <li key={r.id} className="tile flex items-center gap-3 p-3">
                <Initial name={r.name} />
                <button type="button" onClick={() => openStatement(r)} className="min-w-0 flex-1 text-start" aria-label={tr(`كشف حساب ${r.name}`, `Statement for ${r.name}`)}>
                  <span className="block truncate font-semibold">{r.name}</span>
                  <span className="block text-xs text-[var(--muted)]">
                    {r.phone ? <span className="num" dir="ltr">{r.phone}</span> : tr("بلا هاتف", "No phone")}
                  </span>
                  <Money ctx={ctx} value={r.balance} className="mt-0.5 block text-[15px] font-bold" style={{ color: amountColor(r.balance) }} />
                </button>
                <span className="inline-flex shrink-0 gap-1.5">
                  <StatementButton row={r} tr={tr} onOpen={openStatement} />
                  <Actions row={r} tr={tr} greeting={greeting(r.name)} />
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {statement && <StatementSheet ctx={ctx} notify={notify} contact={statement} onClose={closeStatement} version={version}
        onReturn={canReturn(ctx, statement.side === "receivable" ? "sales" : "purchase") ? (id) => setReturning({ id, kind: statement.side === "receivable" ? "sales" : "purchase" }) : undefined} />}
      {returning && <ReturnSheet ctx={ctx} notify={notify} invoiceId={returning.id} kind={returning.kind} onClose={() => setReturning(null)}
        onDone={() => { setReturning(null); setVersion((v) => v + 1); onDone(); }} />}

      {adding && (
        <Sheet title={side === "customers" ? tr("عميل جديد", "New customer") : tr("مورد جديد", "New supplier")} onClose={closeSheet}>
          <form onSubmit={(e) => void submit(e)} className="space-y-3 pb-2">
            <div>
              <label htmlFor="contact-name" className="mb-1 block text-sm text-[var(--muted)]">{tr("الاسم", "Name")}</label>
              <input id="contact-name" className="field" autoFocus value={name} onChange={(e) => setName(e.target.value)} required
                placeholder={side === "customers" ? tr("اسم العميل", "Customer name") : tr("اسم المورد", "Supplier name")} />
            </div>
            <div>
              <label htmlFor="contact-phone" className="mb-1 block text-sm text-[var(--muted)]">{tr("الهاتف (اختياري)", "Phone (optional)")}</label>
              <input id="contact-phone" className="field num" dir="ltr" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
                placeholder={dial ? `0… / +${dial}…` : "+…"} />
              {phone.trim() && !normalizePhone(phone, dial) && (
                <p className="mt-1 text-xs leading-5 text-[var(--muted)]">{tr(`سيُحفظ الرقم، لكن لفتح واتساب اكتبه برمز الدولة، مثل ‎+${dial ?? "963"}…`, `The number will be saved; to enable WhatsApp, include the country code, e.g. +${dial ?? "963"}…`)}</p>
              )}
            </div>
            <button type="submit" disabled={busy || !name.trim()} className="btn btn-primary w-full !min-h-12 text-base">
              {busy ? tr("جارِ الحفظ…", "Saving…") : tr("حفظ", "Save")}
            </button>
          </form>
        </Sheet>
      )}
    </div>
  );
}
