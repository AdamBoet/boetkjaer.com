import { ADMIN_USER_ID } from "@/lib/pages";
import { supabaseAdmin } from "@/lib/supabase-server";

// Fixed monthly items marked expected_until_bank (e.g. SU) are added on the
// 1st as the expected payment, so the month's numbers include them before
// the money arrives. When the real payment is imported from the bank, the
// placeholder is removed (removeMatchedPlaceholders) and not re-added.
// Other fixed items are only a list now: the bank feed brings the real
// payments, so auto-adding them would count them twice.

const MATCH_TOLERANCE = 0.02; // bank amount within 2% of the fixed amount

function firstOfMonthISO(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

// The 1st of the month after the given date.
export function nextMonthISO(date: string) {
  const [y, m] = date.split("-").map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

type Payment = { description: string; amount: number | string; type: string };

// The same payment if it has the same name (SU stays SU when the rate goes up
// each January) or nearly the same amount.
function matches(expected: Payment, bank: Payment) {
  if (bank.type !== expected.type) return false;
  if (bank.description === expected.description) return true;
  const amount = Number(expected.amount);
  return Math.abs(Number(bank.amount) - amount) <= amount * MATCH_TOLERANCE;
}

export async function ensureMonthlyFixedTransactions(userId: number) {
  const occurredOn = firstOfMonthISO();

  const [{ data: items }, { data: existing }, { data: bank }] = await Promise.all([
    supabaseAdmin.from("economy_recurring_items").select("*").eq("user_id", userId).eq("expected_until_bank", true),
    supabaseAdmin
      .from("economy_transactions")
      .select("recurring_item_id")
      .eq("user_id", userId)
      .gte("occurred_on", occurredOn)
      .lt("occurred_on", nextMonthISO(occurredOn))
      .not("recurring_item_id", "is", null),
    supabaseAdmin
      .from("economy_transactions")
      .select("description, amount, type")
      .eq("user_id", userId)
      .gte("occurred_on", occurredOn)
      .lt("occurred_on", nextMonthISO(occurredOn))
      .not("bank_account_id", "is", null),
  ]);
  if (!items || items.length === 0) return [];

  const already = new Set((existing ?? []).map(e => e.recurring_item_id));
  const missing = items.filter(
    item =>
      !already.has(item.id) &&
      // the real payment already arrived this month: no placeholder needed
      !(bank ?? []).some(b => matches({ description: item.name, amount: item.amount, type: item.type }, b))
  );
  if (missing.length === 0) return [];

  const { data: inserted } = await supabaseAdmin
    .from("economy_transactions")
    .insert(
      missing.map(item => ({
        user_id: userId,
        description: item.name,
        amount: item.amount,
        type: item.type,
        occurred_on: occurredOn,
        recurring_item_id: item.id,
      }))
    )
    .select();

  return inserted ?? [];
}

// After a bank sync: drop expected-payment placeholders whose real payment
// has now been imported in the same month. Only Adam has bank import.
export async function removeMatchedPlaceholders() {
  const { data: items } = await supabaseAdmin.from("economy_recurring_items").select("id").eq("user_id", ADMIN_USER_ID).eq("expected_until_bank", true);
  const ids = (items ?? []).map(i => i.id);
  if (!ids.length) return 0;

  const { data: placeholders } = await supabaseAdmin
    .from("economy_transactions")
    .select("id, description, amount, type, occurred_on")
    .in("recurring_item_id", ids)
    .is("bank_account_id", null);

  let removed = 0;
  for (const p of placeholders ?? []) {
    const month = p.occurred_on.slice(0, 7) + "-01";
    const { data: bank } = await supabaseAdmin
      .from("economy_transactions")
      .select("description, amount, type")
      .eq("user_id", ADMIN_USER_ID)
      .eq("type", p.type)
      .not("bank_account_id", "is", null)
      .gte("occurred_on", month)
      .lt("occurred_on", nextMonthISO(month));
    if ((bank ?? []).some(b => matches(p, b))) {
      await supabaseAdmin.from("economy_transactions").delete().eq("id", p.id);
      removed++;
    }
  }
  return removed;
}
