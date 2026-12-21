// Barcode scanning. Inside the Android app it uses Google's ready-made code scanner
// (ML Kit, no camera permission needed); in a browser the caller falls back to the camera view.
import { Capacitor } from "@capacitor/core";
import { cleanCode } from "./barcode";

export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

/** Google's scanner module was found on this phone: not asked again before every scan. */
let moduleReady = false;

/** Opens the native scanner and returns the first code, or null if the user closed it. */
export async function scanNative(): Promise<string | null> {
  const { BarcodeFormat, BarcodeScanner } = await import("@capacitor-mlkit/barcode-scanning");
  if (Capacitor.getPlatform() === "android" && !moduleReady) {
    const { available } = await BarcodeScanner.isGoogleBarcodeScannerModuleAvailable();
    if (!available) {
      // First use on this phone: wait for Google's scanner module, then open it (no second tap).
      await new Promise<void>((resolve, reject) => {
        let handle: { remove: () => Promise<void> } | null = null;
        const end = (err?: Error) => { clearTimeout(timer); void handle?.remove(); if (err) reject(err); else resolve(); };
        const timer = setTimeout(() => end(new Error("يتم تجهيز الماسح لأول مرة. تأكد من الإنترنت ثم أعد المحاولة.")), 90000);
        void BarcodeScanner.addListener("googleBarcodeScannerModuleInstallProgress", (e) => {
          if (e.state === 4) end();
          else if (e.state === 3 || e.state === 5) end(new Error("تعذر تجهيز الماسح. تأكد من الإنترنت ثم أعد المحاولة."));
        }).then((h) => { handle = h; });
        BarcodeScanner.installGoogleBarcodeScannerModule().catch((err: unknown) => end(err instanceof Error ? err : new Error(String(err))));
      });
    }
  }
  moduleReady = true;
  try {
    // Only the codes shops use (faster and fewer misreads); the camera zooms to a small or far code by itself.
    const { barcodes } = await BarcodeScanner.scan({
      autoZoom: true,
      formats: [BarcodeFormat.Ean13, BarcodeFormat.Ean8, BarcodeFormat.UpcA, BarcodeFormat.UpcE, BarcodeFormat.Code128, BarcodeFormat.Code39,
        BarcodeFormat.Code93, BarcodeFormat.Itf, BarcodeFormat.Codabar, BarcodeFormat.QrCode, BarcodeFormat.DataMatrix],
    });
    return cleanCode(barcodes[0]?.rawValue ?? "") || null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/cancel/i.test(msg)) return null;
    throw e;
  }
}
