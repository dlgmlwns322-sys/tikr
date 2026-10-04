-- 가격 정정 → 검증된 보류 해제 → 이력 보존 재산출. 외부 API·크론 추가 없음.
-- 기존 tikr_collect_confirm 호출이 시장·평가일 대기열을 최대 4건씩 처리한다.
-- 자동 정정은 최신 확정일부터 최근 21달력일, 기존 산출 종목만. 이전 확정값은 보존한다.
create table tikr_score.price_repair_queue (
  market text not null check (market in ('US', 'KR')),
  d date not null,
  primary key (market, d)
);
create table tikr_score.price_repair_log (
  id bigint generated always as identity primary key,
  market text not null,
  symbol text not null,
  d date not null,
  old_detail jsonb not null,
  verified_close float8 not null,
  repaired_at timestamptz not null default now()
);
alter table tikr_score.price_repair_queue enable row level security;
alter table tikr_score.price_repair_log enable row level security;

-- 일괄 INSERT/UPDATE마다 한 번만: 바뀐 날짜 이후의 기존 확정일만 재산출한다.
-- 최신 일봉 신규 적재는 확정일보다 뒤라 보통 대기열에 추가하지 않는다.
-- 수정주가·거래대금 정정은 이후 수익률·백분위에도 영향을 주므로 종목 한 개만 고치지 않는다.
create function tikr_score.queue_price_repairs() returns trigger language plpgsql as $$
begin
  if TG_OP = 'UPDATE' then
    insert into tikr_score.price_repair_queue(market,d)
    select distinct m.market,m.d from tikr_score.momentum_daily m
    join (select n.market,n.symbol,min(n.d) as d from new_px n join old_px o using(market,symbol,d)
           where (n.close,n.volume,n.amount) is distinct from (o.close,o.volume,o.amount)
           group by n.market,n.symbol) c on c.market=m.market and c.symbol=m.symbol and m.d>=c.d
    where m.d >= (select max(d)-20 from tikr_score.momentum_daily where market=m.market)
    order by m.d,m.market on conflict (market,d) do update set d=excluded.d;
  else
    insert into tikr_score.price_repair_queue(market,d)
    select distinct m.market,m.d from tikr_score.momentum_daily m
    join (select market,symbol,min(d) as d from new_px group by market,symbol) c
      on c.market=m.market and c.symbol=m.symbol and m.d>=c.d
    where m.d >= (select max(d)-20 from tikr_score.momentum_daily where market=m.market)
    order by m.d,m.market on conflict (market,d) do update set d=excluded.d;
  end if;
  return null;
end $$;
create trigger queue_price_updates after update on tikr_score.px_daily
  referencing old table as old_px new table as new_px
  for each statement execute function tikr_score.queue_price_repairs();
create trigger queue_price_inserts after insert on tikr_score.px_daily
  referencing new table as new_px
  for each statement execute function tikr_score.queue_price_repairs();

-- 잘못된 증거는 해제하지 않는다. 기존 c/pc는 handleCheck가 같은 거래일을 검증한 값이다.
create function tikr_score.price_hold_matches(p_close float8, p_detail jsonb)
returns boolean language sql immutable as $$
  select case when jsonb_typeof(p_detail->'finnhub')='number'
                   and p_detail->>'field' in ('c','pc')
                   and tikr_score.isnum(p_close) and p_close>0
              then case when (p_detail->>'finnhub')::numeric>0
                        then abs(p_close::numeric/(p_detail->>'finnhub')::numeric-1)<=0.005
                        else false end
              else false end
$$;

