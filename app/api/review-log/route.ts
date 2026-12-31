import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { fetchRecentReviews, fetchReviewLogRows } from "@/lib/review-log";

export const dynamic = "force-dynamic";

// Raw revlog rows, optionally scoped with `?since=<ISO timestamp>` so a
// caller that only needs recent history (e.g. today's studied-cards count)
// isn't forced to page through months of data. The Statistics tab's
// aggregate charts read from /api/stats (a precomputed cache) instead of
// this route now — this one remains for same-day lookups and as the source
// the cache itself is built from.
//
// With `since`, also returns `seenBefore` (see fetchRecentReviews).
export async function GET(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const since = req.nextUrl.searchParams.get("since") ?? undefined;
  try {
    if (since) return NextResponse.json(await fetchRecentReviews(user.id, since));
    return NextResponse.json({ rows: await fetchReviewLogRows(user.id) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to load review history" }, { status: 500 });
  }
}
