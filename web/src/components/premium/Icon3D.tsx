"use client";

/**
 * Sama Business — Premium 3D icon set and logo.
 *
 * Pure inline SVG (viewBox 0 0 64 64), lit from the top-left: every volume has
 * a light→dark linear gradient, a darker extruded "back" layer for depth, a
 * soft specular highlight and (for free-standing objects) an elliptical
 * contact shadow. Gradients only — no SVG filters — so it stays cheap to paint.
 *
 * Gradient ids are unique per instance (React useId) and only the gradients an
 * icon actually uses are emitted.
 */

import { useId } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";

export type Icon3DName =
  | "home"
  | "sales"
  | "purchases"
  | "inventory"
  | "customers"
  | "suppliers"
  | "debts"
  | "cashbox"
  | "wallet"
  | "expenses"
  | "revenue"
  | "reports"
  | "employees"
  | "branches"
  | "settings"
  | "support"
  | "profit"
  | "search"
  | "bell"
  | "plus"
  | "more"
  | "crown"
  | "invoice"
  | "scan"
  | "subscription"
  | "logout"
  | "language"
  | "moon"
  | "sun";

export type Icon3DTone = "green" | "blue" | "purple" | "orange" | "red" | "navy" | "gold" | "sky";

/* ------------------------------------------------------------------ */
/* Palette                                                             */
/* ------------------------------------------------------------------ */

interface Paint {
  /** gradient start (top-left, lit) */
  a: string;
  /** gradient end (bottom-right, shade) */
  b: string;
  /** extrusion / bevel colour */
  edge: string;
  /** light tint for top faces and details */
  lite: string;
}

const PAINTS = {
  blue: { a: "#6CC0FF", b: "#1769E0", edge: "#0E4FAE", lite: "#C4E5FF" },
  royal: { a: "#4592F3", b: "#0F52B8", edge: "#0A3C8C", lite: "#A9CCF8" },
  sky: { a: "#A6DDFF", b: "#38A6FF", edge: "#1D7FD4", lite: "#E1F3FF" },
  navy: { a: "#4A6AA0", b: "#16284F", edge: "#0B1630", lite: "#8FA6CC" },
  green: { a: "#5AE6AC", b: "#0E9F65", edge: "#0A7A4E", lite: "#C3F5DF" },
  red: { a: "#FF8A94", b: "#D8394A", edge: "#A92635", lite: "#FFD0D5" },
  gold: { a: "#FFE395", b: "#E3A12A", edge: "#BF8119", lite: "#FFF2C9" },
  orange: { a: "#FFB46A", b: "#EA6F26", edge: "#B8501A", lite: "#FFE0C2" },
  card: { a: "#F0BC72", b: "#C98433", edge: "#93591F", lite: "#F8DDB3" },
  cardDark: { a: "#C9853A", b: "#9E5E1E", edge: "#784413", lite: "#E3B47A" },
  tape: { a: "#FCEACB", b: "#E8C287", edge: "#C2955A", lite: "#FFF6E4" },
  purple: { a: "#BC9BF7", b: "#7243CF", edge: "#5530A6", lite: "#E4D7FC" },
  skin: { a: "#FFD9B3", b: "#E39A5F", edge: "#B6713E", lite: "#FFEBD8" },
  steel: { a: "#F4F8FC", b: "#AEBDD1", edge: "#7D8CA6", lite: "#FFFFFF" },
  paper: { a: "#FFFFFF", b: "#E1E8F2", edge: "#A9B7CC", lite: "#FFFFFF" },
  night: { a: "#7AA3F7", b: "#1D3263", edge: "#13224A", lite: "#C3D5FA" },
  /** secondary blue volume (e.g. the second person); a tinted white on tiles */
  ice: { a: "#A6DDFF", b: "#38A6FF", edge: "#1D7FD4", lite: "#E1F3FF" },
  /** dark print (barcode); white on tiles */
  ink: { a: "#4A6AA0", b: "#16284F", edge: "#0B1630", lite: "#8FA6CC" },
} satisfies Record<string, Paint>;

type BaseG = keyof typeof PAINTS;
/** "white", "deep" and "mist" only exist in tile mode (light object / tone-coloured detail). */
type G = BaseG | "white" | "deep" | "mist";

interface Tone {
  a: string;
  b: string;
  edge: string;
  ink: string;
  /** paints that would clash with this tile and are rendered white instead */
  fam: BaseG[];
}

const TONES: Record<Icon3DTone, Tone> = {
  green: { a: "#3ADB9A", b: "#0E9F65", edge: "#0A7A4E", ink: "#B5E8D0", fam: ["green"] },
  blue: { a: "#58A4FF", b: "#1769E0", edge: "#0E4FAE", ink: "#B7D1F6", fam: [] },
  purple: { a: "#AE88F4", b: "#6A3DC6", edge: "#4E2B9C", ink: "#D3C2F3", fam: ["purple"] },
  orange: { a: "#FFB866", b: "#EC7424", edge: "#B8501A", ink: "#F6CDA6", fam: ["orange", "card", "tape", "gold"] },
  red: { a: "#FF8A94", b: "#D73546", edge: "#A92635", ink: "#F4BCC2", fam: ["red"] },
  navy: { a: "#34528A", b: "#101D35", edge: "#0A1426", ink: "#B3C2DC", fam: [] },
  gold: { a: "#FFD978", b: "#DB971A", edge: "#A86E10", ink: "#F2D9A0", fam: ["gold", "orange"] },
  sky: { a: "#86D1FF", b: "#2A90EE", edge: "#1A6FC4", ink: "#BCE0FA", fam: [] },
};

/** In tile mode the blue body colours become white; blue details take the tile's own tone. */
const TILE_WHITE: BaseG[] = ["blue", "royal", "night", "ink"];
const TILE_DEEP: BaseG[] = ["sky", "navy"];

/* ------------------------------------------------------------------ */
/* Drawing kit                                                         */
/* ------------------------------------------------------------------ */

/** Paint attributes handed to a shape; spread them onto any SVG element. */
interface PaintProps {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  strokeOpacity?: number;
  strokeLinejoin?: "round";
  opacity?: number;
}
type Shape = (p: PaintProps) => ReactElement;

interface Kit {
  /** fill/stroke url for a paint */
  f: (g: G) => string;
  /** extrusion colour */
  e: (g: G) => string;
  /** light tint */
  l: (g: G) => string;
  /** colour for a mark printed on top of paint g (white, or the tile tone when g itself turned white) */
  on: (g: G) => string;
  /** specular highlight gradient (white → transparent, top → bottom) */
  spec: string;
  /** contact shadow (radial) */
  shadow: string;
  tile: boolean;
}

