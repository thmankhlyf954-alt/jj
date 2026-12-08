-- 0082: the shop owner's decision (2026-12-08): a cash box may go below zero.
-- Buying goods "paid in full" with more than the recorded cash no longer fails; the box shows a
-- negative balance until the owner records the cash. The double entry is unchanged and stays
-- balanced; only the refusal is removed. Branch and currency checks of cash-box postings stay.
-- Transfers between boxes keep their own check (0043): money cannot move out of a box that lacks it.
begin;

create or replace function public.guard_cashbox_balance_after_journal_lines()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
begin
  if exists (
    select 1
    from new_rows n
    join public.journal_entries je
      on je.id = n.entry_id
     and je.org_id = n.org_id
    join public.cashboxes cb
      on cb.org_id = n.org_id
     and cb.account_id = n.account_id
    where cb.branch_id is not null
      and je.branch_id is distinct from cb.branch_id
  ) then
    raise exception 'journal branch does not match the cashbox branch'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from (
      select distinct org_id, account_id, currency
      from new_rows
    ) n
    join public.cashboxes cb
      on cb.org_id = n.org_id
     and cb.account_id = n.account_id
    where cb.currency <> n.currency
  ) then
    raise exception 'journal currency does not match the cashbox currency'
      using errcode = '22023';
  end if;

  return null;
end;
$function$;

revoke all on function public.guard_cashbox_balance_after_journal_lines() from public, anon, authenticated;

comment on function public.guard_cashbox_balance_after_journal_lines() is
  'Rejects journal postings that mismatch cashbox branch/currency. A cash box may go below zero (0082).';

commit;
