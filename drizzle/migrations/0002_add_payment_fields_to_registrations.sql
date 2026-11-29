alter table public.registrations
  add column if not exists ticket_code text,
  add column if not exists team_members text,
  add column if not exists amount integer not null default 499,
  add column if not exists transaction_id text,
  add column if not exists payment_screenshot text,
  add column if not exists payment_status text not null default 'pending_verification';