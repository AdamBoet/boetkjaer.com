-- Bank data was readable, and anki_stats writable, with the public key.
-- The site reads these through the service key, so nothing else changes.
drop policy "public read" on public.economy_transactions;
drop policy "public read" on public.economy_recurring_items;
drop policy "public read" on public.economy_categories;
revoke all on public.economy_transactions, public.economy_recurring_items, public.economy_categories from anon, authenticated;

drop policy "allow_all_anki_stats" on public.anki_stats;
revoke insert, update, delete, truncate on public.anki_stats, public.hanzi_cards from anon, authenticated;
