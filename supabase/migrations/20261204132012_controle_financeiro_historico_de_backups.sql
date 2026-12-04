create schema if not exists controle_financeiro_interno;
revoke all on schema controle_financeiro_interno from public, anon, authenticated;

create table public.controle_financeiro_backups (
  id bigint generated always as identity primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  revision bigint not null check (revision > 0),
  state jsonb not null check (jsonb_typeof(state) = 'object'),
  saved_at timestamptz not null default now()
);

create index controle_financeiro_backups_owner_id_idx
  on public.controle_financeiro_backups (owner, id desc);

alter table public.controle_financeiro_backups enable row level security;
revoke all on table public.controle_financeiro_backups from public, anon, authenticated;
grant select on table public.controle_financeiro_backups to authenticated;

create policy controle_financeiro_backups_read_own
  on public.controle_financeiro_backups for select to authenticated
  using (owner = (select auth.uid()));

create function controle_financeiro_interno.save_ledger_backup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.state is not distinct from old.state and new.revision = old.revision then
      return null;
    end if;

    if new.revision <> old.revision + 1 then
      raise exception 'A revisão dos lançamentos mudou. Atualize a conta antes de salvar.'
        using errcode = 'CF001';
    end if;

    if new.state is not distinct from old.state then
      return null;
    end if;
  end if;

  insert into public.controle_financeiro_backups (owner, revision, state)
  values (new.owner, new.revision, new.state);
  return null;
end;
$$;

revoke all on function controle_financeiro_interno.save_ledger_backup()
  from public, anon, authenticated;

create trigger controle_financeiro_save_ledger_backup
  after insert or update on public.controle_financeiro_ledgers
  for each row execute function controle_financeiro_interno.save_ledger_backup();

insert into public.controle_financeiro_backups (owner, revision, state)
select owner, revision, state from public.controle_financeiro_ledgers;