-- 강제 정정 시에도 최초 확정에 있던 종목만 유지한다(나중에 등록한 종목의 소급 편입 방지).
-- 나머지 계산식은 기존 엔진과 동일하다.
create or replace function tikr_score.compute_momentum(p_market text, p_d date, p_force boolean default false)
returns int language plpgsql as $$
declare n_rows int; prior_symbols text[];
begin
  -- 같은 시장·평가일 동시 실행 직렬화(확인 뒤 INSERT 기본키 충돌 방지)
  perform pg_advisory_xact_lock(hashtext('tikr_momentum:' || p_market), p_d - date '2000-01-01');
  -- 확정값은 덮어쓰지 않는다: 이미 있으면 건너뜀. 데이터 정정 때만 p_force → 이전 행은 momentum_hist에 보관 후 재산출
  if exists (select 1 from tikr_score.momentum_daily where market = p_market and d = p_d) then
    if p_force is not true then   -- NULL도 강제 아님(명시적 true만)
      return 0;
    end if;
    select array_agg(symbol) into prior_symbols from tikr_score.momentum_daily where market=p_market and d=p_d;
    insert into tikr_score.momentum_hist
      select m.*, now() from tikr_score.momentum_daily m where m.market = p_market and m.d = p_d;
    delete from tikr_score.momentum_daily where market = p_market and d = p_d;
  end if;

  insert into tikr_score.momentum_daily
    (market, symbol, d, n_closes, r1, r3, y, r1x, r3x, v, p3x, p1x, py, pv, pv_eff, halted, raw, status, surge)
  with u as (   -- 평가일 당시 구성원(과거 재산출도 그때 모집단으로), 구간이 겹치면 가장 늦게 시작한 구간
    select distinct on (symbol) symbol, bench from tikr_score.universe
    where market = p_market and active_from <= p_d and (active_to is null or p_d < active_to)
      and (prior_symbols is null or symbol=any(prior_symbols))
    order by symbol, active_from desc
  ), px as (
    select p.symbol, p.d, p.close, p.volume, p.amount,
           row_number() over (partition by p.symbol order by p.d desc) as rn,
           count(*)     over (partition by p.symbol)                  as n
    from tikr_score.px_daily p
    join u on u.symbol = p.symbol
    where p.market = p_market and p.d <= p_d
  ), m as (
    select u.symbol, u.bench, coalesce(max(px.n), 0)::int as n,
           max(px.close) filter (where px.rn = 1)   as c0,   max(px.d) filter (where px.rn = 1)  as d0,
           max(px.close) filter (where px.rn = 22)  as c21,  max(px.d) filter (where px.rn = 22) as d21,
           max(px.close) filter (where px.rn = 64)  as c63,  max(px.d) filter (where px.rn = 64) as d63,
           max(px.close) filter (where px.rn = 253) as c252,
           avg(px.amount)   filter (where px.rn <= 20)             as a20,
           count(px.amount) filter (where px.rn <= 20)             as n20,
           avg(px.amount)   filter (where px.rn between 21 and 80) as a60,
           count(px.amount) filter (where px.rn between 21 and 80) as n60,
           count(*) filter (where px.rn <= 5 and px.volume = 0)    as zero5
    from u left join px on px.symbol = u.symbol
    group by u.symbol, u.bench
  ), b as (   -- 벤치마크는 종목 자신의 거래일 기준 as-of
    select m.*,
      (select bd.close from tikr_score.bench_daily bd where bd.code = m.bench and bd.d <= m.d0  order by bd.d desc limit 1) as b0,
      (select bd.close from tikr_score.bench_daily bd where bd.code = m.bench and bd.d <= m.d21 order by bd.d desc limit 1) as b21,
      (select bd.close from tikr_score.bench_daily bd where bd.code = m.bench and bd.d <= m.d63 order by bd.d desc limit 1) as b63
    from m
  ), r as (   -- 기간 수익률은 종가 N+1개, 거래대금 비율은 두 구간 모두 빠짐없이(20·60개)
    select b.symbol, b.n,
      (b.n >= 5 and b.zero5 = 5) as halted,
      (select h.reason from tikr_score.px_hold h   -- 최신 봉 날짜 ≤ 보류일 ≤ 평가일 중 가장 늦은 보류
        where h.market = p_market and h.symbol = b.symbol and h.d >= b.d0 and h.d <= p_d
        order by h.d desc limit 1) as hold_reason,
      case when b.n >= 22  then b.c0 / b.c21  - 1 end as r1,
      case when b.n >= 64  then b.c0 / b.c63  - 1 end as r3,
      case when b.n >= 253 then b.c0 / b.c252 - 1 end as y,
      case when b.n >= 22 and b.b0 is not null and b.b21 is not null then (b.c0 / b.c21 - 1) - (b.b0 / b.b21 - 1) end as r1x,
      case when b.n >= 64 and b.b0 is not null and b.b63 is not null then (b.c0 / b.c63 - 1) - (b.b0 / b.b63 - 1) end as r3x,
      case when b.n >= 80 and b.n20 = 20 and b.n60 = 60 and b.a60 > 0 then b.a20 / b.a60 end as v
    from b
  ), lng as (   -- 백분위 대상: 거래정지·산출 보류 제외, 유효값만
    select r.symbol, t.f, t.val
    from r cross join lateral (values ('r3x', r.r3x), ('r1x', r.r1x), ('y', r.y), ('v', r.v)) as t(f, val)
    where not r.halted and r.hold_reason is null and tikr_score.isnum(t.val)
  ), ranked as (   -- 평균 순위 백분위 (순위−1)/(N−1), N<20이면 결측
    select l.symbol, l.f,
      case when count(*) over (partition by l.f) >= 20 then
        ((rank() over (partition by l.f order by l.val))::float8
          + ((count(*) over (partition by l.f, l.val))::float8 - 1) / 2 - 1)
        / ((count(*) over (partition by l.f))::float8 - 1)
      end as p
    from lng l
  ), pw as (
    select symbol,
           max(p) filter (where f = 'r3x') as p3x,
           max(p) filter (where f = 'r1x') as p1x,
           max(p) filter (where f = 'y')   as py,
           max(p) filter (where f = 'v')   as pv
    from ranked group by symbol
  ), e as (   -- 거래대금: 백분위 먼저, 그 뒤 1M 수익률 ≤ 0이면 기여 0
    select r.*, pw.p3x, pw.p1x, pw.py, pw.pv,
      case when not tikr_score.isnum(pw.pv) then null
           when not tikr_score.isnum(r.r1) then null
           when r.r1 > 0 then pw.pv else 0::float8 end as pv_eff
    from r left join pw on pw.symbol = r.symbol
  ), a as (
    select e.*,
      (case when tikr_score.isnum(e.p3x)    then 0.40::float8 else 0 end
     + case when tikr_score.isnum(e.p1x)    then 0.25::float8 else 0 end
     + case when tikr_score.isnum(e.py)     then 0.15::float8 else 0 end
     + case when tikr_score.isnum(e.pv_eff) then 0.20::float8 else 0 end) as avail,
      (case when tikr_score.isnum(e.p3x)    then 0.40::float8 * e.p3x    else 0 end
     + case when tikr_score.isnum(e.p1x)    then 0.25::float8 * e.p1x    else 0 end
     + case when tikr_score.isnum(e.py)     then 0.15::float8 * e.py     else 0 end
     + case when tikr_score.isnum(e.pv_eff) then 0.20::float8 * e.pv_eff else 0 end) as wsum
    from e
  )
  select p_market, a.symbol, p_d, a.n, a.r1, a.r3, a.y, a.r1x, a.r3x, a.v,
         a.p3x, a.p1x, a.py, a.pv, a.pv_eff, a.halted,
         case when a.halted then null
              when a.hold_reason is not null then null
              when a.avail < 0.8 - 1e-9 then null
              else a.wsum / a.avail * 100 end,
         case when a.halted then '거래정지'
              when a.hold_reason is not null then a.hold_reason
              when a.avail < 0.8 - 1e-9 then '산출 불가'
              when a.avail < 1 - 1e-9 then '부분 산출'
              else '정상' end,
         coalesce(tikr_score.isnum(a.r1) and a.r1 >= 0.40 - 1e-9, false)
  from a;

  get diagnostics n_rows = row_count;
  return n_rows;
