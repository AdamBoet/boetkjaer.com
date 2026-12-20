// The flashcard "day" starts at 02:00 local time, not midnight, so studying
// a little past 00:00 still counts as the evening before: no fresh new-card
// allowance, no reshuffled order, no cards falling due mid-session. Every
// "what is today" question in the flashcard code goes through these helpers.
export const DAY_START_HOUR = 2;

// The calendar date of the study day a moment belongs to. Shifting the
// moment back by DAY_START_HOUR makes 00:00–01:59 land on the previous date.
function studyDate(t: number = Date.now()): Date {
  return new Date(t - DAY_START_HOUR * 3600_000);
}

// Key for "same study day" comparisons and per-day storage (session order,
// cached counts, the daily shuffle).
export function studyDayKey(t: number = Date.now()): string {
  return studyDate(t).toDateString();
}

// The moment the current study day began (today's 02:00, or yesterday's if
// it's not 02:00 yet).
export function studyDayStart(): Date {
  const d = studyDate();
  d.setHours(DAY_START_HOUR, 0, 0, 0);
  return d;
}

// Days until a review card is due (negative = overdue), counted in study
// days: both the last review and now are mapped to their study day first.
export function cardDueDiff(card: { mod?: number | null; interval?: number | null }): number | null {
  if (!card.mod || !card.interval) return null;
  const r = studyDate(card.mod * 1000);
  const dueDay = new Date(r.getFullYear(), r.getMonth(), r.getDate() + card.interval);
  const t = studyDate();
  const todayDay = new Date(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((dueDay.getTime() - todayDay.getTime()) / 86400000);
}
