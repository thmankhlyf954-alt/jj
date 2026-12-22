-- 0094: «رابط الديون»: a customer checks from any browser what the shop recorded on them.
--
-- The shop makes one link per customer; the link holds a random 128-bit token. debt_page(token) is
-- the ONLY security-definer function an anonymous visitor may call. It returns one customer's own
-- figures: what they owe, what was settled, what is left, the items they took with the price of one
-- piece, their payments and returns. It never returns cost, wholesale price, profit, stock, phone
-- numbers, internal ids or any other customer. The shop can stop the link or replace it at any time.
begin;

create table public.contact_debt_links (
  contact_id uuid primary key,
  org_id uuid not null,
  -- null: the shop stopped the link.
  token text unique check (token is null or token ~ '^[0-9a-f]{32}$'),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  foreign key (contact_id, org_id) references public.contacts(id, org_id)
);
create index contact_debt_links_contact_idx on public.contact_debt_links(contact_id, org_id);
create index contact_debt_links_org_idx on public.contact_debt_links(org_id);
create index contact_debt_links_created_by_idx on public.contact_debt_links(created_by);
alter table public.contact_debt_links enable row level security; -- no policies: through the functions only
revoke all on public.contact_debt_links from public, anon, authenticated;

-- Moving a shop to lira (0086) opens a new record for a customer with history and closes the old one
-- at zero. The link moves along, so the one already sent keeps showing what is really owed.
create function public.move_debt_link_to_lira_contact() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.contact_debt_links l set contact_id = new.id, updated_at = now()
  from public.contacts prev
  where prev.id = l.contact_id and prev.org_id = new.org_id and l.org_id = new.org_id
    and new.creation_key = 'lira:' || new.org_id::text || ':name:' || prev.id::text
    and prev.name = new.name and prev.currency <> new.currency;
  return null;
end $$;
revoke all on function public.move_debt_link_to_lira_contact() from public, anon, authenticated;
create trigger contacts_move_debt_link after insert on public.contacts
  for each row when (new.creation_key like 'lira:%') execute function public.move_debt_link_to_lira_contact();

-- 'open'  the current link, made on first use (whoever may sell); a stopped link stays stopped
-- 'renew' a new link; the old one stops working (owner, admin, accountant)
-- 'stop'  no link (owner, admin, accountant)
create function public.contact_debt_link(p_org uuid, p_contact uuid, p_action text default 'open') returns jsonb
language plpgsql volatile security definer set search_path = public, extensions, pg_temp as $$
declare
  v_uid uuid := auth.uid();
  v_token text;
begin
  if p_action is null or p_action not in ('open', 'renew', 'stop') then
    raise exception 'unknown link action' using errcode = '22023';
  end if;
  if v_uid is null or not public.has_role(p_org, case when p_action = 'open'
       then array['owner','admin','accountant','cashier']::public.member_role[]
       else array['owner','admin','accountant']::public.member_role[] end) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.contacts c where c.id = p_contact and c.org_id = p_org and c.kind in ('customer','both')) then
    raise exception 'contact not found' using errcode = 'P0002';
  end if;

  if p_action = 'open' then
    insert into public.contact_debt_links(contact_id, org_id, token, created_by)
      values (p_contact, p_org, encode(extensions.gen_random_bytes(16), 'hex'), v_uid)
      on conflict (contact_id) do nothing;
  else
    v_token := case when p_action = 'renew' then encode(extensions.gen_random_bytes(16), 'hex') end;
    insert into public.contact_debt_links(contact_id, org_id, token, created_by)
      values (p_contact, p_org, v_token, v_uid)
      on conflict (contact_id) do update set token = excluded.token, updated_at = now();
    insert into public.audit_logs(org_id, actor, action, entity, entity_id, data)
      values (p_org, v_uid, p_action, 'contact_debt_link', p_contact, '{}'::jsonb);
  end if;
  select l.token into v_token from public.contact_debt_links l where l.contact_id = p_contact and l.org_id = p_org;
  return jsonb_build_object('token', v_token);
end $$;
revoke all on function public.contact_debt_link(uuid, uuid, text) from public, anon;
grant execute on function public.contact_debt_link(uuid, uuid, text) to authenticated;

