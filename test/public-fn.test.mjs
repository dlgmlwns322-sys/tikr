import test from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'SECRETKEY123';
const env = { FINNHUB_API_KEY: KEY, SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_ROLE_KEY: 'srk' };
let serve;
globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { serve = h; } };

let quota = true;
let finnhub;
let calls = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  calls.push(u);
  if (u.includes('/rest/v1/rpc/tikr_fn_quota')) return Response.json(quota);
  return finnhub(u, init);
};

async function load(name) {
  await import(`../supabase/functions/${name}/index.ts`);
  const h = serve;
  return (body) => h(new Request('https://fn.test', { method: 'POST', body: JSON.stringify(body) }));
}

const earnings = await load('finnhub-earnings-surprise');
const search = await load('stock-search');
const hitFinnhub = () => calls.some((u) => u.includes('finnhub.io'));
const reset = () => { calls = []; quota = true; };

test('실적: 네트워크 오류여도 응답에 Finnhub 키가 없음', async () => {
  reset();
  finnhub = (u) => { throw new TypeError(`error sending request for url (${u})`); };
  const r = await earnings({ symbol: 'AAPL' });
  assert.equal(r.status, 502);
  assert.ok(!(await r.text()).includes(KEY));
});

test('실적: Finnhub 오류 본문을 응답에 싣지 않음', async () => {
  reset();
  finnhub = () => new Response(`bad token ${KEY}`, { status: 401 });
  const r = await earnings({ symbol: 'AAPL' });
  assert.ok(!(await r.text()).includes(KEY));
});

test('실적: 형식이 아닌 종목은 Finnhub 를 부르지 않고 400', async () => {
  for (const symbol of ['A'.repeat(40), '<x>', 'aapl', 7]) {
    reset();
    assert.equal((await earnings({ symbol })).status, 400);
    assert.ok(!hitFinnhub());
  }
});

test('실적: 분당 한도를 넘으면 Finnhub 를 부르지 않고 429', async () => {
  reset();
  quota = false;
  assert.equal((await earnings({ symbol: 'AAPL' })).status, 429);
  assert.ok(!hitFinnhub());
});

test('검색: 너무 긴 검색어나 문자열이 아니면 400', async () => {
  for (const query of ['가'.repeat(31), { a: 1 }]) {
    reset();
    assert.equal((await search({ query })).status, 400);
    assert.ok(!hitFinnhub());
  }
});

test('검색: 분당 한도를 넘으면 Finnhub 를 부르지 않고 429', async () => {
  reset();
  quota = false;
  assert.equal((await search({ query: 'apple' })).status, 429);
  assert.ok(!hitFinnhub());
});

test('검색: Finnhub 오류 본문을 응답에 싣지 않음', async () => {
  reset();
  finnhub = () => new Response(`bad token ${KEY}`, { status: 401 });
  const r = await search({ query: 'apple' });
  assert.ok(!(await r.text()).includes(KEY));
});

test('검색: 정상 검색은 그대로 됨', async () => {
  reset();
  finnhub = () => Response.json({ result: [{ type: 'Common Stock', symbol: 'AAPL', description: 'APPLE INC' }] });
  const j = await (await search({ query: 'apple' })).json();
  assert.ok(j.items.some((i) => i.symbol === 'AAPL'));
  assert.ok(calls.some((u) => u.includes('tikr_fn_quota')));
});
