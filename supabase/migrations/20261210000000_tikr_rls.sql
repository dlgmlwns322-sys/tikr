alter table public.kis_tokens enable row level security;
alter table public.daily_ohlc enable row level security;
alter table public.quote_history enable row level security;
alter table public.watchlist enable row level security;
alter table public.stock_summaries enable row level security;
alter table public.stock_alert_log enable row level security;
alter table public.price_alerts enable row level security;

revoke all on public.kis_tokens from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on public.daily_ohlc, public.quote_history, public.watchlist, public.stock_summaries, public.stock_alert_log, public.price_alerts
  from anon, authenticated;

create policy tikr_read on public.daily_ohlc for select to anon, authenticated using (true);
create policy tikr_read on public.quote_history for select to anon, authenticated using (true);
create policy tikr_read on public.watchlist for select to anon, authenticated using (true);
create policy tikr_read on public.stock_summaries for select to anon, authenticated using (true);
create policy tikr_read on public.stock_alert_log for select to anon, authenticated using (true);
create policy tikr_read on public.price_alerts for select to anon, authenticated using (true);

create or replace function public.tikr_watchlist_add(p_symbol text, p_market text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_symbol !~ '^[A-Z0-9][A-Z0-9.\-]{0,14}$' or p_market not in ('kospi', 'kosdaq', 'nasdaq') then
    raise exception 'RULE 종목 형식이 아님: % %', p_symbol, p_market;
  end if;
  lock table watchlist in share row exclusive mode;
  if (select count(*) from watchlist) >= 100 then
    raise exception 'RULE 관심종목은 100개까지';
  end if;
  insert into watchlist (symbol, market, sort_order, alert_threshold_pct)
  select p_symbol, p_market, coalesce(max(sort_order) + 1, 0), -3 from watchlist
  on conflict (symbol) do nothing;
end $$;

create or replace function public.tikr_watchlist_remove(p_symbol text)
returns void language sql security definer set search_path = public as $$
  delete from watchlist where symbol = p_symbol;
$$;

revoke all on function public.tikr_watchlist_add(text, text), public.tikr_watchlist_remove(text) from public;
grant execute on function public.tikr_watchlist_add(text, text), public.tikr_watchlist_remove(text) to anon, authenticated;
