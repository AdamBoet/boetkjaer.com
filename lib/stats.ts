import { supabaseAdmin } from "./supabase-server";
import { fetchReviewLogRows } from "./review-log";
import { aggregateReviewLog } from "./stats-aggregate";

export const STATS_DECKS = ["all", "hanzi", "hsk3", "random_words", "idioms"] as const;

// Recomputes one user's statistics for every deck filter from their full
// review history and stores them in user_stats_cache.
export async function recomputeStats(userId: number) {
  const all = await fetchReviewLogRows(userId);
  const computedAt = new Date().toISOString();
  const rows = STATS_DECKS.map((deck) => ({
    user_id: userId,
    deck,
    data: aggregateReviewLog(deck === "all" ? all : all.filter((r) => r.source === deck)),
    computed_at: computedAt,
  }));
  const { error } = await supabaseAdmin.from("user_stats_cache").upsert(rows, { onConflict: "user_id,deck" });
  if (error) throw new Error(error.message);
  return { computedAt, rows };
}
