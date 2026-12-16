import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { decryptPassword } from "@/lib/lab-auth";
import { supabaseAdmin } from "@/lib/supabase-server";

// "Reveal password" on /lab/admin. Null when no copy is stored: logins made
// before there was one get it at their next login.
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await authorize("admin");
  if (denied) return denied;
  const { data, error } = await supabaseAdmin
    .from("app_users")
    .select("password_enc")
    .eq("id", Number((await params).id))
    .eq("role", "user")
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Unknown user" }, { status: 404 });
  return NextResponse.json({ password: decryptPassword(data.password_enc) }, { headers: { "Cache-Control": "no-store" } });
}
