"use client";

import { type WeightEntry } from "./types";
import { finishedWeeks, weekNumber } from "./weeks";

// Smaller changes than this (kg) are within normal day-to-day swings.
const SAME = 0.15;

const kgFormat = new Intl.NumberFormat("da-DK", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// Change between the averages of the last two finished weeks.
export default function ChangeStat({ entries }: { entries: WeightEntry[] }) {
  const [prev, last] = finishedWeeks(entries, 2);
  const change = prev.avg != null && last.avg != null ? last.avg - prev.avg : null;
  const same = change != null && Math.abs(change) < SAME;
  const color = change == null || same
    ? ""
    : change > 0 ? "text-green-600 dark:text-green-500" : "text-red-500 dark:text-red-400";
  const sign = change == null || Math.abs(change) < 0.05 ? "" : change > 0 ? "+" : "−";

  return (
    <div className="text-center px-1 sm:px-2">
      <p className="text-xs text-zinc-400 dark:text-zinc-500 mb-1 whitespace-nowrap">
        Week {weekNumber(prev.start)} → {weekNumber(last.start)}
      </p>
      <p className={`text-xl sm:text-3xl font-bold tabular-nums whitespace-nowrap ${color}`}>
        {change != null ? `${sign}${kgFormat.format(Math.abs(change))} kg` : "—"}
      </p>
    </div>
  );
}
