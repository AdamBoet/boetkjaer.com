import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase-server";
import { sendPushToAll } from "@/lib/push";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

// The nightly mandarin-pipeline refresh (daily_refresh.py) runs on GitHub
// Actions at 02:17 UTC, not on Vercel — if the run never starts (schedule
// skipped, Actions outage), it can't report its own failure (that would
// require the very process that failed to run). This is the
// independent, server-side check: it inspects the pipeline_runs heartbeat
// table (written by daily_refresh.py at the start/end of every run) and
// pushes a notification if tonight's run is missing or stuck.
// Triggered by a Vercel Cron (see vercel.json) at 04:00 UTC — 5am local
// during CET, 6am during CEST (Vercel crons are fixed UTC, no DST).
const MANDARIN = { app: "mandarin" } as const;
const STUCK_HOURS = 3;
// Tonight's run must have started after this UTC hour today. It used to be
// "the last run is over 20 hours old", which a manual run the previous
// afternoon could satisfy, so a night with no scheduled run went unnoticed
// (2026-12-13).
const NIGHTLY_WINDOW_START_UTC_HOUR = 2;

// Settings → Notifications → "Missed or stuck runs". Defaults to on.
async function watchdogEnabled() {
  const { data } = await supabaseAdmin.from("notification_toggles").select("enabled").eq("id", "mandarin_watchdog").maybeSingle();
  return data?.enabled ?? true;
}

async function checkHeartbeat() {
  if (!(await watchdogEnabled())) return "disabled";
  const { data: rows, error } = await supabaseAdmin
    .from("pipeline_runs")
    .select("id, started_at, status")
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);

  const last = rows?.[0];
  if (!last) {
    await sendPushToAll("Nightly refresh missing", "No refresh run has ever been recorded.", MANDARIN);
    return "no_run_ever";
  }

  const startedAt = new Date(last.started_at).getTime();
  const hoursSinceStart = (Date.now() - startedAt) / (1000 * 60 * 60);

  if (last.status === "running" && hoursSinceStart > STUCK_HOURS) {
    await sendPushToAll(
      "Nightly refresh stuck",
      `Last run started ${Math.round(hoursSinceStart)}h ago and never finished — check GitHub Actions.`,
      MANDARIN
    );
    return "stuck";
  }

  const windowStart = new Date();
  windowStart.setUTCHours(NIGHTLY_WINDOW_START_UTC_HOUR, 0, 0, 0);
  if (startedAt < windowStart.getTime()) {
    await sendPushToAll(
      "Nightly refresh missed",
      "Tonight's refresh never started on GitHub Actions. Run \"Mandarin nightly\" there by hand.",
      MANDARIN
    );
    return "missed";
  }

  return "ok";
}

export async function POST() {
  try {
    const result = await checkHeartbeat();
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Watchdog check failed" }, { status: 500 });
  }
}

export const GET = POST;
