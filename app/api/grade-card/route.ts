import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { isCardSource, splitUpdates } from "@/lib/card-fields";
import { supabaseAdmin } from "@/lib/supabase-server";

const TABLES = {
  hanzi: { table: "hanzi_cards", pk: "note_id" },
  hsk3: { table: "hsk3_words", pk: "word" },
  random_words: { table: "words_phrases", pk: "note_id" },
  idioms: { table: "words_phrases", pk: "note_id" },
} as const;

export async function POST(req: NextRequest) {
  const { denied } = await authorize("mandarin");
  if (denied) return denied;
  const { source, id, updates } = await req.json();
  if (!isCardSource(source)) return NextResponse.json({ error: `Unknown source "${source}"` }, { status: 400 });
  if (id == null || !updates || typeof updates !== "object") {
    return NextResponse.json({ error: "id and updates are required" }, { status: 400 });
  }
  const { progress, content, unknown } = splitUpdates(source, updates);
  if (unknown.length) return NextResponse.json({ error: `Can't update: ${unknown.join(", ")}` }, { status: 400 });

  const config = TABLES[source];
  const { error } = await supabaseAdmin.from(config.table).update({ ...progress, ...content }).eq(config.pk, id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
