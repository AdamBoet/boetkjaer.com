-- Adam's progress in card_progress against the old columns. Every "differing"
-- must be 0.
with old as (
  select 'hanzi' source, note_id::text card_id, null::boolean active, interval, reps, lapses, factor, queue, due, type, mod::bigint, learning_step from hanzi_cards
  union all select 'hsk3', word, known, interval, reps, lapses, factor, queue, due, type, mod, learning_step from hsk3_words where known or reps is not null
  union all select source, note_id::text, null, interval, reps, lapses, factor, queue, due, type, mod, learning_step from words_phrases
), new as (
  select source, card_id, active, interval, reps, lapses, factor, queue, due, type, mod, learning_step from card_progress where user_id = 1
)
select source, count(*) cards, count(*) filter (where reps > 0) studied,
  (select count(*) from ((select * from old o2 where o2.source = o.source except select * from new) union all (select * from new n2 where n2.source = o.source except select * from old)) d) differing
from old o group by source order by source;
