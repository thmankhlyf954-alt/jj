// The phone's own clock and battery signs, drawn over the app's top edge: white on the navy bar and in the
// dark look, dark on a light screen. Android follows the phone's dark mode by itself, not the app's, so a
// phone in dark mode showed white signs on a white screen.
import { SystemBars, SystemBarsStyle, SystemBarType } from "@capacitor/core";
import { isNative } from "./native-share.ts";

/** True where the page really runs under the clock; elsewhere Android colours that strip and its signs itself. */
function underTheClock(): boolean {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;visibility:hidden;height:env(safe-area-inset-top)";
  document.body.appendChild(probe);
  const inset = probe.offsetHeight;
  probe.remove();
  return inset > 0;
}

export function paintStatusBar(darkTop: boolean) {
  if (!isNative()) return;
  // The phone reports the strip a moment after the page opens: look now and once more.
  const apply = () => {
    if (!underTheClock()) return;
    void SystemBars.setStyle({ style: darkTop ? SystemBarsStyle.Dark : SystemBarsStyle.Light, bar: SystemBarType.StatusBar }).catch(() => undefined);
  };
  apply();
  const again = window.setTimeout(apply, 800);
  return () => window.clearTimeout(again);
}