end $$;

create function tikr_score.repair_prices(p_d date, p_max int default 4)
returns jsonb language plpgsql as $$
declare h record; q record; released int:=0; days int:=0; rows_done int:=0; remaining int;
begin
  -- 수집 작업 중에는 중간 상태를 확정하지 않는다. 동시 confirm은 한 호출만 복구한다.
  if not pg_try_advisory_xact_lock(hashtext('tikr_price_repair')) then
    return jsonb_build_object('status','collecting','rows',0);
  end if;
  if exists(select 1 from tikr_score.collect_task
            where job in ('kr_px','us_px','us_check','backfill')
              and ((status='running' and leased_at>now()-interval '5 minutes')
                   or (job<>'backfill' and d=p_d and status='pending'))) then
    return jsonb_build_object('status','collecting','rows',0);
  end if;

  for h in
    select b.*,p.close as verified_close from tikr_score.px_hold b
    join tikr_score.px_daily p using(market,symbol,d)
    where b.market='US' and b.reason='가격 불일치' and b.d between p_d-20 and p_d
      and tikr_score.price_hold_matches(p.close,b.detail)
    order by b.d,b.symbol for update of b
  loop
    insert into tikr_score.price_repair_log(market,symbol,d,old_detail,verified_close)
      values(h.market,h.symbol,h.d,h.detail,h.verified_close);
    delete from tikr_score.px_hold where market=h.market and symbol=h.symbol and d=h.d;
    insert into tikr_score.price_repair_queue(market,d)
      select distinct m.market,m.d from tikr_score.momentum_daily m
       where m.market=h.market and m.symbol=h.symbol and m.d>=h.d
       order by m.d,m.market on conflict (market,d) do update set d=excluded.d;
    released:=released+1;
  end loop;

  for q in select * from tikr_score.price_repair_queue where d<=p_d
           order by d,market limit least(greatest(coalesce(p_max,4),1),4) for update
  loop
    if exists(select 1 from tikr_score.momentum_daily where market=q.market and d=q.d) then
      rows_done:=rows_done+tikr_score.compute_momentum(q.market,q.d,true);
      days:=days+1;
    end if;
    delete from tikr_score.price_repair_queue where market=q.market and d=q.d;
  end loop;
  select count(*) into remaining from tikr_score.price_repair_queue where d<=p_d;
  delete from tikr_score.price_repair_log where repaired_at<now()-interval '400 days';
  return jsonb_build_object('status',case when remaining>0 then 'partial' else 'confirmed' end,
                           'released',released,'days',days,'rows',rows_done,'left',remaining);
