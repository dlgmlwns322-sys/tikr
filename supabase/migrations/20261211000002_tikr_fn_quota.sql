create table if not exists tikr_score.fn_quota (
  fn text not null,
  minute timestamptz not null,
  n int not null default 0,
  primary key (fn, minute)
);
alter table tikr_score.fn_quota enable row level security;

create or replace function public.tikr_fn_quota(p_fn text, p_max int)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  m timestamptz := date_trunc('minute', now());
  c int;
begin
  delete from tikr_score.fn_quota where minute < m - interval '1 hour';
  insert into tikr_score.fn_quota as q (fn, minute, n) values (p_fn, m, 1)
  on conflict (fn, minute) do update set n = q.n + 1
  returning q.n into c;
  return c <= p_max;
end $$;

revoke all on function public.tikr_fn_quota(text, int) from public, anon, authenticated;
grant execute on function public.tikr_fn_quota(text, int) to service_role;
