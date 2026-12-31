import { supabaseAdmin } from "./supabase-server";

export interface ReviewLogRow {
  source: string;
  db_id: string;
  ease: number;
  last_interval: number;
  time_taken_ms: number;
  review_type: number;
  reviewed_at: string;
}

const SELECT_COLUMNS = "source, db_id, ease, last_interval, time_taken_ms, review_type, reviewed_at";
const PAGE_SIZE = 1000;

// PostgREST caps a single request at 1000 rows. Getting the total count up
// front lets every remaining page fire in parallel instead of paging
// through sequentially, which used to mean one full network round trip per
// 1000 rows before the next page could even start.
export async function fetchReviewLogRows(userId: number, filters: { since?: string } = {}): Promise<ReviewLogRow[]> {
  function baseQuery(withCount: boolean) {
    let q = supabaseAdmin
      .from("review_log")
      .select(SELECT_COLUMNS, withCount ? { count: "exact" } : undefined)
      .eq("user_id", userId)
      .order("reviewed_at", { ascending: true })
      .order("id", { ascending: true });
    if (filters.since) q = q.gte("reviewed_at", filters.since);
    return q;
  }

  const { data: firstPage, error: firstError, count } = await baseQuery(true).range(0, PAGE_SIZE - 1);
  if (firstError) throw new Error(firstError.message);

  let rows = (firstPage ?? []) as unknown as ReviewLogRow[];
  const total = count ?? rows.length;

  if (total > PAGE_SIZE) {
    const offsets: number[] = [];
    for (let offset = PAGE_SIZE; offset < total; offset += PAGE_SIZE) offsets.push(offset);
    const pages = await Promise.all(offsets.map((offset) => baseQuery(false).range(offset, offset + PAGE_SIZE - 1)));
    for (const page of pages) {
      if (page.error) throw new Error(page.error.message);
      rows = rows.concat((page.data ?? []) as unknown as ReviewLogRow[]);
    }
  }

  return rows;
}

// Recent reviews for today's counts. `seenBefore` holds the "source:db_id" keys
// of any learn-phase (review_type 0) card in the window that already has a
// review from before `since`. A new card still in its learning steps across the
// day start keeps logging review_type 0 the next day, so without this the
// caller can't tell "introduced today" from "introduced yesterday, still
// learning" using only the windowed rows.
export interface RecentReviews {
  rows: ReviewLogRow[];
  seenBefore: string[];
}

export async function fetchRecentReviews(userId: number, since: string): Promise<RecentReviews> {
  const rows = await fetchReviewLogRows(userId, { since });
  const learnRows = rows.filter((r) => r.review_type === 0);
  if (learnRows.length === 0) return { rows, seenBefore: [] };

  const learnKeys = new Set(learnRows.map((r) => `${r.source}:${r.db_id}`));
  const { data, error } = await supabaseAdmin
    .from("review_log")
    .select("source, db_id")
    .eq("user_id", userId)
    .lt("reviewed_at", since)
    .in("db_id", [...new Set(learnRows.map((r) => String(r.db_id)))]);
  if (error) throw new Error(error.message);
  const seenBefore = [...new Set((data ?? []).map((r) => `${r.source}:${r.db_id}`))].filter((k) => learnKeys.has(k));
  return { rows, seenBefore };
}
