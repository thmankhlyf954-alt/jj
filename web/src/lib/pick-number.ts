// A tap on an amount or a quantity selects all of it, so what is typed replaces it. With the cursor
// left beside a ready «1», typing 6 gave 16 (a real sale: 16 × 50 = 800 instead of 6 × 50 = 300).
// A second tap inside the same box still puts the cursor where it was tapped.
export function pickNumbers(doc: Document): () => void {
  const onFocus = (e: Event) => {
    const box = e.target;
    if (!(box instanceof HTMLInputElement) || box.inputMode !== "decimal" || box.readOnly) return;
    box.select();
    // Phones put the cursor back after the tap.
    setTimeout(() => { if (doc.activeElement === box) box.select(); }, 0);
  };
  doc.addEventListener("focusin", onFocus);
  return () => doc.removeEventListener("focusin", onFocus);
}
