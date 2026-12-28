// What /api/grade-card may write. Scheduling fields are a person's progress;
// content fields are the card itself.
export const CARD_SOURCES = ["hanzi", "hsk3", "random_words", "idioms"] as const;
export type CardSource = (typeof CARD_SOURCES)[number];

export const PROGRESS_FIELDS = [
  "interval", "factor", "reps", "lapses", "mod", "type", "queue", "learning_step", "due", "difficulty", "momentum",
] as const;

const WORD_FIELDS = ["word", "pinyin", "meaning", "picture_url"];
const EXAMPLE_FIELDS = ["example", "example_pinyin", "example_meaning"];
export const CONTENT_FIELDS: Record<CardSource, string[]> = {
  hanzi: ["character", "pronunciation", "front", "components", "examples", "picture_url"],
  hsk3: ["word", "pinyin", "meaning", "sentence", "sentence_pinyin", "sentence_meaning"],
  random_words: [...WORD_FIELDS, ...EXAMPLE_FIELDS],
  idioms: [...WORD_FIELDS, ...EXAMPLE_FIELDS, "category"],
};

// Splits an update into progress and content. `unknown` lists anything else,
// which the caller must refuse rather than drop.
export function splitUpdates(source: CardSource, updates: Record<string, unknown>) {
  const progress: Record<string, unknown> = {};
  const content: Record<string, unknown> = {};
  const unknown: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    // Retired, but an app still open on an older version sends it.
    if (k === "easy_streak") continue;
    if ((PROGRESS_FIELDS as readonly string[]).includes(k)) progress[k] = v;
    else if (CONTENT_FIELDS[source].includes(k)) content[k] = v;
    else unknown.push(k);
  }
  return { progress, content, unknown };
}
