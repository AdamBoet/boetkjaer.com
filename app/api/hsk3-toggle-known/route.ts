import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase-server";

const NEW_CARD = { interval: 0, reps: 0, lapses: 0, factor: 2500, queue: 0, due: 0, type: 0 };

// Adds an HSK word to the user's own deck, or pauses it. Pausing leaves the
// schedule alone, so starting again resumes instead of resetting.
export async function POST(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { word, known } = await req.json();
  if (typeof word !== "string" || typeof known !== "boolean") {
    return NextResponse.json({ error: "word (string) and known (boolean) are required" }, { status: 400 });
  }

  const [card, existing] = await Promise.all([
    supabaseAdmin.from("hsk3_words").select("word").eq("word", word).maybeSingle(),
    supabaseAdmin.from("card_progress").select("reps").match({ user_id: user.id, source: "hsk3", card_id: word }).maybeSingle(),
  ]);
  const findError = card.error ?? existing.error;
  if (findError) return NextResponse.json({ error: findError.message }, { status: 500 });
  if (!card.data) return NextResponse.json({ error: `Unknown word "${word}"` }, { status: 404 });

  const fresh = existing.data?.reps == null ? { ...NEW_CARD, mod: Math.floor(Date.now() / 1000) } : {};
  const { error } = await supabaseAdmin
    .from("card_progress")
    .upsert({ user_id: user.id, source: "hsk3", card_id: word, active: known, ...fresh, updated_at: new Date().toISOString() }, { onConflict: "user_id,source,card_id" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