function makeKit(uid: string, tone: Tone | null) {
  const used = new Set<G>();
  let usesSpec = false;
  let usesShadow = false;
  const map = (g: G): G => {
    if (!tone) return g;
    if (g === "white" || g === "deep" || g === "mist") return g;
    if (TILE_WHITE.includes(g) || tone.fam.includes(g)) return "white";
    if (g === "ice") return "mist";
    if (TILE_DEEP.includes(g)) return "deep";
    return g;
  };
  const paint = (g: G): Paint => {
    if (g === "white") return { a: "#FFFFFF", b: "#E4EDF9", edge: tone ? tone.ink : "#C9D6EA", lite: "#FFFFFF" };
    if (g === "mist") return tone ? { a: "#F4F8FF", b: tone.ink, edge: tone.edge, lite: "#FFFFFF" } : PAINTS.ice;
    if (g === "deep") return tone ? { a: tone.a, b: tone.b, edge: tone.edge, lite: tone.ink } : PAINTS.navy;
    return PAINTS[g];
  };
  const kit: Kit = {
    f: (g) => {
      const m = map(g);
      used.add(m);
      return `url(#${uid}${m})`;
    },
    e: (g) => paint(map(g)).edge,
    l: (g) => paint(map(g)).lite,
    on: (g) => {
      if (map(g) !== "white") return "#fff";
      used.add("deep");
      return `url(#${uid}deep)`;
    },
    get spec() {
      usesSpec = true;
      return `url(#${uid}spec)`;
    },
    get shadow() {
      usesShadow = true;
      return `url(#${uid}shd)`;
    },
    tile: !!tone,
  };
  const defs = (): ReactNode => (
    <>
      {[...used].map((g) => {
        const p = paint(g);
        return (
          <linearGradient key={g} id={uid + g} x1="0.15" y1="0" x2="0.75" y2="1">
            <stop offset="0" stopColor={p.a} />
            <stop offset="1" stopColor={p.b} />
          </linearGradient>
        );
      })}
      {usesSpec && (
        <linearGradient id={uid + "spec"} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.85" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      )}
      {usesShadow && (
        <radialGradient id={uid + "shd"}>
          <stop offset="0" stopColor="#0A1830" stopOpacity={tone ? "0.38" : "0.3"} />
          <stop offset="1" stopColor="#0A1830" stopOpacity="0" />
        </radialGradient>
      )}
    </>
  );
  return { kit, defs };
}

/** Extruded solid: a darker copy pushed down/right, then the lit face with a fine bevel edge. */
function solid(k: Kit, g: G, shape: Shape, depth = 2.4, dx = 0.6): ReactElement {
  return (
    <g>
      <g transform={`translate(${dx} ${depth})`}>{shape({ fill: k.e(g) })}</g>
      {shape({ fill: k.f(g), stroke: k.e(g), strokeWidth: 0.8, strokeOpacity: 0.45, strokeLinejoin: "round" })}
    </g>
  );
}

/** Extruded thick stroke (handles, arcs, frames). */
function tube(k: Kit, g: G, d: string, width: number, depth = 2.2, dx = 0.5): ReactElement {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round" strokeWidth={width}>
      <path d={d} stroke={k.e(g)} transform={`translate(${dx} ${depth})`} />
      <path d={d} stroke={k.f(g)} />
    </g>
  );
}

/** Specular highlight. */
function hi(k: Kit, shape: Shape, opacity = 1): ReactElement {
  return shape({ fill: k.spec, opacity });
}

function shadow(k: Kit, cx: number, cy: number, rx: number, ry = 3.6): ReactElement {
  return <ellipse cx={cx} cy={cy} rx={rx} ry={ry} fill={k.shadow} />;
}

/* ------------------------------------------------------------------ */
/* Geometry helpers (computed once at module load)                     */
/* ------------------------------------------------------------------ */

const r2 = (n: number) => Math.round(n * 100) / 100;

function gearPath(cx: number, cy: number, teeth: number, rOut: number, rRoot: number, rHole: number): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step - Math.PI / 2;
    const seq: [number, number][] = [
      [a - step * 0.3, rRoot],
      [a - step * 0.17, rOut],
      [a + step * 0.17, rOut],
      [a + step * 0.3, rRoot],
    ];
    for (const [ang, r] of seq) pts.push(`${r2(cx + Math.cos(ang) * r)} ${r2(cy + Math.sin(ang) * r)}`);
  }
  const hole = `M${cx + rHole} ${cy}A${rHole} ${rHole} 0 1 0 ${cx - rHole} ${cy}A${rHole} ${rHole} 0 1 0 ${cx + rHole} ${cy}Z`;
  return `M${pts.join("L")}Z${hole}`;
}

function starPath(cx: number, cy: number, R: number, r: number, n = 5): string {
  const pts: string[] = [];
  for (let i = 0; i < n * 2; i++) {
    const a = (i * Math.PI) / n - Math.PI / 2;
    const rad = i % 2 === 0 ? R : r;
    pts.push(`${r2(cx + Math.cos(a) * rad)} ${r2(cy + Math.sin(a) * rad)}`);
  }
  return `M${pts.join("L")}Z`;
}

/** Crescent = circle A minus circle B, as a single path. */
function crescentPath(ax: number, ay: number, ar: number, bx: number, by: number, br: number): string {
  const dx = bx - ax;
  const dy = by - ay;
  const d = Math.hypot(dx, dy);
  const a = (ar * ar - br * br + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(ar * ar - a * a, 0));
  const mx = ax + (a * dx) / d;
  const my = ay + (a * dy) / d;
  const p = { x: mx + (h * dy) / d, y: my - (h * dx) / d };
  const q = { x: mx - (h * dy) / d, y: my + (h * dx) / d };
  const arc = (cx: number, cy: number, r: number, from: { x: number; y: number }, to: { x: number; y: number }, keep: (x: number, y: number) => boolean) => {
    const t0 = Math.atan2(from.y - cy, from.x - cx);
    let span = Math.atan2(to.y - cy, to.x - cx) - t0;
    while (span < 0) span += Math.PI * 2;
    const mid = t0 + span / 2;
    const cw = keep(cx + Math.cos(mid) * r, cy + Math.sin(mid) * r);
    const len = cw ? span : Math.PI * 2 - span;
    return `A${r} ${r} 0 ${len > Math.PI ? 1 : 0} ${cw ? 1 : 0} ${r2(to.x)} ${r2(to.y)}`;
  };
  const outside = (x: number, y: number) => Math.hypot(x - bx, y - by) > br;
  const inside = (x: number, y: number) => Math.hypot(x - ax, y - ay) < ar;
  return `M${r2(p.x)} ${r2(p.y)}${arc(ax, ay, ar, p, q, outside)}${arc(bx, by, br, q, p, inside)}Z`;
}

function zigzagReceipt(x0: number, x1: number, top: number, bottom: number, teeth: number): string {
  const w = (x1 - x0) / teeth;
  let d = `M${x0 + 3} ${top}H${x1 - 3}Q${x1} ${top} ${x1} ${top + 3}V${bottom}`;
  for (let i = 0; i < teeth; i++) {
    const xr = x1 - i * w;
    d += `L${r2(xr - w / 2)} ${bottom - 3.2}L${r2(xr - w)} ${bottom}`;
  }
  d += `V${top + 3}Q${x0} ${top} ${x0 + 3} ${top}Z`;
  return d;
}

