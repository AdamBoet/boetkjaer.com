// Rebuilds card_progress.difficulty and momentum by replaying every review in review_log
// through the same function the app uses. Safe to run again at any time, e.g.
// after changing the numbers in card-utils. Nothing is written without --write.
//   node --env-file=.env.local scripts/backfill-difficulty.mts [--write]
import { createClient } from "@supabase/supabase-js";
import { nextDifficulty, nextMomentum } from "../app/lab/hanzi/card-utils.ts";

const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
const GRADES = [undefined, "again", "hard", "good", "easy"] as const;
const STAGE: Record<number, number> = { 0: 1, 1: 2, 2: 3 }; // log review_type -> card type (3 = cramming, skipped)

type LogRow = { user_id: number; source: string; db_id: string; review_id: number; ease: number; last_interval: number; review_type: number };
type ProgressRow = { user_id: number; source: string; card_id: string; difficulty: number | null; momentum: number | null };

async function inParallel<T>(items: T[], work: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: 6 }, async () => { while (queue.length) await work(queue.shift()!); }));
}

const { count, error: countError } = await db.from("review_log").select("id", { count: "exact", head: true });
if (countError) throw new Error(countError.message);
const log: LogRow[] = [];
const starts = Array.from({ length: Math.ceil((count ?? 0) / 1000) }, (_, i) => i * 1000);
await inParallel(starts, async (from) => {
  const { data, error } = await db.from("review_log")
    .select("user_id, source, db_id, review_id, ease, last_interval, review_type").order("id").range(from, from + 999);
  if (error) throw new Error(error.message);
  log.push(...data);
});
if (log.length < (count ?? 0)) throw new Error(`Only read ${log.length} of ${count} reviews`);
log.sort((a, b) => a.review_id - b.review_id);

const cards = new Map<string, { reps: number; lapses: number; difficulty: number | null; momentum: number }>();
for (const r of log) {
  const grade = GRADES[r.ease];
  const type = STAGE[r.review_type];
  if (!grade || type === undefined) continue;
  const key = `${r.user_id}|${r.source}|${r.db_id}`;
  const card = cards.get(key) ?? { reps: 0, lapses: 0, difficulty: null, momentum: 0 };
  const before = { ...card, type, interval: r.last_interval };
  card.difficulty = nextDifficulty(before, grade);
  card.momentum = nextMomentum(before, grade);
  if (type !== 3 || grade === "good" || grade === "easy") card.reps++;
  if (type === 2 && grade === "again") card.lapses++;
  cards.set(key, card);
}

const progress: ProgressRow[] = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from("card_progress").select("user_id, source, card_id, difficulty, momentum").gt("reps", 0)
    .order("user_id").order("source").order("card_id").range(from, from + 999);
  if (error) throw new Error(error.message);
  progress.push(...data);
  if (data.length < 1000) break;
}
const updates = progress.flatMap((p) => {
  const { difficulty, momentum } = cards.get(`${p.user_id}|${p.source}|${p.card_id}`) ?? {};
  if (difficulty == null || (p.momentum != null && Math.abs(p.momentum - (momentum ?? 0)) < 1e-6 && p.difficulty != null && Math.abs(p.difficulty - difficulty) < 1e-6)) return [];
  return [{ user_id: p.user_id, source: p.source, card_id: p.card_id, difficulty, momentum }];
});
console.log(`${log.length} reviews, ${progress.length} studied cards, ${updates.length} scores to change`);

if (process.argv.includes("--write")) {
  const chunks = Array.from({ length: Math.ceil(updates.length / 500) }, (_, i) => updates.slice(i * 500, i * 500 + 500));
  for (const chunk of chunks) {
    const { error } = await db.from("card_progress").upsert(chunk, { onConflict: "user_id,source,card_id" });
    if (error) throw new Error(error.message);
  }
  console.log("written");
}
