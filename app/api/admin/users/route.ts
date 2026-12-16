import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { hashPassword } from "@/lib/lab-auth";
import { supabaseAdmin } from "@/lib/supabase-server";
import { PASSWORD_RULE, USER_COLUMNS, userError, validPages, validPassword } from "@/lib/users";

export async function POST(req: NextRequest) {
  const { denied } = await authorize("admin");
  if (denied) return denied;
  const body = await req.json();
  const username = typeof body.username === "string" ? body.username.trim() : "";
  if (!username || username.length > 60) return NextResponse.json({ error: "A username is required" }, { status: 400 });
  // Adam's own name may not be in the table yet (see /api/lab-login).
  if (username.toLowerCase() === process.env.LAB_AUTH_USER?.toLowerCase()) {
    return NextResponse.json({ error: "That username is already taken" }, { status: 400 });
  }
  if (!validPassword(body.password)) return NextResponse.json({ error: PASSWORD_RULE }, { status: 400 });
  if (!validPages(body.pages)) return NextResponse.json({ error: "Unknown page" }, { status: 400 });

  const { data, error } = await supabaseAdmin
    .from("app_users")
    .insert({ username, password_hash: await hashPassword(body.password), pages: body.pages })
    .select(USER_COLUMNS)
    .single();
  if (error) return NextResponse.json({ error: userError(error) }, { status: 400 });
  return NextResponse.json({ user: data });
}
