import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { ownsDeck } from "@/lib/decks";
import { supabaseAdmin } from "@/lib/supabase-server";

const FIELDS = ["source", "db_id", "review_id", "ease", "interval", "last_interval", "factor", "time_taken_ms", "review_type", "reviewed_at"];

export async function POST(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { rows } = await req.json();
  if (!Array.isArray(rows) || rows.length === 0) return NextResponse.json({ ok: true, inserted: 0 });
  if (rows.some((r) => !ownsDeck(user, r?.source))) return NextResponse.json({ error: "Unknown deck" }, { status: 400 });

  // Only known columns, and always the logged-in user.
  const own = rows.map((r) => ({ ...Object.fromEntries(FIELDS.map((f) => [f, r[f]])), user_id: user.id }));
  const batchSize = 1000;
  const batches: unknown[][] = [];
  for (let i = 0; i < own.length; i += batchSize) batches.push(own.slice(i, i + batchSize));

  // A full revlog pull can be tens of thousands of rows on first sync —
  // batch + a little concurrency keeps this from being one giant request.
  const concurrency = 4;
  for (let i = 0; i < batches.length; i += concurrency) {
    const results = await Promise.all(
      batches.slice(i, i + concurrency).map((batch) =>
        supabaseAdmin.from("review_log").upsert(batch, { onConflict: "user_id,source,db_id,review_id", ignoreDuplicates: true })
      )
    );
    const failed = results.find((r) => r.error);
    if (failed?.error) return NextResponse.json({ error: failed.error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, inserted: rows.length });
}

// Undoing a grade on the site needs to remove the review it just logged,
// not just revert the card's scheduling — otherwise the Statistics charts
// keep counting a review that was un-done.
export async function DELETE(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { source, db_id, review_id } = await req.json();
  // All three are required: a missing one must never widen the delete.
  if (!ownsDeck(user, source) || typeof db_id !== "string" || !db_id || !Number.isSafeInteger(review_id)) {
    return NextResponse.json({ error: "source, db_id and review_id are required" }, { status: 400 });
  }
  const { error } = await supabaseAdmin.from("review_log").delete().match({ user_id: user.id, source, db_id, review_id });

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
