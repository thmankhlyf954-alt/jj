import type { Metadata, Viewport } from "next";
import "@fontsource/ibm-plex-sans-arabic/arabic-400.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-500.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-600.css";
import "@fontsource/ibm-plex-sans-arabic/arabic-700.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import { withBasePath } from "@/lib/base-path";
import "./globals.css";
import { PwaRegister } from "@/components/PwaRegister";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

export const metadata: Metadata = {
  title: "Sama Business | سما للأعمال",
  description: "نظام محاسبي وتجاري سحابي متعدد الشركات والعملات",
  manifest: withBasePath("/manifest.webmanifest", basePath),
  icons: {
    icon: [
      { url: withBasePath("/icons/sama-icon.svg", basePath), type: "image/svg+xml" },
      { url: withBasePath("/icons/sama-192.png", basePath), sizes: "192x192", type: "image/png" },
    ],
    shortcut: withBasePath("/icons/sama-192.png", basePath),
    // iOS ignores SVG touch icons: a 180×180 PNG.
    apple: { url: withBasePath("/icons/apple-touch-icon.png", basePath), sizes: "180x180" },
  },
  applicationName: "Sama Business",
  appleWebApp: { capable: true, title: "Sama Business", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F3F6FC" },
    { media: "(prefers-color-scheme: dark)", color: "#0B1426" },
  ],
};

// Applies the saved appearance before first paint so dark mode does not flash.
const appearanceScript = `try{var a=localStorage.getItem("sama-appearance")||"light";var d=a==="dark"||(a==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light";var l=localStorage.getItem("sama-lang");if(l==="en"){document.documentElement.lang="en";document.documentElement.dir="ltr";}}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ar" dir="rtl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: appearanceScript }} />
      </head>
      <body className="sama-font antialiased min-h-screen">{children}<PwaRegister /></body>
    </html>
  );
}