function barcodePath(x0: number, x1: number, y0: number, h: number): string {
  const widths = [2, 1, 1, 2.5, 1, 3, 1, 1.5, 1, 2.5, 1, 2];
  const gaps = [1.2, 1.2, 1.6, 1.2, 1.6, 1.2, 1.6, 1.2, 1.2, 1.6, 1.2];
  const total = widths.reduce((t, w) => t + w, 0) + gaps.reduce((t, g) => t + g, 0);
  const sc = (x1 - x0) / total;
  let x = x0;
  let d = "";
  widths.forEach((w, i) => {
    d += `M${r2(x)} ${y0}h${r2(w * sc)}v${h}h${r2(-w * sc)}Z`;
    x += (w + (gaps[i] ?? 0)) * sc;
  });
  return d;
}

const GEAR = gearPath(32, 30, 8, 25, 19.5, 8.5);
const MEDAL_STAR = starPath(32, 25.5, 8.5, 3.8);
const MOON = crescentPath(29, 33, 21, 41, 23, 16);
const RECEIPT = zigzagReceipt(13, 45, 6, 55, 7);
const BARCODE = barcodePath(19, 45, 20, 24);
const SPARK = (x: number, y: number, s: number) =>
  `M${x} ${y - s}Q${x + s * 0.18} ${y - s * 0.18} ${x + s} ${y}Q${x + s * 0.18} ${y + s * 0.18} ${x} ${y + s}Q${x - s * 0.18} ${y + s * 0.18} ${x - s} ${y}Q${x - s * 0.18} ${y - s * 0.18} ${x} ${y - s}Z`;

/** Isometric box faces (purchases). */
const BOX = {
  top: "M32 8.5L54 19.5L32 30.5L10 19.5Z",
  left: "M10 19.5L32 30.5V56L10 45Z",
  right: "M32 30.5L54 19.5V45L32 56Z",
  tapeTop: "M40.6 12.3L45.4 14.7L23.4 25.7L18.6 23.3Z",
  tapeSide: "M18.6 23.3L23.4 25.7V37.4L18.6 35Z",
};

/** 3D column (front + side + top) for the reports chart. */
function column(k: Kit, g: G, x: number, top: number, base = 51, w = 8.5): ReactElement {
  const dx = 3.2;
  const dy = 2.4;
  return (
    <g>
      <path d={`M${x + w} ${top}l${dx} ${-dy}V${base - dy}l${-dx} ${dy}Z`} fill={k.e(g)} />
      <path d={`M${x} ${top}l${dx} ${-dy}h${w}l${-dx} ${dy}Z`} fill={k.l(g)} />
      <rect x={x} y={top} width={w} height={base - top} fill={k.f(g)} />
    </g>
  );
}

/** Flat-topped coin cylinder (profit / revenue). */
function coin(k: Kit, cx: number, top: number, rx: number, ry: number, t: number): ReactElement {
  return (
    <g>
      <path d={`M${cx - rx} ${top}V${top + t}A${rx} ${ry} 0 0 0 ${cx + rx} ${top + t}V${top}Z`} fill={k.e("gold")} />
      <ellipse cx={cx} cy={top} rx={rx} ry={ry} fill={k.f("gold")} stroke={k.e("gold")} strokeWidth={0.7} strokeOpacity={0.5} />
      <ellipse cx={cx} cy={top} rx={rx * 0.66} ry={ry * 0.62} fill="none" stroke={k.e("gold")} strokeWidth={1} strokeOpacity={0.45} />
    </g>
  );
}

/** Star on the medal: pale gold normally, the tile tone when the medal itself turned white. */
function starInk(k: Kit): string {
  const on = k.on("gold");
  return on === "#fff" ? k.l("gold") : on;
}

/* ------------------------------------------------------------------ */
/* Icons                                                               */
/* ------------------------------------------------------------------ */

type Draw = (k: Kit) => ReactNode;

