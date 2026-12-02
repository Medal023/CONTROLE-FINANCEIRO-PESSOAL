-- Tabela própria do Controle Financeiro Pessoal.
-- Execute somente em um projeto Supabase novo para esta aplicação.
create table if not exists public.controle_financeiro_ledgers (
  owner uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1 check (revision > 0),
  state jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  constraint controle_financeiro_state_size check (
    jsonb_typeof(state) = 'object' and octet_length(state::text) <= 1800000
  )
);

alter table public.controle_financeiro_ledgers enable row level security;
revoke all on table public.controle_financeiro_ledgers from anon;
grant select, insert, update, delete on table public.controle_financeiro_ledgers to authenticated;

drop policy if exists controle_financeiro_owner on public.controle_financeiro_ledgers;
create policy controle_financeiro_owner
  on public.controle_financeiro_ledgers
  for all
  to authenticated
  using (owner = (select auth.uid()))
  with check (owner = (select auth.uid()));
