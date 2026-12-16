-- Everything a user owns gets a user_id. Only adds: no column, row or old
-- constraint that the previous version of the site uses is removed.
-- "default 1" (Adam) makes all existing rows his, and keeps the nightly
-- pipeline and bank import, which don't know about users, writing as him.

alter table review_log add column user_id bigint not null default 1 references app_users on delete restrict;
alter table review_log add constraint review_log_user_review_key unique (user_id, source, db_id, review_id);
create index review_log_user_at_idx on review_log (user_id, reviewed_at);

alter table economy_transactions add column user_id bigint not null default 1 references app_users on delete restrict;
alter table economy_recurring_items add column user_id bigint not null default 1 references app_users on delete restrict;
alter table economy_categories add column user_id bigint not null default 1 references app_users on delete restrict;
alter table health_weight_entries add column user_id bigint not null default 1 references app_users on delete restrict;
alter table habits add column user_id bigint not null default 1 references app_users on delete restrict;
alter table personal_info add column user_id bigint not null default 1 references app_users on delete restrict;
alter table daily_reminders add column user_id bigint not null default 1 references app_users on delete restrict;
alter table push_subscriptions add column user_id bigint not null default 1 references app_users on delete restrict;
alter table words_phrases add column owner_id bigint not null default 1 references app_users on delete restrict;

create index on economy_transactions (user_id, occurred_on);
create index on economy_recurring_items (user_id);
create index on health_weight_entries (user_id, created_at);
create index on habits (user_id);
create index on personal_info (user_id);
create index on daily_reminders (user_id);
create index on push_subscriptions (user_id);

-- Two users may both have a "Rent" category.
alter table economy_categories add constraint economy_categories_user_name_key unique (user_id, name);
alter table economy_categories drop constraint economy_categories_name_key;

-- Deck limits. Adam's stay in hanzi_settings, which the nightly jobs read.
create table user_deck_settings (
  user_id bigint not null references app_users on delete restrict,
  deck text not null,
  new_cards int, max_reviews int, word_count int, sentence_max_chars int, voice text,
  primary key (user_id, deck)
);
create table user_session_order (
  user_id bigint not null references app_users on delete restrict,
  deck text not null, day text not null, card_ids text[] not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, deck)
);
insert into user_session_order select 1, deck, day, card_ids, updated_at from review_session_order;
create table user_stats_cache (
  user_id bigint not null references app_users on delete restrict,
  deck text not null, data jsonb not null,
  computed_at timestamptz not null default now(),
  primary key (user_id, deck)
);

-- The HSK words in everyone's deck: the ones Adam has active today.
alter table hsk3_words add column in_deck boolean not null default false;
update hsk3_words set in_deck = true where known;

-- One row per user and card. card_id is note_id, or the word for HSK.
create table card_progress (
  user_id bigint not null references app_users on delete restrict,
  source text not null check (source in ('hanzi', 'hsk3', 'random_words', 'idioms')),
  card_id text not null,
  active boolean, -- HSK only: in the user's deck. Null follows hsk3_words.in_deck.
  interval int, reps int, lapses int, factor int, queue int, due int, type int, mod bigint, learning_step int,
  -- The user's own sentence and practice words; null shows the card's.
  sentence text, sentence_pinyin text, sentence_meaning text, sentence_audio_url text,
  sentence_generated_at timestamptz, sentence_audio_generated_at timestamptz,
  daily_words text, daily_words_audio_url text, daily_words_generated_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, source, card_id)
);

insert into card_progress (user_id, source, card_id, interval, reps, lapses, factor, queue, due, type, mod, learning_step)
select 1, 'hanzi', note_id::text, interval, reps, lapses, factor, queue, due, type, mod, learning_step from hanzi_cards;
insert into card_progress (user_id, source, card_id, active, interval, reps, lapses, factor, queue, due, type, mod, learning_step)
select 1, 'hsk3', word, known, interval, reps, lapses, factor, queue, due, type, mod, learning_step from hsk3_words where known or reps is not null;
insert into card_progress (user_id, source, card_id, interval, reps, lapses, factor, queue, due, type, mod, learning_step)
select 1, source, note_id::text, interval, reps, lapses, factor, queue, due, type, mod, learning_step from words_phrases;

-- Keeps Adam's progress identical in the old columns and card_progress, in
-- both directions. The old site, the nightly jobs and the Claude routines use
-- the old columns. Each side only writes when something differs, so the two
-- triggers settle after one step.
create function sync_card_to_progress() returns trigger language plpgsql set search_path = public as $$
declare
  src text; id text; act boolean;
