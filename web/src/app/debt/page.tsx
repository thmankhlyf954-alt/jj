import type { Metadata } from "next";
import { DebtPageView } from "@/components/public/DebtPageView";

export const metadata: Metadata = { title: "حسابك لدى المحل | Sama Business", description: "ديونك والمسدد منها والباقي", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <DebtPageView />;
}
