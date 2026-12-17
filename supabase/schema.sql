-- SHURZY NBA PROPS AI: permanent recommendation history
-- Run once in Supabase SQL Editor.
create table if not exists public.shurzy_pick_history (
  id text primary key,
  created_at timestamptz not null,
  player text not null,
  market text not null,
  line numeric not null,
  side text not null check (side in ('OVER','UNDER')),
  odds text,
  bookmaker text,
  matchup text,
  rank integer not null check (rank between 1 and 5),
  status text not null default 'pending' check (status in ('pending','win','loss','push')),
  settled_at timestamptz,
  source text not null default 'SHURZY'
);

create index if not exists shurzy_pick_history_created_at_idx
  on public.shurzy_pick_history (created_at desc);
create index if not exists shurzy_pick_history_rank_status_idx
  on public.shurzy_pick_history (rank, status);

-- RLS stays enabled; no public/anonymous access is granted.
alter table public.shurzy_pick_history enable row level security;