const ICONS: Record<Icon3DName, Draw> = {
  home: (k) => (
    <>
      {shadow(k, 32, 56, 22)}
      {solid(k, "orange", (p) => <rect x="40" y="11" width="7" height="13" rx="1.6" {...p} />)}
      {solid(k, "blue", (p) => <path d="M13 31L32 15L51 31V50a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3Z" {...p} />)}
      {hi(k, (p) => <path d="M16 32L32 18.5L37 22.7L19 37.5V48h-3Z" {...p} />, 0.55)}
      {solid(k, "card", (p) => <rect x="27" y="37" width="10.5" height="16" rx="2.2" {...p} />, 1.2, 0.4)}
      <circle cx="35" cy="45.5" r="1.1" fill={k.l("gold")} />
      {solid(k, "sky", (p) => <rect x="40.5" y="34" width="7" height="7" rx="1.6" {...p} />, 1, 0.3)}
      {tube(k, "orange", "M7 32L32 11L57 32", 6.4, 2.6, 0.4)}
      {hi(k, (p) => <path d="M7.5 30.5L31.5 10.4L33.5 12.6L10 32.2Z" {...p} />, 0.7)}
    </>
  ),

  sales: (k) => (
    <>
      {shadow(k, 34, 56, 21, 3.2)}
      {tube(k, "royal", "M5.5 11.5H11L18.6 41.5a2.6 2.6 0 0 0 2.5 2H50.5", 4.4)}
      {solid(k, "blue", (p) => <path d="M13.2 17H55.6a2.3 2.3 0 0 1 2.2 2.9L53.5 35.4a3.6 3.6 0 0 1-3.5 2.6H18.8Z" {...p} />)}
      <path d="M26 21v13M35 21v13M44 21v13" stroke={k.l("blue")} strokeOpacity={0.65} strokeWidth={2} strokeLinecap="round" />
      {hi(k, (p) => <path d="M15 18.5H54.5L53.6 22.5H16Z" {...p} />, 0.75)}
      {solid(k, "navy", (p) => <circle cx="22.5" cy="50.5" r="4.6" {...p} />, 1.4, 0.3)}
      {solid(k, "navy", (p) => <circle cx="46.5" cy="50.5" r="4.6" {...p} />, 1.4, 0.3)}
      <circle cx="21.6" cy="49.6" r="1.6" fill={k.l("navy")} />
      <circle cx="45.6" cy="49.6" r="1.6" fill={k.l("navy")} />
    </>
  ),

  purchases: (k) => (
    <>
      {shadow(k, 32, 56, 23, 3.4)}
      <path d={BOX.left} fill={k.f("card")} stroke={k.e("card")} strokeWidth={1} strokeLinejoin="round" />
      <path d={BOX.right} fill={k.f("cardDark")} stroke={k.e("cardDark")} strokeWidth={1} strokeLinejoin="round" />
      <path d={BOX.top} fill={k.l("card")} stroke={k.e("card")} strokeWidth={1} strokeLinejoin="round" />
      <path d={BOX.tapeTop} fill={k.f("tape")} />
      <path d={BOX.tapeSide} fill={k.f("tape")} opacity={0.92} />
      {hi(k, (p) => <path d="M12.5 21.4L30 30.2V36.5L12.5 27.7Z" {...p} />, 0.45)}
      <path d="M32 30.5V56" stroke={k.e("cardDark")} strokeWidth={1} opacity={0.6} />
    </>
  ),

  inventory: (k) => (
    <>
      {shadow(k, 32, 56.5, 24, 3.4)}
      {solid(k, "blue", (p) => <path d="M10 28L32 16L54 28V50a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3Z" {...p} />)}
      {hi(k, (p) => <path d="M13 29.5L32 19.3L36 21.5L16 32.5V49h-3Z" {...p} />, 0.5)}
      {solid(k, "steel", (p) => <rect x="19.5" y="33" width="25" height="20" rx="2" {...p} />, 1, 0.3)}
      <path d="M21.5 38H42.5M21.5 42.5H42.5M21.5 47H42.5" stroke={k.e("steel")} strokeWidth={1.4} strokeLinecap="round" opacity={0.75} />
      {tube(k, "orange", "M5.5 29.5L32 14.5L58.5 29.5", 6.4, 2.6, 0.4)}
      {hi(k, (p) => <path d="M6 28L31.5 13.6L33.4 15.8L8.5 29.8Z" {...p} />, 0.7)}
    </>
  ),

  customers: (k) => (
    <>
      {shadow(k, 32, 56.5, 24, 3.2)}
      {solid(k, "ice", (p) => <path d="M29 46Q29 31.5 42.5 31.5Q56 31.5 56 46a3 3 0 0 1-3 3H32a3 3 0 0 1-3-3Z" {...p} />)}
      {solid(k, "ice", (p) => <circle cx="42.5" cy="20" r="8" {...p} />)}
      {solid(k, "blue", (p) => <path d="M8 51Q8 36 24 36Q40 36 40 51a3 3 0 0 1-3 3H11a3 3 0 0 1-3-3Z" {...p} />)}
      {solid(k, "blue", (p) => <circle cx="24" cy="23.5" r="9.5" {...p} />)}
      {hi(k, (p) => <ellipse cx="21" cy="19.5" rx="5.5" ry="3.6" {...p} />, 0.8)}
      {hi(k, (p) => <path d="M11 47Q12 39 22 38.5Q16 42 14.5 49Z" {...p} />, 0.6)}
      {hi(k, (p) => <ellipse cx="40.5" cy="16.8" rx="4.4" ry="2.8" {...p} />, 0.8)}
    </>
  ),

  suppliers: (k) => (
    <>
      {shadow(k, 32, 55, 27, 3.2)}
      {solid(k, "blue", (p) => <rect x="4" y="15" width="35" height="27" rx="3.5" {...p} />)}
      {hi(k, (p) => <rect x="6.5" y="17" width="30" height="8" rx="3" {...p} />, 0.6)}
      <path d="M10 34.5H31" stroke={k.l("orange")} strokeWidth={3.2} strokeLinecap="round" opacity={0.95} />
      {solid(k, "orange", (p) => <path d="M38 22H48.5a3.5 3.5 0 0 1 2.9 1.5L57.4 33a3 3 0 0 1 .6 1.8V41a2 2 0 0 1-2 2H38Z" {...p} />)}
      {solid(k, "sky", (p) => <path d="M41.5 25.5H48l4.6 7.5H41.5Z" {...p} />, 0.8, 0.2)}
      <rect x="4" y="40.5" width="54" height="4.5" rx="2.2" fill={k.f("navy")} />
      {solid(k, "navy", (p) => <circle cx="16" cy="46.5" r="5.6" {...p} />, 1.4, 0.3)}
      {solid(k, "navy", (p) => <circle cx="47" cy="46.5" r="5.6" {...p} />, 1.4, 0.3)}
      <circle cx="15.4" cy="46" r="2.2" fill={k.f("steel")} />
      <circle cx="46.4" cy="46" r="2.2" fill={k.f("steel")} />
    </>
  ),

  debts: (k) => (
    <>
      {shadow(k, 32, 55.5, 24, 3)}
      {/* sleeves with shirt cuffs */}
      <g transform="translate(13 44) rotate(42)">
        {solid(k, "royal", (p) => <rect x="-6.5" y="-12" width="13" height="24" rx="3.5" {...p} />, 2, 0.6)}
        <rect x="-6.5" y="-12" width="13" height="5" rx="2.2" fill={k.f("paper")} />
      </g>
      <g transform="translate(51 44) rotate(-42)">
        {solid(k, "blue", (p) => <rect x="-6.5" y="-12" width="13" height="24" rx="3.5" {...p} />, 2, -0.6)}
        <rect x="-6.5" y="-12" width="13" height="5" rx="2.2" fill={k.f("paper")} />
      </g>
      <g transform="translate(32.5 37.5) scale(1.17) translate(-32.5 -37)">
      {/* hand from the left: palm under, fingers curling down on the right */}
      {solid(k, "skin", (p) => (
        <path d="M17.5 33.5L27 26.5L40 28.5L47.5 35L44.5 41.5Q43.5 44.6 40.3 43.6Q39.7 46.8 36.2 45.8Q35.2 48.9 31.6 47.4Q29.8 49.8 26.6 47.2L18.8 40.2Z" {...p} />
      ), 1.8, 0.4)}
      <path d="M40.3 43.6L37.6 39.8M36.2 45.8L33.6 41.8M31.6 47.4L29.2 43.6" stroke={k.e("skin")} strokeWidth={1.3} strokeLinecap="round" opacity={0.75} fill="none" />
      {/* hand from the right: back of the hand on top, thumb pointing left */}
      {solid(k, "skin", (p) => (
        <path d="M47.5 35L39 27.2Q35.8 24.6 31.4 25L22.4 26.3Q18.6 27.1 19.8 30.1Q21.1 32.4 24.9 31.8L31 31.1L37.6 36.2Z" {...p} />
      ), 1.4, 0.3)}
      {hi(k, (p) => <path d="M22 27.6L31.4 26.3Q35.4 26 38 28.2L42 31.7Q36 28.4 30.6 28.8L23.2 29.8Q21 29.6 22 27.6Z" {...p} />, 0.85)}
      </g>
    </>
  ),

  cashbox: (k) => (
    <>
      {shadow(k, 32, 57, 22, 3)}
      <rect x="13" y="50" width="7" height="5" rx="1.5" fill={k.f("navy")} />
      <rect x="44" y="50" width="7" height="5" rx="1.5" fill={k.f("navy")} />
      {solid(k, "royal", (p) => <rect x="8.5" y="8.5" width="47" height="43" rx="7" {...p} />, 3.2, 1)}
      {solid(k, "blue", (p) => <rect x="13.5" y="13.5" width="37" height="33" rx="4.5" {...p} />, -1, -0.6)}
      {hi(k, (p) => <rect x="15" y="15" width="34" height="11" rx="4" {...p} />, 0.55)}
      {solid(k, "steel", (p) => <circle cx="30" cy="30" r="8.5" {...p} />, 1.6, 0.6)}
      <circle cx="30" cy="30" r="4" fill={k.f("navy")} />
      <path d="M30 22.6V25M30 35V37.4M22.6 30H25M35 30H37.4" stroke={k.e("steel")} strokeWidth={1.3} strokeLinecap="round" />
      {solid(k, "steel", (p) => <rect x="43" y="24" width="3.6" height="12" rx="1.8" {...p} />, 1, 0.5)}
    </>
  ),

  wallet: (k) => (
    <>
      {shadow(k, 32, 56.5, 23, 3)}
      <g transform="rotate(-9 30 18)">{solid(k, "green", (p) => <rect x="14" y="8" width="32" height="20" rx="2.5" {...p} />, 1.2, 0.3)}</g>
      <g transform="rotate(-9 30 18)">
        <circle cx="30" cy="16" r="4" fill={k.l("green")} opacity={0.8} />
      </g>
      {solid(k, "orange", (p) => <rect x="6.5" y="19" width="48" height="34" rx="7" {...p} />, 2.6, 0.8)}
      {hi(k, (p) => <rect x="9" y="21" width="40" height="9" rx="4.5" {...p} />, 0.55)}
      {solid(k, "cardDark", (p) => <path d="M38 29H55.5a2 2 0 0 1 2 2V41a2 2 0 0 1-2 2H38a7 7 0 0 1 0-14Z" {...p} />, 1.4, 0.5)}
      {solid(k, "gold", (p) => <circle cx="39.5" cy="36" r="3.2" {...p} />, 0.8, 0.3)}
    </>
  ),

  expenses: (k) => (
    <>
      {shadow(k, 31, 57, 20, 3)}
      {solid(k, "paper", (p) => <path d={RECEIPT} {...p} />, 2, 0.8)}
      <path d="M19 15H39M19 21.5H35M19 28H39M19 34.5H31" stroke={k.e("paper")} strokeWidth={2.2} strokeLinecap="round" />
      {solid(k, "red", (p) => <circle cx="44.5" cy="42.5" r="11.5" {...p} />, 2, 0.6)}
      {hi(k, (p) => <ellipse cx="42" cy="36.5" rx="7" ry="4" {...p} />, 0.6)}
      <path d="M44.5 36V48M39.5 43.5L44.5 48.5L49.5 43.5" fill="none" stroke={k.on("red")} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),

  revenue: (k) => (
    <>
      {shadow(k, 30, 56.5, 22, 3)}
      {solid(k, "gold", (p) => <circle cx="26" cy="38" r="16" {...p} />, 2.6, 1.4)}
      <circle cx="26" cy="38" r="11" fill="none" stroke={k.e("gold")} strokeWidth={1.6} opacity={0.55} />
      {hi(k, (p) => <ellipse cx="21.5" cy="30" rx="8" ry="4.5" {...p} />, 0.7)}
      <path d="M26 31.5V44.5" stroke={k.e("gold")} strokeWidth={3} strokeLinecap="round" opacity={0.7} />
      {solid(k, "green", (p) => <path d="M42 39V22H36.8a1.4 1.4 0 0 1-1-2.4L46 7.6a1.6 1.6 0 0 1 2.4 0L58.5 19.6a1.4 1.4 0 0 1-1 2.4H52.5V39a2.5 2.5 0 0 1-2.5 2.5H44.5A2.5 2.5 0 0 1 42 39Z" {...p} />, 2.2, 0.7)}
      {hi(k, (p) => <path d="M44 38V21H39L46.6 10.4L48 12L44 20.5H46V38Z" {...p} />, 0.55)}
    </>
  ),

  reports: (k) => (
    <>
      {shadow(k, 33, 56, 25, 3)}
      {solid(k, "steel", (p) => <rect x="4.5" y="50" width="54" height="5" rx="2.5" {...p} />, 1.4, 0.3)}
      {column(k, "blue", 8.5, 36)}
      {column(k, "green", 21, 28)}
      {column(k, "orange", 33.5, 20)}
      {column(k, "purple", 46, 11)}
      {hi(k, (p) => <path d="M9.5 37h3v13h-3ZM22 29h3v21h-3ZM34.5 21h3v29h-3ZM47 12h3v38h-3Z" {...p} />, 0.55)}
    </>
  ),

  employees: (k) => (
    <>
      {shadow(k, 30, 56.5, 22, 3)}
      {solid(k, "blue", (p) => <path d="M7 51Q7 34.5 26 34.5Q45 34.5 45 51a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3Z" {...p} />)}
      {solid(k, "blue", (p) => <circle cx="26" cy="20" r="10.5" {...p} />)}
      {hi(k, (p) => <ellipse cx="22.5" cy="15.5" rx="6" ry="4" {...p} />, 0.8)}
      {solid(k, "paper", (p) => <rect x="34" y="31" width="23" height="26" rx="3.5" {...p} />, 2, 0.8)}
      <path d="M34 34.5a3.5 3.5 0 0 1 3.5-3.5H53.5a3.5 3.5 0 0 1 3.5 3.5V38H34Z" fill={k.f("orange")} />
      {solid(k, "navy", (p) => <rect x="41.5" y="27.5" width="8" height="6" rx="2" {...p} />, 1, 0.3)}
      <circle cx="40.5" cy="45" r="3.6" fill={k.f("sky")} />
      <path d="M46.5 43.5H52.5M46.5 47.5H51M38 52.5H52.5" stroke={k.e("paper")} strokeWidth={1.8} strokeLinecap="round" />
    </>
  ),

  branches: (k) => (
    <>
      {shadow(k, 32, 57, 25, 2.8)}
      <path d="M32 40V46M11.5 51.5V46H52.5V51.5M32 46V52" fill="none" stroke={k.f("steel")} strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" />
      <path d="M32 40V46M11.5 51.5V46H52.5V51.5M32 46V52" fill="none" stroke={k.e("steel")} strokeWidth={0.8} strokeLinecap="round" strokeLinejoin="round" opacity={0.5} />
      {solid(k, "blue", (p) => <rect x="20" y="6" width="24" height="35" rx="3.2" {...p} />)}
      {hi(k, (p) => <rect x="22" y="8" width="20" height="8" rx="2.4" {...p} />, 0.55)}
      <path d="M25 15h5v5h-5ZM34 15h5v5h-5ZM25 24h5v5h-5ZM34 24h5v5h-5ZM29 33h6v8h-6Z" fill={k.l("blue")} opacity={0.92} />
      {solid(k, "green", (p) => <circle cx="11.5" cy="51.5" r="5" {...p} />, 1.4, 0.4)}
      {solid(k, "orange", (p) => <circle cx="32" cy="53" r="5" {...p} />, 1.4, 0.4)}
      {solid(k, "purple", (p) => <circle cx="52.5" cy="51.5" r="5" {...p} />, 1.4, 0.4)}
    </>
  ),

  settings: (k) => (
    <>
      {shadow(k, 32, 57, 21, 3)}
      {solid(k, "blue", (p) => <path d={GEAR} fillRule="evenodd" {...p} />, 3.2, 1)}
      <circle cx="32" cy="30" r="13" fill="none" stroke={k.l("blue")} strokeWidth={1.6} opacity={0.55} />
      {hi(k, (p) => <path d="M14 22a20 20 0 0 1 22-12.5l-1 5a15 15 0 0 0-16 9.5Z" {...p} />, 0.65)}
    </>
  ),

  support: (k) => (
    <>
      {shadow(k, 32, 57.5, 20, 2.8)}
      {tube(k, "royal", "M12 36V30a20 20 0 0 1 40 0V36", 5)}
      {tube(k, "navy", "M50 46Q50 53.5 41 53.5H36", 2.8, 1)}
      {solid(k, "blue", (p) => <rect x="6" y="28.5" width="12" height="19" rx="5.5" {...p} />, 2.2, 0.6)}
      {solid(k, "blue", (p) => <rect x="46" y="28.5" width="12" height="19" rx="5.5" {...p} />, 2.2, 0.6)}
      {hi(k, (p) => <rect x="8" y="30" width="4.5" height="11" rx="2.25" {...p} />, 0.7)}
      {hi(k, (p) => <rect x="48" y="30" width="4.5" height="11" rx="2.25" {...p} />, 0.7)}
      {solid(k, "navy", (p) => <rect x="27.5" y="50" width="11" height="7.5" rx="3.75" {...p} />, 1.2, 0.3)}
      {hi(k, (p) => <path d="M14.5 26a18 18 0 0 1 14-14.2l.6 2.4a16 16 0 0 0-12.3 12.6Z" {...p} />, 0.6)}
    </>
  ),

  profit: (k) => (
    <>
      {shadow(k, 32, 56.5, 26, 3.2)}
      {coin(k, 43.5, 40, 12.5, 4.6, 4.5)}
      {coin(k, 43.5, 35, 12.5, 4.6, 4.5)}
      {coin(k, 43.5, 30, 12.5, 4.6, 4.5)}
      {coin(k, 23, 46, 14.5, 5.2, 5)}
      {coin(k, 23, 40.5, 14.5, 5.2, 5)}
      {coin(k, 23, 35, 14.5, 5.2, 5)}
      {coin(k, 23, 29.5, 14.5, 5.2, 5)}
      {hi(k, (p) => <ellipse cx="19.5" cy="27.8" rx="7" ry="2" {...p} />, 0.8)}
    </>
  ),

  search: (k) => (
    <>
      {shadow(k, 32, 57, 22, 2.8)}
      {tube(k, "navy", "M38.5 38.5L53 53", 8.5, 2, 0.6)}
      <path d="M41 39L51.5 49.5" stroke={k.spec} strokeWidth={2.2} strokeLinecap="round" fill="none" opacity={0.55} />
      <circle cx="27" cy="27" r="13.5" fill={k.f("sky")} opacity={0.5} />
      {tube(k, "blue", "M27 11.5a15.5 15.5 0 1 1 0 31a15.5 15.5 0 1 1 0-31Z", 6.2, 2.2, 0.6)}
      {hi(k, (p) => <path d="M18 25a9.5 9.5 0 0 1 8.5-8l.3 3a6.6 6.6 0 0 0-5.8 5.4Z" {...p} />, 1)}
    </>
  ),

  bell: (k) => (
    <>
      {shadow(k, 32, 58, 18, 2.6)}
      {solid(k, "orange", (p) => <circle cx="32" cy="50" r="5.5" {...p} />, 1.2, 0.3)}
      {solid(k, "gold", (p) => (
        <path d="M32 6.5a3.2 3.2 0 0 1 3.2 3.2v1.6C43.5 13 48 20.5 48 29.5V38.5l4.4 5a2.2 2.2 0 0 1-1.6 3.7H13.2a2.2 2.2 0 0 1-1.6-3.7L16 38.5V29.5C16 20.5 20.5 13 28.8 11.3V9.7A3.2 3.2 0 0 1 32 6.5Z" {...p} />
      ), 2.6, 0.8)}
      {hi(k, (p) => <path d="M20.5 36V29.5C20.5 22.5 24 17 30 15.5C26 19.5 25 24 25 30V36Z" {...p} />, 0.75)}
      <path d="M17 42.5H47" stroke={k.e("gold")} strokeWidth={1.4} strokeLinecap="round" opacity={0.45} />
    </>
  ),

  plus: (k) => (
    <>
      {shadow(k, 32, 57.5, 20, 3)}
      {solid(k, "royal", (p) => <circle cx="32" cy="30" r="24" {...p} />, 3, 0.8)}
      {hi(k, (p) => <ellipse cx="28" cy="17" rx="15" ry="8" {...p} />, 0.55)}
      <path d="M32 19.5V41.5M21 30.5H43" stroke={k.e("royal")} strokeWidth={7} strokeLinecap="round" opacity={0.55} transform="translate(0.5 1.5)" />
      <path d="M32 19.5V41.5M21 30.5H43" stroke={k.on("royal")} strokeWidth={7} strokeLinecap="round" />
    </>
  ),

  more: (k) => (
    <>
      {solid(k, "royal", (p) => <circle cx="13" cy="31" r="7.5" {...p} />, 1.6, 0.5)}
      {solid(k, "royal", (p) => <circle cx="32" cy="31" r="7.5" {...p} />, 1.6, 0.5)}
      {solid(k, "royal", (p) => <circle cx="51" cy="31" r="7.5" {...p} />, 1.6, 0.5)}
      {hi(k, (p) => <path d="M8.5 28a4.5 3 0 1 0 9 0a4.5 3 0 1 0-9 0ZM27.5 28a4.5 3 0 1 0 9 0a4.5 3 0 1 0-9 0ZM46.5 28a4.5 3 0 1 0 9 0a4.5 3 0 1 0-9 0Z" {...p} />, 0.8)}
    </>
  ),

  crown: (k) => (
    <>
      {shadow(k, 32, 56.5, 22, 3)}
      {solid(k, "gold", (p) => <path d="M9.5 21L21 32.5L32 13.5L43 32.5L54.5 21L50.5 46H13.5Z" strokeWidth={2.5} {...p} />, 2.4, 0.6)}
      {hi(k, (p) => <path d="M12.5 25.5L20.5 34L31.5 16.5L30 25L21 38.5L15 33Z" {...p} />, 0.6)}
      {solid(k, "orange", (p) => <rect x="12" y="43.5" width="40" height="9" rx="3.5" {...p} />, 1.6, 0.4)}
      {solid(k, "gold", (p) => <circle cx="9.5" cy="20" r="3.6" {...p} />, 1, 0.3)}
      {solid(k, "gold", (p) => <circle cx="32" cy="12" r="3.8" {...p} />, 1, 0.3)}
      {solid(k, "gold", (p) => <circle cx="54.5" cy="20" r="3.6" {...p} />, 1, 0.3)}
      {solid(k, "red", (p) => <circle cx="32" cy="48" r="3.2" {...p} />, 0.8, 0.2)}
      {solid(k, "sky", (p) => <circle cx="21" cy="48" r="2.4" {...p} />, 0.8, 0.2)}
      {solid(k, "sky", (p) => <circle cx="43" cy="48" r="2.4" {...p} />, 0.8, 0.2)}
    </>
  ),

  invoice: (k) => (
    <>
      {shadow(k, 33, 58, 20, 2.6)}
      {solid(k, "paper", (p) => <rect x="12" y="5.5" width="40" height="51" rx="5" {...p} />, 2.2, 0.9)}
      <path d="M12 10.5a5 5 0 0 1 5-5H47a5 5 0 0 1 5 5V18H12Z" fill={k.f("blue")} />
      {hi(k, (p) => <rect x="14" y="7" width="36" height="5" rx="2.5" {...p} />, 0.5)}
      <path d="M18 25.5H46M18 31.5H40M18 37.5H44" stroke={k.e("paper")} strokeWidth={2.2} strokeLinecap="round" />
      {solid(k, "green", (p) => <rect x="32" y="43.5" width="14" height="7" rx="2.5" {...p} />, 1, 0.3)}
      <path d="M18 47H26" stroke={k.e("paper")} strokeWidth={2.2} strokeLinecap="round" />
    </>
  ),

  scan: (k) => (
    <>
      {tube(k, "blue", "M8 19V13a5 5 0 0 1 5-5H19M45 8H51a5 5 0 0 1 5 5V19M56 45V51a5 5 0 0 1-5 5H45M19 56H13a5 5 0 0 1-5-5V45", 5)}
      <path d={BARCODE} fill={k.f("ink")} />
      <rect x="11" y="30.5" width="42" height="3.4" rx="1.7" fill={k.f("red")} />
      <rect x="13" y="30.8" width="38" height="1.2" rx="0.6" fill="#fff" opacity={0.55} />
    </>
  ),

  subscription: (k) => (
    <>
      {shadow(k, 32, 58, 16, 2.4)}
      {solid(k, "red", (p) => <path d="M22.5 36L16 56.5L22.6 53.5L27 58.5L33 40Z" {...p} />, 1, 0.3)}
      {solid(k, "royal", (p) => <path d="M41.5 36L48 56.5L41.4 53.5L37 58.5L31 40Z" {...p} />, 1, 0.3)}
      {solid(k, "gold", (p) => <circle cx="32" cy="25.5" r="19" {...p} />, 2.6, 0.8)}
      <circle cx="32" cy="25.5" r="13.5" fill={k.f("orange")} opacity={0.35} />
      <circle cx="32" cy="25.5" r="13.5" fill="none" stroke={k.e("gold")} strokeWidth={1.4} opacity={0.6} />
      {hi(k, (p) => <ellipse cx="27" cy="14" rx="10" ry="5" {...p} />, 0.6)}
      <path d={MEDAL_STAR} fill={k.e("gold")} transform="translate(0.5 1.2)" opacity={0.6} />
      <path d={MEDAL_STAR} fill={starInk(k)} strokeLinejoin="round" stroke={starInk(k)} strokeWidth={1.2} />
    </>
  ),

  logout: (k) => (
    <>
      {shadow(k, 30, 57.5, 22, 2.6)}
      {solid(k, "navy", (p) => <rect x="9" y="6.5" width="30" height="49" rx="4.5" {...p} />, 2, 0.8)}
      {solid(k, "blue", (p) => <rect x="13" y="10.5" width="22" height="45" rx="2.5" {...p} />, -0.8, -0.4)}
      {hi(k, (p) => <rect x="15" y="12.5" width="6" height="40" rx="3" {...p} />, 0.5)}
      <circle cx="30.5" cy="34" r="2" fill={k.f("gold")} />
      {solid(k, "red", (p) => (
        <path d="M29 27.5H43.5V21.2a1.6 1.6 0 0 1 2.7-1.2L58 30.8a2 2 0 0 1 0 3L46.2 44.6a1.6 1.6 0 0 1-2.7-1.2V37H29a2.5 2.5 0 0 1-2.5-2.5V30a2.5 2.5 0 0 1 2.5-2.5Z" {...p} />
      ), 2, 0.6)}
      {hi(k, (p) => <path d="M29 28.8H45V23.5L54 31.5H29Z" {...p} />, 0.6)}
    </>
  ),

  language: (k) => (
    <>
      {shadow(k, 32, 57, 20, 3)}
      {solid(k, "blue", (p) => <circle cx="32" cy="30" r="23" {...p} />, 2.6, 1)}
      <path
        d="M19.5 12.5C25.5 11 30 15 28.5 20C27 24 31 27.5 27 31.5C23 35 18.5 30.5 15.5 27C12.5 22 14 15 19.5 12.5ZM37.5 30C43.5 27.5 50 31 49.5 37.5C49 43.5 42 48.5 38 45C34.5 41.5 33.5 33 37.5 30ZM39 10.5C43.5 10 48.5 13 48 17C46.5 19.5 41.5 18.5 39 10.5Z"
        fill={k.f("green")}
        stroke={k.e("green")}
        strokeWidth={0.8}
        strokeOpacity={0.5}
      />
      <ellipse cx="32" cy="30" rx="10" ry="23" fill="none" stroke="#fff" strokeOpacity={0.35} strokeWidth={1.3} />
      <path d="M9.5 30H54.5M13 18.5H51M13 41.5H51" stroke="#fff" strokeOpacity={0.3} strokeWidth={1.3} />
      {hi(k, (p) => <ellipse cx="25" cy="16" rx="13" ry="7.5" {...p} />, 0.55)}
    </>
  ),

  moon: (k) => (
    <>
      {solid(k, "night", (p) => <path d={MOON} {...p} />, 2.4, 1)}
      {hi(k, (p) => <path d="M14 25a17.5 17.5 0 0 1 10-12.5Q19 20 19.5 30Z" {...p} />, 0.6)}
      {solid(k, "gold", (p) => <path d={SPARK(46, 41, 6)} {...p} />, 1, 0.3)}
      {solid(k, "gold", (p) => <path d={SPARK(53.5, 28, 3.6)} {...p} />, 0.8, 0.2)}
    </>
  ),

  sun: (k) => (
    <>
      {tube(
        k,
        "orange",
        "M32 4.5V10M32 50V55.5M4.5 30H10M54 30H59.5M12.6 10.6L16.4 14.4M47.6 45.6L51.4 49.4M12.6 49.4L16.4 45.6M47.6 14.4L51.4 10.6",
        5,
        1.4,
        0.4,
      )}
      {solid(k, "gold", (p) => <circle cx="32" cy="30" r="14.5" {...p} />, 2.4, 0.8)}
      {hi(k, (p) => <ellipse cx="28" cy="22.5" rx="8.5" ry="5" {...p} />, 0.7)}
    </>
  ),
};

