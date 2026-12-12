"use client";

import { createContext, useContext, useMemo, useRef, useState, useEffect, useLayoutEffect, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { type HanziCard } from "./CharacterGrid";
import { cardDueDiff } from "./card-utils";
import { type Hsk3Coverage, type Hsk3Word, LEVELS } from "./Hsk3Grid";
import HanziWritingBox from "./HanziWritingBox";
import { TrackpadModeProvider, useTrackpadModeContext } from "./TrackpadModeContext";
import { GridPrefProvider, useGridPref } from "./GridPrefContext";
import ScreenshotUploadButton from "./ScreenshotUploadButton";
import { parseComponents, lookupKey, type ComponentPart } from "./components-parse";

export interface WordPhrase {
  note_id: number;
  source: "random_words" | "idioms";
  word: string;
  pinyin: string | null;
  meaning: string | null;
  // idioms only — "saying" (谚语) or "idiom" (成语), mirroring the two
  // categories the Anki deck this was migrated from used.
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
const NEW_TODAY_CACHE_KEY = "hanziNewTodayCache";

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

export const KOKORO_VOICES = [
  { value: "zm_yunxi", label: "Yunxi (male)" },
  { value: "zm_yunjian", label: "Yunjian (male)" },
  { value: "zm_yunxia", label: "Yunxia (male)" },
  { value: "zm_yunyang", label: "Yunyang (male)" },
  { value: "zf_xiaobei", label: "Xiaobei (female)" },
  { value: "zf_xiaoni", label: "Xiaoni (female)" },
  { value: "zf_xiaoxiao", label: "Xiaoxiao (female)" },
  { value: "zf_xiaoyi", label: "Xiaoyi (female)" },
] as const;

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
  type: number; // 0=new, 1=learning, 2=review, 3=relearning — Anki's own convention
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

// Anki's actual default scheduling ("Basic" preset): new cards step through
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

// Mirrors Anki's real per-card state machine rather than a flat SM-2 formula:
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
        return { interval: 0, factor: Math.max(MIN_FACTOR, factor - 200), type: 3, learningStep: 0, dueInMin: steps[0] };
      case "hard":
        return { interval: 0, factor: Math.max(MIN_FACTOR, factor - 150), type: 3, learningStep: stepIndex, dueInMin: steps[stepIndex] * 1.5 };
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
const MAX_LOGGED_TIME_MS = 60000; // matches Anki's own revlog cap

// Logs a single review to review_log — this is what makes reviews graded
// directly on the site (not just ones synced in from Anki) show up in the
// Statistics tab's calendar/hourly/answer-button charts. Fire-and-forget:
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

interface DeckCounts {
  key: DeckKey;
  label: string;
  // null until `mounted` — these depend on a per-device localStorage cap
  // that isn't known during SSR/the hydration render, and guessing with a
  // hard-coded default was itself the bug: it visibly flashed whenever a
  // user's real setting differed from that default. No number at all for
  // one frame reads as "still loading," not as a wrong answer.
  newCount: number | null;
  learnCount: number;
  dueCount: number | null;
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

// In Anki's own state model: type 1 = learning, type 3 = relearning.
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

// Anki doesn't shuffle new and due cards into one random pool — it gathers
// each separately (in a stable order) and interleaves new cards into the
// due list at a fixed, ratio-based spacing, so they show up at regular
// intervals instead of clustering or vanishing to the very end. Mirrors
// that instead of randomizing: same deck state always produces the same
// session order, and a `step`-cards-apart new card is never a surprise.
function interleave<T>(due: T[], newOnes: T[]): T[] {
  if (newOnes.length === 0) return due;
  if (due.length === 0) return newOnes;
  // Reserve a few due cards at the end that never get a new card inserted
  // after them. Spacing purely by due.length/newOnes.length put the *last*
  // new card's insertion point right at due.length by construction, so it
  // was almost always literally the final card of the session — graded
  // once, then nothing left to reinforce it before the session ended.
  const tailBuffer = Math.min(3, Math.floor(due.length / 2));
  const bodyLength = due.length - tailBuffer;
  const step = bodyLength / newOnes.length;
  const out: T[] = [];
  let newIdx = 0;
  // Starting the first insertion point at half a step (rather than a full
  // step) brings the first new card in quickly, while every later one still
  // lands a full `step` after the previous — same even spacing throughout,
  // just shifted earlier so the wait isn't front-loaded onto card one.
  let nextInsertAt = step / 2;
  for (let i = 0; i < bodyLength; i++) {
    out.push(due[i]);
    if (newIdx < newOnes.length && i + 1 >= nextInsertAt) {
      out.push(newOnes[newIdx++]);
      nextInsertAt += step;
    }
  }
  while (newIdx < newOnes.length) out.push(newOnes[newIdx++]);
  for (let i = bodyLength; i < due.length; i++) out.push(due[i]);
  return out;
}

// interleave() spaces new cards by how many due cards are left, so
// rebuilding the queue after leaving mid-session would land the remaining
// new cards at different spots. Instead, the first queue of the day is
// saved (see /api/session-order) and every later rebuild that day keeps
// those cards in the saved order — graded ones are simply gone. Anything
// not in the saved order (a card that became due since) is merged in:
// due cards up front, new cards interleaved as usual.
function applySavedOrder(queue: DueCard[], savedIds: string[]): DueCard[] {
  const rank = new Map(savedIds.map((id, i) => [id, i]));
  const saved = queue.filter((c) => rank.has(c.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const unsaved = queue.filter((c) => !rank.has(c.id));
  return [
    ...unsaved.filter((c) => !c.isNew),
    ...interleave(saved, unsaved.filter((c) => c.isNew)),
  ];
}

// Each card's permanent place in the review order: a hash of its stable id,
// so it's random with respect to frequency rank / HSK level / the word
// itself, yet never changes from day to day (and needs no stored column —
// a newly created card gets its slot automatically). Fetch order used to
// leak through instead: rarest hanzi and highest HSK levels always came
// last, when tired, so they lapsed, came due again the next day, and
// landed at the end again.
function fixedPosition(id: string): number {
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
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

// Due/overdue cards are sorted by fixedPosition (see above); new cards keep
// their fetch order (rank/frequency for hanzi — introduction order is
// intentional). Each list is capped at `maxReviews`/`newCardsLimit`, then
// interleaved. Fully deterministic, so re-entering the same deck without
// grading anything gives the same session back.
// Learning/relearning cards use a real epoch-seconds `due` timestamp
// (matching Anki's own convention for these queues), not a day count.
function isLearningCardDue(due: number | null | undefined) {
  return due != null && due <= Math.floor(Date.now() / 1000);
}

function buildQueue(
  items: { key: DeckKey; card: AnyCard }[],
  maxReviews: number,
  newCardsLimit: number
): { queue: DueCard[]; pending: { card: DueCard; dueAt: number }[] } {
  const due: DueCard[] = [];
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
      due.push(toDueCard(key, card, diff, false));
    } else if (isNeverStudied(card.reps)) {
      newOnes.push(toDueCard(key, card, null, true));
    }
  }
  learning.sort((a, b) => (a.due ?? 0) - (b.due ?? 0));
  due.sort((a, b) => fixedPosition(a.id) - fixedPosition(b.id));
  return {
    // Interleaved, not due-then-new — with a large due backlog, appending
    // new cards after all of it meant they'd only ever come up once every
    // due card in the session had already been cleared, which in practice
    // was "never" for a big deck.
    queue: interleave([...learning, ...due].slice(0, maxReviews), newOnes.slice(0, newCardsLimit)),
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

// Counts shown in the deck menu — computed from our own data, not Anki.
// New/Due are capped by the same session settings the review queue itself
// uses, so the numbers shown are exactly what pressing into the deck yields.
function countDeck(key: DeckKey, items: AnyCard[], mounted: boolean, newIntroducedToday: number): DeckCounts {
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
  // "New cards per session" is meant as a per-day allowance, not something
  // that resets every time the deck is re-entered — subtract however many
  // distinct new cards have already been introduced today (see the
  // newIntroducedToday computation below) so the number actually counts
  // down over the course of a day instead of always showing the raw cap.
  const cap = mounted ? newCardAllowance(key, newIntroducedToday) : null;
  return {
    key,
    label: DECK_LABELS[key],
    newCount: cap == null ? null : Math.min(newCount, cap),
    learnCount,
    dueCount: mounted ? Math.min(dueCount, loadMaxReviews(key)) : null,
  };
}

// Anki's deck list "new" and "learn" counts respect each deck's configured
// daily limits (e.g. new cards/day) and today's scheduling state — not just
// "how many cards have never been studied". Rather than reimplement that,
// ask AnkiConnect directly so the numbers always match Anki's own screen.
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
  const [wordCount, setWordCount] = useState(() => loadWordCount(deckKey));
  const [sentenceMaxChars, setSentenceMaxChars] = useState(() => loadSentenceMaxChars(deckKey));
  const [voice, setVoice] = useState(() => loadVoice(deckKey));

  return (
    <div className="fixed inset-0 z-40 bg-black/20 flex items-center justify-center px-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xs max-h-[85vh] overflow-y-auto rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-4 space-y-3"
      >
        <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">Session limits</p>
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
          <span className="text-xs text-zinc-500">Maximum reviews per session</span>
          <input
            type="number"
            min={1}
            value={maxReviews}
            onChange={(e) => setMaxReviews(parseInt(e.target.value, 10) || 1)}
            className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm tabular-nums text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
          />
        </label>
        <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
          Controls how many cards show up in a review session here. Doesn&apos;t affect Anki&apos;s own limits.
        </p>

        <div className="pt-1 border-t border-zinc-100 dark:border-zinc-800 space-y-3">
          <p className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 pt-2">Daily refresh</p>
          {deckKey === "hanzi" ? (
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Daily practice words</span>
              <input
                type="number"
                min={1}
                value={wordCount}
                onChange={(e) => setWordCount(parseInt(e.target.value, 10) || 1)}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm tabular-nums text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
          ) : (
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Max sentence length (characters)</span>
              <input
                type="number"
                min={1}
                value={sentenceMaxChars}
                onChange={(e) => setSentenceMaxChars(parseInt(e.target.value, 10) || 1)}
                className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm tabular-nums text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
              />
            </label>
          )}
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">Voice</span>
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value)}
              className="w-full rounded-md border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1.5 text-sm text-zinc-800 dark:text-zinc-200 focus:outline-none focus:ring-1 focus:ring-zinc-400"
            >
              {KOKORO_VOICES.map((v) => (
                <option key={v.value} value={v.value}>{v.label}</option>
              ))}
            </select>
          </label>
          <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
            Used by the nightly local refresh job — takes effect on this deck&apos;s next daily update, not retroactively.
          </p>
        </div>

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

  // Every deck's newCount/dueCount go null (or not) together — they're all
  // gated by the same `mounted` flag in countDeck — so any one deck being
  // null means the aggregate row should stay blank too, not add up to a
  // premature 0.
  const countsReady = decks.every((d) => d.newCount != null && d.dueCount != null);
  const totals = {
    newCount: countsReady ? decks.reduce((s, d) => s + (d.newCount ?? 0), 0) : null,
    learnCount: decks.reduce((s, d) => s + d.learnCount, 0),
    dueCount: countsReady ? decks.reduce((s, d) => s + (d.dueCount ?? 0), 0) : null,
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
        return (
          <div key={d.key} className="relative border-b border-zinc-100 dark:border-zinc-800 last:border-b-0 group">
            <div className="w-full grid grid-cols-[1fr_36px_36px_36px_28px] sm:grid-cols-[minmax(240px,auto)_68px_68px_68px_32px] items-center gap-2 sm:gap-3 px-3 sm:px-5 py-3.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800/60">
              <button
                onClick={() => onSelect(d.key)}
                disabled={!notYetKnown && total === 0}
                className="pl-[18px] text-left text-sm text-zinc-800 dark:text-zinc-100 disabled:cursor-default disabled:opacity-60 hover:underline"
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

export function HotkeyRow({ keys, description }: { keys: string[]; description: string }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs text-zinc-500 dark:text-zinc-400">
      <span>{description}</span>
      <span className="flex items-center gap-1 shrink-0">
        {keys.map((key) => (
          <kbd
            key={key}
            className="rounded border border-zinc-300 dark:border-zinc-600 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:text-zinc-300"
          >
            {key}
          </kbd>
        ))}
      </span>
    </div>
  );
}

function TrackpadToggleButton() {
  const { trackpadMode, toggle } = useTrackpadModeContext();
  return (
    <button
      onClick={toggle}
      aria-pressed={trackpadMode}
      title="Toggle trackpad mode (T)"
      className={`inline-flex items-center h-4 leading-none text-[11px] uppercase tracking-wide transition-colors ${
        trackpadMode
          ? "text-blue-500 dark:text-blue-400 [text-shadow:0_0_10px_rgba(59,130,246,0.85)]"
          : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
      }`}
    >
      Trackpad
    </button>
  );
}

function GridToggleButton() {
  const { showGrid, toggle } = useGridPref();
  return (
    <button
      onClick={toggle}
      aria-pressed={showGrid}
      title="Toggle writing-box grid"
      className={`inline-flex items-center h-4 leading-none text-sm transition-colors ${
        showGrid
          ? "text-blue-500 dark:text-blue-400 [text-shadow:0_0_10px_rgba(59,130,246,0.85)]"
          : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
      }`}
    >
      田
    </button>
  );
}

function TimerToggleButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={(e) => { e.currentTarget.blur(); onToggle(); }}
      aria-pressed={on}
      aria-label="Toggle 10s timer"
      title="Toggle 10s timer"
      className={`inline-flex items-center h-4 leading-none transition-colors ${
        on
          ? "text-blue-500 dark:text-blue-400 [filter:drop-shadow(0_0_6px_rgba(59,130,246,0.85))]"
          : "text-zinc-400 dark:text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300"
      }`}
    >
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" className="w-4 h-4">
        <circle cx="10" cy="11" r="6.5" />
        <path d="M10 7.5V11l2.25 1.5M8 2.25h4M10 2.25v2.25" />
      </svg>
    </button>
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

// `children` replaces the review's own rows — lets other tabs (e.g. Text)
// reuse the same dropdown with their own hotkeys.
export function HotkeysPanel({ source, children }: { source?: DeckKey; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    if (open) document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center h-4 leading-none gap-1.5 text-[11px] text-zinc-400 dark:text-zinc-500 uppercase tracking-wide hover:text-zinc-600 dark:hover:text-zinc-300 transition-colors"
      >
        Hotkeys
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`w-3 h-3 transition-transform ${open ? "rotate-180" : ""}`}
        >
          <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-3 w-56 space-y-2.5 z-20 text-left animate-dropdown-in">
          {children ?? (
            <>
              <HotkeyRow keys={["Space"]} description="Show answer / Good" />
              <HotkeyRow keys={["1"]} description="Again" />
              <HotkeyRow keys={["2"]} description="Hard" />
              <HotkeyRow keys={["3"]} description="Good" />
              <HotkeyRow keys={["4"]} description="Easy" />
              <HotkeyRow keys={["U"]} description="Undo" />
              <HotkeyRow keys={["E"]} description="Edit card" />
              {source === "hanzi" && <HotkeyRow keys={["R"]} description="Redraw character" />}
              {source === "hanzi" && <HotkeyRow keys={["T"]} description="Toggle trackpad mode" />}
              <HotkeyRow keys={["B"]} description="Open in Browse" />
            </>
          )}
        </div>
      )}
    </div>
  );
}

// A single shared <audio> element for all playback (manual button clicks and
// the reveal autoplay chain) — starting any new clip always takes over this
// same element, so a fresh play always cuts off whatever was already
// playing instead of overlapping it.
let sharedAudio: HTMLAudioElement | null = null;

const AUDIO_MUTED_KEY = "hanziAudioMuted";
const AUDIO_VOLUME_KEY = "hanziAudioVolume";

function readAudioVolume(): number {
  const raw = parseFloat(localStorage.getItem(AUDIO_VOLUME_KEY) ?? "1");
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 1;
}

function playAudio(src: string, onEnded?: () => void) {
  if (!sharedAudio) sharedAudio = new Audio();
  // Read the mute/volume preferences fresh on every play rather than
  // trusting whatever the element already has — keeps this correct
  // regardless of mount order relative to the audio control's own effect.
  sharedAudio.muted = localStorage.getItem(AUDIO_MUTED_KEY) === "1";
  sharedAudio.volume = readAudioVolume();
  sharedAudio.pause();
  sharedAudio.onended = onEnded ?? null;
  sharedAudio.src = src;
  sharedAudio.currentTime = 0;
  sharedAudio.play().catch(() => {});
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
    if (sharedAudio) sharedAudio.muted = next;
  }

  function handleVolumeChange(e: React.ChangeEvent<HTMLInputElement>) {
    const next = Number(e.target.value) / 100;
    setVolumeState(next);
    localStorage.setItem(AUDIO_VOLUME_KEY, String(next));
    if (sharedAudio) sharedAudio.volume = next;
    // Dragging the slider up implies wanting sound back.
    if (next > 0 && muted) setMuted(false);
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

type PopupPos = { left: number; top: number; maxHeight: number };

// Where a lookup popup goes relative to the word that opened it. Always
// directly below the word (never above), centered on it and clamped so its
// estimated half-width never pushes past either screen edge (the popup is
// translateX(-50%)). Its height is capped to the room left below the word —
// the popup scrolls inside that cap, so a word with a very long sense list can
// never run off the screen. The 80px floor only matters for a word sitting
// right at the bottom edge, where a sliver of a popup would be useless.
function popupPlacement(rect: DOMRect, halfWidth: number): PopupPos {
  const gap = 8;
  const margin = 8;
  const left = Math.min(
    Math.max(rect.left + rect.width / 2, halfWidth + margin),
    window.innerWidth - halfWidth - margin
  );
  const below = window.innerHeight - rect.bottom - gap - margin;
  return { left, top: rect.bottom + gap, maxHeight: Math.max(below, 80) };
}

type WordEntry = { traditional: string; pinyin: string; meaning: string };
type WordSegment = { word: string; entries: WordEntry[] };

// Module-level (not per-component-instance) cache — every ClickableHanziWord
// across every card in a review session shares it, so re-showing a sentence
// (revisiting a card, or two cards sharing a common word) never re-fetches.
const wordLookupCache = new Map<string, WordSegment[]>();
// Separate in-flight map so a prefetch (see ReviewSession's queue-warming
// effect) and an immediate real use of the same text share one request
// instead of firing a redundant second fetch for whichever loses the race.
const wordLookupPending = new Map<string, Promise<WordSegment[] | null>>();

async function fetchWordSegments(text: string): Promise<WordSegment[] | null> {
  const cached = wordLookupCache.get(text);
  if (cached) return cached;
  const pending = wordLookupPending.get(text);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const res = await fetch(`/api/word-lookup?text=${encodeURIComponent(text)}`);
      if (!res.ok) return null;
      const data: { segments: WordSegment[] } = await res.json();
      wordLookupCache.set(text, data.segments);
      return data.segments;
    } catch {
      return null;
    } finally {
      wordLookupPending.delete(text);
    }
  })();
  wordLookupPending.set(text, promise);
  return promise;
}

// CC-CEDICT-sourced popup for a word not in the user's own hanzi deck (or a
// multi-character word, shown as a whole rather than character-by-character)
// — a word can have more than one entry (distinct reading + meaning, e.g.
// 东西 dōngxī "east and west" vs. dōngxi "thing/stuff"), so every entry is
// shown stacked, same as Pleco/MandarinSpot-style popups.
// Words in any deck (hanzi characters once reviewed). Provided by FlashcardTab
// via context (the popup is rendered several components deep inside
// ReviewSession); context still reaches it through the createPortal.
const LearnedHanziContext = createContext<ReadonlySet<string>>(new Set());

// `note` is a component's meaning as written on the card (ComponentsLine) —
// it can differ from the standalone dictionary sense, e.g. 王 standing for
// 玉 "jade" inside 珠, so it's shown above the entries rather than replacing
// them.
function WordInfoPopup({
  segment,
  maxHeight,
  note,
}: {
  segment: WordSegment;
  maxHeight?: number;
  note?: string | null;
}) {
  const traditional = segment.entries[0]?.traditional;
  // Keyed by the whole segment word: a multi-character word matches a deck
  // word (HSK, random words, idioms), a single character a hanzi card.
  const learned = useContext(LearnedHanziContext).has(segment.word);
  return (
    <div
      className="w-64 overflow-y-auto overscroll-contain rounded-xl border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-2xl p-3.5 text-sm text-left text-zinc-900 dark:text-zinc-100 space-y-2.5"
      style={{ maxHeight }}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-lg font-medium leading-none">
          {segment.word}
          {traditional && traditional !== segment.word && (
            <span className="text-zinc-400 dark:text-zinc-500 text-sm font-normal ml-1.5">[{traditional}]</span>
          )}
        </p>
        {learned && (
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0 text-emerald-600 dark:text-emerald-500"
            aria-label="Learned"
          >
            <title>Learned</title>
            <polyline points="20 6 9 17 4 12" />
          </svg>
        )}
      </div>
      {note && (
        <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug">
          <span className="text-zinc-400 dark:text-zinc-500">as a component: </span>
          {note}
        </p>
      )}
      {/* Rare components often have no CC-CEDICT entry of their own. */}
      {segment.entries.length === 0 && (
        <p className="text-xs text-zinc-400 dark:text-zinc-500 italic">No dictionary entry</p>
      )}
      <div className="space-y-2">
        {segment.entries.map((entry, i) => (
          <div key={i}>
            <p className="text-xs text-emerald-700 dark:text-emerald-500 font-medium leading-snug">{entry.pinyin}</p>
            <ul className="mt-0.5 space-y-0.5">
              {entry.meaning.split("/").map((sense, j) => (
                <li key={j} className="text-xs text-zinc-600 dark:text-zinc-300 leading-snug flex gap-1.5">
                  <span className="text-zinc-400 dark:text-zinc-600">•</span>
                  <span>{sense.trim()}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

// Renders a word/sentence with each recognized dictionary word clickable —
// segmented via /api/word-lookup (CC-CEDICT-based, covers ANY word, not
// just the user's own deck) so a multi-character word is one click target,
// not split per character. Only ever CC-CEDICT-sourced now — a character
// that also happens to be a card in the user's own deck used to keep
// showing that curated data instead, but that made otherwise-identical
// words look inconsistent depending on deck membership, so it was dropped
// in favor of one lookup, one style, everywhere. While the segmentation
// fetch is in flight, or if it fails, the text is just plain/non-
// interactive — never blocks, never shows stale or wrong data.
export function ClickableHanziWord({ text }: { text: string }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [segments, setSegments] = useState<WordSegment[] | null>(null);
  const [popupPos, setPopupPos] = useState<PopupPos | null>(null);
  // Set on a second tap within an already-open multi-character word, to
  // drill down from the whole word's meaning to just the specific
  // character tapped (e.g. 结账 shows "to pay the bill" first; tapping 账
  // again shows just 账's own entries). Index into the OPEN segment's own
  // characters, not a global position — comparing by index rather than the
  // character string itself avoids ambiguity when a word repeats a
  // character (e.g. 谢谢), so only the actual tapped one highlights.
  const [drillCharIndex, setDrillCharIndex] = useState<number | null>(null);
  const [drillSegments, setDrillSegments] = useState<WordSegment[] | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!text) {
      setSegments(null);
      return;
    }
    setSegments(null);
    let cancelled = false;
    fetchWordSegments(text).then((result) => {
      if (!cancelled) setSegments(result);
    });
    return () => {
      cancelled = true;
    };
  }, [text]);

  const shownIndex = openIndex ?? hoverIndex;
  const openSeg = openIndex !== null ? segments?.[openIndex] : null;
  const drillChar = openSeg && drillCharIndex !== null ? Array.from(openSeg.word)[drillCharIndex] : null;

  useEffect(() => {
    if (!drillChar) {
      setDrillSegments(null);
      return;
    }
    let cancelled = false;
    fetchWordSegments(drillChar).then((result) => {
      if (!cancelled) setDrillSegments(result);
    });
    return () => {
      cancelled = true;
    };
  }, [drillChar]);

  // Belt-and-suspenders dismissal: a native document-level *capture*-phase
  // listener, which runs before the browser even reaches any bubble-phase
  // handler — including React's own root-delegated dispatch, which is what
  // the card's tap-to-advance onClick is built on. Everything tried before
  // this (a portalled full-screen overlay div with stopPropagation, both on
  // the overlay and the popup) kept failing in practice for reasons that
  // couldn't be pinned down without a real device/browser to inspect — this
  // sidesteps all of that by intercepting at the lowest possible level,
  // independent of z-index, hit-testing, or React's portal event semantics.
  // Lets a tap on another interactive word through untouched (so switching
  // between words works normally) by checking for the shared
  // data-word-lookup-target marker; only a tap truly outside both the
  // popup and any word gets stopped here.
  useEffect(() => {
    if (shownIndex === null) return;
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-word-lookup-target]")) {
        // A word in this instance switches words itself; a word in another
        // instance opens its own popup, so this one has to close.
        if (!rootRef.current?.contains(target)) {
          setOpenIndex(null);
          setHoverIndex(null);
          setDrillCharIndex(null);
        }
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      setOpenIndex(null);
      setHoverIndex(null);
      setDrillCharIndex(null);
    }
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [shownIndex]);

  // Popup itself is portalled to <body>, positioned from the clicked/
  // hovered word's actual screen rect — a plain nested `absolute` span (the
  // original approach) only stacks correctly within its own stacking
  // context, and an ancestor elsewhere on the card (transforms/backdrops on
  // the review UI) was creating one, so the popup rendered *under* later
  // page content instead of always on top. Escaping to <body> sidesteps
  // that entirely.
  //
  // Click behavior on a multi-character segment progressively drills down:
  // 1st tap opens the whole word; a 2nd tap on any character within that
  // SAME already-open word switches to that one character's own entries
  // instead (e.g. 结账 → "to pay the bill" first, then tapping 账 again
  // shows just 账); tapping the same drilled-into character again backs
  // back out to the whole-word view. A single-character segment has
  // nothing to drill into, so it just toggles open/closed as before.
  function showAt(i: number, localIdx: number, segCharCount: number, kind: "click" | "hover", e: ReactMouseEvent<HTMLElement>) {
    // A popup opened by a click stays pinned where it was pressed — hovering
    // other words must not drag it around (the content is already pinned to
    // openIndex, only the position would follow the pointer).
    if (kind === "hover" && openIndex !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // 140 = half of WordInfoPopup's w-64 (256px) plus a little slack.
    setPopupPos(popupPlacement(rect, 140));
    if (kind === "hover") {
      setHoverIndex(i);
      return;
    }
    if (openIndex === i && segCharCount > 1) {
      setDrillCharIndex((cur) => (cur === localIdx ? null : localIdx));
    } else if (openIndex === i) {
      setOpenIndex(null);
      setDrillCharIndex(null);
    } else {
      setOpenIndex(i);
      setDrillCharIndex(null);
    }
  }

  return (
    <span ref={rootRef}>
      {segments
        ? segments.map((seg, i) => {
            if (seg.entries.length === 0) return <span key={i}>{seg.word}</span>;
            const segChars = Array.from(seg.word);
            return (
              <span key={i}>
                {segChars.map((ch, localIdx) => {
                  // Whole word highlighted while it's open with nothing
                  // drilled into yet; once a specific character is drilled
                  // into, only that one character stays highlighted.
                  const highlighted =
                    openIndex === i && drillCharIndex !== null
                      ? drillCharIndex === localIdx
                      : shownIndex === i;
                  return (
                    <span
                      key={localIdx}
                      data-word-lookup-target
                      className={`cursor-pointer rounded transition-colors ${
                        highlighted ? "bg-blue-200 dark:bg-blue-900/60" : ""
                      }`}
                      onClick={(e) => {
                        e.stopPropagation();
                        showAt(i, localIdx, segChars.length, "click", e);
                      }}
                      onMouseEnter={(e) => showAt(i, localIdx, segChars.length, "hover", e)}
                      onMouseLeave={() => setHoverIndex((cur) => (cur === i ? null : cur))}
                    >
                      {ch}
                    </span>
                  );
                })}
              </span>
            );
          })
        : text}
      {/* Portalled (not a plain sibling div) since this component renders
          inline inside <p> elements — a block-level div sibling there would
          be invalid HTML and cause the browser to auto-close the paragraph.
          Dismissal itself is handled entirely by the document capture-phase
          listener above — this is just the visible content, with a ref so
          that listener can tell a tap on the popup apart from one outside
          it. Shows the drilled-into character's own entries once loaded;
          until then (or if nothing's drilled into), shows the whole word. */}
      {shownIndex !== null &&
        popupPos &&
        segments &&
        segments[shownIndex] &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            className="fixed z-50 -translate-x-1/2 animate-dropdown-in"
            style={{ top: popupPos.top, left: popupPos.left }}
          >
            <WordInfoPopup
              segment={drillChar && drillSegments?.[0] ? drillSegments[0] : segments[shownIndex]}
              maxHeight={popupPos.maxHeight}
            />
          </div>,
          document.body
        )}
    </span>
  );
}

// A card's "components" line ("氵 (water), 青 (green; blue)") with each
// component hoverable/tappable, opening the same WordInfoPopup as any other
// character: the card's own component meaning on top, then the full entries
// from the same cached /api/word-lookup as ClickableHanziWord (radical
// variants like 氵 are looked up under the full character they stand for,
// which then shows as 氵 [水] in the header). Deliberately a
// sibling of ClickableHanziWord rather than sharing its state — same popup
// placement and document capture-phase dismissal (see that component for why
// a portalled overlay doesn't work here), but its own marker attribute so
// only one of the two popups is ever open at a time.
function ComponentsLine({ components }: { components: string }) {
  const parts = useMemo(() => parseComponents(components), [components]);
  const [lookups, setLookups] = useState<Record<string, WordEntry[]>>({});
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [popupPos, setPopupPos] = useState<PopupPos | null>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLookups({});
    for (const p of parts) {
      if (p.kind !== "component") continue;
      const key = lookupKey(p.char);
      fetchWordSegments(key).then((segments) => {
        if (cancelled || !segments) return;
        setLookups((cur) => ({ ...cur, [key]: segments.length === 1 ? segments[0].entries : [] }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [parts]);

  const shownIndex = openIndex ?? hoverIndex;

  useEffect(() => {
    if (shownIndex === null) return;
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (popupRef.current?.contains(target)) return;
      if (target instanceof Element) {
        if (target.closest("[data-component-lookup-target]")) return;
        if (target.closest("[data-word-lookup-target]")) {
          setOpenIndex(null);
          setHoverIndex(null);
          return;
        }
      }
      e.stopPropagation();
      e.preventDefault();
      setOpenIndex(null);
      setHoverIndex(null);
    }
    document.addEventListener("click", handleOutsideClick, true);
    return () => document.removeEventListener("click", handleOutsideClick, true);
  }, [shownIndex]);

  function entriesFor(p: Extract<ComponentPart, { kind: "component" }>) {
    return lookups[lookupKey(p.char)] ?? [];
  }

  function showAt(i: number, kind: "click" | "hover", e: ReactMouseEvent<HTMLElement>) {
    if (kind === "hover" && openIndex !== null) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // 140 = half of WordInfoPopup's w-64 (256px) plus a little slack.
    setPopupPos(popupPlacement(rect, 140));
    if (kind === "hover") {
      setHoverIndex(i);
    } else if (openIndex === i) {
      // On touch a tap also fires mouseenter, so clear the hover too or the
      // popup would stay up after the toggle-off tap.
      setOpenIndex(null);
      setHoverIndex(null);
    } else {
      setOpenIndex(i);
    }
  }

  const shown = shownIndex !== null ? parts[shownIndex] : undefined;
  const shownComponent = shown?.kind === "component" ? shown : null;

  return (
    <span>
      {parts.map((p, i) => {
        if (p.kind === "text") return <span key={i}>{p.text}</span>;
        if (!p.meaning && entriesFor(p).length === 0) return <span key={i}>{p.raw}</span>;
        return (
          <span
            key={i}
            data-component-lookup-target
            className={`cursor-pointer rounded transition-colors ${
              shownIndex === i ? "bg-blue-200 dark:bg-blue-900/60" : ""
            }`}
            onClick={(e) => {
              e.stopPropagation();
              showAt(i, "click", e);
            }}
            onMouseEnter={(e) => showAt(i, "hover", e)}
            onMouseLeave={() => setHoverIndex((cur) => (cur === i ? null : cur))}
          >
            {p.raw}
          </span>
        );
      })}
      {shownComponent &&
        popupPos &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={popupRef}
            className="fixed z-50 -translate-x-1/2 animate-dropdown-in"
            style={{ top: popupPos.top, left: popupPos.left }}
          >
            <WordInfoPopup
              segment={{ word: shownComponent.char, entries: entriesFor(shownComponent) }}
              note={shownComponent.meaning}
              maxHeight={popupPos.maxHeight}
            />
          </div>,
          document.body
        )}
    </span>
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

  // Lets you paste a screenshot straight in with Cmd+V, matching Anki's own
  // image-paste behavior, instead of requiring a file picker every time.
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
  const [editOpen, setEditOpen] = useState(false);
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
  const wasNewThisSession = current ? newIdsThisSession.has(current.id) : false;
  // 成语 (idiom) cards get their whole card tinted red, matching the color
  // Anki itself used for the "(成语)" tag on these — 谚语 (saying) cards
  // keep the deck's normal colors, so only idioms stand out this way.
  const idiomRed = current?.category === "idiom";
  // When the current card was first shown — used to log how long each
  // review took, capped the same way Anki caps its own revlog (60s) so a
  // card left open in a background tab doesn't skew the "s/card" stat.
  const shownAtRef = useRef(Date.now());
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [current?.id]);

  // Redraw (R): swaps the writing box for a fresh blank one so the user can
  // trace it again from scratch. `redoAttempt` forces a fresh mount each
  // press, even for the same character, so a completed redraw doesn't just
  // sit there stale the next time R is pressed. Only ever entered explicitly
  // via R — flipping the card on its own must never discard drawn strokes,
  // so this resets to false only when the card itself changes.
  const [redoDrawing, setRedoDrawing] = useState(false);
  const [redoAttempt, setRedoAttempt] = useState(0);
  useEffect(() => {
    setRedoDrawing(false);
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
    for (const card of queue.slice(1, 4)) {
      for (const url of revealAudioUrls(card)) {
        if (!url || prefetchedUrls.has(url)) continue;
        prefetchedUrls.add(url);
        const audio = new Audio();
        audio.preload = "auto";
        audio.src = url;
        audio.load();
      }
      if (card.pictureUrl && !prefetchedUrls.has(card.pictureUrl)) {
        prefetchedUrls.add(card.pictureUrl);
        const img = new Image();
        img.src = card.pictureUrl;
      }
    }
  }, [queue, prefetchedUrls, prefetchedWordLookups]);



  useEffect(() => {
    if (!revealed) return;
    const urls = revealAudioUrls(current);
    if (urls.length > 0) playAudioSequence(urls);

    return () => {
      if (sharedAudio) {
        sharedAudio.pause();
        sharedAudio.onended = null;
      }
    };
    // Only fire when the card is actually turned, not on every re-render
    // while it stays revealed (e.g. after an undo restores the same card).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealed, current?.id]);

  // Successfully writing the character out reveals the back automatically —
  // delayed briefly so the writing box's own green "done" flash is visible
  // before the layout swaps out from under it.
  const writeCompleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function handleWriteComplete() {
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
    const reps = card.reps + 1;
    const lapses = g === "again" && card.type === 2 ? card.lapses + 1 : card.lapses;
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

  const undo = useRef<() => void>(() => {});
  undo.current = () => {
    const stack = lastActions.current;
    const action = stack[stack.length - 1];
    if (!action) return;
    const patch = {
      interval: action.original.interval,
      factor: action.original.factor,
      reps: action.original.reps,
      lapses: action.original.lapses,
      type: action.original.type,
      queue: action.original.type,
      learning_step: action.original.learningStep,
      due: action.original.due,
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
  // elapsed and splices them back into the live queue near the front —
  // Anki interleaves them with other due cards rather than appending them
  // at the very end. Always the same slot (right after the next card), not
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

      if (e.key === "Escape" && !revealed) { onExit(); return; }
      if (e.key.toLowerCase() === "u") {
        // On the back of a not-yet-graded card, Undo just flips back to the
        // front of that same card. Only on the front does it fall through
        // to actually undoing the previous card's grade.
        if (revealed) { setRevealed(false); return; }
        undo.current();
        return;
      }
      if (e.key.toLowerCase() === "e") { setEditOpen(true); return; }
      if (e.key.toLowerCase() === "b") {
        if (current) onJumpToCard?.({ source: current.source, dbId: current.dbId });
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        if (!revealed) setRevealed(true);
        else grade.current("good");
        return;
      }

      if (e.key.toLowerCase() === "r" && current?.source === "hanzi") {
        // Swaps whatever's currently drawn for a fresh blank box to trace
        // again, resetting the stroke count — on the front or the back,
        // without giving away the answer.
        if (revealed) {
          setRedoDrawing(true);
          const urls = revealAudioUrls(current);
          if (urls.length > 0) playAudioSequence(urls);
        }
        setRedoAttempt((n) => n + 1);
        return;
      }
      if (e.key.toLowerCase() === "r" && current && current.source !== "hanzi" && revealed) {
        const urls = revealAudioUrls(current);
        if (urls.length > 0) playAudioSequence(urls);
        return;
      }

      if (!revealed) return;
      // Timed out: only Again exists, so just 1 (and Space, above) grade —
      // 2/3/4 do nothing rather than silently counting as Again.
      if (timedOut && e.key !== "1") return;
      if (e.key === "1") grade.current("again");
      else if (e.key === "2") grade.current("hard");
      else if (e.key === "3") grade.current("good");
      else if (e.key === "4") grade.current("easy");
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
      <div className="relative w-full shrink-0 flex items-start justify-between">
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
            height, so both stay aligned now that the header is items-start. */}
        <div className="flex flex-col items-stretch gap-2">
          <div className="flex items-center justify-end gap-4 h-5">
            {current.source === "hanzi" && (
              <div className="hidden md:flex">
                <TrackpadToggleButton />
              </div>
            )}
            {current.source === "hanzi" && <GridToggleButton />}
            <TimerToggleButton on={timerOn} onToggle={toggleTimer} />
            <AudioControl />
            <div className="hidden md:block">
              <HotkeysPanel source={current.source} />
            </div>
          </div>
          <button
            onClick={() => { if (revealed) setRevealed(false); else undo.current(); }}
            aria-label="Undo"
            title="Undo (U)"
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
          className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center text-center px-4 py-4"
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
          <div className="w-full max-w-3xl m-auto">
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
            {revealed && current.source !== "hanzi" ? (
              <div className="inline-grid grid-cols-[1.5rem_auto_1.5rem] items-center gap-2">
                <span />
                <p className="text-2xl">
                  <ClickableHanziWord key={current.id} text={current.front} />
                </p>
                <span />
              </div>
            ) : (
              <p className="text-2xl text-center">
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

            {current.source === "hanzi" && (
              <div className="mt-6">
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
                    traceOutline
                    mobileComponents={current.components ? <ComponentsLine components={current.components} /> : undefined}
                  />
                ) : (
                  // Same instance stays mounted across the flip — whatever
                  // the user has drawn (finished or not) must never be wiped
                  // out just by revealing the card. Only R (redoDrawing,
                  // above) or moving to a different card (current.id in the
                  // key) mounts a fresh one — the latter matters because the
                  // one-time pointer-lock re-engage effect inside the box
                  // only ever fires on an actual mount, not a character prop
                  // update.
                  <HanziWritingBox
                    key={`front-${current?.id}-${redoAttempt}`}
                    character={current.front}
                    showHeader={false}
                    showReference={false}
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
                    <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{previewLabel(current, key)}</span>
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

export default function FlashcardTab({
  cards,
  hsk3Coverage,
  wordsPhrases,
  onJumpToCard,
  onReviewingChange,
  onCardUpdated,
}: {
  cards: HanziCard[];
  hsk3Coverage: Hsk3Coverage;
  wordsPhrases: WordPhrase[];
  onJumpToCard?: (card: { source: DeckKey; dbId: number | string }) => void;
  onReviewingChange?: (active: boolean) => void;
  onCardUpdated?: (source: DeckKey, dbId: number | string, patch: CardStatPatch) => void;
}) {
  const [selectedDeck, setSelectedDeck] = useState<DeckKey | null>(null);
  // Anki-style intermediate screen (New/Learning/To Review + Study Now)
  // shown between picking a deck and actually entering review — distinct
  // from selectedDeck so exiting a session can drop back to the deck list
  // rather than straight back into this screen.
  const [overviewFor, setOverviewFor] = useState<DeckKey | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Space bar = Study Now on the deck-overview screen, mirroring its use
  // as the primary reveal/grade action once inside a review session.
  useEffect(() => {
    if (!overviewFor || selectedDeck) return;
    function handleKey(e: KeyboardEvent) {
      if (e.code === "Space") {
        e.preventDefault();
        setSelectedDeck(overviewFor);
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [overviewFor, selectedDeck]);

  // Session-limit settings (new cards/day, max reviews/session) live in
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

  // Pulled from our own review_log table (the same store site-graded and
  // Anki-synced reviews both write to) rather than AnkiConnect — this is
  // meant to work whether or not Anki is even open.
  const [todayStats, setTodayStats] = useState<{ count: number; minutes: number; secPerCard: number } | null>(null);
  // How many distinct new cards have already been introduced today, per
  // deck — subtracted from "New cards per session" in countDeck/the queue
  // build so that cap acts as a per-day allowance instead of resetting
  // every time the deck is re-entered. review_type 0 covers a card's
  // original learn-phase (its true first review, plus any same-day "Again"
  // re-shows before it graduates) and never applies to a card relearning
  // after a lapse on some later day (that's review_type 2) — so deduping
  // today's review_type-0 rows by (source, db_id) gives an accurate count
  // without needing a dedicated "was this a new card" column. Except a card
  // still in its learning steps past midnight keeps logging review_type 0
  // the next day too — those come back in the API's `seenBefore` and are
  // skipped, or they'd eat into today's allowance a second time.
  const [newToday, setNewToday] = useState<Record<DeckKey, number>>({ hanzi: 0, hsk3: 0, random_words: 0, idioms: 0 });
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
  // The fetch below needs a network round trip, so on every page load the
  // deck menu would briefly show 0 for "introduced today" (understating the
  // remaining New count) before flipping to the real value a moment later —
  // a visible flash on every visit. A same-day cached value is very likely
  // still correct (or will be corrected within a moment anyway), so read it
  // synchronously right after mount — before the network fetch even starts —
  // instead of waiting on the round trip just to show what was already known
  // a minute ago. Can't read it in the initial useState itself: that runs
  // during the SSR-matching hydration render too, and localStorage isn't
  // available server-side, so the hydration render must still start from
  // the same zeros the server rendered to avoid a mismatch.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(NEW_TODAY_CACHE_KEY);
      if (!raw) return;
      const cached = JSON.parse(raw) as { date: string; counts: Record<DeckKey, number> };
      if (cached.date === new Date().toDateString()) setNewToday(cached.counts);
    } catch {
      // Corrupt/old cache shape — just falls through to the real fetch below.
    }
  }, []);

  useEffect(() => {
    // Re-fetches every time the deck menu becomes visible again (including
    // right after finishing a review session, since selectedDeck going back
    // to null re-runs this) — otherwise the count you just earned wouldn't
    // show up until the whole tab remounted.
    if (selectedDeck !== null) return;
    setNewTodayFetched(false);
    setSavedOrdersFetched(false);
    fetch(`/api/session-order?day=${encodeURIComponent(new Date().toDateString())}`)
      .then((r) => r.json())
      .then((d) => setSavedOrders(d.orders ?? {}))
      .catch(() => setSavedOrders({}))
      .finally(() => setSavedOrdersFetched(true));
    // Scoped to today's local midnight onward — a revlog with months of
    // history has no reason to be paged through in full just to answer a
    // same-day question.
    const sinceMidnight = new Date();
    sinceMidnight.setHours(0, 0, 0, 0);
    fetch(`/api/review-log?since=${encodeURIComponent(sinceMidnight.toISOString())}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.error || !Array.isArray(d.rows)) {
          setNewTodayFetched(true);
          return;
        }
        const todayKey = new Date().toDateString();
        const todays = (
          d.rows as { reviewed_at: string; time_taken_ms: number; source: DeckKey; db_id: string; review_type: number }[]
        ).filter((r) => new Date(r.reviewed_at).toDateString() === todayKey);
        const timeMs = todays.reduce((s, r) => s + r.time_taken_ms, 0);
        setTodayStats({
          count: todays.length,
          minutes: timeMs / 60000,
          secPerCard: todays.length > 0 ? timeMs / todays.length / 1000 : 0,
        });

        const seenByDeck: Record<DeckKey, Set<string>> = { hanzi: new Set(), hsk3: new Set(), random_words: new Set(), idioms: new Set() };
        const idPrefix: Record<DeckKey, string> = { hanzi: "hanzi", hsk3: "hsk3", random_words: "wp", idioms: "wp" };
        const newIds = new Set<string>();
        const seenBefore = new Set<string>(Array.isArray(d.seenBefore) ? d.seenBefore : []);
        for (const r of todays) {
          if (r.review_type === 0 && seenByDeck[r.source] && !seenBefore.has(`${r.source}:${r.db_id}`)) {
            seenByDeck[r.source].add(r.db_id);
            newIds.add(`${idPrefix[r.source]}-${r.db_id}`);
          }
        }
        const counts = {
          hanzi: seenByDeck.hanzi.size,
          hsk3: seenByDeck.hsk3.size,
          random_words: seenByDeck.random_words.size,
          idioms: seenByDeck.idioms.size,
        };
        setNewToday(counts);
        setNewTodayIds(newIds);
        setNewTodayFetched(true);
        localStorage.setItem(NEW_TODAY_CACHE_KEY, JSON.stringify({ date: todayKey, counts }));
      })
      .catch(() => setNewTodayFetched(true));
  }, [selectedDeck]);

  const hsk3Known = useMemo(
    () =>
      LEVELS.flatMap(({ key, label }) =>
        (hsk3Coverage.levels[key] ?? []).filter((w) => w.known).map((w) => ({ ...w, levelLabel: label }))
      ),
    [hsk3Coverage]
  );
  const randomWords = useMemo(() => wordsPhrases.filter((w) => w.source === "random_words"), [wordsPhrases]);
  const idioms = useMemo(() => wordsPhrases.filter((w) => w.source === "idioms"), [wordsPhrases]);

  // Everything that gets the green "Learned" check in a lookup popup: a
  // hanzi character once it has been reviewed (`cards` is patched live after
  // each grade, so a first review shows up immediately), plus every word in
  // the other decks: known HSK words, random words and idioms.
  const learnedWords = useMemo(() => {
    const set = new Set<string>();
    for (const c of cards) if (!isNeverStudied(c.reps)) set.add(c.character);
    for (const w of hsk3Known) set.add(w.word);
    for (const w of wordsPhrases) if (w.word) set.add(w.word.trim());
    return set;
  }, [cards, hsk3Known, wordsPhrases]);

  const decks = useMemo(
    () => [
      countDeck("hanzi", cards, mounted, newToday.hanzi),
      countDeck("hsk3", hsk3Known, mounted, newToday.hsk3),
      countDeck("random_words", randomWords, mounted, newToday.random_words),
      countDeck("idioms", idioms, mounted, newToday.idioms),
    ],
    [cards, hsk3Known, randomWords, idioms, mounted, newToday, settingsSynced]
  );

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
    const built = buildQueue(items, loadMaxReviews(selectedDeck), newCardsLimit);
    const saved = savedOrders[selectedDeck];
    return saved ? { ...built, queue: applySavedOrder(built.queue, saved) } : built;
  }, [selectedDeck, cards, hsk3Known, randomWords, idioms, newToday, newTodayFetched, settingsSynced, savedOrders]);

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
      body: JSON.stringify({ deck: selectedDeck, day: new Date().toDateString(), card_ids: cardIds }),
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
      for (const url of revealAudioUrls(first)) {
        if (menuPrefetchedUrls.has(url)) continue;
        menuPrefetchedUrls.add(url);
        const audio = new Audio();
        audio.preload = "auto";
        audio.src = url;
        audio.load();
      }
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
              <span className="font-semibold tabular-nums text-blue-500 dark:text-blue-400">{d?.newCount ?? 0}</span>
            </p>
            <p className="flex items-center justify-between gap-8">
              <span className="text-zinc-600 dark:text-zinc-300">Learning:</span>
              <span className="font-semibold tabular-nums text-red-500 dark:text-red-400">{d?.learnCount ?? 0}</span>
            </p>
            <p className="flex items-center justify-between gap-8">
              <span className="text-zinc-600 dark:text-zinc-300">To Review:</span>
              <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-500">{d?.dueCount ?? 0}</span>
            </p>
          </div>
          <button
            onClick={() => setSelectedDeck(overviewFor)}
            className="rounded-lg bg-zinc-800 dark:bg-zinc-200 px-6 py-2.5 text-sm font-medium text-white dark:text-zinc-900"
          >
            Study Now
          </button>
          {overviewFor === "random_words" && <ScreenshotUploadButton targetSource="random_words" />}
          {overviewFor === "idioms" && <ScreenshotUploadButton targetSource="idioms" />}
        </div>
      </div>
    );
  }

  if (!sessionReady) return <div className="min-h-[70vh]" />;

  if (queue.length === 0 && pending.length === 0) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-4 max-w-xl mx-auto">
        <div className="w-full rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm dark:shadow-none p-10 text-center">
          <p className="text-lg font-semibold text-emerald-600 dark:text-emerald-500">All caught up!</p>
          <p className="text-sm text-zinc-500 mt-1">Nothing due in this deck right now.</p>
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
        <LearnedHanziContext.Provider value={learnedWords}>
          <ReviewSession
            initialQueue={queue}
            initialPending={pending}
            newTodayIds={newTodayIds}
            onExit={() => {
              setSelectedDeck(null);
              setOverviewFor(null);
            }}
            onJumpToCard={onJumpToCard}
            onCardUpdated={onCardUpdated}
          />
        </LearnedHanziContext.Provider>
      </GridPrefProvider>
    </TrackpadModeProvider>
  );
}
