-- Bank data was readable with the public key.
-- The site reads these through the service key, so nothing else changes.
drop policy "public read" on public.economy_transactions;
drop policy "public read" on public.economy_recurring_items;
drop policy "public read" on public.economy_categories;
revoke all on public.economy_transactions, public.economy_recurring_items, public.economy_categories from anon, authenticated;

revoke insert, update, delete, truncate on public.hanzi_cards from anon, authenticated;
