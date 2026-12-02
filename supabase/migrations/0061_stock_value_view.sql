-- 0061: stock value per product and branch, from the immutable stock movements.
--
-- The inventory screen showed quantity × the cost typed on the item card, while the dashboard
-- (get_executive_dashboard) values stock from the movements at moving-average cost. After a
-- purchase at another price the two disagreed. This read-only view gives the screen the same
-- basis: value = round(Σ qty_milli × unit_cost_minor / 1000), exactly the dashboard's formula,
-- per product and branch. Nothing is written; RLS of stock_movements applies (security_invoker).

create or replace view public.v_stock_value_by_branch
with (security_invoker = true) as
  select
    org_id,
    branch_id,
    product_id,
    sum(qty_milli)::text as qty_milli,
    round(sum(qty_milli::numeric * unit_cost_minor) / 1000)::text as value_minor
  from public.stock_movements
  group by org_id, branch_id, product_id;

revoke all on public.v_stock_value_by_branch from public, anon;
grant select on public.v_stock_value_by_branch to authenticated;

comment on view public.v_stock_value_by_branch is
  'Stock quantity and carrying value (moving-average basis, same formula as the dashboard) per organization, branch and product.';
