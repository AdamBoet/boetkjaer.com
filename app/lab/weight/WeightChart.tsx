"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { type WeightEntry } from "./types";
import { nextWeek, weekNumber, weekStart } from "./weeks";

type Range = "week" | "month" | "year";

const RANGES: { key: Range; label: string }[] = [
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];

const HEIGHT = 220;
const PAD = { top: 26, right: 12, bottom: 28, left: 40 };

// A finger landing this close to a point (px) picks points instead of moving the chart.
const TOUCH_RADIUS = 28;

const kgFormat = new Intl.NumberFormat("da-DK", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const SPAN: Record<Range, number> = { week: 7 * 864e5, month: 30 * 864e5, year: 365 * 864e5 };

// The window a view opens on: the latest entry sits in the middle.
function centredOn(range: Range, t: number) {
  return { from: t - SPAN[range] / 2, to: t + SPAN[range] / 2 };
}

function windowLabel(from: number, to: number) {
  const s = new Date(from);
  const e = new Date(to - 1);
  const sameYear = s.getFullYear() === e.getFullYear();
  const sameMonth = sameYear && s.getMonth() === e.getMonth();
  const startStr = s.toLocaleDateString(
    "en-GB",
    sameMonth ? { day: "numeric" } : sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" },
  );
  return `${startStr}–${e.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`;
}

function niceStep(span: number, targetTicks: number) {
  const raw = span / targetTicks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
}

// Ticks sit on fixed calendar dates so they glide with the data while panning.
function xTicks(range: Range, from: number, to: number) {
  const ticks: { t: number; label: string }[] = [];
  if (range === "month") return ticks; // labelled with week numbers instead
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  if (range === "year") {
    d.setDate(1);
    for (; d.getTime() <= to; d.setMonth(d.getMonth() + 1)) {
      if (d.getTime() >= from) ticks.push({ t: d.getTime(), label: d.toLocaleDateString("en-GB", { month: "short" }) });
    }
  } else {
    for (; d.getTime() <= to; d.setDate(d.getDate() + 1)) {
      if (d.getTime() < from) continue;
      ticks.push({ t: d.getTime(), label: d.toLocaleDateString("en-GB", { weekday: "short" }) });
    }
  }
  return ticks;
}

export default function WeightChart({ entries }: { entries: WeightEntry[] }) {
  const [range, setRange] = useState<Range>("week");
  const latest = Math.max(...entries.map(e => new Date(e.created_at).getTime()));
  const [win, setWin] = useState(() => centredOn("week", latest));
  // Re-centre when a newer weigh-in is logged (or the latest one is removed).
  const [centredAt, setCentredAt] = useState(latest);
  if (latest !== centredAt) {
    setCentredAt(latest);
    setWin(centredOn(range, latest));
  }
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ x: number; y: number; from: number; to: number; swiping: boolean; scrub: boolean } | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { from, to } = win;
  const maxTo = centredOn(range, latest).to;
  const atEnd = to >= maxTo;

  const all = useMemo(
    () =>
      entries
        .map(e => ({ t: new Date(e.created_at).getTime(), w: e.weight_kg, id: e.id }))
        .sort((a, b) => a.t - b.t),
    [entries],
  );

  // Average of all weigh-ins in each calendar week (Monday start), keyed by week start.
  const weekAvgs = useMemo(() => {
    const sums = new Map<number, { sum: number; n: number }>();
    for (const p of all) {
      const k = weekStart(p.t);
      const s = sums.get(k) ?? { sum: 0, n: 0 };
      s.sum += p.w;
      s.n += 1;
      sums.set(k, s);
    }
    return new Map([...sums].map(([k, s]) => [k, s.sum / s.n]));
  }, [all]);

  // The year view plots one point per week (its average, mid-week) instead of every weigh-in.
  const weekly = useMemo(
    () => [...weekAvgs].map(([k, w]) => ({ t: k + 3.5 * 864e5, w, id: k })),
    [weekAvgs],
  );
  const series = range === "year" ? weekly : all;

  // Visible points, plus one neighbour on each side so the line runs off the edges.
  const firstIn = series.findIndex(p => p.t >= from);
  const lastIn = series.findLastIndex(p => p.t <= to);
  const visible = firstIn !== -1 && lastIn >= firstIn ? series.slice(firstIn, lastIn + 1) : [];
  const drawn = series.slice(
    Math.max((firstIn === -1 ? series.length : firstIn) - 1, 0),
    lastIn === -1 ? 0 : Math.min(lastIn + 2, series.length),
  );

  const innerW = Math.max(width - PAD.left - PAD.right, 50);
  const innerH = HEIGHT - PAD.top - PAD.bottom;

  // Fixed y-axis: scaled to every entry ever logged, not just the visible
  // window, so it doesn't jump around when switching weeks/months.
  const weights = all.map(p => p.w);
  let lo = Math.min(...weights);
  let hi = Math.max(...weights);
  if (!weights.length) { lo = 0; hi = 1; }
  if (hi - lo < 2) { const mid = (hi + lo) / 2; lo = mid - 1; hi = mid + 1; }
  const yStep = niceStep(hi - lo, 4);
  const yMin = Math.floor(lo / yStep) * yStep;
  const yMax = Math.ceil(hi / yStep) * yStep;
  const yTicks: number[] = [];
  for (let v = yMin; v <= yMax + 1e-9; v += yStep) yTicks.push(Math.round(v * 10) / 10);

  const x = (t: number) => PAD.left + ((t - from) / (to - from)) * innerW;
  const y = (w: number) => PAD.top + (1 - (w - yMin) / (yMax - yMin)) * innerH;

  const path = drawn.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.w).toFixed(1)}`).join("");
  const allTicks = xTicks(range, from, to);
  // Thin out labels on narrow screens so they don't collide (~36px per label).
  const tickEvery = Math.max(1, Math.ceil((allTicks.length * 36) / innerW));
  const ticks = allTicks.filter((_, i) => i % tickEvery === 0);

  // Every week touching the window (not used in the year view); x1/x2 are its edges cut to the plot area.
  const weeks: { start: number; x1: number; x2: number; avg: number | undefined }[] = [];
  for (let t = weekStart(from); range !== "year" && t < to; t = nextWeek(t)) {
    weeks.push({
      start: t,
      x1: Math.max(x(t), PAD.left),
      x2: Math.min(x(nextWeek(t)), PAD.left + innerW),
      avg: weekAvgs.get(t),
    });
  }

  function selectRange(r: Range) {
    setRange(r);
    setWin(centredOn(r, latest));
    setHover(null);
  }

  function step(n: number) {
    setHover(null);
    setWin(w => {
      const to = Math.min(w.to + n * SPAN[range], maxTo);
      return { from: to - SPAN[range], to };
    });
  }

  function hoverAt(e: React.PointerEvent<HTMLDivElement>) {
    if (!visible.length) return;
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    visible.forEach((p, i) => { if (Math.abs(x(p.t) - px) < Math.abs(x(visible[best].t) - px)) best = i; });
    setHover(best);
  }

  function touchesPoint(e: React.PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    return visible.some(p => Math.hypot(x(p.t) - px, y(p.w) - py) <= TOUCH_RADIUS);
  }

  // Drag horizontally to pan continuously through time. On touch, a drag that
  // starts on a point slides from point to point and the chart stays still.
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const touch = e.pointerType !== "mouse";
    const scrub = touch && touchesPoint(e);
    dragRef.current = { x: e.clientX, y: e.clientY, from, to, swiping: false, scrub };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!touch || scrub) hoverAt(e);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = dragRef.current;
    if (!d) { if (e.pointerType === "mouse") hoverAt(e); return; }
    if (d.scrub) { hoverAt(e); return; }
    const dx = e.clientX - d.x;
    if (!d.swiping && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(e.clientY - d.y)) {
      d.swiping = true;
      setDragging(true);
      setHover(null);
    }
    if (!d.swiping) { if (e.pointerType === "mouse") hoverAt(e); return; }
    const span = d.to - d.from;
    let dt = (-dx / innerW) * span;
    if (d.to + dt > maxTo) dt = maxTo - d.to;
    setWin({ from: d.from + dt, to: d.to + dt });
  }

  function endDrag(e: React.PointerEvent<HTMLDivElement>) {
    dragRef.current = null;
    setDragging(false);
    if (e.pointerType !== "mouse") setHover(null);
  }

  const tipHalf = range === "year" ? 125 : 60; // half the tooltip width, keeps it inside the card
  const hp = hover != null ? visible[hover] : null;

  return (
    <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm dark:shadow-none p-4 sm:p-6">
      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center justify-between sm:justify-start gap-1">
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label={`Previous ${range}`}
            className="rounded-md px-2 py-0.5 text-lg leading-none text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
          >
            ‹
          </button>
          <span className="flex-1 sm:flex-none sm:min-w-[11rem] text-center text-sm font-medium tabular-nums">
            {windowLabel(from, to)}
          </span>
          <button
            type="button"
            onClick={() => step(1)}
            disabled={atEnd}
            aria-label={`Next ${range}`}
            className="rounded-md px-2 py-0.5 text-lg leading-none text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            ›
          </button>
        </div>
        <div className="flex w-full sm:w-auto rounded-lg bg-zinc-100 dark:bg-zinc-800 p-0.5 text-xs">
          {RANGES.map(r => (
            <button
              key={r.key}
              type="button"
              onClick={() => selectRange(r.key)}
              className={`flex-1 sm:flex-none rounded-md px-3 py-1 transition-colors ${
                range === r.key
                  ? "bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-medium shadow-sm"
                  : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={boxRef}
        className={`mt-4 relative touch-pan-y select-none ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={e => { if (!dragRef.current) setHover(null); else if (e.pointerType === "mouse") endDrag(e); }}
      >
        <svg width={width} height={HEIGHT} className="block">
          <defs>
            <clipPath id="weight-plot">
              <rect x={PAD.left} y={0} width={innerW} height={HEIGHT - PAD.bottom + 4} />
            </clipPath>
          </defs>

          {yTicks.map(v => (
            <g key={v}>
              <line x1={PAD.left} x2={PAD.left + innerW} y1={y(v)} y2={y(v)} className="stroke-zinc-100 dark:stroke-zinc-800" />
              <text x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="fill-zinc-400 dark:fill-zinc-500 text-[11px] tabular-nums">
                {v}
              </text>
            </g>
          ))}
          {weeks.filter(wk => wk.start >= from).map(wk => (
            <line key={wk.start} x1={x(wk.start)} x2={x(wk.start)} y1={PAD.top - (range === "month" ? 0 : 18)} y2={PAD.top + innerH} className="stroke-zinc-300 dark:stroke-zinc-700" />
          ))}
          {ticks.map(tk => (
            <text key={tk.t} x={x(tk.t)} y={HEIGHT - 8} textAnchor="middle" className="fill-zinc-400 dark:fill-zinc-500 text-[11px]">
              {tk.label}
            </text>
          ))}

          <g clipPath="url(#weight-plot)">
            <path d={path} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="stroke-emerald-700 dark:stroke-emerald-500" />
            {visible.length <= 60 && drawn.map(p => (
              <circle key={p.id} cx={x(p.t)} cy={y(p.w)} r={range === "year" ? 2.5 : 3} className="fill-emerald-700 dark:fill-emerald-500" />
            ))}
            {weeks.map(wk => wk.avg != null && wk.x2 - wk.x1 > 2 && (
              <line key={wk.start} x1={wk.x1 + 1} x2={wk.x2 - 1} y1={y(wk.avg)} y2={y(wk.avg)} strokeWidth={2} className="stroke-amber-500 dark:stroke-amber-400" />
            ))}
          </g>
          {weeks.map(wk => wk.x2 - wk.x1 >= 30 && (
            <text key={wk.start} x={(wk.x1 + wk.x2) / 2} y={range === "month" ? HEIGHT - 8 : PAD.top - 9} textAnchor="middle" className="fill-zinc-500 dark:fill-zinc-400 text-[11px] tabular-nums">
              {wk.x2 - wk.x1 >= 56 ? "Week " : "W"}{weekNumber(wk.start)}
            </text>
          ))}

          {hp && (
            <g>
              <line x1={x(hp.t)} x2={x(hp.t)} y1={PAD.top} y2={PAD.top + innerH} className="stroke-zinc-300 dark:stroke-zinc-600" strokeDasharray="3 3" />
              <circle cx={x(hp.t)} cy={y(hp.w)} r={5} strokeWidth={2} className="fill-white dark:fill-zinc-900 stroke-emerald-700 dark:stroke-emerald-500" />
            </g>
          )}
        </svg>

        {!visible.length && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-zinc-400 dark:text-zinc-500">
            No entries in this period
          </div>
        )}

        {hp && (
          <div
            className="pointer-events-none absolute top-0 -translate-x-1/2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-2.5 py-1.5 text-xs shadow-sm whitespace-nowrap"
            style={{ left: Math.min(Math.max(x(hp.t), tipHalf), width - tipHalf) }}
          >
            <div className="font-semibold tabular-nums">{kgFormat.format(hp.w)} kg</div>
            <div className="text-zinc-400 dark:text-zinc-500">
              {range === "year"
                ? `Week ${weekNumber(weekStart(hp.t))} avg, ${windowLabel(weekStart(hp.t), nextWeek(weekStart(hp.t)))}`
                : new Date(hp.t).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </div>
            {range !== "year" && (
              <div className="text-amber-600 dark:text-amber-400 tabular-nums">
                Week avg {kgFormat.format(weekAvgs.get(weekStart(hp.t)) ?? hp.w)} kg
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
