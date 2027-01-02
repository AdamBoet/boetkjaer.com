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

// Sort order for which due cards come first when a deck has more than its daily
// limit, due today and overdue alike:
// 1. Cards with a gap of 1-2 days: just forgotten (or brand new), they only
//    stick when they come back on time. The longest wait for its gap goes first.
// 2. The rest by difficulty, hardest first: the ones that keep being forgotten.
// Easy cards wait until there is room. mandarin-pipeline/daily_refresh.py has
// the same order (within_daily_limit); change both.
const SHORT_GAP = 2;

type Waiting = { diff: number | null; interval?: number | null; difficulty?: number | null };

export function mostUrgentFirst(a: Waiting, b: Waiting): number {
  const gap = (c: Waiting) => Math.max(1, c.interval ?? 1);
  const late = (c: Waiting) => -(c.diff ?? 0) / gap(c);
  const short = (c: Waiting) => gap(c) <= SHORT_GAP;
  if (short(a) !== short(b)) return short(a) ? -1 : 1;
  const hardest = difficultyScore(b) - difficultyScore(a);
  const longestWait = late(b) - late(a) || gap(a) - gap(b);
  return short(a) ? longestWait || hardest : hardest || longestWait;
}

// How hard a card is, 0 (memorized) .. 1 (hardest). A running score, saved with
// the card: every grade moves it on from where it was, so it remembers which
// buttons were pressed. scripts/backfill-difficulty.mts rebuilds it from the
// review log with the same function.
export const START_DIFFICULTY = 0.25;
const KEEPS = { hard: 0.97, good: 0.9, easy: 0.75 }; // share of the score left after a grade
const MIN_WEIGHT = 0.2; // of a remembered review minutes or a day after the last
const CLEAN_BONUS = 2; // extra weight of a remembered review on a card that is (almost) never forgotten
// Momentum: remembered reviews in a row push it up (Easy most), forgotten ones
// in a row push it below 0. Every whole step up doubles what the next
// remembered review counts; every step down makes the next Again 1.5x worse.
const MOMENTUM = { hard: 0.05, good: 0.15, easy: 1 };
const MAX_UP = 3;
const MAX_DOWN = 2;
const LAPSE = 0.13; // share of the way to 1 a forgotten review adds

type Studied = { reps?: number | null; lapses?: number | null; interval?: number | null; type?: number | null; difficulty?: number | null; momentum?: number | null };

export function difficultyScore(card: Studied): number {
  return card.difficulty ?? START_DIFFICULTY;
}

export function nextDifficulty(card: Studied, grade: "again" | "hard" | "good" | "easy"): number {
  const d = difficultyScore(card);
  if (card.type !== 2) {
    // Learning and relearning repeat a card within minutes: failing again
    // there says nothing new, and passing only counts for a little.
    return grade === "good" || grade === "easy" ? d * KEEPS[grade] ** MIN_WEIGHT : d;
  }
  const reps = card.reps ?? 0;
  const lapses = card.lapses ?? 0;
  const remembered = Math.max(0, reps - lapses);
  const forgetRate = lapses / Math.max(reps, 1);
  if (grade === "again") {
    // Raises a card with many reviews and few lapses by less. A quarter or
    // more forgotten gets no such protection.
    const known = (remembered / (remembered + 8)) * Math.max(0, 1 - forgetRate / 0.25);
    const inARow = 1.5 ** Math.min(Math.max(0, -(card.momentum ?? 0)), MAX_DOWN);
    return d + (1 - d) * LAPSE * inARow * (1 - 0.6 * known);
  }
  // Remembering after a long interval says more than after a short one.
  const weight = MIN_WEIGHT + 0.6 * (Math.max(0, card.interval ?? 0) / 30) ** 0.7;
  // A clean record makes every remembered review count more: full bonus when
  // never forgotten, none from 10% forgotten.
  const clean = 1 + CLEAN_BONUS * (remembered / (remembered + 3)) * Math.max(0, 1 - forgetRate / 0.1);
  const inARow = 2 ** Math.min(Math.max(0, card.momentum ?? 0), MAX_UP);
  return d * KEEPS[grade] ** (weight * clean * inARow);
}

// Learning and relearning steps don't count.
export function nextMomentum(card: Studied, grade: "again" | "hard" | "good" | "easy"): number {
  const m = card.momentum ?? 0;
  if (card.type !== 2) return m;
  return grade === "again" ? Math.min(m, 0) - 1 : Math.max(m, 0) + MOMENTUM[grade];
}

export function difficultyScores<T extends Studied, K>(cards: T[], key: (card: T) => K): Map<K, number> {
  return new Map(cards.filter((c) => (c.reps ?? 0) > 0).map((c) => [key(c), difficultyScore(c)]));
}

// 100 = every card is at difficulty 0. Null without any studied cards.
export function masteryOf(scores: Map<unknown, number>): number | null {
  if (scores.size === 0) return null;
  return Math.round((1 - [...scores.values()].reduce((sum, s) => sum + s, 0) / scores.size) * 100);
}

// From this score a card counts as difficult and is marked in review.
export const DIFFICULT_FROM = 0.5;

export function difficultyLabel(score: number): string {
  return score < 0.2 ? "Easy" : score < 0.35 ? "Average" : score < DIFFICULT_FROM ? "Hard" : "Very hard";
}

// Green (easy) .. red. Fully red from 60: hardly any card scores higher.
export function difficultyHue(score: number): number {
  return Math.round(120 * (1 - Math.min(score / 0.6, 1)));
}
