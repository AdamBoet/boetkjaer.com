import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { ownsDeck } from "@/lib/decks";
import { supabaseAdmin } from "@/lib/supabase-server";

// Session-limit settings (new cards/day, max reviews/session) per deck —
// kept in Supabase (not just localStorage) so they're the same on every
// device instead of drifting between phone and desktop. Adam's are in
// hanzi_settings, which the nightly jobs read.
export async function GET() {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { data, error } = user.isAdmin
    ? await supabaseAdmin.from("hanzi_settings").select("*")
    : await supabaseAdmin.from("user_deck_settings").select("*").eq("user_id", user.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const byDeck: Record<
    string,
    {
      new_cards: number | null;
      max_reviews: number | null;
      word_count: number | null;
      sentence_max_chars: number | null;
      voice: string | null;
    }
  > = {};
  for (const row of data ?? []) {
    byDeck[row.deck] = {
      new_cards: row.new_cards,
      max_reviews: row.max_reviews,
      word_count: row.word_count,
      sentence_max_chars: row.sentence_max_chars,
      voice: row.voice,
    };
  }
  return NextResponse.json(byDeck);
}

export async function POST(req: NextRequest) {
  const { user, denied } = await authorize("mandarin");
  if (denied) return denied;
  const { deck, newCards, maxReviews, wordCount, sentenceMaxChars, voice } = await req.json();
  if (!ownsDeck(user, deck)) return NextResponse.json({ error: "Unknown deck" }, { status: 400 });

  const row = {
    deck,
    new_cards: newCards,
    max_reviews: maxReviews,
    word_count: wordCount,
    sentence_max_chars: sentenceMaxChars,
    voice,
  };
  const { error } = user.isAdmin
    ? await supabaseAdmin.from("hanzi_settings").upsert(row, { onConflict: "deck" })
    : await supabaseAdmin.from("user_deck_settings").upsert({ ...row, user_id: user.id }, { onConflict: "user_id,deck" });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
