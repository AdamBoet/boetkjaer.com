import { supabaseAdmin } from "@/lib/supabase-server";
import { PROGRESS_FIELDS } from "@/lib/card-fields";
import type { SessionUser } from "@/lib/pages";
import { type HanziCard } from "./CharacterGrid";
import { type Hsk3Coverage, type Hsk3Word } from "./Hsk3Grid";
import { LEVELS } from "./hsk3-levels";
import { type WordPhrase } from "./FlashcardTab";

const PAGE = 1000;

// PostgREST returns at most 1000 rows per request, so larger tables are read
// in pages, all at once after the first. A failed page throws: a deck with
// cards silently missing would look like lost progress.
async function fetchAll<T>(table: string, columns: string, orderBy: string[], filter?: [string, string | number]): Promise<T[]> {
  const page = async (from: number, withCount: boolean) => {
    let q = supabaseAdmin.from(table).select(columns, withCount ? { count: "exact" } : undefined);
    if (filter) q = q.eq(filter[0], filter[1]);
    for (const col of orderBy) q = q.order(col);
    const { data, error, count } = await q.range(from, from + PAGE - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    return { rows: data as T[], count };
  };
  const first = await page(0, true);
  const starts: number[] = [];
  for (let from = PAGE; from < (first.count ?? 0); from += PAGE) starts.push(from);
  const rest = await Promise.all(starts.map((from) => page(from, false)));
  return [first, ...rest].flatMap((p) => p.rows);
}

// Card content only. The progress columns on these tables are Adam's and
// must never reach another user.
const HANZI_COLUMNS = "note_id, character, rank, pronunciation, front, components, examples, picture_url, daily_words, daily_words_audio_url, card_id";
const HSK_COLUMNS = "word, level, in_deck, pinyin, meaning, sentence, sentence_pinyin, sentence_meaning, sentence_audio_url, note_id, card_id";
const WORD_COLUMNS =
  "note_id, source, word, pinyin, meaning, card_id, category, example, example_pinyin, example_meaning, example_audio_url, picture_url";
const PROGRESS_COLUMNS =
  "source, card_id, active, interval, reps, lapses, factor, queue, due, type, mod, learning_step, difficulty, easy_streak, sentence, sentence_pinyin, sentence_meaning, sentence_audio_url, daily_words, daily_words_audio_url";

interface ProgressRow {
  source: string;
  card_id: string;
  active: boolean | null;
  sentence: string | null;
  sentence_pinyin: string | null;
  sentence_meaning: string | null;
  sentence_audio_url: string | null;
  daily_words: string | null;
  daily_words_audio_url: string | null;
  reps: number | null;
}

const NEW_CARD = { interval: 0, reps: 0, lapses: 0, factor: 2500, queue: 0, due: 0, type: 0, mod: null, learning_step: null, difficulty: null, easy_streak: null };

function schedule(p: ProgressRow | undefined) {
  if (!p || p.reps == null) return NEW_CARD;
  return Object.fromEntries(PROGRESS_FIELDS.map((f) => [f, p[f as keyof ProgressRow]]));
}

export async function fetchMandarinData(user: SessionUser) {
  const [cardRows, wordRows, phraseRows, progressRows] = await Promise.all([
    fetchAll<HanziCard>("hanzi_cards", HANZI_COLUMNS, ["rank", "note_id"]),
    fetchAll<Hsk3Word & { level: string; in_deck: boolean }>("hsk3_words", HSK_COLUMNS, ["word"]),
    fetchAll<WordPhrase>("words_phrases", WORD_COLUMNS, ["word", "note_id"], ["owner_id", user.id]),
    fetchAll<ProgressRow>("card_progress", PROGRESS_COLUMNS, ["source", "card_id"], ["user_id", user.id]),
  ]);
  const progress = new Map(progressRows.map((p) => [`${p.source}:${p.card_id}`, p]));

  const cards = cardRows.map((c) => {
    const p = progress.get(`hanzi:${c.note_id}`);
    const words = p?.daily_words ? { daily_words: p.daily_words, daily_words_audio_url: p.daily_words_audio_url } : {};
    return { ...c, ...words, ...schedule(p) } as HanziCard;
  });

  const wordsPhrases = phraseRows.map((w) => ({ ...w, ...schedule(progress.get(`${w.source}:${w.note_id}`)) }) as WordPhrase);

  const levels: Hsk3Coverage["levels"] = {};
  const summary: Hsk3Coverage["summary"] = {};
  for (const { key } of LEVELS) levels[key] = [];
  for (const { level, in_deck, ...w } of wordRows) {
    const p = progress.get(`hsk3:${w.word}`);
    const known = p?.active ?? in_deck;
    const own = p?.sentence
      ? { sentence: p.sentence, sentence_pinyin: p.sentence_pinyin, sentence_meaning: p.sentence_meaning, sentence_audio_url: p.sentence_audio_url }
      : {};
    // A word that was never in the deck has no schedule at all.
    const stats = known || (p && p.reps != null) ? schedule(p) : {};
    levels[level]?.push({ ...w, ...own, ...stats, known } as Hsk3Word);
  }
  for (const { key } of LEVELS) summary[key] = { total: levels[key].length, known: levels[key].filter((w) => w.known).length };

  const now = new Date();
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const yearEnd = new Date(now.getFullYear() + 1, 0, 1);
  const day = 86_400_000;
  const stats = {
    learnedCount: cards.filter((c) => (c.reps ?? 0) > 0).length,
    updatedAt: now.toISOString(),
    year: now.getFullYear(),
    dayOfYear: Math.floor((now.getTime() - yearStart.getTime()) / day) + 1,
    daysInYear: Math.floor((yearEnd.getTime() - yearStart.getTime()) / day),
  };

  const deckWords = Object.values(levels).flat().filter((w) => w.known);
  const hsk3Coverage: Hsk3Coverage = {
    levels,
    summary,
    deck: { total: deckWords.length, learned: deckWords.filter((w) => (w.reps ?? 0) > 0).length },
    updatedAt: now.toISOString(),
  };

  return { stats, cards, wordsPhrases, hsk3Coverage };
}
