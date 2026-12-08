"use client";
// The debt reminder as a picture: a small white card (shop, customer, amount, date) that is turned
// into a PNG and shared, so WhatsApp shows it as a photo. Drawn off screen only while sharing.
import { forwardRef } from "react";
import { formatMinor } from "@/lib/money";

export type ReminderCardData = {
  shop: string; name: string; amount: bigint; currency: string; decimals: number;
  /** Dollar-linked customer: the debt in dollars (cents). */
  usdCents?: bigint | null;
  /** The amount in the other currency at today's rate, as text ("780.00 SYP"). */
  equiv?: string | null;
  date: string;
};

export const ReminderCard = forwardRef<HTMLDivElement, { d: ReminderCardData }>(function ReminderCard({ d }, ref) {
  return (
    <div ref={ref} dir="rtl" style={{
      width: 360, padding: 24, background: "#ffffff", color: "#0f172a", fontFamily: "'IBM Plex Sans Arabic', Inter, sans-serif",
      borderRadius: 20, border: "1px solid #e2e8f0", boxSizing: "border-box",
    }}>
      <div style={{ background: "linear-gradient(135deg,#1E3A8A,#2563EB)", color: "#fff", borderRadius: 14, padding: "14px 16px" }}>
        <div style={{ fontSize: 13, opacity: 0.85 }}>تذكير بالدين</div>
        <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2, wordBreak: "break-word" }}>{d.shop}</div>
      </div>
      <div style={{ marginTop: 18, fontSize: 16, lineHeight: 1.7 }}>
        مرحباً <b style={{ wordBreak: "break-word" }}>{d.name}</b>،<br />المبلغ المتبقي عليك:
      </div>
      <div style={{ marginTop: 8, padding: "14px 16px", borderRadius: 14, background: "#FFF7E6", border: "1px solid #F5D9A0", textAlign: "center" }}>
        <div dir="ltr" style={{ fontSize: 30, fontWeight: 800, color: "#9a6b0b" }}>
          {formatMinor(d.amount, d.decimals)} <span style={{ fontSize: 15, fontWeight: 700 }}>{d.currency}</span>
        </div>
        {d.usdCents != null ? <div dir="ltr" style={{ fontSize: 14, fontWeight: 700, color: "#64748b", marginTop: 2 }}>= ${formatMinor(d.usdCents, 2)}</div>
          : d.equiv ? <div dir="ltr" style={{ fontSize: 14, fontWeight: 700, color: "#64748b", marginTop: 2 }}>≈ {d.equiv}</div> : null}
      </div>
      <div style={{ marginTop: 14, fontSize: 13, color: "#64748b", display: "flex", justifyContent: "space-between" }}>
        <span>شكراً لك.</span>
        <span dir="ltr">{d.date}</span>
      </div>
      <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px dashed #e2e8f0", fontSize: 11, color: "#94a3b8", textAlign: "center" }}>أُرسل ببرنامج سما المحاسبي</div>
    </div>
  );
});
