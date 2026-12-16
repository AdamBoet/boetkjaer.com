alter table app_users add column password_enc text;
comment on column app_users.password_enc is 'Password encrypted with a key from LAB_SESSION_SECRET, for "Reveal password" on /lab/admin. Never set for the admin.';
