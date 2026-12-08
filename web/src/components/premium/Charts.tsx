"use client";

/**
 * Sama Business Premium: dependency-free interactive SVG charts.
 *
 * - LineChart: monotone-cubic lines with gradient areas, nice y ticks, auto-thinned
 *   x labels, crosshair + tooltip pill (pointer, touch and keyboard), hidden data table.
 * - DonutChart: rounded, gapped arcs with hover/keyboard emphasis and a center readout.
 * - ChartLegend, Sparkline, compactNumber.
 *
 * Theme comes from CSS variables (with fallbacks) so light/dark both work.
 * Plot areas are always dir="ltr" (time flows left to right) even in RTL pages.
 */

import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/* ------------------------------------------------------------------ */
/* Shared helpers                                                       */
/* ------------------------------------------------------------------ */

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const THEME = {
  grid: "var(--p-grid, #E6ECF5)",
  muted: "var(--p-muted, #6B7A90)",
  surface: "var(--p-surface, #fff)",
  text: "var(--p-text, #0F1B33)",
  royal: "var(--p-royal, #1769E0)",
} as const;

const SR_ONLY: React.CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
};

const FOCUS_CLASS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--p-royal,#1769E0)]";

const EASE_OUT = "cubic-bezier(.22,.8,.24,1)";

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v: number | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Round to 2 decimals for compact path strings. */
function r2(v: number): number {
  return Math.round(v * 100) / 100;
}

function trimFixed(v: number, digits: number): string {
  const s = v.toFixed(digits);
  return s.indexOf(".") >= 0 ? s.replace(/\.?0+$/, "") : s;
}

/** Rough text width for 11-12px UI fonts (Latin digits / short Arabic labels). */
function estTextWidth(s: string, fontSize = 11): number {
  return s.length * fontSize * 0.6;
}

function useSafeId(prefix: string): string {
  return prefix + useId().replace(/[^a-zA-Z0-9_-]/g, "");
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function reducedMotionNow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(REDUCED_QUERY).matches
    : false;
}

function subscribeReducedMotion(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(REDUCED_QUERY);
  mq.addEventListener?.("change", cb);
  return () => mq.removeEventListener?.("change", cb);
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, () => false);
}

/** Measures an element's content width with ResizeObserver (SSR-safe, fallback 600). */
function useElementWidth<T extends HTMLElement>(fallback = 600) {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(fallback);
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Reads the inherited text direction of the element (for tooltips / overlays). */
function usePageDir(ref: React.RefObject<HTMLElement | null>): "ltr" | "rtl" {
  const [dir, setDir] = useState<"ltr" | "rtl">("ltr");
  useIsoLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof getComputedStyle !== "function") return;
    setDir(getComputedStyle(el).direction === "rtl" ? "rtl" : "ltr");
  }, [ref]);
  return dir;
}

/* ------------------------------------------------------------------ */
/* compactNumber                                                        */
/* ------------------------------------------------------------------ */

const UNITS = [
  { v: 1e3, s: "K" },
  { v: 1e6, s: "M" },
  { v: 1e9, s: "B" },
  { v: 1e12, s: "T" },
] as const;

/** 125700000 -> "125.7M", 98400 -> "98.4K", 950 -> "950", -1500 -> "-1.5K". Latin digits. */
export function compactNumber(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const sign = v < 0 ? "-" : "";
  const a = Math.abs(v);
  let idx = -1;
  for (let i = 0; i < UNITS.length; i++) if (a >= UNITS[i].v) idx = i;
  let str = idx < 0 ? trimFixed(a, 2) : trimFixed(a / UNITS[idx].v, 1);
  // 999,960 rounds to "1000K": promote to the next unit.
  if (Number(str) >= 1000 && idx < UNITS.length - 1) {
    idx += 1;
    str = trimFixed(a / UNITS[idx].v, 1);
  }
  const out = str + (idx < 0 ? "" : UNITS[idx].s);
  return out === "0" ? "0" : sign + out;
}

/* ------------------------------------------------------------------ */
/* Scales & paths                                                       */
/* ------------------------------------------------------------------ */

