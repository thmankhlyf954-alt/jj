// The numbers in a sentence, worked out here and not by a model. Two readings can make the same slip
// («اتنين سكر» became 1 sugar in both, 24 Dec 2026); the sentence itself is what catches it.
import { plainName } from "./mistake-guard.ts";
import { westernDigits } from "./two-readings.ts";

const U: Record<string, number> = {};
const put = (n: number, words: string) => { for (const w of words.split(" ")) U[plainName(w)] = n; };
put(1, "واحد وحده واحده"); put(2, "اثنين اتنين اثنان اتنان تنين ثنين اثنتين تنتين ثنتين اثنتان");
put(3, "ثلاث ثلاثه تلات تلاته تلت"); put(4, "اربع اربعه"); put(5, "خمس خمسه"); put(6, "ست سته"); put(7, "سبع سبعه");
put(8, "ثمان ثماني ثمانيه تمن تمان تماني تمانيه"); put(9, "تسع تسعه"); put(10, "عشر عشره");
put(11, "احدعش احدعشر حدعش حداعش ادعش"); put(12, "اثنعش اثنعشر اتنعش اطنعش تنعش طنعش");
for (const [n, w] of [[13, "تلت ثلاث تلات ثلث"], [14, "اربع"], [15, "خمس"], [16, "ست س"], [17, "سبع"], [18, "تمن ثمن تمان ثمان"], [19, "تسع"]] as const)
  for (const s of w.split(" ")) for (const t of ["طعش", "تعش", "طعشر", "تعشر", "عشر"]) if (s !== "س" || t === "طعش") put(n, s + t);
put(20, "عشرين"); put(30, "ثلاثين تلاتين"); put(40, "اربعين"); put(50, "خمسين"); put(60, "ستين"); put(70, "سبعين"); put(80, "ثمانين تمانين"); put(90, "تسعين");
put(200, "ميتين مئتين مايتين مئتان");
for (const [n, w] of [[3, "ثلاث تلات تلت"], [4, "اربع"], [5, "خمس"], [6, "ست"], [7, "سبع"], [8, "ثمان تمان تمن ثمن"], [9, "تسع"]] as const)
  for (const s of w.split(" ")) for (const t of ["ميه", "مايه", "مئه", "مائه"]) put(n * 100, s + t);
for (const [n, w] of [[3, "ثلاث تلات تلت"], [4, "اربع"], [5, "خمس"], [6, "ست"], [7, "سبع"], [8, "ثمان تمان تمن ثمن"], [9, "تسع"], [10, "عشر"]] as const)
  for (const s of w.split(" ")) for (const t of ["تالاف", "تلاف", "الاف"]) put(n * 1000, s + t); // خمستالاف
put(0.5, "نص نصف"); put(0.25, "ربع"); put(1 / 3, "ثلث");
put(2000, "الفين الفان"); put(2_000_000, "مليونين");
const HUNDRED = new Set(["ميه", "مئه", "مايه", "مائه"]);
const TIMES: Record<string, number> = { الف: 1000, الاف: 1000, تلاف: 1000, مليون: 1e6, ملايين: 1e6 };
/** «كيلوين», «علبتين»: a pair said in one word. */
const PAIR = /^(كيلويين|كيلوين|كيسين|كرتونين|صندوقين|غرامين|لترين|مترين|شوالين|دفترين|قلمين|رغيفين|.{2,}تين)$/;
export const KILO = /^و?(كيلو|كيل|كيلوغرام)$/;

type Part = { v: number; kind: "unit" | "hundred" | "times" };
function part(w: string): Part | null {
  if (/^\d+([.,]\d+)*$/.test(w)) {
    const n = Number(/^\d{1,3}(,\d{3})+$/.test(w) ? w.replace(/,/g, "") : w);
    return { v: Number.isFinite(n) ? n : -1, kind: "unit" };
  }
  if (HUNDRED.has(w)) return { v: 100, kind: "hundred" };
  if (Object.hasOwn(TIMES, w)) return { v: TIMES[w], kind: "times" };
  if (Object.hasOwn(U, w)) return { v: U[w], kind: "unit" };
  return PAIR.test(w) ? { v: 2, kind: "unit" } : null;
}

