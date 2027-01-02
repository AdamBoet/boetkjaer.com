import { type WeightEntry } from "./types";

// Monday 00:00 of the week containing `t`.
export function weekStart(t: number) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime();
}

export function nextWeek(start: number) {
  const d = new Date(start);
  d.setDate(d.getDate() + 7);
  return d.getTime();
}

// ISO week number (the Danish one) for a week starting Monday `start`:
// a week belongs to the year its Thursday falls in.
export function weekNumber(start: number) {
  const thu = new Date(start);
  thu.setDate(thu.getDate() + 3);
  const dayOfYear = Math.round((Date.UTC(thu.getFullYear(), thu.getMonth(), thu.getDate()) - Date.UTC(thu.getFullYear(), 0, 1)) / 864e5);
  return Math.floor(dayOfYear / 7) + 1;
}

// The last `count` finished calendar weeks, oldest first; null where nothing was logged.
// The running week is left out, so the numbers only change on Mondays.
export function finishedWeeks(entries: WeightEntry[], count: number, now = Date.now()) {
  const starts: number[] = [];
  let start = weekStart(now);
  for (let i = 0; i < count; i++) {
    start = weekStart(start - 1);
    starts.unshift(start);
  }
  return starts.map(s => {
    const end = nextWeek(s);
    const w = entries.filter(e => {
      const t = new Date(e.created_at).getTime();
      return t >= s && t < end;
    });
    const avg = w.length ? w.reduce((sum, e) => sum + e.weight_kg, 0) / w.length : null;
    return { start: s, avg, n: w.length };
  });
}
