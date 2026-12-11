alter table public.kis_tokens enable row level security;
alter table public.quote_history enable row level security;
alter table public.watchlist enable row level security;
alter table public.stock_summaries enable row level security;
alter table public.price_alerts enable row level security;

revoke all on public.kis_tokens from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on public.quote_history, public.watchlist, public.stock_summaries, public.price_alerts
  from anon, authenticated;

create policy tikr_read on public.quote_history for select to anon, authenticated using (true);
create policy tikr_read on public.watchlist for select to anon, authenticated using (true);
create policy tikr_read on public.stock_summaries for select to anon, authenticated using (true);
create policy tikr_read on public.price_alerts for select to anon, authenticated using (true);

create or replace function public.tikr_watchlist_remove(p_symbol text)
returns void language sql security definer set search_path = public as $$
  delete from watchlist where symbol = p_symbol;
$$;

revoke all on function public.tikr_watchlist_remove(text) from public;
grant execute on function public.tikr_watchlist_remove(text) to anon, authenticated;
