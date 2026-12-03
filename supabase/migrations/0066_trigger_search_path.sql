-- 0066: the last function without a fixed search_path (Supabase advisor 0011).
alter function public.sales_returns_append_only() set search_path = public, pg_temp;
