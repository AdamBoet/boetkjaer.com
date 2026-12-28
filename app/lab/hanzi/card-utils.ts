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

// How hard a studied card is, compared with the rest of its deck: forget rate
// + lapse count + short interval. rawDifficulty is the weighted sum (see
// FormulaInfo), the percentile its rank in the deck, 0 (easiest) .. 1 (hardest).
type Studied = { reps?: number | null; lapses?: number | null; interval?: number | null };

function rawDifficulty(card: Studied, maxLapses: number): number {
  const lapses = card.lapses ?? 0;
  return (
    (lapses / Math.max(card.reps ?? 0, 1)) * 0.45 +
    (lapses / Math.max(maxLapses, lapses)) * 0.2 +
    (1 - Math.min(card.interval ?? 0, 90) / 90) * 0.35
  );
}

const isStudied = (c: Studied) => (c.reps ?? 0) > 0 && c.interval != null && c.lapses != null;
const highestLapses = (cards: Studied[]) => cards.reduce((max, c) => Math.max(max, c.lapses ?? 0), 1);

export function difficultyScores<T extends Studied, K>(cards: T[], key: (card: T) => K): Map<K, { raw: number; percentile: number }> {
  const studied = cards.filter(isStudied);
  const maxLapses = highestLapses(studied);
  const ordered = studied.map((c) => ({ key: key(c), raw: rawDifficulty(c, maxLapses) })).sort((a, b) => a.raw - b.raw);
  return new Map(ordered.map(({ key, raw }, i) => [key, { raw, percentile: ordered.length > 1 ? i / (ordered.length - 1) : 0.5 }]));
}

// The percentile any card stats would have in this deck, including stats a
// card doesn't have yet (what a grade would lead to).
export function difficultyRanker(cards: Studied[]): (card: Studied) => number {
  const studied = cards.filter(isStudied);
  const maxLapses = highestLapses(studied);
  const sorted = studied.map((c) => rawDifficulty(c, maxLapses)).sort((a, b) => a - b);
  return (card) => {
    if (sorted.length < 2) return 0.5;
    const raw = rawDifficulty(card, maxLapses);
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (sorted[mid] < raw) low = mid + 1;
      else high = mid;
    }
    return Math.min(1, low / (sorted.length - 1));
  };
}

// The word and colour that go with a percentile: green (easy) .. red (hard).
export function difficultyLabel(percentile: number): string {
  return percentile < 0.25 ? "Easy" : percentile < 0.5 ? "Average" : percentile < 0.75 ? "Hard" : "Very hard";
}
export function difficultyHue(percentile: number): number {
  return Math.round(120 * (1 - percentile));
}
