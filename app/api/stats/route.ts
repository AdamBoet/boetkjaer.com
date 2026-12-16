import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { STATS_DECKS, recomputeStats } from "@/lib/stats";
import { supabaseAdmin } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Serves the precomputed row for a deck instead of re-crunching the user's
// whole review history on every Statistics tab visit. The first visit, when
// there is no row yet, computes it.
export async function GET(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const deck = req.nextUrl.searchParams.get("deck") ?? "all";
  if (!(STATS_DECKS as readonly string[]).includes(deck)) return NextResponse.json({ error: "Unknown deck filter" }, { status: 400 });

  const { data: cached, error } = await supabaseAdmin
    .from("user_stats_cache")
    .select("data, computed_at")
    .match({ user_id: user.id, deck })
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (cached) return NextResponse.json({ data: cached.data, computedAt: cached.computed_at });

  try {
    const { rows, computedAt } = await recomputeStats(user.id);
    return NextResponse.json({ data: rows.find((r) => r.deck === deck)!.data, computedAt });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to load stats" }, { status: 500 });
  }
}
