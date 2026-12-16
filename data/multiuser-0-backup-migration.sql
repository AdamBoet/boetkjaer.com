-- Copies of every table holding study progress, taken before the multi-user
-- change. Never edited or dropped by it. Not reachable through the API.
create schema backup_20261216;
revoke all on schema backup_20261216 from public, anon, authenticated;

create table backup_20261216.hanzi_cards as table public.hanzi_cards;
create table backup_20261216.hsk3_words as table public.hsk3_words;
create table backup_20261216.words_phrases as table public.words_phrases;
create table backup_20261216.review_log as table public.review_log;
create table backup_20261216.hanzi_settings as table public.hanzi_settings;
create table backup_20261216.review_session_order as table public.review_session_order;
create table backup_20261216.stats_cache as table public.stats_cache;
create table backup_20261216.anki_stats as table public.anki_stats;
create table backup_20261216.hsk3_stats as table public.hsk3_stats;

revoke all on all tables in schema backup_20261216 from public, anon, authenticated;