export const spokenWords = (text: string): string[] =>
  westernDigits(plainName(text)).replace(/(\d)[٬،,](?=\d{3})/g, "$1").replace(/(\d)٫(?=\d)/g, "$1.").replace(/[^\p{L}\p{N}.]+/gu, " ").replace(/\.(?!\d)/g, " ").replace(/(^|\s)([وب])\s+(?=\S)/g, "$1$2").trim().split(/\s+/).filter(Boolean); // «و نص» is «ونص»

type Word = Part & {
  /** «وخمسة» */ and: boolean;
  /** «بخمسة»: a price, never a quantity. */ by: boolean;
};
/** The number in one word, with the «و», «ب» or «ال» stuck to it. */
export function numberWord(word: string): Word | null {
  if (word === "الست" || word === "والست") return null; // «الست أم علي»
  const whole = part(word);
  if (whole) return { ...whole, and: false, by: false };
  const and = /^و(\d|..)/.test(word);
  for (const w of and ? [word.slice(1), word] : [word]) for (const pre of ["", "بال", "ال", "لل", "ب", "ل", "ف"]) {
    if (!w.startsWith(pre)) continue;
    const p = part(w.slice(pre.length));
    if (p) return { ...p, and: and && w !== word, by: pre.startsWith("ب") };
  }
  return null;
}

/** One number said: its value and the words that made it. */
export type Span = { n: number; from: number; to: number; and: boolean; by: boolean };

/** Every number said, in order: «خمس سكر بسبعة آلاف وخمسمية» → 5, then 7500 «ب». */
export function numberSpans(words: string[]): Span[] {
  const out: Span[] = [];
  let done = 0, cur = 0, last = 0, at: Span | null = null;
  const flush = () => { if (at) out.push({ ...at, n: Math.round((done + cur) * 1000) / 1000 }); done = cur = last = 0; at = null; };
  const start = (i: number, p: { and: boolean; by: boolean }) => { at = { n: 0, from: i, to: i, and: p.and, by: p.by }; };
  /** «ونص», «إلا ربع» after the word at i: what is added, and how many words it takes. */
  const tail = (i: number): [number, number] | null => {
    const next = numberWord(words[i + 1] ?? "");
    if (next?.and && next.v < 1) return [next.v, 1];
    const less = words[i + 1] === "الا" ? numberWord(words[i + 2] ?? "") : null;
    return less && less.v < 1 ? [-less.v, 2] : null;
  };
  for (let i = 0; i < words.length; i++) {
    const p = numberWord(words[i]), open = at as Span | null;
    if (!p) {
      // «كيلو ونص», «تلاتة كيلو ونص», «كيلو إلا ربع»: the kilo carries the fraction.
      const more = KILO.test(words[i]) ? tail(i) : null;
      if (more && (!open || done + cur < 1000)) {
        if (!open) { start(i, { and: words[i].startsWith("و"), by: false }); cur = 1; }
        cur += more[0]; i += more[1]; at!.to = i; flush();
      } else flush();
      continue;
    }
    if (open) {
      const tens = p.v >= 20 && p.v <= 90 && last >= 1 && last <= 9 && Number.isInteger(last); // خمسة وعشرين
      let joined = true;
      if (!p.and && p.kind === "times" && cur > 0) { done += cur * p.v; cur = 0; last = p.v; }
      else if (!p.and && p.kind === "hundred" && cur >= 3 && cur <= 9) { cur *= 100; last = 100; }
      else if (!p.and && p.v === 10 && cur >= 3 && cur <= 9) { cur += 10; last = 10; }
      else if (p.and && (p.v < last || tens) && Number.isInteger(cur)) { cur += p.v; last = tens ? 10 : p.v; }
      else joined = false;
      if (joined) { open.to = i; continue; }
    }
    flush();
    start(i, p); last = p.v;
    if (p.kind === "times") done = p.v; else cur = p.v;
    if (words[i + 1] === "الا") { const less = tail(i); if (less) { cur += less[0]; i += less[1]; at!.to = i; flush(); } }
  }
  flush();
  return out;
}
export const numbersSaid = (text: string): number[] => numberSpans(spokenWords(text)).map((s) => s.n);
