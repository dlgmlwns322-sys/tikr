create or replace function public.tikr_untrack_symbol(p_market text, p_symbol text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  m text := upper(btrim(coalesce(p_market, '')));
  s text := upper(btrim(coalesce(p_symbol, '')));
begin
  perform pg_advisory_xact_lock(hashtext('tikr_track'));
  update tikr_score.universe x set active_to = greatest(current_date, x.active_from + 1)
  where x.market = m and x.symbol = s and x.active_to is null and x.theme is null
    and exists (select 1 from tikr_score.universe_log l where l.market = m and l.symbol = s and l.reason = '앱 보유 등록');
  if found then
    insert into tikr_score.universe_log (market, symbol, action, reason, effective) values (m, s, '제외', '앱 보유 삭제', current_date);
  end if;
end $$;

revoke all on function public.tikr_untrack_symbol(text, text) from public;
grant execute on function public.tikr_untrack_symbol(text, text) to anon, authenticated;
