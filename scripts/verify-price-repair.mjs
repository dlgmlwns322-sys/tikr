// 합성 데이터만 사용. PGLITE_MODULE에 설치된 @electric-sql/pglite 모듈 파일을 지정한다.
// node scripts/verify-price-repair.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

if (!process.env.PGLITE_MODULE) throw new Error('PGLITE_MODULE에 pglite/dist/index.js 경로를 지정하세요.');
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db = new PGlite();
const sql = (name) => readFileSync(new URL(`../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
const one = async (q) => (await db.query(q)).rows[0];
const count = async (table) => Number((await one(`select count(*) as n from tikr_score.${table}`)).n);
let passed = 0;
async function check(name, fn) {
  await db.exec('begin');
  try { await fn(); passed++; console.log(`통과: ${name}`); }
  finally { await db.exec('rollback'); }
}
const repair = async (max = 4) => (await one(`select public.tikr_collect_confirm('2026-10-02',${max}) as r`)).r;
const hold = async (symbol, ref, date = '2026-09-30') => db.query(`
  insert into tikr_score.px_hold values('US',$1,$2,'가격 불일치',
    jsonb_build_object('finnhub',$3::float8,'kis',999,'field','c'),now())`, [symbol,date,ref]);
try {
  await db.exec('create role anon; create role authenticated; create role service_role;');
  await db.exec(sql('20260930000000_tikr_score_engine'));
  await db.exec(sql('20261001000000_tikr_score_collector'));
  // 24종목 × 300일. 서로 다른 수익률·거래대금으로 횡단면 순위 변화를 검증한다.
  await db.exec(`
    insert into tikr_score.universe(market,symbol,bench,active_from)
    select 'US','S'||lpad(s::text,2,'0'),'COMP','2025-01-01'::date from generate_series(1,24) s;
    insert into tikr_score.px_daily(market,symbol,d,close,volume,amount,fetched_at)
    select 'US','S'||lpad(s::text,2,'0'),'2026-10-02'::date-i,
           100+s*2-i*(0.05+s*0.002),1000+i,100000+s*1000-i*(5+s),'2026-10-01'::timestamptz
    from generate_series(1,24) s cross join generate_series(0,299) i;
    insert into tikr_score.bench_daily select 'COMP','2026-10-02'::date-i,10000-i*2 from generate_series(0,299) i;
    select tikr_score.compute_momentum('US',d::date) from generate_series('2026-09-12'::date,'2026-10-02'::date,interval '1 day') d;
  `);
  await db.exec(sql('20261004000000_tikr_price_repair'));
  assert.equal(await count('price_repair_queue'), 0);

  await check('일치한 보류만 해제, 과거 이력·같은 날짜 전체 종목·후속 평가일 복구', async () => {
    const px = (await one("select close from tikr_score.px_daily where symbol='S01' and d='2026-09-30'")).close;
    await hold('S01',px);
    await hold('S02',999);
    await db.exec("select tikr_score.compute_momentum('US','2026-09-30',true); truncate tikr_score.momentum_hist;");
    const r = await repair();
    assert.equal(r.repair.released,1);
    assert.equal(r.repair.days,3);
    assert.equal(await count('price_repair_log'),1);
    assert.equal(await count('momentum_hist'),24*3);
    const recovered = await one("select status,raw from tikr_score.momentum_daily where symbol='S01' and d='2026-09-30'");
    assert.equal(recovered.status,'정상'); assert.notEqual(recovered.raw,null);
    assert.equal((await one("select status from tikr_score.momentum_daily where symbol='S02' and d='2026-09-30'")).status,'가격 불일치');
    assert.equal((await repair()).repair.days,0);
    assert.equal(await count('momentum_hist'),72);
  });
  await check('가격·거래대금 정정 자동 대기열, 부분 처리·중복 실행', async () => {
    await db.exec("update tikr_score.px_daily set close=close*1.1 where symbol='S01' and d='2026-09-30';");
    assert.equal(await count('price_repair_queue'),3);
    const r=await repair(1); assert.equal(r.status,'partial'); assert.equal(r.repair.days,1);
    assert.equal(await count('price_repair_queue'),2);
    assert.equal((await repair()).repair.days,2);
    assert.equal((await repair()).repair.days,0);
    await db.exec("update tikr_score.px_daily set amount=amount+1 where symbol='S01' and d='2026-10-02';");
    assert.equal(await count('price_repair_queue'),1);
  });
  await check('동일값 재적재·최신 신규 봉은 불필요한 재계산 없음', async () => {
    await db.exec("update tikr_score.px_daily set close=close,fetched_at=now() where symbol='S01';");
    assert.equal(await count('price_repair_queue'),0);
    await db.exec("insert into tikr_score.px_daily(market,symbol,d,close) values('US','S01','2026-10-05',123);");
    assert.equal(await count('price_repair_queue'),0);
  });
  await check('과거 누락 봉 삽입은 후속 평가일 전체 재계산', async () => {
    await db.exec("delete from tikr_score.px_daily where symbol='S01' and d='2026-10-01'; insert into tikr_score.px_daily(market,symbol,d,close) values('US','S01','2026-10-01',123);");
    assert.equal(await count('price_repair_queue'),2);
  });
  await check('다른 날짜·잘못된 증거·불일치는 보류 유지', async () => {
    await hold('S01',999);
    await db.exec(`insert into tikr_score.px_hold values('US','S02','2026-10-01','가격 불일치','{"finnhub":"123","field":"c"}',now());`);
    assert.equal((await repair()).repair.released,0);
    for (const detail of [{finnhub:0,field:'c'},{finnhub:-1,field:'c'},{finnhub:'bad',field:'c'},{finnhub:100,field:'invalid'},{}]) {
      const r=(await db.query('select tikr_score.price_hold_matches(100,$1) as v',[JSON.stringify(detail)])).rows[0];
      assert.equal(r.v,false);
    }
    assert.equal((await one(`select tikr_score.price_hold_matches(100,'{"finnhub":1e9999,"field":"c"}') as v`)).v,false);
  });
  await check('실행 중인 백필은 복구 대기, 오래된 작업은 차단하지 않음', async () => {
    await db.exec("update tikr_score.px_daily set close=close+1 where symbol='S01' and d='2026-10-01'; insert into tikr_score.collect_task(job,d,market,symbol,status,leased_at) values('backfill','2026-01-01','US','S01','running',now());");
    assert.equal((await repair()).status,'collecting');
    assert.equal(await count('price_repair_queue'),2);
    assert.equal(await count('momentum_hist'),0);
    await db.exec("update tikr_score.collect_task set leased_at=now()-interval '6 minutes';");
    assert.equal((await repair()).repair.days,2);
  });
  await check('실제 ingest RPC: 정정·멱등·과거 전체수집 경로', async () => {
    const q=`select public.tikr_collect_ingest(jsonb_build_object('px_full',true,'px_from','2026-09-30','px',
      (select jsonb_agg(jsonb_build_array(market,symbol,d,close+case when d='2026-09-30' then 1 else 0 end,volume,amount))
       from tikr_score.px_daily where symbol='S01' and d>='2026-09-30'))) as r`;
    assert.equal((await one(q)).r.px,1);
    assert.equal(await count('price_repair_queue'),3);
    await repair();
    const identical=`select public.tikr_collect_ingest(jsonb_build_object('px',
      (select jsonb_agg(jsonb_build_array(market,symbol,d,close,volume,amount))
       from tikr_score.px_daily where symbol='S01' and d>='2026-09-30'))) as r`;
    assert.equal((await one(identical)).r.px,0);
    assert.equal(await count('price_repair_queue'),0);
    await db.exec(`select public.tikr_collect_ingest(jsonb_build_object('px',
      (select jsonb_agg(jsonb_build_array(market,symbol,d,close,volume,amount+1))
       from tikr_score.px_daily where symbol='S01' and d='2026-10-02')));`);
    assert.equal(await count('price_repair_queue'),1);
  });
  await check('신규 종목 백필·과거 전체수집도 확정 모집단과 21일 범위 유지', async () => {
    await db.exec(`select tikr_score.compute_momentum('US','2026-09-01');
      insert into tikr_score.universe(market,symbol,bench,active_from) values('US','NEW','COMP','2026-09-25');
      insert into tikr_score.px_daily(market,symbol,d,close)
      select 'US','NEW','2026-10-02'::date-i,100 from generate_series(0,299) i;`);
    assert.equal(await count('price_repair_queue'),0);
    await db.exec("update tikr_score.px_daily set close=close*0.5 where symbol='S01';");
    assert.equal(await count('price_repair_queue'),21);
    assert.equal(Number((await one("select count(*) as n from tikr_score.price_repair_queue where d<'2026-09-12'")).n),0);
    await db.exec("delete from tikr_score.price_repair_queue where d<>'2026-10-02';");
    await repair();
    assert.equal(Number((await one("select count(*) as n from tikr_score.momentum_daily where symbol='NEW'")).n),0);
    assert.equal(Number((await one("select count(*) as n from tikr_score.momentum_daily where d='2026-10-02'")).n),24);
  });
  await check('계산 실패는 보류 해제·로그·이력·대기열을 함께 롤백', async () => {
    const px=(await one("select close from tikr_score.px_daily where symbol='S01' and d='2026-09-30'")).close;
    await hold('S01',px);
    await db.exec(`create or replace function tikr_score.compute_momentum(p_market text,p_d date,p_force boolean default false) returns int language plpgsql as $$begin raise exception 'injected'; end$$; savepoint attempt;`);
    await assert.rejects(repair(),/injected/);
    await db.exec('rollback to attempt');
    assert.equal(await count('px_hold'),1);
    assert.equal(await count('price_repair_log'),0);
    assert.equal(await count('momentum_hist'),0);
  });
  await check('공개 앱 역할은 복구 호출 불가, 수집기만 가능', async () => {
    const r=await one(`select has_function_privilege('anon','public.tikr_collect_confirm(date,integer)','EXECUTE') as a,
      has_function_privilege('authenticated','public.tikr_collect_confirm(date,integer)','EXECUTE') as b,
      has_function_privilege('service_role','public.tikr_collect_confirm(date,integer)','EXECUTE') as c`);
    assert.deepEqual(r,{a:false,b:false,c:true});
  });
  await check('동일 입력 재산출은 원래 계산과 같은 값', async () => {
    const before=(await db.query('select market,symbol,d,raw,r1,r3,y,v,status from tikr_score.momentum_daily order by d,symbol')).rows;
    await db.exec("insert into tikr_score.price_repair_queue values('US','2026-10-01');");
    await repair();
    const after=(await db.query('select market,symbol,d,raw,r1,r3,y,v,status from tikr_score.momentum_daily order by d,symbol')).rows;
    assert.deepEqual(after,before);
  });
  const start=performance.now();
  await db.exec("update tikr_score.px_daily set close=close+1 where symbol='S01';");
  const response=await repair();
  console.log(JSON.stringify({passed,batchMs:Math.round(performance.now()-start),responseBytes:Buffer.byteLength(JSON.stringify(response)),response}));
} catch (error) {
  console.error(error.message); process.exitCode=1;
} finally { await db.close(); }
