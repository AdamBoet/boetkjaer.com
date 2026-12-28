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

// How hard a card is, 0 (easiest) .. 1 (hardest), from its own history only:
//   40%  how often it is forgotten (30% of reviews or more counts in full),
//        with 5 extra remembered reviews so one lapse weighs less on a new card
//   20%  how many times it was forgotten in total (20 or more counts in full)
//   40%  how short its interval is. Logarithmic, so every time the interval
//        grows the score takes a similar step down, from 1 to 2 days as well as
//        from 30 to 60, until it reaches 0 at 90 days.
// A good track record (many reviews, few lapses) shrinks that last part a lot, so
// forgetting a well-known card once only raises its score a little.
type Studied = { reps?: number | null; lapses?: number | null; interval?: number | null; type?: number | null };

export function difficultyScore(card: Studied): number {
  const reps = Math.max(card.reps ?? 0, 1);
  const lapses = card.lapses ?? 0;
  // In (re)learning there is no interval in days; the stored one is outdated.
  const interval = card.type === 1 || card.type === 3 ? 0 : card.interval ?? 0;
  const forgetRate = lapses / (reps + 5);
  const trackRecord = Math.max(0, 1 - forgetRate / 0.25) * (reps / (reps + 5));
  const shortInterval = Math.max(0, 1 - Math.log(1 + interval) / Math.log(91));
  return (
    0.4 * Math.min(forgetRate / 0.3, 1) +
    0.2 * Math.min(lapses / 20, 1) +
    0.4 * shortInterval * (1 - trackRecord) ** 3
  );
}

export function difficultyScores<T extends Studied, K>(cards: T[], key: (card: T) => K): Map<K, number> {
  return new Map(
    cards.filter((c) => (c.reps ?? 0) > 0 && c.interval != null && c.lapses != null).map((c) => [key(c), difficultyScore(c)])
  );
}

// 100 = every card is at difficulty 0. Null without any studied cards.
export function masteryOf(scores: Map<unknown, number>): number | null {
  if (scores.size === 0) return null;
  return Math.round((1 - [...scores.values()].reduce((sum, s) => sum + s, 0) / scores.size) * 100);
}

export function difficultyLabel(score: number): string {
  return score < 0.15 ? "Easy" : score < 0.3 ? "Average" : score < 0.45 ? "Hard" : "Very hard";
}

// Green (easy) .. red. Fully red from 60: hardly any card scores higher.
export function difficultyHue(score: number): number {
  return Math.round(120 * (1 - Math.min(score / 0.6, 1)));
}
