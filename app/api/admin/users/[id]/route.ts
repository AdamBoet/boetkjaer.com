import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { createSessionToken, hashPassword, sessionCookieOptions, LAB_SESSION_COOKIE } from "@/lib/lab-auth";
import { supabaseAdmin } from "@/lib/supabase-server";
import { PASSWORD_RULE, USER_COLUMNS, userError, validPages, validPassword } from "@/lib/users";

// There is deliberately no DELETE: a user is disabled, so their progress stays.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { user: admin, denied } = await authorize("admin");
  if (denied) return denied;
  const id = Number((await params).id);
  const body = await req.json();

  const { data: target, error: findError } = await supabaseAdmin.from("app_users").select("role, session_version").eq("id", id).maybeSingle();
  if (findError) return NextResponse.json({ error: findError.message }, { status: 500 });
  if (!target) return NextResponse.json({ error: "Unknown user" }, { status: 404 });

  const patch: Record<string, unknown> = {};
  if (body.pages !== undefined) {
    if (!validPages(body.pages)) return NextResponse.json({ error: "Unknown page" }, { status: 400 });
    patch.pages = body.pages;
  }
  if (body.disabled !== undefined) patch.disabled = body.disabled === true;
  if (target.role === "admin" && Object.keys(patch).length) {
    return NextResponse.json({ error: "The admin always has access to everything" }, { status: 400 });
  }
  if (body.password !== undefined) {
    if (!validPassword(body.password)) return NextResponse.json({ error: PASSWORD_RULE }, { status: 400 });
    patch.password_hash = await hashPassword(body.password);
    if (target.role === "admin") patch.username = admin.username || process.env.LAB_AUTH_USER;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: "Nothing to change" }, { status: 400 });

  const version = target.session_version + 1;
  const logsOut = patch.password_hash !== undefined || patch.disabled === true;
  if (logsOut) patch.session_version = version;

  const { data, error } = await supabaseAdmin.from("app_users").update(patch).eq("id", id).select(USER_COLUMNS).single();
  if (error) return NextResponse.json({ error: userError(error) }, { status: 400 });

  const res = NextResponse.json({ user: data });
  // Changing your own password logs out your other devices, not this one.
  if (logsOut && id === admin.id) res.cookies.set(LAB_SESSION_COOKIE, createSessionToken(id, version), sessionCookieOptions());
  return res;
}
