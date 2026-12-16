import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase-server";
import { USER_COLUMNS, userError, validPages } from "@/lib/users";

// There is deliberately no DELETE: a user is disabled, so their progress stays.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await authorize("admin");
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
  if (!Object.keys(patch).length) return NextResponse.json({ error: "Nothing to change" }, { status: 400 });

  if (patch.disabled === true) patch.session_version = target.session_version + 1; // logs them out

  const { data, error } = await supabaseAdmin.from("app_users").update(patch).eq("id", id).select(USER_COLUMNS).single();
  if (error) return NextResponse.json({ error: userError(error) }, { status: 400 });
  return NextResponse.json({ user: data });
}
