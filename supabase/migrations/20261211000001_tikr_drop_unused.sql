drop function if exists public.tikr_momentum_list_json(text, date, int);
drop function if exists tikr_score.backfill_momentum(date, date);
drop function if exists tikr_score.run_daily(date, boolean);
drop table if exists public.daily_ohlc, public.stock_alert_log;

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
  insert into watchlist (symbol, market, sort_order)
  select p_symbol, p_market, coalesce(max(sort_order) + 1, 0) from watchlist
  on conflict (symbol) do nothing;
end $$;

alter table public.watchlist drop column if exists alert_threshold_pct;

revoke all on function public.tikr_watchlist_add(text, text) from public;
grant execute on function public.tikr_watchlist_add(text, text) to anon, authenticated;
