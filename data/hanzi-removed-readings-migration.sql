-- Readings removed from a hanzi card by hand (numbered form, e.g. 'bo2').
-- daily_refresh.py's sync_learned_readings adds a reading to a card once a
-- studied word uses it, but never one listed here.
alter table hanzi_cards add column if not exists removed_readings text[] not null default '{}';
comment on column hanzi_cards.removed_readings is 'Numbered readings (e.g. bo2) removed by hand; the nightly learned-readings sync never re-adds them.';
