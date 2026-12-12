-- Screenshots are read by the "Mandarin sentence generation" Claude routine
-- (it looks at the image itself) instead of macOS OCR + a local model.
-- Flow: pending -> (routine) extracted -> (GitHub nightly run) done.
alter table screenshot_queue
  add column if not exists meaning text,
  add column if not exists sentence text,
  add column if not exists sentence_meaning text;
