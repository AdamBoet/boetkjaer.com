import { supabaseAdmin } from "@/lib/supabase-server";

// Starts the nightly Mandarin pipeline (.github/workflows/mandarin-nightly.yml)
// through GitHub's API. GitHub's own `schedule` trigger never fired for this
// workflow (13 and 14 Dec 2026: no scheduled run was ever created, on or off
// the hour), while Vercel crons fire every night, so Vercel is the clock.
//
// Needs GITHUB_DISPATCH_TOKEN: a fine-grained token limited to this repo,
// with "Actions: Read and write".
const REPO = "AdamBoet/boetkjaer.com";
const WORKFLOW = "mandarin-nightly.yml";
// Tonight's run counts if it started after this UTC hour today.
export const NIGHTLY_WINDOW_START_UTC_HOUR = 2;

export function tonightWindowStart(): Date {
  const start = new Date();
  start.setUTCHours(NIGHTLY_WINDOW_START_UTC_HOUR, 0, 0, 0);
  return start;
}

async function github(path: string, init?: RequestInit) {
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  if (!token) throw new Error("GITHUB_DISPATCH_TOKEN is not set");
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    cache: "no-store",
  });
}

// "started": a run was requested. "already": tonight's run has started or is
// queued, so nothing was done (makes the route safe to call more than once).
export async function dispatchNightlyIfNeeded(): Promise<"started" | "already"> {
  const since = tonightWindowStart();

  const { data: rows, error } = await supabaseAdmin
    .from("pipeline_runs")
    .select("started_at")
    .gte("started_at", since.toISOString())
    .limit(1);
  if (error) throw new Error(error.message);
  if (rows && rows.length > 0) return "already";

  const res = await github(`/actions/workflows/${WORKFLOW}/runs?per_page=5&created=${encodeURIComponent(">=" + since.toISOString())}`);
  if (!res.ok) throw new Error(`GitHub runs lookup failed: HTTP ${res.status}`);
  const { workflow_runs } = (await res.json()) as { workflow_runs: { status: string }[] };
  if (workflow_runs.some((r) => r.status !== "completed")) return "already";

  const dispatch = await github(`/actions/workflows/${WORKFLOW}/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main" }),
  });
  if (dispatch.status !== 204) throw new Error(`GitHub dispatch failed: HTTP ${dispatch.status}`);
  return "started";
}