end $$;

-- 기존 Edge Function의 partial 반복을 재사용한다. 별도 API 호출 경로는 추가하지 않는다.
create or replace function public.tikr_collect_confirm(p_d date,p_max int default 4)
returns jsonb language plpgsql security definer set search_path='' as $$
declare fresh jsonb; repaired jsonb;
begin
  if p_d is null then raise exception '기준일 필요'; end if;
  fresh:=tikr_score.confirm_days(p_d,least(greatest(coalesce(p_max,4),1),4));
  if fresh->>'status' <> 'confirmed' then return fresh; end if;
  -- 새 확정 4건+복구 4건이 한 요청에 겹쳐 제한 시간을 넘지 않게 다음 호출로 넘긴다.
  if jsonb_array_length(coalesce(fresh->'days','[]'::jsonb))>0 then
    return fresh || jsonb_build_object('status','partial');
  end if;
  repaired:=tikr_score.repair_prices(p_d,p_max);
  return fresh || jsonb_build_object('status',repaired->>'status',
           'rows',coalesce((fresh->>'rows')::int,0)+coalesce((repaired->>'rows')::int,0),
           'repair',repaired);
end $$;

-- 마이그레이션 전 저장된 정정도 누락하지 않도록 기존 확정 시각과 한 번 비교한다.
insert into tikr_score.price_repair_queue(market,d)
select distinct m.market,m.d from tikr_score.momentum_daily m
where m.d >= (select max(d)-20 from tikr_score.momentum_daily where market=m.market)
  and exists(select 1 from tikr_score.px_daily p
             where p.market=m.market and p.symbol=m.symbol and p.d<=m.d and p.fetched_at>m.computed_at)
order by m.d,m.market on conflict (market,d) do update set d=excluded.d;

revoke all on tikr_score.price_repair_queue,tikr_score.price_repair_log from public,anon,authenticated;
revoke all on function tikr_score.queue_price_repairs() from public,anon,authenticated;
revoke all on function tikr_score.price_hold_matches(float8,jsonb) from public,anon,authenticated;
revoke all on function tikr_score.repair_prices(date,int) from public,anon,authenticated;
revoke all on function public.tikr_collect_confirm(date,int) from public,anon,authenticated;
grant execute on function public.tikr_collect_confirm(date,int) to service_role;
