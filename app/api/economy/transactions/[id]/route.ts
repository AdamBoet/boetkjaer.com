import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase-server";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, denied } = await authorize("economy");
  if (denied) return denied;
  const { id } = await params;
  const { description, merchant, amount, type } = await req.json();

  if (typeof description !== "string" || !description.trim()) {
    return NextResponse.json({ error: "description is required" }, { status: 400 });
  }
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "amount must be a positive number" }, { status: 400 });
  }
  if (type !== "expense" && type !== "income") {
    return NextResponse.json({ error: "type must be 'expense' or 'income'" }, { status: 400 });
  }
  if (merchant != null && typeof merchant !== "string") {
    return NextResponse.json({ error: "merchant must be a string or null" }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from("economy_transactions")
    .update({ description: description.trim(), merchant: merchant?.trim() || null, amount, type })
    .eq("id", id).eq("user_id", user.id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ transaction: data });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user, denied } = await authorize("economy");
  if (denied) return denied;
  const { id } = await params;

  const { error } = await supabaseAdmin.from("economy_transactions").delete().eq("id", id).eq("user_id", user.id);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}
