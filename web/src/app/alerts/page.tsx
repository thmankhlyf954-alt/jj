import type { Metadata } from "next";
import { AlertsView } from "@/components/public/AlertsView";

export const metadata: Metadata = { title: "إشعارات الدعم | Sama Business", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Page() {
  return <AlertsView />;
}