function niceStep(raw: number): number {
  if (!(raw > 0) || !Number.isFinite(raw)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  const m = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return m * p;
}

function niceTicks(min: number, max: number, target = 4): number[] {
  let lo = Math.min(0, min);
  let hi = Math.max(0, max);
  if (hi === lo) hi = lo + target;
  const step = niceStep((hi - lo) / target);
  lo = Math.floor(lo / step + 1e-9) * step;
  hi = Math.ceil(hi / step - 1e-9) * step;
  if (hi <= lo) hi = lo + step;
  const count = Math.round((hi - lo) / step);
  const ticks: number[] = [];
  for (let i = 0; i <= count; i++) ticks.push(Number((lo + i * step).toPrecision(12)));
  return ticks;
}

/** Monotone cubic (Fritsch–Carlson / Steffen-like) path: no overshoot between points. */
function monotonePath(xs: number[], ys: number[]): string {
  const n = Math.min(xs.length, ys.length);
  if (n === 0) return "";
  let d = `M${r2(xs[0])},${r2(ys[0])}`;
  if (n === 1) return d;
  if (n === 2) return d + `L${r2(xs[1])},${r2(ys[1])}`;
  const h: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    h[i] = xs[i + 1] - xs[i];
    m[i] = h[i] === 0 ? 0 : (ys[i + 1] - ys[i]) / h[i];
  }
  const t: number[] = new Array<number>(n);
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) {
    const a = m[i - 1];
    const b = m[i];
    if (a * b <= 0) {
      t[i] = 0;
    } else {
      const h0 = h[i - 1];
      const h1 = h[i];
      t[i] = (3 * (h0 + h1)) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const k = h[i] / 3;
    d +=
      `C${r2(xs[i] + k)},${r2(ys[i] + t[i] * k)},` +
      `${r2(xs[i + 1] - k)},${r2(ys[i + 1] - t[i + 1] * k)},` +
      `${r2(xs[i + 1])},${r2(ys[i + 1])}`;
  }
  return d;
}

const LABEL_STEPS = [1, 2, 3, 4, 5, 6, 7, 10, 12, 14, 15, 20, 25, 30, 50, 60, 100, 200, 250, 500, 1000];

/* ------------------------------------------------------------------ */
/* LineChart                                                            */
/* ------------------------------------------------------------------ */

export type LineSeries = {
  name: string;
  color: string;
  values: number[];
  /** Exact pre-formatted value per point, shown in tooltip when present. */
  display?: string[];
};

type LineGeometry = {
  n: number;
  xs: number[];
  stepX: number;
  padLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
  yTicks: Array<{ y: number; label: string }>;
  xTicks: Array<{ x: number; label: string; anchor: "start" | "middle" | "end" }>;
  lines: Array<{ d: string; area: string; ys: number[] }>;
  baseY: number;
  empty: boolean;
};

const PAD_TOP = 14;
const PAD_BOTTOM = 30;
const AXIS_FONT = 11;

