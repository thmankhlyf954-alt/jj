// Whether this visitor can install the Android file: not inside the app already, and not on an
// iPhone or iPad (a newer iPad calls itself a Mac, but has a touch screen).
export function canInstallApk(native: boolean, userAgent: string, touchPoints: number): boolean {
  if (native || /iPhone|iPad|iPod/i.test(userAgent)) return false;
  return !(/Macintosh/i.test(userAgent) && touchPoints > 1);
}
