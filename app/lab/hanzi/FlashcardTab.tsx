"use client";

import { useIsAdmin } from "@/app/components/UserContext";
import { decksFor } from "@/lib/decks";
import type { RecentReviews } from "@/lib/review-log";
import { useMemo, useRef, useState, useEffect, useLayoutEffect, type RefObject } from "react";
import { type HanziCard } from "./CharacterGrid";
import { DIFFICULT_FROM, cardDueDiff, difficultyHue, difficultyScore, mostUrgentFirst, nextDifficulty, nextMomentum, studyDayKey, studyDayStart } from "./card-utils";
import { type Hsk3Coverage, type Hsk3Word } from "./Hsk3Grid";
import { LEVELS } from "./hsk3-levels";
import HanziWritingBox from "./HanziWritingBox";
import FireFrame from "./FireFrame";
import { preloadStrokeData } from "./stroke-data";
import { TrackpadModeProvider, useTrackpadModeContext } from "./TrackpadModeContext";
import { hotkeyAction } from "./hotkeys";
import { GridPrefProvider, useGridPref } from "./GridPrefContext";
import ScreenshotUploadButton from "./ScreenshotUploadButton";
import { ClickableHanziWord, ComponentsLine, fetchWordSegments } from "./WordLookup";

export interface WordPhrase {
  note_id: number;
  source: "random_words" | "idioms";
  word: string;
  pinyin: string | null;
  meaning: string | null;
  // idioms only — "saying" (谚语) or "idiom" (成语).
  category?: "saying" | "idiom" | null;
  example?: string | null;
  example_pinyin?: string | null;
  example_meaning?: string | null;
  example_audio_url?: string | null;
  picture_url?: string | null;
  interval?: number;
  reps?: number;
  lapses?: number;
  factor?: number;
  queue?: number;
  due?: number;
  type?: number;
  learning_step?: number | null;
  mod?: number | null;
  difficulty?: number | null; // 0..1, see card-utils
  momentum?: number | null;
}

export type DeckKey = "hanzi" | "hsk3" | "random_words" | "idioms";
export type AnyCard = HanziCard | Hsk3Word | WordPhrase;

export const DECK_LABELS: Record<DeckKey, string> = {
  hanzi: "汉字 writing",
  hsk3: "HSK 3.0",
  random_words: "Random words",
  idioms: "中文的谚语/成语",
};

const DEFAULT_MAX_REVIEWS = 9999;
const DEFAULT_NEW_CARDS = 5;

function maxReviewsKey(deck: DeckKey) {
  return `flashcard_max_reviews_${deck}`;
}

function newCardsKey(deck: DeckKey) {
  return `flashcard_new_cards_${deck}`;
}

