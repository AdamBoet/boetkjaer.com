import { requirePage } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase-server";
import { type HabitRow } from "@/lib/habits";
import HabitDashboard from "./HabitDashboard";

export const dynamic = "force-dynamic";

export default async function HabitsPage() {
  const user = await requirePage("habits");
  const { data, error } = await supabaseAdmin.from("habits").select("*").eq("user_id", user.id).order("created_at", { ascending: true });

  return <HabitDashboard initialHabits={(data ?? []) as HabitRow[]} loadError={error?.message ?? null} />;
}
