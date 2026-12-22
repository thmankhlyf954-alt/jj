import type { Metadata } from "next";
import { DebtPageView } from "@/components/public/DebtPageView";
import { siteUrl } from "@/lib/site";

// What WhatsApp shows under the link: the app's name and logo. No customer or shop is named: the
// page is one file for everyone, and the secret after # never reaches the server.
const title = "Sama Business | حسابك لدى المحل";
const description = "اضغط لترى ديونك والمسدد منها والباقي";
const image = siteUrl("/icons/sama-512.png", true, "");

export const metadata: Metadata = {
  title, description, robots: { index: false, follow: false }, referrer: "no-referrer",
  openGraph: { title, description, siteName: "Sama Business", locale: "ar", type: "website", images: [{ url: image, width: 512, height: 512, alt: "Sama Business" }] },
  twitter: { card: "summary", title, description, images: [image] },
};

export default function Page() {
  return <DebtPageView />;
}