-- One customer's page. null for a wrong, stopped or replaced link (never says which).
-- For every currency:  total = paid + left.
--   paid  payments (at the sale and later), less the payments the shop cancelled and the cash given
--         back for returned items (a cash refund is on the return, not in the customer's ledger)
--   left  the ledger's balance; for a dollar-linked debt, its value at today's rate
create function public.debt_page(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare
  c_max constant int := 200; -- newest sales and newest payments shown; the totals always cover everything
  v_org uuid;
  v_contact uuid;
  v_name text;
  v_shop text;
  s record;
  v_accounts jsonb;
  v_invoices jsonb;
  v_payments jsonb;
  v_n_inv bigint;
  v_n_pay bigint;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{32}$' then return null; end if;
  select l.org_id, l.contact_id, c.name, o.name into v_org, v_contact, v_name, v_shop
  from public.contact_debt_links l
  join public.contacts c on c.id = l.contact_id and c.org_id = l.org_id
  join public.organizations o on o.id = l.org_id
  where l.token = p_token;
  if not found then return null; end if;

  select * into s from public.linked_debt_state(v_org, v_contact);

  with ledger as (
    select t.currency,
      sum(t.direction::numeric * t.amount_minor) as balance,
      sum(case when t.kind = 'receipt' or t.source_type = 'payment_cancel' then -t.direction::numeric * t.amount_minor else 0 end) as paid,
      sum(case when t.kind = 'opening_balance' then t.direction::numeric * t.amount_minor else 0 end) as opening,
      sum(case when t.source_type = 'sales_return' then -t.direction::numeric * t.amount_minor else 0 end) as returned
    from public.contact_transactions t
    where t.org_id = v_org and t.contact_id = v_contact and t.account_side = 'receivable'
    group by t.currency
  ), refunds as (
    select r.currency, sum(r.refund_minor)::numeric as refunded
    from public.sales_returns r join public.invoices i on i.id = r.invoice_id and i.org_id = r.org_id
    where r.org_id = v_org and i.contact_id = v_contact
    group by r.currency
  ), sums as (
    select b.currency, b.balance, b.paid - coalesce(f.refunded, 0) as paid, b.opening,
      b.returned + coalesce(f.refunded, 0) as returned, coalesce(f.refunded, 0) as refunded
    from ledger b left join refunds f on f.currency = b.currency
  ), shown as (
    select x.*, s.link_currency is not null and s.due is not null and x.currency = s.shop_currency as linked,
      case when s.link_currency is not null and s.due is not null and x.currency = s.shop_currency then s.due::numeric else x.balance end as left_now
    from sums x
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'currency', y.currency, 'decimals', cur.decimals,
      'total', (y.paid + y.left_now)::bigint::text, 'paid', y.paid::bigint::text, 'left', y.left_now::bigint::text,
      'opening', y.opening::bigint::text, 'returned', y.returned::bigint::text, 'refunded', y.refunded::bigint::text,
      'by_rate', y.linked) order by (y.currency = s.shop_currency) desc, y.currency), '[]'::jsonb)
  into v_accounts
  from shown y join public.currencies cur on cur.code = y.currency
  -- A currency the shop moved away from (closed at zero) is left out.
  where y.left_now <> 0 or y.paid <> 0 or y.currency = s.shop_currency;

  select count(*) into v_n_inv from public.invoices i
  where i.org_id = v_org and i.contact_id = v_contact and i.kind = 'sales' and i.status = 'posted';
  select coalesce(jsonb_agg(q.j order by q.created_at desc, q.id desc), '[]'::jsonb) into v_invoices
  from (
    select i.id, i.created_at, jsonb_build_object(
      'number', i.number, 'date', i.issue_date, 'currency', i.currency,
      'total', i.total_minor::text, 'paid', i.paid_minor::text,
      'returned', coalesce((select sum(r.total_minor) from public.sales_returns r where r.invoice_id = i.id and r.org_id = v_org), 0)::text,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'name', p.name, 'qty', l.qty_milli::text, 'price', l.unit_minor::text, 'discount_bp', l.discount_bp, 'tax_bp', l.tax_bp,
          'returned', coalesce((select sum(rl.qty_milli) from public.sales_return_lines rl where rl.invoice_line_id = l.id and rl.org_id = v_org), 0)::text) order by l.id)
        from public.invoice_lines l join public.products p on p.id = l.product_id and p.org_id = l.org_id
        where l.invoice_id = i.id and l.org_id = v_org), '[]'::jsonb)) as j
    from public.invoices i
    where i.org_id = v_org and i.contact_id = v_contact and i.kind = 'sales' and i.status = 'posted'
    order by i.created_at desc, i.id desc limit c_max
  ) q;

  select count(*) into v_n_pay from public.contact_transactions t
  where t.org_id = v_org and t.contact_id = v_contact and t.account_side = 'receivable' and t.kind = 'receipt';
  select coalesce(jsonb_agg(q.j order by q.created_at desc, q.id desc), '[]'::jsonb) into v_payments
  from (
    select t.id, t.created_at, jsonb_build_object(
      'date', coalesce(e.entry_date, t.created_at::date), 'currency', t.currency, 'amount', t.amount_minor::text,
      'cancelled', exists (select 1 from public.contact_transactions x
                           where x.org_id = v_org and x.contact_id = v_contact and x.source_type = 'payment_cancel' and x.source_id = t.id)) as j
    from public.contact_transactions t
    left join public.journal_entries e on e.id = t.journal_entry_id and e.org_id = t.org_id
    where t.org_id = v_org and t.contact_id = v_contact and t.account_side = 'receivable' and t.kind = 'receipt'
    order by t.created_at desc, t.id desc limit c_max
  ) q;

  return jsonb_build_object('shop', v_shop, 'name', v_name, 'at', now(), 'accounts', v_accounts,
    'invoices', v_invoices, 'payments', v_payments, 'more', v_n_inv > c_max or v_n_pay > c_max);
end $$;
revoke all on function public.debt_page(text) from public;
-- Deliberate: the page opens without an account. The token is the key.
grant execute on function public.debt_page(text) to anon, authenticated;

commit;
