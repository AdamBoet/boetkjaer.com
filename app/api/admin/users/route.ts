import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { encryptPassword, hashPassword } from "@/lib/lab-auth";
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
    .insert({ username, password_hash: await hashPassword(body.password), password_enc: encryptPassword(body.password), pages: body.pages })
    .select(USER_COLUMNS)
    .single();
  if (error) return NextResponse.json({ error: userError(error) }, { status: 400 });
  // Their own copy of the weight reminder, off until they turn it on in Settings.
  await supabaseAdmin
    .from("daily_reminders")
    .insert({ id: `weight-${data.id}`, user_id: data.id, title: "⚖︎ Remember to track your weight", url: "/lab/weight", at_time: "06:00", enabled: false });
  return NextResponse.json({ user: data });
}
