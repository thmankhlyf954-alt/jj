// A tap on an amount or a quantity selects all of it, so what is typed replaces it. With the cursor
// left beside a ready «1», typing 6 gave 16 (a real sale: 16 × 50 = 800 instead of 6 × 50 = 300).
// A second tap inside the same box still puts the cursor where it was tapped.
export function pickNumbers(doc: Document): () => void {
  const onFocus = (e: Event) => {
    const box = e.target;
    if (!(box instanceof HTMLInputElement) || box.inputMode !== "decimal" || box.readOnly) return;
    box.select();
    // Phones put the cursor back after the tap, so it is selected once more; never after a digit was
    // typed, or that digit would be replaced by the next one (12500 typed fast became 2500).
    let typed = false;
    const onType = () => { typed = true; };
    box.addEventListener("input", onType, { once: true });
    setTimeout(() => {
      box.removeEventListener("input", onType);
      if (!typed && doc.activeElement === box) box.select();
    }, 0);
  };
  doc.addEventListener("focusin", onFocus);
  return () => doc.removeEventListener("focusin", onFocus);
}
