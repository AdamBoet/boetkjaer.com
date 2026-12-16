import { NextRequest, NextResponse } from "next/server";
import { isCronRequest, unauthorized } from "@/lib/cron-auth";
import { dispatchNightlyIfNeeded } from "@/lib/pipeline-dispatch";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// Vercel Cron (see vercel.json) at 02:00 UTC: starts the nightly Mandarin
// run on GitHub Actions. Does nothing if tonight's run already started.
export async function GET(req: NextRequest) {
  if (!isCronRequest(req)) return unauthorized();
  try {
    const result = await dispatchNightlyIfNeeded();
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Trigger failed" }, { status: 500 });
  }
}