export const ICON3D_NAMES: Icon3DName[] = Object.keys(ICONS) as Icon3DName[];

/* ------------------------------------------------------------------ */
/* Components                                                          */
/* ------------------------------------------------------------------ */

function useUid(prefix: string): string {
  return prefix + useId().replace(/[^a-zA-Z0-9_-]/g, "");
}

function joinClass(base: string, extra?: string): string {
  return extra ? `${base} ${extra}` : base;
}

export function Icon3D(props: {
  name: Icon3DName;
  size?: number;
  tile?: Icon3DTone;
  className?: string;
  title?: string;
}): React.JSX.Element {
  const { name, size = 40, tile, className, title } = props;
  const uid = useUid("i3d");
  const tone = tile ? TONES[tile] : null;
  const { kit, defs } = makeKit(uid, tone);
  const draw = ICONS[name] ?? ICONS.more;
  const body = draw(kit);

  const a11y = title ? { role: "img" as const, "aria-label": title } : { "aria-hidden": true as const, focusable: "false" as const };

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={joinClass("icon3d", className)}
      data-icon={name}
      {...a11y}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        {defs()}
        {tone && (
          <>
            <linearGradient id={uid + "tile"} x1="0.2" y1="0" x2="0.7" y2="1">
              <stop offset="0" stopColor={tone.a} />
              <stop offset="1" stopColor={tone.b} />
            </linearGradient>
            <linearGradient id={uid + "gloss"} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#fff" stopOpacity="0.5" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
          </>
        )}
      </defs>
      {tone ? (
        <>
          <rect x="4" y="6.5" width="56" height="56.5" rx="17" fill={tone.edge} opacity={0.14} />
          <rect x="3.5" y="4.5" width="57" height="57" rx="16.5" fill={tone.edge} opacity={0.22} />
          <rect x="3" y="2" width="58" height="57" rx="16" fill={tone.edge} />
          <rect x="3" y="1.5" width="58" height="55.5" rx="16" fill={`url(#${uid}tile)`} />
          <rect x="6" y="3.5" width="52" height="24" rx="12" fill={`url(#${uid}gloss)`} />
          <rect x="3.6" y="2.1" width="56.8" height="54.3" rx="15.4" fill="none" stroke="#fff" strokeOpacity={0.35} strokeWidth={1.1} />
          <g transform="translate(32 29.5) scale(0.68) translate(-32 -31)">{body}</g>
        </>
      ) : (
        body
      )}
    </svg>
  );
}

