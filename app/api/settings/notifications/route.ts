import { NextResponse } from "next/server";
import { authorize } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase-server";

// Everything that can push to the phone, for the Settings notification
// center: fixed-time daily reminders, each habit's on/off switch, and the
// Mandarin app's notifications (notification_toggles).
export async function GET() {
  const { user, denied } = await authorize("any");
  if (denied) return denied;
  const [daily, habits, toggles] = await Promise.all([
    supabaseAdmin.from("daily_reminders").select("id, title, url, at_time, enabled").eq("user_id", user.id).order("id"),
    supabaseAdmin.from("habits").select("id, name, interval_minutes, active").eq("user_id", user.id).order("created_at"),
    // The nightly run and the bank connection are Adam's.
    supabaseAdmin.from("notification_toggles").select("id, label, enabled").order("position").limit(user.isAdmin ? 100 : 0),
  ]);
  const error = daily.error ?? habits.error ?? toggles.error;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    daily: (daily.data ?? []).map(r => ({ ...r, at_time: r.at_time.slice(0, 5) })),
    habits: habits.data ?? [],
    mandarin: toggles.data ?? [],
  });
}