function loadMaxReviews(deck: DeckKey): number {
  if (typeof window === "undefined") return DEFAULT_MAX_REVIEWS;
  const stored = localStorage.getItem(maxReviewsKey(deck));
  const n = stored ? parseInt(stored, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_REVIEWS;
}

export function loadNewCards(deck: DeckKey): number {
  if (typeof window === "undefined") return DEFAULT_NEW_CARDS;
  const stored = localStorage.getItem(newCardsKey(deck));
  const n = stored ? parseInt(stored, 10) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_NEW_CARDS;
}

// Generation settings for the local daily_refresh.py cron — hanzi gets a
// word count (its daily practice-word list), the other three decks get a
// sentence length cap; all four share a voice choice. Read by the Python
// script directly from Supabase, not by anything in this app at runtime.
const DEFAULT_WORD_COUNT = 3;
const DEFAULT_SENTENCE_MAX_CHARS = 12;
const DEFAULT_VOICE = "zm_yunxi";

function wordCountKey(deck: DeckKey) {
  return `flashcard_word_count_${deck}`;
}

function sentenceMaxCharsKey(deck: DeckKey) {
  return `flashcard_sentence_max_chars_${deck}`;
}

function voiceKey(deck: DeckKey) {
  return `flashcard_voice_${deck}`;
}

function loadWordCount(deck: DeckKey): number {
  if (typeof window === "undefined") return DEFAULT_WORD_COUNT;
  const stored = localStorage.getItem(wordCountKey(deck));
  const n = stored ? parseInt(stored, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_WORD_COUNT;
}

function loadSentenceMaxChars(deck: DeckKey): number {
  if (typeof window === "undefined") return DEFAULT_SENTENCE_MAX_CHARS;
  const stored = localStorage.getItem(sentenceMaxCharsKey(deck));
  const n = stored ? parseInt(stored, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_SENTENCE_MAX_CHARS;
}

function loadVoice(deck: DeckKey): string {
  if (typeof window === "undefined") return DEFAULT_VOICE;
  return localStorage.getItem(voiceKey(deck)) || DEFAULT_VOICE;
}

export interface DueCard {
  id: string;
  dbId: number | string; // note_id (hanzi) or word (hsk3) — the actual DB key
  source: DeckKey;
  front: string;
  sub: string; // pinyin/pronunciation
  back: string; // meaning/definition
  dueDiff: number | null; // null for cards that have never been studied
  isNew: boolean;
  interval: number;
  factor: number;
  reps: number;
  lapses: number;
  difficulty: number | null; // 0..1, null before the first review (see card-utils)
  momentum: number; // see card-utils
  type: number; // 0=new, 1=learning, 2=review, 3=relearning
  learningStep: number | null; // index into LEARNING_STEPS_MIN/RELEARNING_STEPS_MIN
  due: number | null; // epoch seconds; only meaningful while type is 1 or 3
  components?: string; // hanzi only — radical breakdown
  examples?: string; // hanzi only — usage examples per pronunciation (superseded by dailyWords for display)
  dailyWords?: string; // hanzi only — 3 randomly-picked example words, refreshed daily
  dailyWordsAudioUrl?: string | null;
  sentence?: string; // hsk3 + wp (random_words/idioms) — example sentence
  sentencePinyin?: string;
  sentenceMeaning?: string;
  sentenceAudioUrl?: string | null; // hsk3 + wp
  pictureUrl?: string | null; // hanzi + wp only
  rank?: number; // hanzi only — frequency rank (lower = more common)
  category?: "saying" | "idiom" | null; // idioms only
  levelLabel?: string; // hsk3 only — e.g. "HSK 3"
}

type Grade = "again" | "hard" | "good" | "easy";

const MIN_FACTOR = 1300;
const DEFAULT_FACTOR = 2500;

// Default scheduling: new cards step through
// 1m then 10m before graduating; a lapsed review card relearns via a single
// 10m step; graduating lands you at 1 day, Easy skips straight to 4 days,
// and a lapse's minimum post-relearn interval is 1 day (0% of the old one).
const LEARNING_STEPS_MIN = [1, 10];
const RELEARNING_STEPS_MIN = [10];
const GRADUATE_INTERVAL_DAYS = 1;
const EASY_INTERVAL_DAYS = 4;
const LAPSE_MIN_INTERVAL_DAYS = 1;

// Optional review timer: flipping a card after it runs out only allows
// Again, and that Again always comes back in FORCED_AGAIN_MIN — even for
// new/learning cards, whose normal Again step is shorter.
const TIMER_MS = 10_000;
const FORCED_AGAIN_MIN = 10;

interface ScheduleResult {
  interval: number; // days — only meaningful when dueInMin is null (graduated)
  factor: number;
  type: number;
  learningStep: number | null;
  dueInMin: number | null; // minutes from now; null means graduated to day-based scheduling
}

// A per-card state machine rather than a flat SM-2 formula:
// new/learning cards step through LEARNING_STEPS_MIN (Again restarts at
// step 0, Hard shows the average of the current+next step, Good advances a
// step or graduates on the last one, Easy always skips straight to the easy
// interval); a review card that lapses (Again) drops into relearning via
// RELEARNING_STEPS_MIN before returning to day-based review scheduling.
function scheduleCard(
  card: { interval: number; factor: number; reps: number; type: number; learningStep: number | null },
  grade: Grade
): ScheduleResult {
  const { interval, factor, learningStep } = card;
  const isNewCard = (card.reps ?? 0) === 0;
  const isLearningPhase = !isNewCard && card.type === 1;
  const isRelearningPhase = !isNewCard && card.type === 3;

  if (isNewCard || isLearningPhase) {
    const steps = LEARNING_STEPS_MIN;
    const stepIndex = isLearningPhase ? learningStep ?? 0 : 0;
    switch (grade) {
      case "again":
        return { interval: 0, factor, type: 1, learningStep: 0, dueInMin: steps[0] };
      case "hard": {
        const nextIdx = Math.min(stepIndex + 1, steps.length - 1);
        const avgMin = (steps[stepIndex] + steps[nextIdx]) / 2;
        return { interval: 0, factor: Math.max(MIN_FACTOR, factor - 150), type: 1, learningStep: stepIndex, dueInMin: avgMin };
      }
      case "good": {
        const nextIdx = stepIndex + 1;
        if (nextIdx >= steps.length) {
          return { interval: GRADUATE_INTERVAL_DAYS, factor, type: 2, learningStep: null, dueInMin: null };
        }
        return { interval: 0, factor, type: 1, learningStep: nextIdx, dueInMin: steps[nextIdx] };
      }
      case "easy":
        return { interval: EASY_INTERVAL_DAYS, factor: factor + 150, type: 2, learningStep: null, dueInMin: null };
    }
  }

  if (isRelearningPhase) {
    const steps = RELEARNING_STEPS_MIN;
    const stepIndex = learningStep ?? 0;
    switch (grade) {
      case "again":
        // Only the lapse itself lowers the ease (review stage,
        // below), not repeating the card until it sticks.
        return { interval: 0, factor, type: 3, learningStep: 0, dueInMin: steps[0] };
      case "hard":
        return { interval: 0, factor, type: 3, learningStep: stepIndex, dueInMin: steps[stepIndex] * 1.5 };
      case "good": {
        const nextIdx = stepIndex + 1;
        if (nextIdx >= steps.length) {
          return { interval: LAPSE_MIN_INTERVAL_DAYS, factor, type: 2, learningStep: null, dueInMin: null };
        }
        return { interval: 0, factor, type: 3, learningStep: nextIdx, dueInMin: steps[nextIdx] };
      }
      case "easy":
        return {
          interval: Math.max(LAPSE_MIN_INTERVAL_DAYS, Math.round(LAPSE_MIN_INTERVAL_DAYS * (factor / 1000) * 1.3)),
          factor: factor + 150,
          type: 2,
          learningStep: null,
          dueInMin: null,
        };
    }
  }

  // Review stage (graduated, type 2). Hard/Good/Easy's multipliers (1.2x,
  // factor/1000x, factor/1000*1.3x) are already ranked hard < good < easy
  // before rounding, but rounding each independently can still collide two
  // of them onto the same day count once `factor` has drifted down near its
  // floor (e.g. interval=4 -> hard 4.8->5, good 5.2->5). Round all three
  // together and force each to be strictly more than the last, so the
  // buttons never show — or schedule — the same interval.
  if (grade === "again") {
    return { interval, factor: Math.max(MIN_FACTOR, factor - 200), type: 3, learningStep: 0, dueInMin: RELEARNING_STEPS_MIN[0] };
  }
  const hardDays = Math.max(1, Math.round(interval * 1.2));
  const goodDays = Math.max(hardDays + 1, Math.round(interval * (factor / 1000)));
  const easyDays = Math.max(goodDays + 1, Math.round(interval * (factor / 1000) * 1.3));
  switch (grade) {
    case "hard":
      return { interval: hardDays, factor: Math.max(MIN_FACTOR, factor - 150), type: 2, learningStep: null, dueInMin: null };
    case "good":
      return { interval: goodDays, factor, type: 2, learningStep: null, dueInMin: null };
    case "easy":
      return { interval: easyDays, factor: factor + 150, type: 2, learningStep: null, dueInMin: null };
  }
}

export function formatInterval(days: number): string {
  if (days <= 0) return "<10m";
  if (days < 30) return `${days}d`;
  if (days < 365) return `${(days / 30).toFixed(1)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}

// The text above the writing box gets a fixed height and sits at the bottom of
// it, so the box is in the same spot on every hanzi card, before and after the
// flip, however much text the card has. Measured from the screen, not from the
// space left over, because the buttons below change height on the flip. Higher
// up on a phone, where the examples under the box need the room.
const ABOVE_BOX = "flex flex-col items-center justify-end h-[max(4.75rem,calc(50svh-20.5rem))] md:h-[max(5.75rem,calc(50svh-16.5rem))]";

// On a difficult card the text above the box sits higher, clear of the flames
// (FireFrame), and stays there when they go out. Relative, so the box itself is
// where it is on every other card.
const ABOVE_FIRE = "relative z-10 -top-9";

// The difficulty score in review (see card-utils), and what each button would do
// to it. Can be turned off in the review menu, remembered on this device.
const SHOW_DIFFICULTY_KEY = "flashcardShowDifficulty";

// Review and lapse counts after a grade. Again and Hard while relearning only
// repeat the card in the same session, so they don't count as reviews.
function countsAfter(card: { reps: number; lapses: number; type: number }, grade: Grade): { reps: number; lapses: number } {
  const repeat = card.type === 3 && (grade === "again" || grade === "hard");
  const lapse = card.type === 2 && grade === "again";
  return { reps: card.reps + (repeat ? 0 : 1), lapses: card.lapses + (lapse ? 1 : 0) };
}

// How many points (of 100) a grade adds to the difficulty score.
function difficultyChange(card: DueCard, grade: Grade): number {
  return (nextDifficulty(card, grade) - difficultyScore(card)) * 100;
}

// Red when the card gets harder, green when easier. One decimal, so Good
// and Easy don't look the same when they are close.
function DifficultyChange({ change: exact }: { change: number }) {
  const change = Math.round(exact * 10) / 10;
  return (
    <span className={`tabular-nums ${change > 0 ? "text-red-600 dark:text-red-400" : change < 0 ? "text-emerald-600 dark:text-emerald-500" : "text-zinc-400 dark:text-zinc-500"}`}>
      {change > 0 ? `+${change.toFixed(1)}` : change < 0 ? `−${(-change).toFixed(1)}` : "0"}
    </span>
  );
}

function formatMinutes(min: number): string {
  if (min < 60) return `${Math.round(min)}m`;
  if (min < 1440) return `${Math.round(min / 60)}h`;
  return `${Math.round(min / 1440)}d`;
}

function previewLabel(card: { interval: number; factor: number; reps: number; type: number; learningStep: number | null }, grade: Grade): string {
  const result = scheduleCard(card, grade);
  return result.dueInMin != null ? formatMinutes(result.dueInMin) : formatInterval(result.interval);
}

export async function gradeCard(source: DeckKey, dbId: number | string, updates: Record<string, unknown>) {
  const res = await fetch("/api/grade-card", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, id: dbId, updates }),
  });
  if (!res.ok) {
    const { error } = await res.json();
    throw new Error(error ?? "Failed to save grade");
  }
}

const GRADE_TO_EASE: Record<Grade, number> = { again: 1, hard: 2, good: 3, easy: 4 };
const MAX_LOGGED_TIME_MS = 60000;

// Logs a single review to review_log, which the Statistics tab's
// calendar/hourly/answer-button charts are built from. Fire-and-forget:
// a failure here shouldn't block grading, since the scheduling update
// (gradeCard above) is the part that actually matters for what card you
// see next.
function logReview(
  card: { source: DeckKey; dbId: number | string; interval: number; reps: number; type: number },
  grade: Grade,
  result: { interval: number; factor: number },
  shownAt: number
): number {
  const isNewCard = (card.reps ?? 0) === 0;
  const isLearningPhase = !isNewCard && card.type === 1;
  const isRelearningPhase = !isNewCard && card.type === 3;
  const reviewType = isNewCard || isLearningPhase ? 0 : isRelearningPhase ? 2 : 1;
  const now = Date.now();

  fetch("/api/review-log-sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rows: [
        {
          source: card.source,
          db_id: String(card.dbId),
          review_id: now,
          ease: GRADE_TO_EASE[grade],
          interval: result.interval,
          last_interval: card.interval,
          factor: result.factor,
          time_taken_ms: Math.min(MAX_LOGGED_TIME_MS, now - shownAt),
          review_type: reviewType,
          reviewed_at: new Date(now).toISOString(),
        },
      ],
    }),
  }).catch(() => {});

  return now; // the review_id, so an undo can delete this exact row
}

// Undo needs to remove the review_log row logReview just wrote, not just
// revert the card's scheduling — otherwise a card you un-grade still shows
// up in the Statistics charts as if you'd actually reviewed it.
function deleteReviewLog(source: DeckKey, dbId: number | string, reviewId: number) {
  fetch("/api/review-log-sync", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source, db_id: String(dbId), review_id: reviewId }),
  }).catch(() => {});
}

// Decks whose overview screen has a screenshot upload button.
const UPLOAD_DECKS = ["random_words", "idioms"] as const;
type UploadDeck = (typeof UPLOAD_DECKS)[number];
const hasUploads = (key: DeckKey): key is UploadDeck => (UPLOAD_DECKS as readonly DeckKey[]).includes(key);

function reviewedIn(reviewed: Set<string>, deck: DeckKey): number {
  return [...reviewed].filter((k) => k.startsWith(`${deck}:`)).length;
}

interface DeckCounts {
  key: DeckKey;
  label: string;
  // null until `mounted` — these depend on a per-device localStorage cap
  // that isn't known during SSR/the hydration render, and guessing with a
  // hard-coded default was itself the bug: it visibly flashed whenever a
  // user's real setting differed from that default. No number at all for
  // one frame reads as "still loading," not as a wrong answer. newCount also
  // waits for today's already-introduced count (see newTodayKnown), and so
  // does dueCount in a deck with a review limit.
  newCount: number | null;
  learnCount: number;
  dueCount: number | null;
  overLimit: boolean; // more cards are due than today's review limit lets through
}

function dueDiffFrom(card: { mod?: number | null; interval?: number }): number | null {
  return cardDueDiff(card as HanziCard);
}

// "Due today or overdue" for the actual review queue — review-stage (type 2)
// cards only; learning/relearning cards always queue immediately (see
// buildQueue), ordered by their step interval rather than gated by it.
function isDueForReview(reps: number | undefined, dueDiff: number | null) {
  return (reps ?? 0) > 0 && dueDiff !== null && dueDiff <= 0;
}

// Type 1 = learning, type 3 = relearning.
export function isLearning(type: number | undefined) {
  return type === 1 || type === 3;
}

export function isNeverStudied(reps: number | undefined) {
  return (reps ?? 0) === 0;
}

export function toDueCard(key: DeckKey, card: AnyCard, dueDiff: number | null, isNew: boolean): DueCard {
  const stats = {
    interval: card.interval ?? 0,
    factor: card.factor ?? DEFAULT_FACTOR,
    reps: card.reps ?? 0,
    lapses: card.lapses ?? 0,
    difficulty: card.difficulty ?? null,
    momentum: card.momentum ?? 0,
    type: card.type ?? 0,
    learningStep: card.learning_step ?? null,
    due: card.due ?? null,
  };
  if (key === "hanzi") {
    const c = card as HanziCard;
    return {
      id: `hanzi-${c.note_id}`, dbId: c.note_id, source: "hanzi", front: c.character, sub: c.pronunciation, back: c.front, dueDiff, isNew, ...stats,
      components: c.components, examples: c.examples, pictureUrl: c.picture_url, rank: c.rank,
      dailyWords: c.daily_words ?? undefined, dailyWordsAudioUrl: c.daily_words_audio_url,
    };
  }
  if (key === "hsk3") {
    const w = card as Hsk3Word;
    return {
      id: `hsk3-${w.word}`, dbId: w.word, source: "hsk3", front: w.word, sub: w.pinyin ?? "", back: w.meaning ?? "", dueDiff, isNew, ...stats,
      sentence: w.sentence, sentencePinyin: w.sentence_pinyin, sentenceMeaning: w.sentence_meaning,
      sentenceAudioUrl: w.sentence_audio_url, levelLabel: w.levelLabel,
    };
  }
  const p = card as WordPhrase;
  return {
    id: `wp-${p.note_id}`, dbId: p.note_id, source: p.source, front: p.word, sub: p.pinyin ?? "", back: p.meaning ?? "", dueDiff, isNew, ...stats,
    sentence: p.example ?? undefined, sentencePinyin: p.example_pinyin ?? undefined, sentenceMeaning: p.example_meaning ?? undefined,
    sentenceAudioUrl: p.example_audio_url,
    pictureUrl: p.picture_url, category: p.category,
  };
}

// Hanzi cards' `back` field (the DB's `front` column) is formatted as
// "romanization (meaning)" — e.g. "gui (to return; to belong to)", per
// docs/reference.md's card layout. Swaps the toneless romanization out for
// proper pinyin+number (already available separately as `sub`), keeping the
// "(meaning)" parenthetical as-is — including multi-pronunciation cards
// where both `sub` and `back` list readings "/"-separated in the same order.
function pinyinFrontHeadline(sub: string, back: string): string {
  const subGroups = sub.split(" / ");
  const backGroups = back.split(" / ");
  // Multiple distinct pronunciations pair 1:1 with their own meaning group
  // (e.g. "lè, le4 / lēi, lei1" + "le (to force) / lei (to strap)") — each
  // reading needs its own parenthetical, not one appended after all of them.
  // Guard against the same-romanization-collision format's single merged
  // parenthetical (e.g. "hao (good; okay / to like)") accidentally matching
  // this split too — its " / " sits *inside* the parens, so at least one
  // resulting group won't be a complete "(...)" unit on its own.
  const backGroupsComplete = backGroups.every((g) => g.includes("(") && g.includes(")"));
  if (subGroups.length === backGroups.length && subGroups.length > 1 && backGroupsComplete) {
    return subGroups
      .map((s, i) => {
        const parenIdx = backGroups[i].indexOf("(");
        return parenIdx === -1 ? s : `${s} ${backGroups[i].slice(parenIdx)}`;
      })
      .join(" / ");
  }
  const parenIdx = back.indexOf("(");
  if (parenIdx === -1) return sub || back;
  return `${sub} ${back.slice(parenIdx)}`;
}

// Spreads new cards evenly through `list`: 5 new among 180 reviews come up
// after every 30th review. Random slots used to bunch them up (4 of 5 in the
// first quarter of a session). Which new card takes which spot follows
// fixedPosition, so it's fully deterministic: the same on every load that day.
// The last few cards of the session never hold a new card, so one can't be
// the final card, graded once with nothing after it to reinforce it.
function spreadEvenly(list: DueCard[], newOnes: DueCard[]): DueCard[] {
  if (newOnes.length === 0) return list;
  const sorted = [...newOnes].sort((a, b) => fixedPosition(a.id) - fixedPosition(b.id));
  const lastSpot = list.length - Math.min(3, Math.floor(list.length / 2));
  const out: DueCard[] = [];
  let taken = 0;
  sorted.forEach((card, i) => {
    const at = Math.min(lastSpot, Math.round(((i + 1) * list.length) / (sorted.length + 1)));
    out.push(...list.slice(taken, at), card);
    taken = at;
  });
  return [...out, ...list.slice(taken)];
}

// The first queue of the day is saved (see /api/session-order) and every
// later rebuild that day keeps those cards in the saved order, so leaving
// mid-session and coming back resumes exactly where it was: graded cards
// are simply gone. Anything not in the saved order is merged in: a card that
// became due since goes up front, extra new cards are spread through the rest.
function applySavedOrder(queue: DueCard[], savedIds: string[]): DueCard[] {
  const rank = new Map(savedIds.map((id, i) => [id, i]));
  const saved = queue.filter((c) => rank.has(c.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const unsaved = queue.filter((c) => !rank.has(c.id));
  return [
    ...unsaved.filter((c) => !c.isNew),
    ...spreadEvenly(saved, unsaved.filter((c) => c.isNew)),
  ];
}

// Each card's place in today's review order: a hash of its stable id plus
// today's date. Random with respect to frequency rank / HSK level / the word
// itself, fixed for the whole day (every reload gives the same order), and
// reshuffled the next day so the deck never comes up in the same order
// twice. Needs no stored column: a newly created card gets its slot
// automatically. Fetch order used to leak through instead: rarest hanzi and
// highest HSK levels always came last, when tired, so they lapsed, came due
// again the next day, and landed at the end again.
function fixedPosition(id: string): number {
  const key = `${studyDayKey()}|${id}`;
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // murmur3 finalizer: FNV alone barely mixes ids that differ only in the
  // last digit (hanzi--501, hanzi--502…), which would keep them clustered.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// Which new cards come today still follows fetch order (rank/frequency for
// hanzi, which is intentional); due cards sit in their fixedPosition order,
// with the new ones spread evenly between them (see spreadEvenly). Each list is
// capped at `reviewsLimit`/`newCardsLimit` first; for due cards the just
// forgotten and the hardest make the cut (see mostUrgentFirst). Learning cards always come:
// today's limit already counted them when they were reviewed. Fully deterministic, so
// re-entering the same deck without grading anything gives the same session
// back.
// Learning/relearning cards use a real epoch-seconds `due` timestamp,
// not a day count.
function isLearningCardDue(due: number | null | undefined) {
  return due != null && due <= Math.floor(Date.now() / 1000);
}

function buildQueue(
  items: { key: DeckKey; card: AnyCard }[],
  reviewsLimit: number,
  newCardsLimit: number
): { queue: DueCard[]; pending: { card: DueCard; dueAt: number }[] } {
  const due: { card: DueCard; diff: number | null; interval?: number | null; difficulty?: number | null }[] = [];
  const newOnes: DueCard[] = [];
  const learning: DueCard[] = [];
  const pending: { card: DueCard; dueAt: number }[] = [];
  for (const { key, card } of items) {
    if (!isNeverStudied(card.reps) && isLearning(card.type)) {
      // Learning/relearning card: only surfaces in the queue right now if
      // its step has actually elapsed. One still cooling down goes into
      // `pending` instead, where the timer effect (or the "nothing else
      // left to review" fallback) picks it up.
      if (isLearningCardDue(card.due)) {
        learning.push(toDueCard(key, card, 0, false));
      } else {
        pending.push({ card: toDueCard(key, card, 0, false), dueAt: (card.due ?? 0) * 1000 });
      }
      continue;
    }
    const diff = dueDiffFrom(card);
    if (isDueForReview(card.reps, diff)) {
      due.push({ card: toDueCard(key, card, diff, false), diff, interval: card.interval, difficulty: card.difficulty });
    } else if (isNeverStudied(card.reps)) {
      newOnes.push(toDueCard(key, card, null, true));
    }
  }
  learning.sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  // The limit keeps the most urgent cards; those are then shuffled, so the
  // hardest ones don't all come in a row.
  const byPosition = (a: DueCard, b: DueCard) => fixedPosition(a.id) - fixedPosition(b.id);
  const today = due
    .sort((a, b) => mostUrgentFirst(a, b) || byPosition(a.card, b.card))
    .slice(0, reviewsLimit)
    .map((d) => d.card)
    .sort(byPosition);
  return {
    // Learning cards first (by when they're due), then due cards
    // in the day's fixed order with new cards spread between them. Mixing new cards in, rather than
    // appending them after a large due backlog, means they actually come up.
    queue: [...learning, ...spreadEvenly(today, newOnes.slice(0, newCardsLimit))],
    pending,
  };
}

// How many more new cards a deck may introduce today: the deck's "New cards
// per day" setting minus the distinct new cards already studied today. For
// hanzi, daily_refresh.py keeps a small buffer of ready-made unstudied cards
// beyond that number, so the deck never runs dry — the buffer stays hidden
// until the allowance lets it through.
function newCardAllowance(key: DeckKey, introducedToday: number): number {
  return Math.max(0, loadNewCards(key) - introducedToday);
}

// How many more due cards today's "Maximum reviews per day" lets through.
// `reviewedToday` is null while it's still being fetched: the answer is then
// unknown (null), unless the deck has no limit anyway.
function reviewAllowance(key: DeckKey, reviewedToday: number | null): number | null {
  const max = loadMaxReviews(key);
  if (max >= DEFAULT_MAX_REVIEWS) return max;
  return reviewedToday == null ? null : Math.max(0, max - reviewedToday);
}

// Counts shown in the deck menu. New/Due are capped by the same daily limits the review queue itself
// uses, so the numbers shown are exactly what pressing into the deck yields.
function countDeck(key: DeckKey, items: AnyCard[], mounted: boolean, newIntroducedToday: number | null, reviewedToday: number | null): DeckCounts {
  let newCount = 0, learnCount = 0, dueCount = 0;
  for (const item of items) {
    const diff = dueDiffFrom(item);
    if (isNeverStudied(item.reps)) newCount++;
    else if (isLearning(item.type)) learnCount++;
    else if (isDueForReview(item.reps, diff)) dueCount++;
  }
  // Session-limit caps come from localStorage, which isn't available during
  // SSR/the initial client render. newCount/dueCount stay null until
  // mounted rather than guessing with a hard-coded default in the meantime
  // — guessing was itself the bug (see the DeckCounts comment above).
  // "New cards per day" is meant as a per-day allowance, not something
  // that resets every time the deck is re-entered — subtract however many
  // distinct new cards have already been introduced today (see the
  // newIntroducedToday computation below) so the number actually counts
  // down over the course of a day instead of always showing the raw cap.
  const cap = mounted && newIntroducedToday != null ? newCardAllowance(key, newIntroducedToday) : null;
  const reviewCap = mounted ? reviewAllowance(key, reviewedToday) : null;
  return {
    key,
    label: DECK_LABELS[key],
    newCount: cap == null ? null : Math.min(newCount, cap),
    learnCount,
    dueCount: reviewCap == null ? null : Math.min(dueCount, reviewCap),
    overLimit: reviewCap != null && dueCount > reviewCap,
  };
}

function CountCell({ value, color }: { value: number | null; color: string }) {
  return (
    <span className={`block text-center tabular-nums text-base font-semibold ${value != null && value > 0 ? color : "text-zinc-300 dark:text-zinc-600"}`}>
      {value ?? ""}
    </span>
  );
}

function DeckSettingsPopover({
  deckKey,
  onClose,
  onSave,
}: {
  deckKey: DeckKey;
  onClose: () => void;
  onSave: (settings: {
    maxReviews: number;
    newCards: number;
    wordCount?: number;
    sentenceMaxChars?: number;
    voice: string;
  }) => void;
}) {
  const [maxReviews, setMaxReviews] = useState(() => loadMaxReviews(deckKey));
  const [newCards, setNewCards] = useState(() => loadNewCards(deckKey));
  // No longer editable here (the pipeline has one ElevenLabs voice per card
  // and fixed practice-word / sentence settings); the stored values are
  // passed back unchanged so saving the limits never resets them.
  const [wordCount] = useState(() => loadWordCount(deckKey));
  const [sentenceMaxChars] = useState(() => loadSentenceMaxChars(deckKey));
  const [voice] = useState(() => loadVoice(deckKey));

  return (
    <div className="fixed inset-0 z-40 bg-black/20 flex items-center justify-center px-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xs max-h-[85vh] overflow-y-auto rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-4 space-y-3"
      >
        <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">Daily limits</p>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">New cards per day</span>
          <input
            type="number"
            min={0}
            value={newCards}
            onChange={(e) => setNewCards(parseInt(e.target.value, 10) || 0)}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm tabular-nums text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">Maximum reviews per day</span>
          <input
            type="number"
            min={1}
            value={maxReviews}
            onChange={(e) => setMaxReviews(parseInt(e.target.value, 10) || 1)}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm tabular-nums text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
          Cards over the review limit wait for the next day. Repeating a card you forgot doesn&apos;t count.
        </p>

        <button
          onClick={() => {
            onSave(
              deckKey === "hanzi"
                ? { maxReviews, newCards, wordCount, voice }
                : { maxReviews, newCards, sentenceMaxChars, voice }
            );
            onClose();
          }}
          className="w-full rounded-lg px-3 py-1.5 text-xs font-medium text-white bg-zinc-800 dark:bg-zinc-200 dark:text-zinc-900 hover:opacity-90 transition-colors"
        >
          Save
        </button>
      </div>
    </div>
  );
}

function DeckMenu({
  decks,
  onSelect,
}: {
  decks: DeckCounts[];
  onSelect: (key: DeckKey) => void;
}) {
  const [settingsOpenFor, setSettingsOpenFor] = useState<DeckKey | null>(null);
  const [expanded, setExpanded] = useState(true);
  const [, forceRerender] = useState(0);

  // A count that isn't known yet for some deck stays blank in the aggregate
  // row too, instead of adding up to a premature 0. New and Due are checked
  // separately: Due is known right away, New only after a fetch.
  const newReady = decks.every((d) => d.newCount != null);
  const dueReady = decks.every((d) => d.dueCount != null);
  const totals = {
    newCount: newReady ? decks.reduce((s, d) => s + (d.newCount ?? 0), 0) : null,
    learnCount: decks.reduce((s, d) => s + d.learnCount, 0),
    dueCount: dueReady ? decks.reduce((s, d) => s + (d.dueCount ?? 0), 0) : null,
  };

  return (
    <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm dark:shadow-none overflow-hidden">
      <div className="grid grid-cols-[1fr_36px_36px_36px_28px] sm:grid-cols-[minmax(240px,auto)_68px_68px_68px_32px] items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3.5 bg-zinc-50 dark:bg-zinc-950/40 border-b border-zinc-200 dark:border-zinc-800">
        <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">Deck</span>
        <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100 text-center">New</span>
        <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100 text-center">Learn</span>
        <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100 text-center">Due</span>
        <span />
      </div>
      <button
        onClick={() => setExpanded((v) => !v)}
        className="w-full grid grid-cols-[1fr_36px_36px_36px_28px] sm:grid-cols-[minmax(240px,auto)_68px_68px_68px_32px] items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3.5 text-xs font-semibold text-zinc-400 dark:text-zinc-500 border-b border-zinc-100 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/60 transition-colors"
      >
        <span className="flex items-center gap-1.5">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 20 20"
            fill="currentColor"
            className={`w-3 h-3 transition-transform ${expanded ? "rotate-90" : ""}`}
          >
            <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 010-1.06L11.94 8l-4.73-4.71a.75.75 0 111.06-1.06l5.25 5.25a.75.75 0 010 1.06l-5.25 5.25a.75.75 0 01-1.06 0z" clipRule="evenodd" />
          </svg>
          Mandarin
        </span>
        <CountCell value={totals.newCount} color="text-blue-500 dark:text-blue-400" />
        <CountCell value={totals.learnCount} color="text-red-500 dark:text-red-400" />
        <CountCell value={totals.dueCount} color="text-emerald-600 dark:text-emerald-500" />
        <span />
      </button>
      {expanded && decks.map((d) => {
        // Not yet known (pre-mount) shouldn't read as "definitely empty" —
        // only disable once newCount/dueCount have actually loaded.
        const notYetKnown = d.newCount == null || d.dueCount == null;
        const total = (d.newCount ?? 0) + d.learnCount + (d.dueCount ?? 0);
        const finished = !notYetKnown && total === 0;
        return (
          <div key={d.key} className="relative border-b border-zinc-100 dark:border-zinc-800 last:border-b-0 group">
            <div className="w-full grid grid-cols-[1fr_36px_36px_36px_28px] sm:grid-cols-[minmax(240px,auto)_68px_68px_68px_32px] items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
              <button
                onClick={() => onSelect(d.key)}
                className={`pl-[18px] text-left text-sm text-zinc-800 dark:text-zinc-100 hover:underline ${finished ? "opacity-60" : ""}`}
              >
                {d.label}
              </button>
              <CountCell value={d.newCount} color="text-blue-500 dark:text-blue-400" />
              <CountCell value={d.learnCount} color="text-red-500 dark:text-red-400" />
              <CountCell value={d.dueCount} color="text-emerald-600 dark:text-emerald-500" />
              <button
                onClick={() => setSettingsOpenFor((k) => (k === d.key ? null : d.key))}
                className={`justify-self-end rounded-md p-1 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-opacity ${
                  settingsOpenFor === d.key ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                }`}
                aria-label={`${d.label} settings`}
              >
                <svg xmlns="http://www.w3.org/2000/svg" className="w-3.5 h-3.5" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M11.49 3.17c-.38-1.56-2.6-1.56-2.98 0a1.532 1.532 0 01-2.286.948c-1.372-.836-2.942.734-2.106 2.106.54.886.061 2.042-.947 2.287-1.561.379-1.561 2.6 0 2.978a1.532 1.532 0 01.947 2.287c-.836 1.372.734 2.942 2.106 2.106a1.532 1.532 0 012.287.947c.379 1.561 2.6 1.561 2.978 0a1.533 1.533 0 012.287-.947c1.372.836 2.942-.734 2.106-2.106a1.533 1.533 0 01.947-2.287c1.561-.379 1.561-2.6 0-2.978a1.532 1.532 0 01-.947-2.287c.836-1.372-.734-2.942-2.106-2.106a1.532 1.532 0 01-2.287-.947zM10 13a3 3 0 100-6 3 3 0 000 6z" clipRule="evenodd" />
                </svg>
              </button>
            </div>
            {settingsOpenFor === d.key && (
              <DeckSettingsPopover
                deckKey={d.key}
                onClose={() => setSettingsOpenFor(null)}
                onSave={({ maxReviews, newCards, wordCount, sentenceMaxChars, voice }) => {
                  localStorage.setItem(maxReviewsKey(d.key), String(maxReviews));
                  localStorage.setItem(newCardsKey(d.key), String(newCards));
                  if (wordCount != null) localStorage.setItem(wordCountKey(d.key), String(wordCount));
                  if (sentenceMaxChars != null) localStorage.setItem(sentenceMaxCharsKey(d.key), String(sentenceMaxChars));
                  localStorage.setItem(voiceKey(d.key), voice);
                  forceRerender((n) => n + 1);
                  fetch("/api/hanzi-settings", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ deck: d.key, newCards, maxReviews, wordCount, sentenceMaxChars, voice }),
                  }).catch(() => {});
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

const GRADES: { key: Grade; label: string }[] = [
  { key: "again", label: "Again" },
  { key: "hard", label: "Hard" },
  { key: "good", label: "Good" },
  { key: "easy", label: "Easy" },
];

// The "…" in the review header: every session setting except sound, which
// keeps its own button. A row is one on/off switch.
function ReviewMenuRow({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      role="menuitemcheckbox"
      aria-checked={on}
      onClick={(e) => { e.currentTarget.blur(); onToggle(); }}
      className="w-full flex items-center justify-between gap-4 rounded-lg px-3 py-2.5 text-left text-sm text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
    >
      <span>{label}</span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? "bg-blue-900 dark:bg-blue-600" : "bg-zinc-300 dark:bg-zinc-700"}`}>
        <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform ${on ? "translate-x-4" : ""}`} />
      </span>
    </button>
  );
}

function ReviewMenu({
  source,
  timerOn,
  onToggleTimer,
  showDifficulty,
  onToggleDifficulty,
}: {
  source: DeckKey;
  timerOn: boolean;
  onToggleTimer: () => void;
  showDifficulty: boolean;
  onToggleDifficulty: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { trackpadMode, toggle: toggleTrackpad } = useTrackpadModeContext();
  const { showGrid, toggle: toggleGrid } = useGridPref();

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    }
    // Capture phase: Esc closes the menu first, instead of leaving the deck.
    function handleKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    }
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKey, true);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative flex items-center h-4">
      <button
        onClick={(e) => { e.currentTarget.blur(); setOpen((v) => !v); }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More settings"
        title="More settings"
        // Padding with a matching negative margin: a bigger tap target
        // without moving the icon.
        className="-m-2 p-2 text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors"
      >
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
          <circle cx="3.5" cy="10" r="1.75" />
          <circle cx="10" cy="10" r="1.75" />
          <circle cx="16.5" cy="10" r="1.75" />
        </svg>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full mt-3 w-44 z-20 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-1.5 shadow-lg animate-dropdown-in"
        >
          <ReviewMenuRow label="Timer" on={timerOn} onToggle={onToggleTimer} />
          <ReviewMenuRow label="Difficulty" on={showDifficulty} onToggle={onToggleDifficulty} />
          {source === "hanzi" && <ReviewMenuRow label="Grid" on={showGrid} onToggle={toggleGrid} />}
          {source === "hanzi" && (
            <div className="hidden md:block">
              <ReviewMenuRow
                label="Trackpad"
                on={trackpadMode}
                // Turning it on captures the mouse pointer, so the menu
                // couldn't be closed by clicking outside it any more.
                onToggle={() => { toggleTrackpad(); setOpen(false); }}
              />
            </div>
          )}
          <MusicMixRow />
        </div>
      )}
    </div>
  );
}

type TimerState = { segment: string; ms: number; startedAt: number | null };

function timerMsLeft(t: TimerState, segment: string): number {
  if (t.segment !== segment) return TIMER_MS;
  return t.startedAt == null ? t.ms : Math.max(0, t.ms - (Date.now() - t.startedAt));
}

export const TIMER_STRIPES =
  "repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(255,255,255,0.3) 5px, rgba(255,255,255,0.3) 10px)";

// Same striped pill as the hanzi page's yearly-goal bar. Ticks on its own
// (reading the session's timer ref) so only this small component
// re-renders while the countdown runs. Green → yellow → red as it drains.
function TimerBar({
  timer,
  segment,
  running,
  timedOut,
}: {
  timer: React.RefObject<TimerState>;
  segment: string;
  running: boolean;
  timedOut: boolean;
}) {
  const [msLeft, setMsLeft] = useState(() => timerMsLeft(timer.current, segment));
  useEffect(() => {
    setMsLeft(timerMsLeft(timer.current, segment));
    if (!running) return;
    const id = setInterval(() => setMsLeft(timerMsLeft(timer.current, segment)), 100);
    return () => clearInterval(id);
  }, [running, segment, timer]);

  const left = timedOut ? 0 : msLeft;
  const pct = (left / TIMER_MS) * 100;
  const seconds = Math.ceil(left / 1000);
  const color = timerColor(left / TIMER_MS);

  return (
    // Centered in the header row itself (absolutely, so the left/right
    // header groups keep their own positions); narrower on small screens
    // so it clears the back button and icons.
    // The seconds label hangs below the bar (absolutely), so the bar alone
    // is what's centered and the header row's height is unaffected.
    <div className="absolute left-1/2 top-0.5 -translate-x-1/2 pointer-events-none" aria-hidden>
      <div className="h-4 w-24 sm:w-48 lg:w-72 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden relative">
        <div
          className="absolute inset-y-0 left-0 transition-[width,background-color] duration-100 ease-linear"
          style={{ width: `${pct}%`, backgroundColor: color, backgroundImage: TIMER_STRIPES }}
        />
      </div>
      <span className="absolute left-1/2 top-full -translate-x-1/2 mt-1 text-xs font-medium tabular-nums transition-colors duration-100 ease-linear" style={{ color }}>
        {seconds}s
      </span>
    </div>
  );
}

// Continuous blend across emerald-700 → yellow-500 → red-500 (the same
// Tailwind shades the stepped version used), so the color drifts with the
// bar instead of jumping at fixed thresholds. `frac` is time left, 1 → 0.
const TIMER_COLOR_STOPS: [number, [number, number, number]][] = [
  [1, [4, 120, 87]],
  [0.5, [234, 179, 8]],
  [0, [239, 68, 68]],
];
function timerColor(frac: number): string {
  const f = Math.min(1, Math.max(0, frac));
  for (let i = 0; i < TIMER_COLOR_STOPS.length - 1; i++) {
    const [hi, from] = TIMER_COLOR_STOPS[i];
    const [lo, to] = TIMER_COLOR_STOPS[i + 1];
    if (f >= lo) {
      const t = (hi - f) / (hi - lo);
      const c = from.map((v, k) => Math.round(v + (to[k] - v) * t));
      return `rgb(${c.join(", ")})`;
    }
  }
  return `rgb(${TIMER_COLOR_STOPS[TIMER_COLOR_STOPS.length - 1][1].join(", ")})`;
}

// Playback goes through the Web Audio API with clips fetched and decoded
// ahead of time (preloadAudio), not an <audio> element whose src is swapped
// per clip. Swapping src made every play re-open and re-decode the file —
// the beat of lag before the voice — and a cold output path tends to clip
// the first syllable. A decoded AudioBuffer starts instantly, and the
// AudioContext stays running between cards so the output stays warm.
// Only one clip plays at a time: starting a new one stops the old one.
// If Web Audio isn't available, or a clip fails to fetch/decode (e.g. a
// CORS hiccup), it falls back to a plain <audio> element.

const AUDIO_MUTED_KEY = "hanziAudioMuted";
const AUDIO_VOLUME_KEY = "hanziAudioVolume";
const AUDIO_MIX_KEY = "hanziAudioMixWithMusic";

// iOS (Safari 16.4+) makes a web app choose: "playback" is heard with the
// ringer switch on silent but pauses other apps' music, "ambient" plays over
// music but goes quiet on silent. The page can't see the switch or whether
// music is playing, so it's the user's toggle (MusicMixRow).
function getAudioSession(): { type: string } | undefined {
  return (navigator as unknown as { audioSession?: { type: string } }).audioSession;
}

function readMixWithMusic(): boolean {
  return localStorage.getItem(AUDIO_MIX_KEY) === "1";
}

function applyAudioSessionType() {
  const session = getAudioSession();
  if (!session) return;
  try {
    session.type = readMixWithMusic() ? "ambient" : "playback";
  } catch {}
}

function readAudioVolume(): number {
  const raw = parseFloat(localStorage.getItem(AUDIO_VOLUME_KEY) ?? "1");
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 1;
}

function currentGainValue(): number {
  return localStorage.getItem(AUDIO_MUTED_KEY) === "1" ? 0 : readAudioVolume();
}

let audioCtx: AudioContext | null = null;
let gainNode: GainNode | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let fallbackAudio: HTMLAudioElement | null = null;
// Bumped on every play/stop, so a clip that finishes decoding after the
// user has moved on doesn't start playing over the next card.
let playToken = 0;

// Decoded clips keyed by URL, oldest first. Capped so a long session doesn't
// keep every clip it ever touched in memory.
const bufferCache = new Map<string, Promise<AudioBuffer>>();
const BUFFER_CACHE_LIMIT = 40;

// Leaving the app on iOS interrupts the audio output: the context sits in
// "interrupted" and often won't resume, and the session type can come back
// as the default (which acts like "ambient": silent on silent mode). So when
// the page is shown again, throw the old output away and re-apply the type;
// the next clip opens a fresh one inside the tap that plays it.
let lifecycleHooked = false;
function hookPageLifecycle() {
  if (lifecycleHooked || typeof document === "undefined") return;
  lifecycleHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") stopAudio();
    else restartAudioOutput();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) restartAudioOutput();
  });
}

function getAudioCtx(): AudioContext | null {
  // A context that was interrupted or closed can't be trusted to play;
  // replace it while we're still inside the user's tap.
  if (audioCtx && audioCtx.state !== "running" && audioCtx.state !== "suspended") {
    audioCtx.close().catch(() => {});
    audioCtx = null;
    gainNode = null;
  }
  if (audioCtx) return audioCtx;
  if (typeof window === "undefined") return null;
  hookPageLifecycle();
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  applyAudioSessionType();
  audioCtx = new Ctor();
  gainNode = audioCtx.createGain();
  gainNode.gain.value = currentGainValue();
  gainNode.connect(audioCtx.destination);
  return audioCtx;
}

function setAudioGain() {
  const value = currentGainValue();
  if (value === 0) {
    // Silent means not playing at all, and releasing the audio output, so
    // other apps' music isn't interrupted (see playAudio).
    stopAudio();
    audioCtx?.suspend().catch(() => {});
  }
  if (gainNode) gainNode.gain.value = value;
  if (fallbackAudio) fallbackAudio.volume = value;
}

// Decoding uses an offline context, which never touches the audio output, so
// preloading can't interrupt music playing in another app.
let decodeCtx: OfflineAudioContext | null = null;

function getDecodeCtx(): OfflineAudioContext | null {
  if (decodeCtx) return decodeCtx;
  if (typeof window === "undefined" || !window.OfflineAudioContext) return null;
  decodeCtx = new OfflineAudioContext(1, 1, 44100);
  return decodeCtx;
}

// Starts fetching + decoding a clip so a later playAudio(url) is instant.
// Safe to call repeatedly — each URL is only fetched once while cached.
export function preloadAudio(url: string): Promise<AudioBuffer> | null {
  const ctx = getDecodeCtx();
  if (!ctx || !url) return null;
  const cached = bufferCache.get(url);
  if (cached) {
    // Move to the newest end so it survives eviction.
    bufferCache.delete(url);
    bufferCache.set(url, cached);
    return cached;
  }
  const promise = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`audio ${res.status}`);
      return res.arrayBuffer();
    })
    .then((data) => ctx.decodeAudioData(data));
  // A failed fetch shouldn't stay cached forever — drop it so a later
  // preload/play can retry.
  promise.catch(() => {
    if (bufferCache.get(url) === promise) bufferCache.delete(url);
  });
  bufferCache.set(url, promise);
  while (bufferCache.size > BUFFER_CACHE_LIMIT) {
    const oldest = bufferCache.keys().next().value as string;
    bufferCache.delete(oldest);
  }
  return promise;
}

function stopAudio() {
  playToken++;
  if (currentSource) {
    currentSource.onended = null;
    try {
      currentSource.stop();
    } catch {}
    currentSource.disconnect();
    currentSource = null;
  }
  if (fallbackAudio) {
    fallbackAudio.onended = null;
    fallbackAudio.pause();
  }
}

// Throws away the running audio output, so the next clip opens a new one
// under the current session type. Changing the type under an output that's
// already running isn't reliably picked up by iOS.
function restartAudioOutput() {
  stopAudio();
  const old = audioCtx;
  audioCtx = null;
  gainNode = null;
  fallbackAudio?.removeAttribute("src");
  fallbackAudio?.load();
  fallbackAudio = null;
  applyAudioSessionType();
  // And again once the old output has let go of the phone's audio.
  old?.close().then(applyAudioSessionType, () => {});
}

function playWithElement(src: string, onEnded?: () => void) {
  if (!fallbackAudio) fallbackAudio = new Audio();
  fallbackAudio.volume = currentGainValue();
  fallbackAudio.onended = onEnded ?? null;
  fallbackAudio.src = src;
  fallbackAudio.currentTime = 0;
  fallbackAudio.play().catch(() => {});
}

function playAudio(src: string, onEnded?: () => void) {
  stopAudio();
  // Muted: don't play at all. Even a zero-volume clip makes iOS pause
  // whatever music is playing in another app.
  if (currentGainValue() === 0) return;
  const token = playToken;
  const ctx = getAudioCtx();
  const pending = ctx ? preloadAudio(src) : null;
  if (!ctx || !gainNode || !pending) {
    playWithElement(src, onEnded);
    return;
  }
  // Resume inside the user gesture (flip / button / key) — browsers keep a
  // new AudioContext suspended until one happens.
  if (ctx.state !== "running") ctx.resume().catch(() => {});
  // Read the mute/volume preferences fresh on every play, so this stays
  // correct regardless of mount order relative to the audio control.
  gainNode.gain.value = currentGainValue();
  const resumed =
    ctx.state === "running"
      ? Promise.resolve(true)
      : Promise.race([
          ctx.resume().then(() => (ctx.state as string) === "running", () => false),
          new Promise<boolean>((r) => setTimeout(() => r(false), 400)),
        ]);
  Promise.all([pending, resumed]).then(
    ([buffer, running]) => {
      if (token !== playToken) return;
      if (!running) {
        // The context is stuck (e.g. after the computer slept or the output
        // device changed) and would play silence. Play this clip through
        // the plain element instead and start a fresh context next time.
        if (audioCtx === ctx) {
          audioCtx = null;
          gainNode = null;
          ctx.close().catch(() => {});
        }
        playWithElement(src, onEnded);
        return;
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gainNode!);
      source.onended = () => {
        if (currentSource === source) currentSource = null;
        source.disconnect();
        onEnded?.();
      };
      currentSource = source;
      source.start();
    },
    () => {
      if (token === playToken) playWithElement(src, onEnded);
    },
  );
}

// Only shown where the browser has the setting and a touch screen (iPhone and
// iPad); elsewhere sounds always mix with music anyway.
function MusicMixRow() {
  const [on, setOn] = useState(readMixWithMusic);
  // Only ever rendered by an opened menu, so never on the server.
  if (!getAudioSession() || navigator.maxTouchPoints <= 1) return null;
  return (
    <ReviewMenuRow
      label="Music"
      on={on}
      onToggle={() => {
        const next = !on;
        setOn(next);
        localStorage.setItem(AUDIO_MIX_KEY, next ? "1" : "0");
        restartAudioOutput();
      }}
    />
  );
}

function AudioControl() {
  const [muted, setMutedState] = useState(false);
  const [volume, setVolumeState] = useState(1);

  useEffect(() => {
    setMutedState(localStorage.getItem(AUDIO_MUTED_KEY) === "1");
    setVolumeState(readAudioVolume());
  }, []);

  function setMuted(next: boolean) {
    setMutedState(next);
    localStorage.setItem(AUDIO_MUTED_KEY, next ? "1" : "0");
    setAudioGain();
  }

  function handleVolumeChange(e: React.ChangeEvent<HTMLInputElement>) {
    const next = Number(e.target.value) / 100;
    setVolumeState(next);
    localStorage.setItem(AUDIO_VOLUME_KEY, String(next));
    // Dragging the slider up implies wanting sound back.
    if (next > 0 && muted) setMuted(false);
    else setAudioGain();
  }

  const silent = muted || volume === 0;

  return (
    // Just the mute icon in the header; hovering it (desktop only) drops a
    // vertical volume slider down underneath. The dropdown's pt-3 is a hover
    // bridge, so moving the pointer from the icon down onto the slider
    // doesn't cross a gap and close it.
    <div className="group relative flex items-center h-4">
      <div className="hidden md:group-hover:flex md:group-focus-within:flex absolute left-1/2 -translate-x-1/2 top-full pt-3 z-20 animate-dropdown-in">
        <div className="flex items-center justify-center rounded-full bg-zinc-200 dark:bg-zinc-800 px-1.5 py-3">
          <input
            type="range"
            min={0}
            max={100}
            value={Math.round(volume * 100)}
            onChange={handleVolumeChange}
            aria-label="Audio volume"
            // vertical-lr + rtl makes it a vertical slider with the
            // minimum at the bottom (plain vertical-lr puts min on top).
            style={{ writingMode: "vertical-lr", direction: "rtl" }}
            className="w-4 h-20 accent-zinc-500 dark:accent-zinc-400"
          />
        </div>
      </div>
      <button
        onClick={() => setMuted(!muted)}
        aria-pressed={muted}
        aria-label={muted ? "Unmute audio" : "Mute audio"}
        title={muted ? "Unmute audio" : "Mute audio"}
        className={`flex items-center h-4 transition-colors ${
          silent
            ? "text-zinc-500 dark:text-zinc-400"
            : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
        }`}
      >
        {silent ? (
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
            <path d="M9.383 3.076A1 1 0 0110 4v12a1 1 0 01-1.707.707L4.586 13H2a1 1 0 01-1-1V8a1 1 0 011-1h2.586l3.707-3.707a1 1 0 011.09-.217z" />
            <path d="M12.293 7.293a1 1 0 011.414 0L15 8.586l1.293-1.293a1 1 0 111.414 1.414L16.414 10l1.293 1.293a1 1 0 01-1.414 1.414L15 11.414l-1.293 1.293a1 1 0 01-1.414-1.414L13.586 10l-1.293-1.293a1 1 0 010-1.414z" />
          </svg>
        ) : (
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
            <path d="M9.383 3.076A1 1 0 0110 4v12a1 1 0 01-1.707.707L4.586 13H2a1 1 0 01-1-1V8a1 1 0 011-1h2.586l3.707-3.707a1 1 0 011.09-.217z" />
            <path d="M14.657 5.343a1 1 0 011.414 0A7.975 7.975 0 0118 10a7.975 7.975 0 01-1.929 5.657 1 1 0 11-1.414-1.414A5.975 5.975 0 0016 10a5.975 5.975 0 00-1.343-3.243 1 1 0 010-1.414z" />
            <path d="M12.828 8.172a1 1 0 011.415 0A2.99 2.99 0 0115 10a2.99 2.99 0 01-.757 1.828 1 1 0 11-1.415-1.414A.99.99 0 0013 10a.99.99 0 00-.172-.586 1 1 0 010-1.242z" />
          </svg>
        )}
      </button>
    </div>
  );
}

function playAudioSequence(urls: string[]) {
  let i = 0;
  function next() {
    if (i >= urls.length) return;
    playAudio(urls[i++], next);
  }
  next();
}

// What the back of a card plays, both when it's revealed and when "r"
// replays it: sentenceAudioUrl (hsk3/random_words/idioms) or
// dailyWordsAudioUrl (hanzi), each of which narrates the word first.
function revealAudioUrls(card: DueCard | undefined | null): string[] {
  const url = card?.sentenceAudioUrl || card?.dailyWordsAudioUrl;
  return url ? [url] : [];
}

export function AudioButton({ src, label }: { src?: string | null; label: string }) {
  if (!src) return null;
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        playAudio(src);
      }}
      aria-label={label}
      className="inline-flex items-center justify-center w-6 h-6 shrink-0 rounded-full border border-zinc-300 dark:border-zinc-600 text-zinc-500 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-3 h-3 ml-0.5">
        <path d="M6.3 2.841A1.5 1.5 0 004 4.11v11.78a1.5 1.5 0 002.3 1.269l9.344-5.89a1.5 1.5 0 000-2.538L6.3 2.84z" />
      </svg>
    </button>
  );
}

export function EditPanel({
  card,
  onClose,
  onSave,
  onPictureUpdated,
}: {
  card: DueCard;
  onClose: () => void;
  onSave: (
    front: string,
    sub: string,
    back: string,
    components: string,
    examples: string,
    category: string,
    sentence: string,
    sentencePinyin: string,
    sentenceMeaning: string
  ) => void;
  onPictureUpdated: (url: string | null) => void;
}) {
  const [front, setFront] = useState(card.front);
  const [sub, setSub] = useState(card.sub);
  const [back, setBack] = useState(card.back);
  const [components, setComponents] = useState(card.components ?? "");
  const [examples, setExamples] = useState(card.examples ?? "");
  const [category, setCategory] = useState(card.category ?? "");
  const [sentence, setSentence] = useState(card.sentence ?? "");
  const [sentencePinyin, setSentencePinyin] = useState(card.sentencePinyin ?? "");
  const [sentenceMeaning, setSentenceMeaning] = useState(card.sentenceMeaning ?? "");
  const [pictureUrl, setPictureUrl] = useState(card.pictureUrl ?? null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  async function uploadPicture(file: File) {
    setUploading(true);
    setUploadError(null);
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve((reader.result as string).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const filename = file.name || `pasted.${(file.type.split("/")[1] || "png")}`;
      const res = await fetch("/api/upload-media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: card.source, id: card.dbId, filename, contentType: file.type, contentBase64 }),
      });
      if (!res.ok) {
        const { error } = await res.json();
        throw new Error(error ?? "Upload failed");
      }
      const { url } = await res.json();
      setPictureUrl(url);
      onPictureUpdated(url);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  async function removePicture() {
    setUploading(true);
    setUploadError(null);
    try {
      await gradeCard(card.source, card.dbId, { picture_url: null });
      setPictureUrl(null);
      onPictureUpdated(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Failed to remove picture");
    } finally {
      setUploading(false);
    }
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  // Lets you paste a screenshot straight in with Cmd+V,
  // instead of requiring a file picker every time.
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) => i.type.startsWith("image/"));
      if (!item) return;
      e.preventDefault();
      const file = item.getAsFile();
      if (file) uploadPicture(file);
    }
    document.addEventListener("paste", handlePaste);
    return () => document.removeEventListener("paste", handlePaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.source, card.dbId]);

  return (
    <div className="fixed inset-0 z-40 bg-black/20 flex items-center justify-center px-4" onClick={onClose}>
      <div
        ref={ref}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm rounded-2xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-5 space-y-3"
      >
        <p className="text-sm font-semibold text-zinc-700 dark:text-zinc-200">
          Edit card{card.rank != null && <span className="font-normal text-zinc-400 dark:text-zinc-500"> · #{card.rank}</span>}
        </p>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">Front</span>
          <input
            value={front}
            onChange={(e) => setFront(e.target.value)}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">Pinyin</span>
          <input
            value={sub}
            onChange={(e) => setSub(e.target.value)}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-zinc-500">Meaning</span>
          <textarea
            value={back}
            onChange={(e) => setBack(e.target.value)}
            rows={3}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        {card.source === "hanzi" && (
          <>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Components</span>
              <input
                value={components}
                onChange={(e) => setComponents(e.target.value)}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Examples</span>
              <textarea
                value={examples}
                onChange={(e) => setExamples(e.target.value)}
                rows={2}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
          </>
        )}
        {card.source === "idioms" && (
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">Category</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            >
              <option value="">—</option>
              <option value="saying">谚语 · Saying</option>
              <option value="idiom">成语 · Idiom</option>
            </select>
          </label>
        )}
        {card.source !== "hanzi" && (
          <>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Example sentence</span>
              <textarea
                value={sentence}
                onChange={(e) => setSentence(e.target.value)}
                rows={2}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Example pinyin</span>
              <input
                value={sentencePinyin}
                onChange={(e) => setSentencePinyin(e.target.value)}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Example meaning</span>
              <textarea
                value={sentenceMeaning}
                onChange={(e) => setSentenceMeaning(e.target.value)}
                rows={2}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
          </>
        )}
        {card.source !== "hsk3" && (
          <div className="space-y-1">
            <span className="text-xs text-zinc-500">Picture</span>
            {pictureUrl ? (
              <div className="flex items-start gap-2">
                <img src={pictureUrl} alt="" className="max-w-[160px] rounded-md border border-zinc-200 dark:border-zinc-700" />
                <button
                  onClick={removePicture}
                  disabled={uploading}
                  className="text-[11px] text-red-500 hover:text-red-600 disabled:opacity-50"
                >
                  Remove
                </button>
              </div>
            ) : (
              <p className="text-xs text-zinc-400 dark:text-zinc-500">Paste an image (⌘V) to add a picture</p>
            )}
            {uploading && <p className="text-[11px] text-zinc-400">Uploading…</p>}
            {uploadError && <p className="text-[11px] text-red-500">{uploadError}</p>}
          </div>
        )}
        <div className="flex gap-2 pt-1">
          <button
            onClick={onClose}
            className="flex-1 rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={() => onSave(front, sub, back, components, examples, category, sentence, sentencePinyin, sentenceMeaning)}
            className="flex-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white bg-zinc-800 dark:bg-zinc-200 dark:text-zinc-900 hover:opacity-90 transition-colors"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

// Maps the unified front/sub/back shape back to each source's real columns.
export function buildEditUpdates(
  source: DeckKey,
  front: string,
  sub: string,
  back: string,
  components?: string,
  examples?: string,
  category?: string,
  sentence?: string,
  sentencePinyin?: string,
  sentenceMeaning?: string
): Record<string, unknown> {
  if (source === "hanzi") return { character: front, pronunciation: sub, front: back, components, examples };
  if (source === "hsk3") {
    return { word: front, pinyin: sub, meaning: back, sentence, sentence_pinyin: sentencePinyin, sentence_meaning: sentenceMeaning };
  }
  const wp: Record<string, unknown> = { word: front, pinyin: sub, meaning: back, example: sentence, example_pinyin: sentencePinyin, example_meaning: sentenceMeaning };
  if (source === "idioms") wp.category = category || null;
  return wp;
}

export type CardStatPatch = {
  interval?: number;
  factor?: number;
  reps?: number;
  lapses?: number;
  mod?: number;
  type?: number;
  queue?: number;
  learning_step?: number | null;
  due?: number | null;
  difficulty?: number | null;
  momentum?: number;
};

function ReviewSession({
  initialQueue,
  initialPending,
  newTodayIds,
  onExit,
  onJumpToCard,
  onCardUpdated,
}: {
  initialQueue: DueCard[];
  initialPending: { card: DueCard; dueAt: number }[];
  newTodayIds: Set<string>;
  onExit: () => void;
  onJumpToCard?: (card: { source: DeckKey; dbId: number | string }) => void;
  onCardUpdated?: (source: DeckKey, dbId: number | string, patch: CardStatPatch) => void;
}) {
  const [queue, setQueue] = useState(initialQueue);
  // Learning/relearning cards that aren't due yet — resurfaced into `queue`
  // by the timer effect below once their step's delay elapses, or all at
  // once the moment the visible queue empties out with nothing else left
  // to review (see the flush effect below).
  const [pending, setPending] = useState(initialPending);
  const [revealed, setRevealed] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const isAdmin = useIsAdmin(); // cards are shared: only the admin edits them
  const [editOpen, setEditOpen] = useState(false);
  const [showDifficulty, setShowDifficulty] = useState(() => localStorage.getItem(SHOW_DIFFICULTY_KEY) !== "0");
  function toggleDifficulty() {
    localStorage.setItem(SHOW_DIFFICULTY_KEY, showDifficulty ? "0" : "1");
    setShowDifficulty(!showDifficulty);
  }
  const lastActions = useRef<{ original: DueCard; graded: DueCard; reviewId: number }[]>([]);
  const current = queue[0];
  // Every card that started this session as new, plus every card the
  // server says was introduced today in an earlier session — captured
  // once, up front. Grading flips `isNew` to false (which still correctly
  // turns off the writing box's background-character reveal and the
  // components line, unchanged), but the "NEW" badge itself should keep
  // showing for the rest of today, not just the one continuous session a
  // card first appeared in — a reload/re-entry shouldn't lose it.
  const newIdsThisSession = useRef(
    new Set([...initialQueue.filter((c) => c.isNew).map((c) => c.id), ...newTodayIds])
  ).current;
  // Null for a card that has no history to score yet. `difficulty` is also null
  // when scores are turned off; a difficult card is marked either way.
  const score = current && !isNeverStudied(current.reps) ? difficultyScore(current) : null;
  const difficulty = showDifficulty ? score : null;
  const isDifficult = score != null && score >= DIFFICULT_FROM;
  const isHanzi = current?.source === "hanzi";
  const wasNewThisSession = current ? newIdsThisSession.has(current.id) : false;
  // 成语 (idiom) cards get their whole card tinted red; 谚语 (saying) cards
  // keep the deck's normal colors, so only idioms stand out this way.
  const idiomRed = current?.category === "idiom";
  // When the current card was first shown — used to log how long each
  // review took, capped at MAX_LOGGED_TIME_MS so a
  // card left open in a background tab doesn't skew the "s/card" stat.
  const shownAtRef = useRef(Date.now());
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [current?.id]);

  // Redraw (R): swaps the writing box for a fresh blank one so the user can
  // trace it again from scratch. `redoAttempt` forces a fresh mount each
  // press, even for the same character, so a completed redraw doesn't just
  // sit there stale the next time R is pressed. Only ever entered explicitly
  // via R — flipping the card on its own must never discard drawn strokes.
  // Stored as the id of the card R was pressed on, so it's off for any other
  // card from that card's very first render. (A boolean reset by an effect
  // stayed true for one render after grading, which briefly mounted a redraw
  // box for the next card: it took the trackpad pointer lock, was swapped
  // out at once, and the real box's lock request was then refused, leaving
  // trackpad mode on but nothing drawable.)
  const [redoFor, setRedoFor] = useState<string | null>(null);
  const redoDrawing = !!current && redoFor === current.id;
  const [redoAttempt, setRedoAttempt] = useState(0);
  // The fire goes out the moment the character is written (the box turns green),
  // or on the flip. Undo and redraw start a new attempt, which lights it again.
  const attempt = current ? `${current.id}|${current.reps}|${current.due}|${redoAttempt}` : "";
  const [writtenAttempt, setWrittenAttempt] = useState<string | null>(null);
  const fireOut = revealed || writtenAttempt === attempt;
  const fireText = isDifficult && isHanzi ? ABOVE_FIRE : "";
  // Also forgotten once the card changes, so a learning card that comes back
  // later in the session (same id) doesn't reopen in redraw mode.
  useEffect(() => {
    setRedoFor(null);
  }, [current?.id]);

  // Review timer (session-only, off by default). Each showing of a card is
  // its own timer "segment", keyed by card id + an epoch bumped on every
  // grade/undo/toggle-on — a learning card that comes back later (same id)
  // or an undone card gets a fresh 10s instead of inheriting old state.
  // Flipping back with U doesn't bump it, so that can't reset a timeout.
  const [timerOn, setTimerOn] = useState(false);
  const [timerEpoch, setTimerEpoch] = useState(0);
  const [timedOutFor, setTimedOutFor] = useState<string | null>(null);
  const timerSegment = `${current?.id}-${timerEpoch}`;
  const timedOut = timerOn && timedOutFor === timerSegment;
  const timerRunning = timerOn && !timedOut && !revealed && !editOpen && !!current;
  // Time left in the current segment, carried across pauses (flip, edit).
  // `startedAt` is set only while running, so TimerBar can read the live
  // remaining time without this component re-rendering every tick.
  const timerRemaining = useRef<TimerState>({ segment: "", ms: TIMER_MS, startedAt: null });
  useEffect(() => {
    if (!timerRunning) return;
    const rem = timerRemaining.current;
    if (rem.segment !== timerSegment) {
      rem.segment = timerSegment;
      rem.ms = TIMER_MS;
    }
    rem.startedAt = Date.now();
    // Running out also flips the card, straight to the Again-only back.
    const id = setTimeout(() => {
      setTimedOutFor(timerSegment);
      setRevealed(true);
    }, rem.ms);
    return () => {
      clearTimeout(id);
      rem.ms = Math.max(0, rem.ms - (Date.now() - (rem.startedAt ?? Date.now())));
      rem.startedAt = null;
    };
  }, [timerRunning, timerSegment]);
  function toggleTimer() {
    if (!timerOn) setTimerEpoch((n) => n + 1);
    setTimedOutFor(null);
    setTimerOn((v) => !v);
  }

  // Warms the browser's cache for the next few upcoming cards' audio and
  // pictures — otherwise the first play/render of each card pays a real
  // network fetch, which shows up as a beat of silence before the voice
  // starts or a pop-in on the picture. Never plays/displays anything itself,
  // just pre-fetches so playback/render is instant once the card is current.
  // Also warms word-lookup segments (fetchWordSegments already writes into
  // the shared wordLookupCache, so ClickableHanziWord's own fetch later
  // just resolves from cache) — this one starts from index 0 (not 1), and a
  // wider lookahead than audio/pictures, since it covers the *current* card
  // too: right after opening the app there's nothing to have prefetched yet,
  // so without this the very first card's lookups pay full latency, which
  // is exactly the "takes a while before lookup works" complaint this fixes.
  const prefetchedUrls = useRef(new Set<string>()).current;
  const prefetchedWordLookups = useRef(new Set<string>()).current;
  useEffect(() => {
    for (const card of queue.slice(0, 6)) {
      for (const text of [card.front, card.sentence, card.dailyWords]) {
        if (!text || prefetchedWordLookups.has(text)) continue;
        prefetchedWordLookups.add(text);
        fetchWordSegments(text);
      }
    }
    // Audio includes the current card (index 0) so it's decoded while the
    // front is still showing; preloadAudio dedupes, so no Set needed.
    for (const card of queue.slice(0, 4)) {
      for (const url of revealAudioUrls(card)) preloadAudio(url);
    }
    for (const card of queue.slice(1, 4)) {
      if (card.pictureUrl && !prefetchedUrls.has(card.pictureUrl)) {
        prefetchedUrls.add(card.pictureUrl);
        const img = new Image();
        img.src = card.pictureUrl;
      }
    }
  }, [queue, prefetchedUrls, prefetchedWordLookups]);

  // Stroke data for the upcoming writing cards, further ahead than the audio
  // above: the files are tiny, and without them the box can't be drawn in.
  // Runs again on reconnect to pick up whatever failed while offline.
  useEffect(() => {
    const preload = () =>
      preloadStrokeData(queue.filter((c) => c.source === "hanzi").slice(0, 15).map((c) => c.front));
    preload();
    window.addEventListener("online", preload);
    return () => window.removeEventListener("online", preload);
  }, [queue]);



  useEffect(() => {
    if (!revealed) return;
    const urls = revealAudioUrls(current);
    if (urls.length > 0) playAudioSequence(urls);

    return () => stopAudio();
    // Only fire when the card is actually turned, not on every re-render
    // while it stays revealed (e.g. after an undo restores the same card).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealed, current?.id]);

  // Successfully writing the character out reveals the back automatically —
  // delayed briefly so the writing box's own green "done" flash is visible
  // before the layout swaps out from under it.
  const writeCompleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function handleWriteComplete() {
    setWrittenAttempt(attempt);
    if (writeCompleteTimer.current) clearTimeout(writeCompleteTimer.current);
    writeCompleteTimer.current = setTimeout(() => {
      setRevealed(true);
    }, 600);
  }
  useEffect(() => {
    return () => {
      if (writeCompleteTimer.current) clearTimeout(writeCompleteTimer.current);
    };
  }, []);

  const grade = useRef<(g: Grade) => void>(() => {});
  grade.current = (requested: Grade) => {
    const card = queue[0];
    if (!card) return;
    const g: Grade = timedOut ? "again" : requested;
    const result = scheduleCard(card, g);
    if (timedOut) result.dueInMin = FORCED_AGAIN_MIN;
    const { reps, lapses } = countsAfter(card, g);
    const difficulty = nextDifficulty(card, g);
    const momentum = nextMomentum(card, g);
    const mod = Math.floor(Date.now() / 1000);
    const due = result.dueInMin != null ? mod + Math.round(result.dueInMin * 60) : null;

    const patch = {
      interval: result.interval,
      factor: result.factor,
      reps,
      lapses,
      mod,
      type: result.type,
      queue: result.type,
      learning_step: result.learningStep,
      due,
      difficulty,
      momentum,
    };
    gradeCard(card.source, card.dbId, patch).catch((e) => {
      setSaveError(e instanceof Error ? e.message : "Failed to save — check your connection.");
    });
    // Keeps the deck menu's New/Learn/Due counts honest live, as each card
    // is graded — they're computed from HanziDashboard's own card arrays,
    // which nothing else updates as this session progresses (grading only
    // wrote to Supabase; local state and the DB would otherwise drift apart
    // until a full reload).
    onCardUpdated?.(card.source, card.dbId, patch);
    const reviewId = logReview(card, g, result, shownAtRef.current);

    const rest = queue.slice(1);
    const updatedCard: DueCard = {
      ...card,
      interval: result.interval,
      factor: result.factor,
      reps,
      lapses,
      difficulty,
      momentum,
      isNew: false,
      type: result.type,
      learningStep: result.learningStep,
      due,
      dueDiff: result.dueInMin != null ? null : result.interval <= 0 ? 0 : result.interval,
    };
    lastActions.current = [...lastActions.current, { original: card, graded: updatedCard, reviewId }];

    if (result.dueInMin != null) {
      // Still learning/relearning — holds off the visible queue until its
      // step's delay actually elapses (the timer effect below), instead of
      // instantly cycling back like a graduated card would.
      setPending((p) => [...p, { card: updatedCard, dueAt: Date.now() + result.dueInMin! * 60000 }]);
      setQueue(rest);
    } else {
      setQueue(rest);
    }
    setRevealed(false);
    setTimerEpoch((n) => n + 1);
  };

  // Going back to a front always means a blank writing box. The box stays
  // mounted across a flip, so without a new mount key the finished drawing
  // (and with it the answer) would still be sitting on the front. Also drops
  // a pending auto-reveal, which would flip the card straight back over.
  function resetWritingBox() {
    if (writeCompleteTimer.current) clearTimeout(writeCompleteTimer.current);
    setRedoFor(null);
    setRedoAttempt((n) => n + 1);
  }

  function flipBack() {
    resetWritingBox();
    setRevealed(false);
  }

  const undo = useRef<() => void>(() => {});
  undo.current = () => {
    const stack = lastActions.current;
    const action = stack[stack.length - 1];
    if (!action) return;
    resetWritingBox();
    const patch = {
      interval: action.original.interval,
      factor: action.original.factor,
      reps: action.original.reps,
      lapses: action.original.lapses,
      type: action.original.type,
      queue: action.original.type,
      learning_step: action.original.learningStep,
      due: action.original.due,
      difficulty: action.original.difficulty,
      momentum: action.original.momentum,
    };
    gradeCard(action.original.source, action.original.dbId, patch).catch((e) => {
      setSaveError(e instanceof Error ? e.message : "Failed to undo — check your connection.");
    });
    onCardUpdated?.(action.original.source, action.original.dbId, patch);
    deleteReviewLog(action.original.source, action.original.dbId, action.reviewId);
    setQueue((q) => [action.original, ...q.filter((c) => c.id !== action.graded.id)]);
    setPending((p) => p.filter((x) => x.card.id !== action.graded.id));
    lastActions.current = stack.slice(0, -1);
    setRevealed(false);
    setTimerEpoch((n) => n + 1);
  };

  // Polls for pending learning/relearning cards whose step delay has
  // elapsed and splices them back into the live queue near the front,
  // between the other due cards rather than at the very end. Always the same slot (right after the next card), not
  // a random one, so when a card comes back is predictable.
  useEffect(() => {
    if (pending.length === 0) return;
    const id = setInterval(() => {
      const now = Date.now();
      const ready = pending.filter((p) => p.dueAt <= now);
      if (ready.length === 0) return;
      setPending((p) => p.filter((x) => x.dueAt > now));
      setQueue((q) => {
        const next = [...q];
        ready.forEach(({ card }, i) => {
          next.splice(Math.min(next.length, 2 + i), 0, card);
        });
        return next;
      });
    }, 5000);
    return () => clearInterval(id);
  }, [pending]);

  // The moment the visible queue runs dry with nothing but cooling-down
  // learning cards left (no due/new cards remaining), don't make the user
  // wait out their real timers — just cycle through all of them now,
  // soonest-due first. useLayoutEffect (not useEffect) so this resolves
  // before paint — otherwise "All done!" would flash for a frame first.
  useLayoutEffect(() => {
    if (queue.length > 0 || pending.length === 0) return;
    const sorted = [...pending].sort((a, b) => a.dueAt - b.dueAt);
    setQueue(sorted.map((p) => p.card));
    setPending([]);
  }, [queue.length, pending]);

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.repeat || editOpen) return;
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

      // Front or back, in every deck. A card left on its back is simply not
      // graded, so it's still there next time (same as the Decks button).
      if (e.key === "Escape") { onExit(); return; }
      const action = hotkeyAction(e, "review");
      if (!action) return;
      // Keys like Enter or the arrows would otherwise also press a focused
      // button or scroll the card.
      e.preventDefault();
      if (action === "undo") {
        // On the back of a not-yet-graded card, Undo just flips back to the
        // front of that same card. Only on the front does it fall through
        // to actually undoing the previous card's grade.
        if (revealed) { flipBack(); return; }
        undo.current();
        return;
      }
      if (action === "edit") { if (isAdmin) setEditOpen(true); return; }
      if (action === "browse") {
        if (current) onJumpToCard?.({ source: current.source, dbId: current.dbId });
        return;
      }

      if (action === "flip") {
        if (!revealed) setRevealed(true);
        else grade.current("good");
        return;
      }

      if (action === "redraw" && current?.source === "hanzi") {
        // Swaps whatever's currently drawn for a fresh blank box to trace
        // again, resetting the stroke count — on the front or the back,
        // without giving away the answer.
        if (revealed) {
          setRedoFor(current.id);
          const urls = revealAudioUrls(current);
          if (urls.length > 0) playAudioSequence(urls);
        }
        setRedoAttempt((n) => n + 1);
        return;
      }
      if (action === "redraw" && current && current.source !== "hanzi" && revealed) {
        const urls = revealAudioUrls(current);
        if (urls.length > 0) playAudioSequence(urls);
        return;
      }

      if (!revealed) return;
      // Timed out: only Again exists, so just that key (and flip, above)
      // grades — the others do nothing rather than silently counting as Again.
      if (timedOut && action !== "again") return;
      if (action === "again" || action === "hard" || action === "good" || action === "easy") grade.current(action);
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [revealed, editOpen, current, timedOut, onJumpToCard, onExit]);

  if (!current) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4 max-w-xl mx-auto">
        <p className="text-lg font-semibold text-emerald-600 dark:text-emerald-500">All done!</p>
        <button onClick={onExit} className="text-sm text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors">
          ← Decks
        </button>
      </div>
    );
  }

  const remainingNew = queue.filter((c) => c.isNew).length;
  const remainingLearningInQueue = queue.filter((c) => !c.isNew && isLearning(c.type)).length;
  // Total learning-card count, not just the ones currently past their
  // cooldown — the still-cooling-down ones in `pending` will surface later
  // in this same session regardless, so they still count toward the total.
  const remainingLearning = remainingLearningInQueue + pending.length;
  const remainingDue = queue.length - remainingNew - remainingLearningInQueue;

  return (
    <div className="fixed inset-0 z-30 flex flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-950 px-4 sm:px-8 pt-4 sm:pt-8">
      <div className="relative z-10 w-full shrink-0 flex items-start justify-between">
        {timerOn && (
          <TimerBar
            key={timerSegment}
            timer={timerRemaining}
            segment={timerSegment}
            running={timerRunning}
            timedOut={timedOut}
          />
        )}
        <button
          onClick={onExit}
          className="text-sm text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
        >
          ← {DECK_LABELS[current.source]}
        </button>
        {/* On mobile, Undo is a full-width rectangle under the icon row —
            a bigger tap target than another 16px icon squeezed in the row.
            h-5 on the icon row matches the back button's text-sm line
            height, so both stay aligned now that the header is items-start.
            The icons are centered over the (wider) Undo button. */}
        <div className="flex flex-col items-stretch gap-2">
          <div className="flex items-center justify-center gap-4 h-5">
            <AudioControl />
            <ReviewMenu source={current.source} timerOn={timerOn} onToggleTimer={toggleTimer} showDifficulty={showDifficulty} onToggleDifficulty={toggleDifficulty} />
          </div>
          <button
            onClick={() => { if (revealed) flipBack(); else undo.current(); }}
            aria-label="Undo"
            title="Undo"
            className="md:hidden flex items-center justify-center h-9 min-w-[5rem] rounded-lg border border-zinc-200 dark:border-zinc-800/70 text-zinc-400 dark:text-zinc-500 active:bg-zinc-200/60 dark:active:bg-zinc-900 transition-colors"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
              <path fillRule="evenodd" d="M7.793 2.232a.75.75 0 01-.025 1.06L3.622 7.25h10.128a5.5 5.5 0 010 11H10.5a.75.75 0 010-1.5h3.25a4 4 0 000-8H3.622l4.146 3.957a.75.75 0 01-1.036 1.085l-5.5-5.25a.75.75 0 010-1.085l5.5-5.25a.75.75 0 011.06.025z" clipRule="evenodd" />
            </svg>
          </button>
        </div>
      </div>

      <div className="w-full flex-1 min-h-0 flex flex-col">
        <div
          // On a phone a hanzi card reaches up a little behind the header, so raised
          // text above the box isn't cut off.
          className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col items-center text-center px-4 pb-4 ${isHanzi ? "-mt-4 pt-8 md:mt-0 md:pt-4" : "pt-4"}`}
          onClick={() => {
            // Mobile-only "tap anywhere" affordance — flips the card, then
            // (mirroring the desktop Space-bar behavior) grades it Good on
            // a second tap. Skipped for hanzi cards, where a tap on the
            // writing box has to draw a stroke instead.
            if (current.source === "hanzi") return;
            if (typeof window !== "undefined" && window.innerWidth >= 768) return;
            if (revealed) grade.current("good");
            else setRevealed(true);
          }}
        >
          <div className={`isolate w-full max-w-3xl ${isHanzi ? "mx-auto" : "m-auto"}`}>
            <div className={isHanzi ? ABOVE_BOX : ""}>
            {current.category && (
              <span
                className={`block w-fit mx-auto mb-8 px-4 py-1.5 rounded-full border border-zinc-200 dark:border-zinc-700 text-base font-semibold ${
                  current.category === "saying"
                    ? "text-emerald-700 dark:text-emerald-500"
                    : "text-red-700 dark:text-red-500"
                }`}
              >
                {current.category === "saying" ? "谚语" : "成语"}
              </span>
            )}
            {current.levelLabel && (
              <p className="-mt-16 mb-10 text-xs text-zinc-400 dark:text-zinc-600">{current.levelLabel}</p>
            )}
            {wasNewThisSession && (
              <p className="mb-2 text-xs font-semibold tracking-widest text-emerald-500 dark:text-emerald-400 [text-shadow:0_0_10px_rgba(16,185,129,0.85)]">
                NEW
              </p>
            )}
            {score != null && (difficulty != null || isDifficult) && (
              // Pulled up by its own height, so the card below sits in the
              // same place with and without it.
              <p
                title="Difficulty, 0 (easiest) to 100 (hardest)"
                className={`${isHanzi ? "" : "-mt-7"} mb-3 text-xs leading-4 font-semibold text-[hsl(var(--hue)_80%_33%)] dark:text-[hsl(var(--hue)_80%_60%)] ${fireText}`}
                style={{ "--hue": difficultyHue(score) } as React.CSSProperties}
              >
                {[difficulty != null && (score * 100).toFixed(1), isDifficult && "difficult card"].filter(Boolean).join(" · ")}
              </p>
            )}
            {revealed && current.source !== "hanzi" ? (
              <div className="inline-grid grid-cols-[1.5rem_auto_1.5rem] items-center gap-2">
                <span />
                <p className="text-2xl">
                  <ClickableHanziWord key={current.id} text={current.front} />
                </p>
                <span />
              </div>
            ) : (
              <p className={`text-2xl text-center ${fireText}`}>
                {current.source === "hanzi"
                  ? revealed
                    ? pinyinFrontHeadline(current.sub, current.back)
                    : current.back
                  : current.front}
              </p>
            )}

            {!revealed && current.sentence && current.source !== "hanzi" && (
              <div className="pt-6 mt-4 border-t border-zinc-200 dark:border-zinc-800 text-center">
                <p className="text-2xl whitespace-pre-line">{current.sentence}</p>
              </div>
            )}

            </div>

            {current.source === "hanzi" && (
              <div className="relative mt-6">
                {isDifficult && <FireFrame out={fireOut} />}
                {redoDrawing ? (
                  // No onComplete swap here — finishing a redraw should
                  // settle into its own done state (green flash, pointer
                  // lock release) exactly like the front box does, and stay
                  // put. Swapping back to the front box on completion used
                  // to mount a brand-new, blank instance instead, which
                  // looked like the character just kept resetting.
                  <HanziWritingBox
                    key={`redraw-${current?.id}-${redoAttempt}`}
                    character={current.front}
                    showHeader={false}
                    showReference={false}
                    burning={isDifficult && !fireOut}
                    traceOutline
                    mobileComponents={current.components ? <ComponentsLine components={current.components} /> : undefined}
                  />
                ) : (
                  // Same instance stays mounted across the flip — whatever
                  // the user has drawn (finished or not) must never be wiped
                  // out just by revealing the card. Only R (redoDrawing,
                  // above), Undo (resetWritingBox) or moving to a different card (current.id in the
                  // key) mounts a fresh one — the latter matters because the
                  // one-time pointer-lock re-engage effect inside the box
                  // only ever fires on an actual mount, not a character prop
                  // update.
                  <HanziWritingBox
                    key={`front-${current?.id}-${redoAttempt}`}
                    character={current.front}
                    showHeader={false}
                    showReference={false}
                    burning={isDifficult && !fireOut}
                    traceOutline={current.isNew || revealed}
                    onComplete={handleWriteComplete}
                    mobileComponents={
                      (current.isNew || revealed) && current.components ? <ComponentsLine components={current.components} /> : undefined
                    }
                  />
                )}
              </div>
            )}

            {(revealed || current.isNew) && current.components && (
              // Every case this renders in (isNew front, revealed frozen
              // box, revealed redraw box) already shows the same text on
              // mobile via HanziWritingBox's own mobileComponents prop
              // (above its Hint button) — always hide this copy there to
              // avoid showing it twice.
              <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400 text-center hidden md:block">
                <ComponentsLine components={current.components} />
              </p>
            )}

            {revealed && (
              <div className="space-y-1.5 text-center">
                {current.source !== "hanzi" && (current.sub || current.back) && (
                  <div>
                    {current.sub && (
                      <p className={`text-xl ${idiomRed ? "text-[#8b0000] dark:text-[#e5484d]" : "text-emerald-700 dark:text-emerald-500"}`}>
                        {current.sub}
                      </p>
                    )}
                    {current.back && (
                      <p className="text-2xl whitespace-pre-line">{current.back}</p>
                    )}
                  </div>
                )}
                {current.source === "hanzi" ? (
                  current.dailyWords && (
                    <p className="mt-6 text-2xl whitespace-pre-line">
                      <ClickableHanziWord key={current.id} text={current.dailyWords} />
                    </p>
                  )
                ) : (
                  current.examples && (
                    <p className="mt-6 text-2xl whitespace-pre-line">{current.examples}</p>
                  )
                )}
                {current.source === "hanzi" && current.dailyWordsAudioUrl && (
                  <div className="flex justify-center">
                    <AudioButton src={current.dailyWordsAudioUrl} label="Play pronunciation" />
                  </div>
                )}
                {current.sentence && (
                  <div className="pt-6 mt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-1">
                    <p className="text-2xl">
                      <ClickableHanziWord key={current.id} text={current.sentence} />
                    </p>
                    {current.sentenceMeaning && <p className="text-2xl">{current.sentenceMeaning}</p>}
                    {current.sentenceAudioUrl && (
                      <div className="flex justify-center pt-1">
                        <AudioButton src={current.sentenceAudioUrl} label="Play sentence audio" />
                      </div>
                    )}
                  </div>
                )}
                {current.pictureUrl && (
                  <div className="flex justify-center pt-4">
                    <img src={current.pictureUrl} alt="" className="max-w-[220px] rounded-lg border border-zinc-200 dark:border-zinc-800" />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="shrink-0 bg-zinc-100 dark:bg-zinc-950 flex flex-col items-center gap-3 pt-4 pb-6 px-4">
          {saveError && <p className="text-xs text-red-500">{saveError}</p>}

          {!revealed ? (
            <>
              <p className="text-sm">
                <span className="text-blue-500 font-medium">{remainingNew}</span>
                {" + "}
                {remainingLearning > 0 && (
                  <>
                    <span className="text-red-500 dark:text-red-400 font-medium">{remainingLearning}</span>
                    {" + "}
                  </>
                )}
                <span className="text-emerald-600 dark:text-emerald-500 font-medium underline">{remainingDue}</span>
              </p>
              <button
                onClick={(e) => { e.currentTarget.blur(); setRevealed(true); }}
                className="rounded-full border border-zinc-300 dark:border-zinc-600 px-10 py-2 text-sm text-zinc-800 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                Show Answer
              </button>
            </>
          ) : timedOut ? (
            <div className="flex flex-col items-center gap-1.5 w-full max-w-[8.5rem]">
              <span className="text-xs font-medium text-red-500 dark:text-red-400">Time&apos;s up · {formatMinutes(FORCED_AGAIN_MIN)}</span>
              <button
                onClick={(e) => { e.currentTarget.blur(); grade.current("again"); }}
                className="w-full rounded-full border border-zinc-300 dark:border-zinc-600 py-2 text-sm text-zinc-800 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                Again
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-4 gap-2 w-full max-w-xl">
              {GRADES.map(({ key, label }) => {
                return (
                  <div key={key} className="flex flex-col items-center gap-1.5">
                    <span className="flex flex-col items-center gap-0.5 text-xs font-medium text-zinc-900 dark:text-zinc-100">
                      {difficulty != null && <DifficultyChange change={difficultyChange(current, key)} />}
                      {previewLabel(current, key)}
                    </span>
                    <button
                      onClick={(e) => { e.currentTarget.blur(); grade.current(key); }}
                      className="w-full rounded-full border border-zinc-300 dark:border-zinc-600 py-2 text-sm text-zinc-800 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 transition-colors"
                    >
                      {label}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {editOpen && (
        <EditPanel
          card={current}
          onClose={() => setEditOpen(false)}
          onSave={(front, sub, back, components, examples, category, sentence, sentencePinyin, sentenceMeaning) => {
            gradeCard(
              current.source,
              current.dbId,
              buildEditUpdates(current.source, front, sub, back, components, examples, category, sentence, sentencePinyin, sentenceMeaning)
            ).catch((e) => {
              setSaveError(e instanceof Error ? e.message : "Failed to save edit.");
            });
            setQueue((q) =>
              q.map((c) =>
                c.id === current.id
                  ? {
                      ...c,
                      front,
                      sub,
                      back,
                      ...(current.source === "hanzi" ? { components, examples } : {}),
                      ...(current.source === "idioms" ? { category: (category || null) as DueCard["category"] } : {}),
                      ...(current.source !== "hanzi" ? { sentence, sentencePinyin, sentenceMeaning } : {}),
                    }
                  : c
              )
            );
            setEditOpen(false);
          }}
          onPictureUpdated={(url) => {
            setQueue((q) => q.map((c) => (c.id === current.id ? { ...c, pictureUrl: url } : c)));
          }}
        />
      )}
    </div>
  );
}

// What was studied in the current study day, for the counts in the deck list.
export interface TodayCounts {
  day: string;
  stats: { count: number; minutes: number; secPerCard: number };
  newToday: Record<DeckKey, number>;
  newIds: Set<string>;
  reviewed: Set<string>;
}

function countToday({ rows, seenBefore }: RecentReviews): TodayCounts {
  const day = studyDayKey();
  const isToday = (r: RecentReviews["rows"][number]) => studyDayKey(new Date(r.reviewed_at).getTime()) === day;
  const todays = rows.filter(isToday);
  const timeMs = todays.reduce((s, r) => s + r.time_taken_ms, 0);
  // The rows can start before today: a card in those was seen before too.
  const seen = new Set([...(seenBefore ?? []), ...rows.filter((r) => !isToday(r)).map((r) => `${r.source}:${r.db_id}`)]);
  const newToday: Record<DeckKey, number> = { hanzi: 0, hsk3: 0, random_words: 0, idioms: 0 };
  const newIds = new Set<string>();
  for (const r of todays) {
    const source = r.source as DeckKey;
    if (r.review_type !== 0 || !(source in newToday) || seen.has(`${source}:${r.db_id}`)) continue;
    const id = `${source === "hanzi" || source === "hsk3" ? source : "wp"}-${r.db_id}`;
    if (!newIds.has(id)) newToday[source]++;
    newIds.add(id);
  }
  return {
    day,
    stats: { count: todays.length, minutes: timeMs / 60000, secPerCard: todays.length > 0 ? timeMs / todays.length / 1000 : 0 },
    newToday,
    newIds,
    reviewed: new Set(todays.filter((r) => r.review_type === 1).map((r) => `${r.source}:${r.db_id}`)),
  };
}

export default function FlashcardTab({
  cards,
  hsk3Coverage,
  wordsPhrases,
  onJumpToCard,
  onReviewingChange,
  onCardUpdated,
  recentReviews,
  lastToday,
}: {
  cards: HanziCard[];
  hsk3Coverage: Hsk3Coverage;
  wordsPhrases: WordPhrase[];
  onJumpToCard?: (card: { source: DeckKey; dbId: number | string }) => void;
  onReviewingChange?: (active: boolean) => void;
  onCardUpdated?: (source: DeckKey, dbId: number | string, patch: CardStatPatch) => void;
  recentReviews?: RecentReviews | null; // loaded with the page
  lastToday?: RefObject<TodayCounts | null>; // kept while another tab is open
}) {
  const isAdmin = useIsAdmin();
  const [selectedDeck, setSelectedDeck] = useState<DeckKey | null>(null);
  // Intermediate screen (New/Learning/To Review + Study Now)
  // shown between picking a deck and actually entering review — distinct
  // from selectedDeck so exiting a session can drop back to the deck list
  // rather than straight back into this screen.
  const [overviewFor, setOverviewFor] = useState<DeckKey | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // The flip key (Space) = Study Now on the deck-overview screen, mirroring its use
  // as the primary reveal/grade action once inside a review session.
  useEffect(() => {
    if (!overviewFor || selectedDeck) return;
    function handleKey(e: KeyboardEvent) {
      if (hotkeyAction(e, "review") === "flip") {
        e.preventDefault();
        setSelectedDeck(overviewFor);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [overviewFor, selectedDeck]);

  // Session-limit settings (new cards/day, max reviews/day) live in
  // Supabase, not just localStorage — otherwise phone and desktop each keep
  // their own independent value. Pull the server's copy into localStorage
  // once on load (last write wins), then bump settingsSynced so the deck
  // counts below recompute against the now-current values.
  const [settingsSynced, setSettingsSynced] = useState(0);
  useEffect(() => {
    fetch("/api/hanzi-settings")
      .then((r) => r.json())
      .then(
        (
          byDeck: Record<
            string,
            {
              new_cards: number | null;
              max_reviews: number | null;
              word_count: number | null;
              sentence_max_chars: number | null;
              voice: string | null;
            }
          >
        ) => {
          for (const [deck, s] of Object.entries(byDeck)) {
            if (s.new_cards != null) localStorage.setItem(newCardsKey(deck as DeckKey), String(s.new_cards));
            if (s.max_reviews != null) localStorage.setItem(maxReviewsKey(deck as DeckKey), String(s.max_reviews));
            if (s.word_count != null) localStorage.setItem(wordCountKey(deck as DeckKey), String(s.word_count));
            if (s.sentence_max_chars != null)
              localStorage.setItem(sentenceMaxCharsKey(deck as DeckKey), String(s.sentence_max_chars));
            if (s.voice != null) localStorage.setItem(voiceKey(deck as DeckKey), s.voice);
          }
          setSettingsSynced((n) => n + 1);
        }
      )
      .catch(() => {});
  }, []);
  useEffect(() => {
    onReviewingChange?.(selectedDeck !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDeck]);

  // From today's rows in review_log.
  const [todayStats, setTodayStats] = useState<{ count: number; minutes: number; secPerCard: number } | null>(null);
  // How many distinct new cards have already been introduced today, per
  // deck — subtracted from "New cards per day" in countDeck/the queue
  // build so that cap acts as a per-day allowance instead of resetting
  // every time the deck is re-entered. review_type 0 covers a card's
  // original learn-phase (its true first review, plus any same-day "Again"
  // re-shows before it graduates) and never applies to a card relearning
  // after a lapse on some later day (that's review_type 2) — so deduping
  // today's review_type-0 rows by (source, db_id) gives an accurate count
  // without needing a dedicated "was this a new card" column. Except a card
  // still in its learning steps past the 02:00 day start keeps logging review_type 0
  // the next day too — those come back in the API's `seenBefore` and are
  // skipped, or they'd eat into today's allowance a second time.
  const [newToday, setNewToday] = useState<Record<DeckKey, number>>({ hanzi: 0, hsk3: 0, random_words: 0, idioms: 0 });
  // Cards that came up as a due review today ("source:db_id"), counted against
  // "Maximum reviews per day" the same way. Only review_type 1 rows, so
  // learning steps and repeating a forgotten card don't use up the limit.
  const [reviewedToday, setReviewedToday] = useState<Set<string>>(new Set());
  // True only once the *real* (server-verified) count has resolved for the
  // current deck-menu visit — false while a fresh fetch is in flight, so a
  // review session started right then can't build its new-card allowance
  // off the stale cached count and quietly bake in extra new cards. Reset
  // to false the moment we're back at the deck menu (about to re-fetch),
  // not just once ever, so a fast exit-then-reenter can't race a
  // still-in-flight refetch either.
  const [newTodayFetched, setNewTodayFetched] = useState(false);
  // Today's saved review order per deck (see applySavedOrder). Re-fetched on
  // every return to the deck menu, like newToday, and a session doesn't
  // start until it has resolved — ReviewSession only reads its queue once.
  const [savedOrders, setSavedOrders] = useState<Partial<Record<DeckKey, string[]>>>({});
  const [savedOrdersFetched, setSavedOrdersFetched] = useState(false);
  // Full DueCard.id set of every card introduced as new today (not just
  // this session) — the NEW badge should keep showing for a card even
  // after a reload/re-entry later the same day, not just within the one
  // continuous session it first appeared in.
  const [newTodayIds, setNewTodayIds] = useState<Set<string>>(new Set());
  // Whether newToday holds a real answer yet. Normally at once, from the counts
  // that came with the page (see showToday). Without those the menu leaves New
  // and a limited deck's Due blank until the fetch resolves: showing the full daily
  // limit (or a count saved on this device, outdated after studying on
  // another) flashed a wrong number before the right one. Stays true after
  // that, since handleCardUpdated keeps newToday current during a session.
  const [newTodayKnown, setNewTodayKnown] = useState(false);
  // The current study day. A page left open overnight must notice the new
  // day: otherwise yesterday's reviews keep counting against today's limits
  // (100 done yesterday with a limit of 100 showed 0 due in the morning).
  const [day, setDay] = useState(() => studyDayKey());
  const countedDay = useRef(day);
  useEffect(() => {
    const check = () => setDay(studyDayKey());
    const timer = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, []);

  // Grading a never-studied card counts it as introduced right away, and
  // undoing that gives it back, so the menu is already right when a session
  // ends instead of waiting for the refetch. Only grading sets `mod`; an
  // undo that lands back on reps 1 must not count as a new card.
  function handleCardUpdated(source: DeckKey, dbId: number | string, patch: CardStatPatch) {
    onCardUpdated?.(source, dbId, patch);
    // Only grading sets `mod`; an undo that puts a card back in the review
    // stage (type 2) undid today's review of it.
    const reviewKey = `${source}:${dbId}`;
    const wasDue = deckCards[source].some((c) => toDueCard(source, c, null, false).dbId === dbId && c.type === 2 && (c.reps ?? 0) > 0);
    if (patch.mod != null && wasDue) setReviewedToday((prev) => new Set(prev).add(reviewKey));
    else if (patch.mod == null && patch.type === 2)
      setReviewedToday((prev) => new Set([...prev].filter((k) => k !== reviewKey)));
    const id = `${source === "hanzi" || source === "hsk3" ? source : "wp"}-${dbId}`;
    const introduced = patch.reps === 1 && patch.mod != null && !newTodayIds.has(id);
    const undone = patch.reps === 0 && newTodayIds.has(id);
    if (!introduced && !undone) return;
    setNewTodayIds((prev) => {
      const next = new Set(prev);
      if (introduced) next.add(id);
      else next.delete(id);
      return next;
    });
    setNewToday((n) => ({ ...n, [source]: Math.max(0, n[source] + (introduced ? 1 : -1)) }));
  }

  const countsDay = useRef(""); // the study day these counts are from
  function showToday(t: TodayCounts) {
    countsDay.current = t.day;
    setTodayStats(t.stats);
    setNewToday(t.newToday);
    setNewTodayIds(t.newIds);
    setReviewedToday(t.reviewed);
    setNewTodayKnown(true);
  }
  // Fills in the counts the moment the page (or this tab) opens; the fetch
  // below then confirms them. In an effect because the study day depends on the
  // device's time zone, which the server render doesn't know.
  useEffect(() => {
    const known = lastToday?.current ?? (recentReviews ? countToday(recentReviews) : null);
    if (known?.day === studyDayKey()) showToday(known);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (lastToday && newTodayKnown && todayStats)
      lastToday.current = { day: countsDay.current, stats: todayStats, newToday, newIds: newTodayIds, reviewed: reviewedToday };
  }, [lastToday, newTodayKnown, todayStats, newToday, newTodayIds, reviewedToday]);

  useEffect(() => {
    // Re-fetches every time the deck menu becomes visible again (including
    // right after finishing a review session, since selectedDeck going back
    // to null re-runs this) — otherwise the count you just earned wouldn't
    // show up until the whole tab remounted.
    if (selectedDeck !== null) return;
    setNewTodayFetched(false);
    setSavedOrdersFetched(false);
    fetch(`/api/session-order?day=${encodeURIComponent(studyDayKey())}`)
      .then((r) => r.json())
      .then((d) => setSavedOrders(d.orders ?? {}))
      .catch(() => setSavedOrders({}))
      .finally(() => setSavedOrdersFetched(true));
    // Scoped to the start of today's study day (02:00, see card-utils) — a
    // revlog with months of history has no reason to be paged through in
    // full just to answer a same-day question.
    fetch(`/api/review-log?since=${encodeURIComponent(studyDayStart().toISOString())}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error || !Array.isArray(d.rows)) {
          setNewTodayFetched(true);
          setNewTodayKnown(true);
          return;
        }
        showToday(countToday(d));
        setNewTodayFetched(true);
      })
      .catch(() => {
        setNewTodayFetched(true);
        setNewTodayKnown(true);
      });
  }, [selectedDeck, day]);

  const hsk3Known = useMemo(
    () =>
      LEVELS.flatMap(({ key, label }) =>
        (hsk3Coverage.levels[key] ?? []).filter((w) => w.known).map((w) => ({ ...w, levelLabel: label }))
      ),
    [hsk3Coverage]
  );
  const randomWords = useMemo(() => wordsPhrases.filter((w) => w.source === "random_words"), [wordsPhrases]);
  const idioms = useMemo(() => wordsPhrases.filter((w) => w.source === "idioms"), [wordsPhrases]);

  const deckCards: Record<DeckKey, AnyCard[]> = { hanzi: cards, hsk3: hsk3Known, random_words: randomWords, idioms };

  const decks = useMemo(
    () => [
      countDeck("hanzi", cards, mounted, newTodayKnown ? newToday.hanzi : null, newTodayKnown ? reviewedIn(reviewedToday, "hanzi") : null),
      countDeck("hsk3", hsk3Known, mounted, newTodayKnown ? newToday.hsk3 : null, newTodayKnown ? reviewedIn(reviewedToday, "hsk3") : null),
      countDeck("random_words", randomWords, mounted, newTodayKnown ? newToday.random_words : null, newTodayKnown ? reviewedIn(reviewedToday, "random_words") : null),
      countDeck("idioms", idioms, mounted, newTodayKnown ? newToday.idioms : null, newTodayKnown ? reviewedIn(reviewedToday, "idioms") : null),
    ].filter((d) => decksFor(isAdmin).includes(d.key)),
    [cards, hsk3Known, randomWords, idioms, mounted, newToday, reviewedToday, newTodayKnown, settingsSynced, isAdmin]
  );

  const limitReached = !!decks.find((d) => d.key === (selectedDeck ?? overviewFor))?.overLimit;

  const { queue, pending } = useMemo(() => {
    if (!selectedDeck) return { queue: [], pending: [] };
    const items =
      selectedDeck === "hanzi"
        ? cards.map((card) => ({ key: "hanzi" as const, card }))
        : selectedDeck === "hsk3"
        ? hsk3Known.map((card) => ({ key: "hsk3" as const, card }))
        : selectedDeck === "random_words"
        ? randomWords.map((card) => ({ key: "random_words" as const, card }))
        : idioms.map((card) => ({ key: "idioms" as const, card }));
    // Zero (not the cached/stale count) while a fresh fetch of today's
    // real total is in flight — see newTodayFetched above.
    const newCardsLimit = newTodayFetched ? newCardAllowance(selectedDeck, newToday[selectedDeck]) : 0;
    const reviewsLimit = reviewAllowance(selectedDeck, newTodayFetched ? reviewedIn(reviewedToday, selectedDeck) : null) ?? 0;
    const built = buildQueue(items, reviewsLimit, newCardsLimit);
    const saved = savedOrders[selectedDeck];
    return saved ? { ...built, queue: applySavedOrder(built.queue, saved) } : built;
  }, [selectedDeck, cards, hsk3Known, randomWords, idioms, newToday, reviewedToday, newTodayFetched, settingsSynced, savedOrders]);

  // Waits for both fetches so the order saved below already includes the
  // day's real new-card allowance (see newTodayFetched).
  const sessionReady = savedOrdersFetched && newTodayFetched;

  // First session of the day for this deck: save its order so re-entering
  // later (here or on another device) resumes it. Kept locally too, so a
  // re-entry before the menu's refetch lands still uses it.
  useEffect(() => {
    if (!selectedDeck || !sessionReady || savedOrders[selectedDeck] || queue.length === 0) return;
    const cardIds = queue.map((c) => c.id);
    setSavedOrders((o) => ({ ...o, [selectedDeck]: cardIds }));
    fetch("/api/session-order", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deck: selectedDeck, day: studyDayKey(), card_ids: cardIds }),
    }).catch(() => {});
  }, [selectedDeck, sessionReady, savedOrders, queue]);

  // Warms the very first card's audio/picture for every deck while still
  // sitting on the deck menu, so picking a deck doesn't cost a fetch on
  // card one — the prefetch inside ReviewSession only covers upcoming
  // cards *within* an already-started session, not the moment of entry.
  const menuPrefetchedUrls = useRef(new Set<string>()).current;
  useEffect(() => {
    if (selectedDeck) return;
    const perDeckItems: { key: DeckKey; card: AnyCard }[][] = [
      cards.map((card) => ({ key: "hanzi" as const, card })),
      hsk3Known.map((card) => ({ key: "hsk3" as const, card })),
      randomWords.map((card) => ({ key: "random_words" as const, card })),
      idioms.map((card) => ({ key: "idioms" as const, card })),
    ];
    for (const [i, items] of perDeckItems.entries()) {
      const key = (["hanzi", "hsk3", "random_words", "idioms"] as const)[i];
      const { queue: q, pending: p } = buildQueue(items, loadMaxReviews(key), newCardAllowance(key, 0));
      const first = q[0] ?? p[0]?.card;
      if (!first) continue;
      for (const url of revealAudioUrls(first)) preloadAudio(url);
      if (first.pictureUrl && !menuPrefetchedUrls.has(first.pictureUrl)) {
        menuPrefetchedUrls.add(first.pictureUrl);
        const img = new Image();
        img.src = first.pictureUrl;
      }
    }
  }, [selectedDeck, cards, hsk3Known, randomWords, idioms, menuPrefetchedUrls]);

  // Esc = back to the deck list from the deck-overview screen and from the
  // "All caught up!" screen. Inside a live review session ReviewSession
  // owns Escape itself, so this only listens when no session is mounted.
  const sessionEmpty = sessionReady && queue.length === 0 && pending.length === 0;
  const escToDecks = !!overviewFor && (!selectedDeck || sessionEmpty);
  useEffect(() => {
    if (!escToDecks) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setSelectedDeck(null);
        setOverviewFor(null);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [escToDecks]);

  // New study day: drop yesterday's counts, leaving New/Due blank until the
  // fetch above (it also runs on `day`) has today's. A running session goes
  // on undisturbed; a "Done for today!" screen goes back to the deck.
  useEffect(() => {
    if (countedDay.current === day) return;
    countedDay.current = day;
    setNewToday({ hanzi: 0, hsk3: 0, random_words: 0, idioms: 0 });
    setReviewedToday(new Set());
    setNewTodayIds(new Set());
    setNewTodayKnown(false);
    setTodayStats(null);
    if (sessionEmpty) setSelectedDeck(null);
  }, [day, sessionEmpty]);

  if (!overviewFor && !selectedDeck) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-3">
        <DeckMenu decks={decks} onSelect={setOverviewFor} />
        {todayStats && todayStats.count > 0 && (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Studied <span className="font-semibold tabular-nums text-zinc-700 dark:text-zinc-200">{todayStats.count}</span> cards in{" "}
            <span className="font-semibold tabular-nums text-zinc-700 dark:text-zinc-200">{todayStats.minutes.toFixed(1)}</span> minutes (
            <span className="tabular-nums">{todayStats.secPerCard.toFixed(1)}s/card</span>)
          </p>
        )}
      </div>
    );
  }

  if (overviewFor && !selectedDeck) {
    const d = decks.find((deck) => deck.key === overviewFor);
    const finished = d?.newCount === 0 && d.learnCount === 0 && d.dueCount === 0;
    return (
      <div className="fixed inset-0 z-30 flex flex-col overflow-hidden bg-zinc-100 dark:bg-zinc-950 px-4 sm:px-8 pt-4 sm:pt-8">
        <div className="w-full shrink-0">
          <button
            onClick={() => setOverviewFor(null)}
            className="text-sm text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
          >
            ← Decks
          </button>
        </div>
        <div className="flex-1 flex flex-col items-center justify-center gap-6">
          <h2 className="text-xl font-bold text-zinc-900 dark:text-zinc-100">{DECK_LABELS[overviewFor]}</h2>
          <div className="space-y-2 text-base">
            <p className="flex items-center justify-between gap-8">
              <span className="text-zinc-600 dark:text-zinc-300">New:</span>
              <span className="font-semibold tabular-nums text-blue-500 dark:text-blue-400">{d?.newCount ?? ""}</span>
            </p>
            <p className="flex items-center justify-between gap-8">
              <span className="text-zinc-600 dark:text-zinc-300">Learning:</span>
              <span className="font-semibold tabular-nums text-red-500 dark:text-red-400">{d?.learnCount ?? 0}</span>
            </p>
            <p className="flex items-center justify-between gap-8">
              <span className="text-zinc-600 dark:text-zinc-300">To Review:</span>
              <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-500">{d?.dueCount ?? ""}</span>
            </p>
          </div>
          {finished ? (
            <p className="text-sm font-medium text-emerald-600 dark:text-emerald-500">{limitReached ? "Done for today!" : "All caught up!"}</p>
          ) : (
            <button
              onClick={() => setSelectedDeck(overviewFor)}
              className="rounded-lg bg-zinc-800 dark:bg-zinc-200 px-6 py-2.5 text-sm font-medium text-white dark:text-zinc-900"
            >
              Study Now
            </button>
          )}
          {hasUploads(overviewFor) && <ScreenshotUploadButton key={overviewFor} targetSource={overviewFor} />}
        </div>
      </div>
    );
  }

  if (!sessionReady) return <div className="min-h-[70vh]" />;

  if (queue.length === 0 && pending.length === 0) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4 max-w-xl mx-auto">
        <div className="w-full rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm dark:shadow-none p-10 text-center">
          <p className="text-lg font-semibold text-emerald-600 dark:text-emerald-500">{limitReached ? "Done for today!" : "All caught up!"}</p>
          <p className="text-sm text-zinc-500 mt-1">
            {limitReached ? "You reached this deck\u2019s daily limit. The rest wait for tomorrow." : "Nothing due in this deck right now."}
          </p>
        </div>
        <button
          onClick={() => {
            setSelectedDeck(null);
            setOverviewFor(null);
          }}
          className="text-sm text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 transition-colors"
        >
          ← Decks
        </button>
      </div>
    );
  }

  return (
    <TrackpadModeProvider key={selectedDeck}>
      <GridPrefProvider>
          <ReviewSession
            initialQueue={queue}
            initialPending={pending}
            newTodayIds={newTodayIds}
            onExit={() => {
              setSelectedDeck(null);
              setOverviewFor(null);
            }}
            onJumpToCard={onJumpToCard}
            onCardUpdated={handleCardUpdated}
          />
      </GridPrefProvider>
    </TrackpadModeProvider>
  );
}