export function LineChart(props: {
  series: LineSeries[];
  xLabels: string[];
  height?: number;
  yFormat?: (v: number) => string;
  ariaLabel: string;
  emptyText?: string;
  tooltipTitle?: (index: number) => string;
}): React.JSX.Element {
  const { series, xLabels, height = 260, yFormat = compactNumber, ariaLabel, emptyText, tooltipTitle } = props;
  const [rootRef, width] = useElementWidth<HTMLDivElement>(600);
  const pageDir = usePageDir(rootRef);
  const reduced = usePrefersReducedMotion();
  const gid = useSafeId("pc-lg-");
  const [active, setActive] = useState<number | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const arrowRef = useRef<HTMLSpanElement | null>(null);
  const lineRefs = useRef<Array<SVGPathElement | null>>([]);
  const areaRefs = useRef<Array<SVGPathElement | null>>([]);

  const n = useMemo(() => {
    let max = xLabels.length;
    if (max === 0) for (const s of series) max = Math.max(max, s.values.length);
    return max;
  }, [series, xLabels]);

  const dataKey = useMemo(
    () => n + "#" + series.map((s) => s.name + ":" + s.values.slice(0, n).join(",")).join("|"),
    [series, n],
  );

  const geo = useMemo<LineGeometry>(() => {
    const vals = series.map((s) => Array.from({ length: n }, (_, i) => num(s.values[i])));
    let min = Infinity;
    let max = -Infinity;
    for (const row of vals)
      for (const v of row) {
        if (v < min) min = v;
        if (v > max) max = v;
      }
    const empty = n === 0 || series.length === 0 || vals.every((row) => row.every((v) => v === 0));
    if (!Number.isFinite(min)) min = 0;
    if (!Number.isFinite(max)) max = 0;

    const ticks = empty ? [0, 1, 2, 3, 4] : niceTicks(min, max, 4);
    const lo = ticks[0];
    const hi = ticks[ticks.length - 1];
    const tickLabels = ticks.map((t) => (empty ? "" : yFormat(t)));

    const labelAt = (i: number) => xLabels[i] ?? String(i + 1);
    const firstW = n > 0 ? estTextWidth(labelAt(0)) : 0;
    const lastW = n > 0 ? estTextWidth(labelAt(n - 1)) : 0;
    const yLabelW = empty ? 0 : Math.max(0, ...tickLabels.map((l) => estTextWidth(l)));
    const padLeft = Math.ceil(Math.max(empty ? 12 : yLabelW + 14, firstW / 2 + 4));
    const padRight = Math.ceil(Math.max(12, lastW / 2 + 4));
    const plotRight = Math.max(padLeft + 1, width - padRight);
    const plotW = plotRight - padLeft;
    const plotTop = PAD_TOP;
    const plotBottom = Math.max(plotTop + 1, height - PAD_BOTTOM);
    const plotH = plotBottom - plotTop;

    const stepX = n > 1 ? plotW / (n - 1) : 0;
    const xs = Array.from({ length: n }, (_, i) => (n > 1 ? padLeft + i * stepX : padLeft + plotW / 2));
    const yOf = (v: number) => plotBottom - ((v - lo) / (hi - lo)) * plotH;
    const baseY = yOf(clamp(0, lo, hi));

    const yTicks = ticks.map((t, i) => ({ y: Math.round(yOf(t)) + 0.5, label: tickLabels[i] }));

    // x labels: keep every k-th so neighbours never overlap; always keep the last one.
    const xTicks: LineGeometry["xTicks"] = [];
    if (n > 0) {
      let maxW = 0;
      for (let i = 0; i < n; i++) maxW = Math.max(maxW, estTextWidth(labelAt(i)));
      const minGap = maxW + 12;
      let k = n > 1 ? Math.max(1, Math.ceil(minGap / Math.max(stepX, 0.0001))) : 1;
      k = LABEL_STEPS.find((s) => s >= k) ?? k;
      const idx: number[] = [];
      for (let i = 0; i < n; i += k) idx.push(i);
      const last = n - 1;
      if (idx[idx.length - 1] !== last) {
        const prev = idx[idx.length - 1];
        if ((last - prev) * stepX < minGap) idx.pop();
        idx.push(last);
      }
      for (const i of idx) {
        const label = labelAt(i);
        const w = estTextWidth(label);
        let anchor: "start" | "middle" | "end" = "middle";
        if (xs[i] - w / 2 < 0) anchor = "start";
        else if (xs[i] + w / 2 > width) anchor = "end";
        xTicks.push({ x: xs[i], label, anchor });
      }
    }

    const lines = vals.map((row) => {
      const ys = row.map((v) => (empty ? plotBottom : yOf(v)));
      const d = monotonePath(xs, ys);
      const area =
        n > 1 && !empty
          ? `${d}L${r2(xs[n - 1])},${r2(baseY)}L${r2(xs[0])},${r2(baseY)}Z`
          : "";
      return { d, area, ys };
    });

    return { n, xs, stepX, padLeft, plotRight, plotTop, plotBottom, yTicks, xTicks, lines, baseY, empty };
  }, [series, xLabels, n, width, height, yFormat]);

  const isEmpty = geo.empty;
  const activeIdx = !isEmpty && active !== null && active < geo.n ? active : null;

  // Draw-in on mount / data change.
  useEffect(() => {
    if (reducedMotionNow()) return;
    const anims: Animation[] = [];
    lineRefs.current.forEach((el) => {
      if (el && typeof el.animate === "function") {
        anims.push(
          el.animate(
            [
              { strokeDasharray: "1 1", strokeDashoffset: "1" },
              { strokeDasharray: "1 1", strokeDashoffset: "0" },
            ],
            { duration: 1000, easing: EASE_OUT },
          ),
        );
      }
    });
    areaRefs.current.forEach((el) => {
      if (el && typeof el.animate === "function") {
        anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 800, delay: 250, easing: "ease-out", fill: "backwards" }));
      }
    });
    return () => anims.forEach((a) => a.cancel());
  }, [dataKey]);

  // Position the tooltip imperatively (no extra renders), flipping/clamping inside the chart.
  useIsoLayoutEffect(() => {
    const tip = tipRef.current;
    const arrow = arrowRef.current;
    if (!tip || activeIdx === null) return;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const ax = geo.xs[activeIdx];
    let ay = Infinity;
    for (const l of geo.lines) ay = Math.min(ay, l.ys[activeIdx]);
    if (!Number.isFinite(ay)) ay = geo.plotBottom;
    const gap = 14;
    const maxTop = Math.max(2, height - h - 2);
    let left: number;
    let top: number;
    let arrowLeft: number;
    let arrowTop: number;
    if (ay - h - gap >= 2) {
      // Above the topmost point (preferred).
      top = ay - h - gap;
      left = clamp(ax - w / 2, 2, Math.max(2, width - w - 2));
      arrowLeft = clamp(ax - left, 12, w - 12) - 5;
      arrowTop = h - 6;
    } else if (ax + gap + w <= width - 2 || ax - gap - w >= 2) {
      // Beside the crosshair, so the tooltip does not cover the lines below the point.
      const right = ax + gap + w <= width - 2;
      left = right ? ax + gap : ax - gap - w;
      top = clamp(ay - h / 2, 2, maxTop);
      arrowLeft = right ? -4 : w - 6;
      arrowTop = clamp(ay - top, 10, h - 10) - 5;
    } else {
      // Below as a last resort.
      top = Math.min(ay + gap, maxTop);
      left = clamp(ax - w / 2, 2, Math.max(2, width - w - 2));
      arrowLeft = clamp(ax - left, 12, w - 12) - 5;
      arrowTop = -4;
    }
    tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    if (arrow) {
      arrow.style.left = `${Math.round(arrowLeft)}px`;
      arrow.style.top = `${Math.round(arrowTop)}px`;
    }
  }, [activeIdx, geo, width, height]);

  const indexFromClientX = useCallback(
    (clientX: number): number | null => {
      const svg = svgRef.current;
      if (!svg || geo.n === 0) return null;
      const rect = svg.getBoundingClientRect();
      const scale = rect.width > 0 ? width / rect.width : 1;
      const x = (clientX - rect.left) * scale;
      if (geo.n === 1) return 0;
      return clamp(Math.round((x - geo.padLeft) / geo.stepX), 0, geo.n - 1);
    },
    [geo, width],
  );

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isEmpty) return;
    const i = indexFromClientX(e.clientX);
    if (i !== active) setActive(i);
  };
  const onPointerLeave = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "touch") setActive(null);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isEmpty || geo.n === 0) return;
    const last = geo.n - 1;
    let next: number | null | undefined;
    if (e.key === "ArrowRight") next = activeIdx === null ? 0 : Math.min(last, activeIdx + 1);
    else if (e.key === "ArrowLeft") next = activeIdx === null ? last : Math.max(0, activeIdx - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") next = null;
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
  };

  const valueText = (s: LineSeries, i: number) => s.display?.[i] ?? yFormat(num(s.values[i]));
  const multi = series.length > 1;

  // Static layer (grid, axes, areas, lines) is memoized so hover only re-renders the overlay.
  const staticLayer = useMemo(
    () => (
      <g>
        <g aria-hidden="true">
          {geo.yTicks.map((t, i) => (
            <line
              key={"g" + i}
              x1={geo.padLeft}
              x2={geo.plotRight}
              y1={t.y}
              y2={t.y}
              style={{ stroke: THEME.grid }}
              strokeWidth={1}
              shapeRendering="crispEdges"
            />
          ))}
          {!isEmpty &&
            geo.yTicks.map((t, i) => (
              <text
                key={"yl" + i}
                x={geo.padLeft - 10}
                y={t.y}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={AXIS_FONT}
                style={{ fill: THEME.muted, fontVariantNumeric: "tabular-nums" }}
              >
                {t.label}
              </text>
            ))}
          {geo.xTicks.map((t, i) => (
            <text
              key={"xl" + i}
              x={t.x}
              y={geo.plotBottom + 19}
              textAnchor={t.anchor}
              fontSize={AXIS_FONT}
              style={{ fill: THEME.muted, fontVariantNumeric: "tabular-nums" }}
            >
              {t.label}
            </text>
          ))}
        </g>
        {isEmpty ? (
          <line
            x1={geo.padLeft}
            x2={geo.plotRight}
            y1={geo.plotBottom}
            y2={geo.plotBottom}
            style={{ stroke: THEME.muted, opacity: 0.35 }}
            strokeWidth={2}
            strokeLinecap="round"
          />
        ) : (
          <g>
            {geo.lines.map((l, si) =>
              l.area ? (
                <path
                  key={"a" + si}
                  ref={(el) => {
                    areaRefs.current[si] = el;
                  }}
                  d={l.area}
                  fill={`url(#${gid}-${si})`}
                  stroke="none"
                />
              ) : null,
            )}
            {geo.lines.map((l, si) =>
              geo.n === 1 ? (
                <circle key={"p" + si} cx={geo.xs[0]} cy={l.ys[0]} r={3.5} style={{ fill: series[si]?.color }} />
              ) : (
                <path
                  key={"l" + si}
                  ref={(el) => {
                    lineRefs.current[si] = el;
                  }}
                  d={l.d}
                  fill="none"
                  pathLength={1}
                  style={{ stroke: series[si]?.color }}
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ),
            )}
          </g>
        )}
      </g>
    ),
    [geo, isEmpty, gid, series],
  );

  const tipTitle = activeIdx !== null && tooltipTitle ? tooltipTitle(activeIdx) : null;
  const liveText =
    activeIdx === null
      ? ""
      : `${tipTitle ?? xLabels[activeIdx] ?? ""}: ` + series.map((s) => `${s.name} ${valueText(s, activeIdx)}`).join("، ");

  return (
    <div ref={rootRef} style={{ position: "relative", width: "100%" }}>
      <div
        dir="ltr"
        tabIndex={isEmpty ? undefined : 0}
        role="group"
        aria-label={ariaLabel}
        className={"rounded-xl " + FOCUS_CLASS}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerMove}
        onPointerLeave={onPointerLeave}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        style={{
          position: "relative",
          height,
          touchAction: "pan-y",
          userSelect: "none",
          WebkitTapHighlightColor: "transparent",
        }}
      >
        <svg
          ref={svgRef}
          role="img"
          aria-label={ariaLabel}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          style={{ display: "block", width: "100%", height, overflow: "visible" }}
        >
          <defs>
            {series.map((s, si) => (
              <linearGradient key={si} id={`${gid}-${si}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: s.color, stopOpacity: multi ? 0.16 : 0.24 }} />
                <stop offset="100%" style={{ stopColor: s.color, stopOpacity: 0 }} />
              </linearGradient>
            ))}
          </defs>
          {staticLayer}
          {activeIdx !== null && (
            <g aria-hidden="true" pointerEvents="none">
              <line
                x1={Math.round(geo.xs[activeIdx]) + 0.5}
                x2={Math.round(geo.xs[activeIdx]) + 0.5}
                y1={geo.plotTop}
                y2={geo.plotBottom}
                style={{ stroke: THEME.royal, opacity: 0.6 }}
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              {geo.lines.map((l, si) => (
                <g key={si}>
                  <circle cx={geo.xs[activeIdx]} cy={l.ys[activeIdx]} r={9} style={{ fill: series[si]?.color, opacity: 0.16 }} />
                  <circle
                    cx={geo.xs[activeIdx]}
                    cy={l.ys[activeIdx]}
                    r={4.5}
                    style={{ fill: THEME.surface, stroke: series[si]?.color }}
                    strokeWidth={2.5}
                  />
                </g>
              ))}
            </g>
          )}
        </svg>

        {activeIdx !== null && (
          <div
            ref={tipRef}
            dir={pageDir}
            aria-hidden="true"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              zIndex: 2,
              pointerEvents: "none",
              background: THEME.royal,
              color: "#fff",
              borderRadius: !multi && !tipTitle ? 999 : 10,
              padding: !multi && !tipTitle ? "5px 12px" : "7px 11px",
              boxShadow: "0 8px 20px -6px rgba(23,105,224,.55), 0 2px 6px rgba(15,27,51,.12)",
              whiteSpace: "nowrap",
              lineHeight: 1.35,
              fontSize: 12,
              transition: reduced ? undefined : "transform 90ms ease-out",
            }}
          >
            {tipTitle && <div style={{ fontSize: 11, opacity: 0.85, marginBottom: multi ? 3 : 1 }}>{tipTitle}</div>}
            {multi ? (
              series.map((s, si) => (
                <div key={si} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 999,
                      background: s.color,
                      boxShadow: "0 0 0 1.5px #fff",
                      flex: "none",
                    }}
                  />
                  <span style={{ opacity: 0.9 }}>{s.name}</span>
                  <span
                    dir="ltr"
                    style={{ fontWeight: 700, marginInlineStart: "auto", paddingInlineStart: 10, fontVariantNumeric: "tabular-nums" }}
                  >
                    {valueText(s, activeIdx)}
                  </span>
                </div>
              ))
            ) : (
              <div dir="ltr" style={{ fontWeight: 700, fontSize: 13, fontVariantNumeric: "tabular-nums", textAlign: "center" }}>
                {series[0] ? valueText(series[0], activeIdx) : ""}
              </div>
            )}
            <span
              ref={arrowRef}
              style={{
                position: "absolute",
                width: 10,
                height: 10,
                background: THEME.royal,
                transform: "rotate(45deg)",
                borderRadius: 2,
              }}
            />
          </div>
        )}

        {isEmpty && emptyText && (
          <div
            dir={pageDir}
            style={{
              position: "absolute",
              inset: 0,
              bottom: PAD_BOTTOM,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: 16,
              textAlign: "center",
              fontSize: 13,
              color: THEME.muted,
              pointerEvents: "none",
            }}
          >
            {emptyText}
          </div>
        )}
      </div>

      {/* A table ignores width:1px; the hidden wrapper keeps it from widening the page. */}
      <div style={SR_ONLY}>
      <table>
        <caption>{ariaLabel}</caption>
        <thead>
          <tr>
            <th scope="col"></th>
            {series.map((s, si) => (
              <th key={si} scope="col">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: geo.n }, (_, i) => (
            <tr key={i}>
              <th scope="row">{tooltipTitle ? tooltipTitle(i) : (xLabels[i] ?? String(i + 1))}</th>
              {series.map((s, si) => (
                <td key={si}>{valueText(s, i)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div aria-live="polite" style={SR_ONLY}>
        {liveText}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* DonutChart                                                           */
/* ------------------------------------------------------------------ */

export type DonutSegment = { label: string; value: number; color: string; display?: string };

function pctText(frac: number): string {
  return trimFixed(Math.round(frac * 1000) / 10, 1) + "%";
}

export function DonutChart(props: {
  segments: DonutSegment[];
  size?: number;
  thickness?: number;
  centerTop?: string;
  centerBottom?: string;
  ariaLabel: string;
  emptyText?: string;
}): React.JSX.Element {
  const { segments, size = 180, thickness = 26, centerTop, centerBottom, ariaLabel, emptyText } = props;
  const [active, setActive] = useState<number | null>(null);
  const reduced = usePrefersReducedMotion();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pageDir = usePageDir(rootRef);
  const arcRefs = useRef<Array<SVGCircleElement | null>>([]);

  const grow = 5; // extra stroke width for the emphasised segment
  const c = size / 2;
  const r = Math.max(1, (size - thickness - grow) / 2);
  const circ = 2 * Math.PI * r;

  const total = useMemo(() => segments.reduce((sum, s) => sum + Math.max(0, num(s.value)), 0), [segments]);
  const dataKey = useMemo(() => segments.map((s) => s.label + ":" + s.value).join("|") + "@" + size + "/" + thickness, [segments, size, thickness]);

  const arcs = useMemo(() => {
    if (total <= 0) return [];
    const visible = segments
      .map((s, i) => ({ s, i, v: Math.max(0, num(s.value)) }))
      .filter((x) => x.v > 0);
    const several = visible.length > 1;
    const gap = several ? 3 : 0; // visual gap in px between segments
    let start = 0;
    return visible.map(({ s, i, v }) => {
      const frac = v / total;
      const len = frac * circ;
      // Round caps extend thickness/2 past each dash end; compensate, unless the arc is too short.
      const round = several && len > thickness + gap + 2;
      const pad = several ? gap / 2 + (round ? thickness / 2 : 0) : 0;
      const draw = several ? Math.max(0.5, len - 2 * pad) : circ;
      const arc = { index: i, seg: s, frac, draw, offset: -(start + pad), round, full: !several };
      start += len;
      return arc;
    });
  }, [segments, total, circ, thickness]);

  useEffect(() => {
    if (reducedMotionNow()) return;
    const anims: Animation[] = [];
    arcRefs.current.forEach((el, k) => {
      const a = arcs[k];
      if (!el || !a || typeof el.animate !== "function") return;
      anims.push(
        el.animate(
          [
            { strokeDasharray: `0 ${circ}`, opacity: 0 },
            { opacity: 1, offset: 0.2 },
            { strokeDasharray: `${a.draw} ${circ}`, opacity: 1 },
          ],
          { duration: 750, delay: k * 90, easing: EASE_OUT, fill: "backwards" },
        ),
      );
    });
    return () => anims.forEach((a) => a.cancel());
    // Animate once per data set (dataKey); arcs and circ come from the same data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey]);

  const activeArc = active !== null ? arcs.find((a) => a.index === active) ?? null : null;
  const top = activeArc ? (activeArc.seg.display ?? pctText(activeArc.frac)) : centerTop;
  const bottom = activeArc
    ? activeArc.seg.label
    : total <= 0
      ? (emptyText ?? centerBottom)
      : centerBottom;

  const inner = size - 2 * thickness - grow;
  const topSize = top ? Math.max(12, Math.min(size * 0.15, (inner * 0.86) / Math.max(1, top.length * 0.58))) : 0;

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (arcs.length === 0) return;
    const pos = activeArc ? arcs.indexOf(activeArc) : -1;
    let next: number | null | undefined;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = arcs[(pos + 1) % arcs.length].index;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = arcs[(pos <= 0 ? arcs.length : pos) - 1].index;
    else if (e.key === "Escape") next = null;
    if (next === undefined) return;
    e.preventDefault();
    setActive(next);
  };

  const transition = reduced ? undefined : "stroke-width 180ms ease, opacity 180ms ease";

  return (
    <div ref={rootRef} style={{ position: "relative", width: size, height: size, flex: "none" }}>
      <div
        dir="ltr"
        tabIndex={arcs.length ? 0 : undefined}
        role="group"
        aria-label={ariaLabel}
        className={"rounded-full " + FOCUS_CLASS}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        style={{ position: "relative", width: size, height: size, WebkitTapHighlightColor: "transparent" }}
      >
        <svg role="img" aria-label={ariaLabel} width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ display: "block", overflow: "visible" }}>
          <circle cx={c} cy={c} r={r} fill="none" style={{ stroke: THEME.grid, opacity: arcs.length ? 0.55 : 1 }} strokeWidth={thickness} />
          <g transform={`rotate(-90 ${c} ${c})`}>
            {arcs.map((a, k) => {
              const isActive = active === a.index;
              const dim = active !== null && !isActive;
              return (
                <circle
                  key={a.index}
                  ref={(el) => {
                    arcRefs.current[k] = el;
                  }}
                  cx={c}
                  cy={c}
                  r={r}
                  fill="none"
                  strokeWidth={isActive ? thickness + grow : thickness}
                  strokeLinecap={a.round ? "round" : "butt"}
                  strokeDasharray={a.full ? undefined : `${a.draw} ${circ}`}
                  strokeDashoffset={a.full ? undefined : a.offset}
                  onPointerEnter={() => setActive(a.index)}
                  onPointerDown={() => setActive(a.index)}
                  style={{ stroke: a.seg.color, opacity: dim ? 0.38 : 1, transition, cursor: "pointer" }}
                />
              );
            })}
          </g>
        </svg>
        <div
          dir={pageDir}
          aria-hidden="true"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            pointerEvents: "none",
            padding: thickness + grow,
            gap: 2,
          }}
        >
          {top && (
            <div
              dir="auto"
              style={{
                fontSize: topSize,
                fontWeight: 800,
                lineHeight: 1.1,
                color: THEME.text,
                fontVariantNumeric: "tabular-nums",
                maxWidth: inner,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                letterSpacing: "-0.01em",
              }}
            >
              {top}
            </div>
          )}
          {bottom && (
            <div
              style={{
                fontSize: Math.max(11, Math.min(13, size * 0.07)),
                color: THEME.muted,
                lineHeight: 1.25,
                maxWidth: inner * 0.92,
                overflow: "hidden",
                textOverflow: "ellipsis",
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
              }}
            >
              {bottom}
            </div>
          )}
        </div>
      </div>
      {/* A table ignores width:1px; the hidden wrapper keeps it from widening the page. */}
      <div style={SR_ONLY}>
      <table>
        <caption>{ariaLabel}</caption>
        <tbody>
          {segments.map((s, i) => (
            <tr key={i}>
              <th scope="row">{s.label}</th>
              <td>{s.display ?? compactNumber(num(s.value))}</td>
              <td>{total > 0 ? pctText(Math.max(0, num(s.value)) / total) : "0%"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
      <div aria-live="polite" style={SR_ONLY}>
        {activeArc ? `${activeArc.seg.label}: ${activeArc.seg.display ?? compactNumber(activeArc.seg.value)} (${pctText(activeArc.frac)})` : ""}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* ChartLegend                                                          */
/* ------------------------------------------------------------------ */

export function ChartLegend(props: {
  items: Array<{ label: string; color: string; value?: string }>;
  className?: string;
}): React.JSX.Element {
  const { items, className } = props;
  return (
    <ul
      className={"flex flex-wrap items-center gap-x-4 gap-y-2" + (className ? " " + className : "")}
      style={{ listStyle: "none", margin: 0, padding: 0 }}
    >
      {items.map((it, i) => (
        <li key={i} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, lineHeight: 1.3, minWidth: 0 }}>
          <span
            aria-hidden="true"
            style={{
              width: 10,
              height: 10,
              borderRadius: 999,
              background: it.color,
              flex: "none",
              boxShadow: `0 0 0 3px color-mix(in srgb, ${it.color} 18%, transparent)`,
            }}
          />
          <span style={{ color: THEME.text, opacity: 0.85 }}>{it.label}</span>
          {it.value !== undefined && (
            <span dir="ltr" style={{ color: THEME.text, fontWeight: 700, fontVariantNumeric: "tabular-nums", marginInlineStart: "auto", paddingInlineStart: 4 }}>
              {it.value}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Sparkline                                                            */
/* ------------------------------------------------------------------ */

/** Tiny trend line for KPI cards. Without `width` it stretches to its container's width. */
export function Sparkline(props: { values: number[]; color: string; width?: number; height?: number }): React.JSX.Element {
  const { values, color, width, height = 32 } = props;
  const gid = useSafeId("pc-sp-");
  const vw = width ?? 100;

  const geo = useMemo(() => {
    const vals = values.map((v) => num(v));
    const n = vals.length;
    const padY = 3;
    const padX = width ? 3 : 0;
    if (n === 0) return { d: "", area: "", end: null as null | { x: number; y: number } };
    let min = Math.min(...vals);
    let max = Math.max(...vals);
    if (max === min) {
      min -= 1;
      max += 1;
    }
    const xs = vals.map((_, i) => (n > 1 ? padX + (i * (vw - 2 * padX)) / (n - 1) : vw / 2));
    const ys = vals.map((v) => padY + (1 - (v - min) / (max - min)) * (height - 2 * padY));
    const d = n === 1 ? `M${r2(xs[0] - 1)},${r2(ys[0])}L${r2(xs[0] + 1)},${r2(ys[0])}` : monotonePath(xs, ys);
    const area = n > 1 ? `${d}L${r2(xs[n - 1])},${height}L${r2(xs[0])},${height}Z` : "";
    return { d, area, end: { x: xs[n - 1], y: ys[n - 1] } };
  }, [values, vw, width, height]);

  return (
    <svg
      width={width ?? "100%"}
      height={height}
      viewBox={`0 0 ${vw} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block", overflow: "visible" }}
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: color, stopOpacity: 0.22 }} />
          <stop offset="100%" style={{ stopColor: color, stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      {geo.area && <path d={geo.area} fill={`url(#${gid})`} stroke="none" />}
      {geo.d && (
        <path
          d={geo.d}
          fill="none"
          style={{ stroke: color }}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {width !== undefined && geo.end && (
        <circle cx={geo.end.x} cy={geo.end.y} r={2.75} style={{ fill: color, stroke: THEME.surface }} strokeWidth={1.5} />
      )}
    </svg>
  );
}