export function SamaLogo(props: {
  size?: number;
  withText?: boolean;
  textTone?: "dark" | "light";
  /** "Sama Business" on one line beside the mark (default: two stacked lines). */
  oneLine?: boolean;
  className?: string;
}): React.JSX.Element {
  const { size = 40, withText = false, textTone = "dark", oneLine = false, className } = props;
  const uid = useUid("sl");
  const g = (n: string) => `url(#${uid}${n})`;

  const mark = (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={withText ? "icon3d sama-logo-mark" : joinClass("icon3d sama-logo-mark", className)}
      role={withText ? undefined : "img"}
      aria-label={withText ? undefined : "Sama Business"}
      aria-hidden={withText ? true : undefined}
      style={{ flex: "none" }}
    >
      <defs>
        <linearGradient id={uid + "rib"} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#38A6FF" />
          <stop offset="1" stopColor="#1769E0" />
        </linearGradient>
        <linearGradient id={uid + "rib2"} x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#5FB9FF" />
          <stop offset="0.55" stopColor="#1F78E8" />
          <stop offset="1" stopColor="#1353BE" />
        </linearGradient>
        <linearGradient id={uid + "bar"} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#8ED2FF" />
          <stop offset="1" stopColor="#1769E0" />
        </linearGradient>
        <linearGradient id={uid + "spec"} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.85" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* back half of the lower swoosh (passes behind the bars) */}
      <path d="M50 26.5C58 30 59 38 52 44.5L49.2 41.8C53.5 37.5 53.2 32.8 47.6 30Z" fill="#0E4FAE" transform="translate(0.6 1.8)" />
      <path d="M50 26.5C58 30 59 38 52 44.5L49.2 41.8C53.5 37.5 53.2 32.8 47.6 30Z" fill={g("rib2")} />
      {/* rising bars */}
      {[
        { x: 20, top: 33 },
        { x: 28.5, top: 26.5 },
        { x: 37, top: 19.5 },
      ].map((b) => (
        <g key={b.x}>
          <path d={`M${b.x + 6.5} ${b.top}l2.4 -1.8V${44.2}l-2.4 1.8Z`} fill="#0E4FAE" />
          <path d={`M${b.x} ${b.top}l2.4 -1.8h6.5l-2.4 1.8Z`} fill="#C4E5FF" />
          <rect x={b.x} y={b.top} width="6.5" height={46 - b.top} fill={g("bar")} />
          <rect x={b.x + 1} y={b.top + 1} width="1.8" height={44 - b.top} rx="0.9" fill={g("spec")} opacity={0.7} />
        </g>
      ))}
      {/* lower swoosh, front: wraps under the bars and sweeps back to the left */}
      <path d="M52 44.5C44 53 26 56.5 10.5 50.5C21 51.5 36 50 49.2 41.8Z" fill="#0E4FAE" transform="translate(0.6 1.8)" />
      <path d="M52 44.5C44 53 26 56.5 10.5 50.5C21 51.5 36 50 49.2 41.8Z" fill={g("rib2")} />
      {/* upper swoosh of the S, rising into the arrow */}
      <path
        d="M17 43C5 37 6 21 20 14.5C28 10.8 37 10.2 44 11.5L43 6.8L56 11.8L46.6 22.6L45.6 17C38 15.6 30 16.2 24 19C15 23.5 13 33 17 43Z"
        fill="#0E4FAE"
        transform="translate(0.8 2)"
      />
      <path
        d="M17 43C5 37 6 21 20 14.5C28 10.8 37 10.2 44 11.5L43 6.8L56 11.8L46.6 22.6L45.6 17C38 15.6 30 16.2 24 19C15 23.5 13 33 17 43Z"
        fill={g("rib")}
        stroke="#0E4FAE"
        strokeOpacity={0.35}
        strokeWidth={0.8}
        strokeLinejoin="round"
      />
      <path d="M11 30C11.5 22.5 17 16.5 25.5 13.5C31 11.8 36 11.4 40 11.7C33 12.5 26 14.2 20.5 17.5C15.5 20.5 12.5 25 11 30Z" fill={g("spec")} opacity={0.75} />
    </svg>
  );

  if (!withText) return mark;

  const light = textTone === "light";
  const wrap: CSSProperties = { display: "inline-flex", alignItems: "center", gap: Math.round(size * 0.22), lineHeight: 1 };
  const words: CSSProperties = oneLine
    ? { display: "flex", flexDirection: "row", alignItems: "baseline", gap: "0.28em", whiteSpace: "nowrap", fontWeight: 800, fontSize: Math.round(size * 0.6), letterSpacing: "-0.015em", lineHeight: 1 }
    : { display: "flex", flexDirection: "column", fontWeight: 800, fontSize: Math.round(size * 0.44), letterSpacing: "-0.01em", lineHeight: 1.02 };

  return (
    <span dir="ltr" className={joinClass("sama-logo", className)} style={wrap} role="img" aria-label="Sama Business">
      {mark}
      <span style={words} aria-hidden="true">
        <span style={{ color: light ? "#FFFFFF" : "#101D35" }}>Sama</span>
        <span style={{ color: light ? "#38A6FF" : "#1769E0" }}>Business</span>
      </span>
    </span>
  );
}
