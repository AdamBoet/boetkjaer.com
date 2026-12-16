import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { splitUpdates } from "@/lib/card-fields";
import { ownsDeck } from "@/lib/decks";
import { supabaseAdmin } from "@/lib/supabase-server";

const TABLES = {
  hanzi: { table: "hanzi_cards", pk: "note_id" },
  hsk3: { table: "hsk3_words", pk: "word" },
  random_words: { table: "words_phrases", pk: "note_id" },
  idioms: { table: "words_phrases", pk: "note_id" },
} as const;

// Progress goes to the user's own row. The card itself (text, picture) is
// shared, so only the admin can edit it.
export async function POST(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { source, id, updates } = await req.json();
  if (!ownsDeck(user, source)) return NextResponse.json({ error: `Unknown deck "${source}"` }, { status: 400 });
  if (id == null || !updates || typeof updates !== "object") {
    return NextResponse.json({ error: "id and updates are required" }, { status: 400 });
  }
  const { progress, content, unknown } = splitUpdates(source, updates);
  if (unknown.length) return NextResponse.json({ error: `Can't update: ${unknown.join(", ")}` }, { status: 400 });
  if (Object.keys(content).length && !user.isAdmin) return NextResponse.json({ error: "Only the admin can edit cards" }, { status: 403 });

  const { table, pk } = TABLES[source];
  const { data: card, error: findError } = await supabaseAdmin.from(table).select(pk).eq(pk, id).maybeSingle();
  if (findError) return NextResponse.json({ error: findError.message }, { status: 500 });
  if (!card) return NextResponse.json({ error: "This card no longer exists" }, { status: 404 });

  if (Object.keys(progress).length) {
    const { error } = await supabaseAdmin
      .from("card_progress")
      .upsert({ user_id: user.id, source, card_id: String(id), ...progress, updated_at: new Date().toISOString() }, { onConflict: "user_id,source,card_id" });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (Object.keys(content).length) {
    const { error } = await supabaseAdmin.from(table).update(content).eq(pk, id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
