import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { isCronRequest } from "@/lib/cron-auth";
import { recomputeStats } from "@/lib/stats";
import { supabaseAdmin } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The nightly Vercel cron (GET) recomputes everyone's statistics; the
// Statistics tab (POST) only the logged-in user's.
export async function POST(req: NextRequest) {
  try {
    if (!isCronRequest(req)) {
      const { user, denied } = await authorize("mandarin");
      if (denied) return denied;
      const { computedAt } = await recomputeStats(user.id);
      return NextResponse.json({ ok: true, computedAt });
    }
    const { data: users, error } = await supabaseAdmin.from("app_users").select("id").eq("disabled", false).order("id");
    if (error) throw new Error(error.message);
    let computedAt = "";
    for (const u of users) ({ computedAt } = await recomputeStats(u.id));
    return NextResponse.json({ ok: true, computedAt });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Failed to recompute stats" }, { status: 500 });
  }
}

export const GET = POST;