begin
  if tg_table_name = 'hanzi_cards' then
    src := 'hanzi'; id := new.note_id::text;
  elsif tg_table_name = 'words_phrases' then
    src := new.source; id := new.note_id::text;
  else
    src := 'hsk3'; id := new.word; act := new.known;
    -- The word is the key: renaming a card keeps everyone's progress on it.
    if tg_op = 'UPDATE' and old.word <> new.word then
      update card_progress set card_id = new.word where source = 'hsk3' and card_id = old.word;
    end if;
    if not new.known and new.reps is null then
      update card_progress set active = false where user_id = 1 and source = 'hsk3' and card_id = id and active is distinct from false;
      return null;
    end if;
  end if;
  insert into card_progress as p (user_id, source, card_id, active, interval, reps, lapses, factor, queue, due, type, mod, learning_step)
  values (1, src, id, act, new.interval, new.reps, new.lapses, new.factor, new.queue, new.due, new.type, new.mod, new.learning_step)
  on conflict (user_id, source, card_id) do update set
    active = excluded.active, interval = excluded.interval, reps = excluded.reps, lapses = excluded.lapses, factor = excluded.factor,
    queue = excluded.queue, due = excluded.due, type = excluded.type, mod = excluded.mod, learning_step = excluded.learning_step, updated_at = now()
  where (p.active, p.interval, p.reps, p.lapses, p.factor, p.queue, p.due, p.type, p.mod, p.learning_step)
    is distinct from (excluded.active, excluded.interval, excluded.reps, excluded.lapses, excluded.factor, excluded.queue, excluded.due, excluded.type, excluded.mod, excluded.learning_step);
  return null;
end $$;

create function sync_progress_to_card() returns trigger language plpgsql set search_path = public as $$
begin
  if new.source = 'hanzi' then
    update hanzi_cards c set interval = new.interval, reps = new.reps, lapses = new.lapses, factor = new.factor, queue = new.queue,
      due = new.due, type = new.type, mod = new.mod, learning_step = new.learning_step
    where c.note_id = new.card_id::bigint and (c.interval, c.reps, c.lapses, c.factor, c.queue, c.due, c.type, c.mod, c.learning_step)
      is distinct from (new.interval, new.reps, new.lapses, new.factor, new.queue, new.due, new.type, new.mod, new.learning_step);
  elsif new.source = 'hsk3' then
    update hsk3_words c set known = coalesce(new.active, c.known), interval = new.interval, reps = new.reps, lapses = new.lapses, factor = new.factor,
      queue = new.queue, due = new.due, type = new.type, mod = new.mod, learning_step = new.learning_step
    where c.word = new.card_id and (c.known, c.interval, c.reps, c.lapses, c.factor, c.queue, c.due, c.type, c.mod::bigint, c.learning_step)
      is distinct from (coalesce(new.active, c.known), new.interval, new.reps, new.lapses, new.factor, new.queue, new.due, new.type, new.mod, new.learning_step);
  else
    update words_phrases c set interval = new.interval, reps = new.reps, lapses = new.lapses, factor = new.factor, queue = new.queue,
      due = new.due, type = new.type, mod = new.mod, learning_step = new.learning_step
    where c.note_id = new.card_id::bigint and (c.interval, c.reps, c.lapses, c.factor, c.queue, c.due, c.type, c.mod::bigint, c.learning_step)
      is distinct from (new.interval, new.reps, new.lapses, new.factor, new.queue, new.due, new.type, new.mod, new.learning_step);
  end if;
  return null;
end $$;

create trigger sync_to_progress after insert or update on hanzi_cards for each row execute function sync_card_to_progress();
create trigger sync_to_progress after insert or update on hsk3_words for each row execute function sync_card_to_progress();
create trigger sync_to_progress after insert or update on words_phrases for each row execute function sync_card_to_progress();
create trigger sync_to_card after insert or update on card_progress for each row when (new.user_id = 1) execute function sync_progress_to_card();

-- A word the nightly routine adds to Adam's deck joins everyone's.
create function add_word_to_shared_deck() returns trigger language plpgsql set search_path = public as $$
begin
  if new.known and not old.known then new.in_deck := true; end if;
  return new;
end $$;
create trigger add_to_shared_deck before update on hsk3_words for each row execute function add_word_to_shared_deck();

alter table card_progress enable row level security;
alter table user_deck_settings enable row level security;
alter table user_session_order enable row level security;
alter table user_stats_cache enable row level security;
revoke all on card_progress, user_deck_settings, user_session_order, user_stats_cache from anon, authenticated, service_role;
-- No delete: the site can't remove anyone's progress.
grant select, insert, update on card_progress, user_deck_settings, user_session_order, user_stats_cache to service_role;
revoke all on function sync_card_to_progress(), sync_progress_to_card(), add_word_to_shared_deck() from public, anon, authenticated;
grant execute on function sync_card_to_progress(), sync_progress_to_card(), add_word_to_shared_deck() to service_role;
