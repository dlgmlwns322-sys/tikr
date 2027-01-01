import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const app = new Function(`
  const isN = x => typeof x === 'number' && Number.isFinite(x);
  const PL = { '1M': '1개월', '3M': '3개월', '1Y': '1년' };
  ${cut('function pd(s)', 'const dShort')}
  ${cut('const tidy', 'const leadBox')}
  ${cut('const agoChg', 'async function scHome')}
  ${cut('function strongLead', 'async function scFind')}
  ${cut('function mineLead', 'async function scMine')}
  return { marketLead, strongLead, mineLead, bigMover, staleOf };`)();
const s = (o) => Object.fromEntries(Object.entries(o).map(([k, chg]) => [k, { ago: { '3M': { chg } } }]));
const us = (i, f) => app.marketLead('US', s({ COMP: i, USDKRW: f }), '3M').replace('\n', ' ');
const kr = (a, b) => app.marketLead('KR', s({ KOSPI: a, KOSDAQ: b }), '3M').replace('\n', ' ');

test('앱: 미국 결론은 나스닥과 달러를 합친 원화 수익률', () => {
  assert.equal(us(-0.088, -0.0234), '나스닥이 내리고 달러도 약해져서 원화로는 10.9% 내렸어요');
  assert.equal(us(0.054, -0.078), '나스닥은 올랐지만 달러가 약해져서 원화로는 2.8% 내렸어요');
  assert.equal(us(0.1, -0.03), '나스닥은 올랐지만 달러가 약해져서 원화로는 6.7%만 올랐어요');
  assert.equal(us(-0.1, 0.03), '나스닥은 내렸지만 달러가 강해져서 원화로는 7.3%만 내렸어요');
  assert.equal(us(0.1, 0.1), '나스닥이 오르고 달러도 강해져서 원화로는 21.0% 올랐어요');
  assert.equal(us(0.1, 0), '나스닥이 올라서 원화로는 10.0% 올랐어요');
  assert.equal(us(0, 0.05), '나스닥은 그대로지만 달러가 강해져서 원화로는 5.0% 올랐어요');
  assert.equal(us(0, 0), '나스닥도 달러도 거의 그대로예요');
  assert.equal(us(0.1, null), '');
});

test('앱: 한국 결론', () => {
  assert.equal(kr(-0.2, -0.1), '코스피와 코스닥이 모두 내렸어요');
  assert.equal(kr(-0.2, 0.1), '코스피는 내렸지만 코스닥은 올랐어요');
  assert.equal(kr(0, 0.1), '코스피는 그대로고 코스닥은 올랐어요');
  assert.equal(kr(0.1, 0), '코스피는 올랐고 코스닥은 그대로예요');
  assert.equal(kr(0.1, null), '코스피가 3개월 동안 올랐어요');
  assert.equal(kr(null, 0.1), '');
});

test('앱: 발견 결론은 상위 5개에서 가장 많은 테마', () => {
  const lead = (...t) => app.strongLead(t.map((theme) => ({ theme }))).replace('\n', ' ');
  assert.equal(lead('사이버보안', 'AI 서버·네트워크', '사이버보안', 'AI 서버·네트워크', '미디어·통신'), '사이버보안과 AI 서버가 지금 가장 강해요');
  assert.equal(lead('인터넷·게임·IT서비스', '인터넷·게임·IT서비스', '자동차', '바이오·제약', '자동차'), 'IT서비스와 자동차가 지금 가장 강해요');
  assert.equal(lead('은행', '은행', '조선'), '은행이 지금 가장 강해요');
  assert.equal(lead(null), '');
});

test('앱: 내 종목 결론', () => {
  const lead = (a) => app.mineLead(a, '3M').replace('\n', ' ');
  assert.equal(lead([-0.3, -0.3, -0.3, 0.4, -0.2]), '5개 중 4개가 3개월 동안 내렸어요');
  assert.equal(lead([0.1, 0.1]), '2개 모두 3개월 동안 올랐어요');
  assert.equal(lead([0.1, -0.1]), '2개 중 1개는 오르고 1개는 내렸어요');
  assert.equal(lead([-0.1]), '내 종목이 3개월 동안 내렸어요');
  assert.equal(lead([]), '');
});

test('앱: 하루 동안 가장 크게 움직인 종목은 그 시장에서만 고른다', () => {
  const items = [['US', 'A', -0.02], ['US', 'B', 0.01], ['KR', 'C', 0.5], ['US', 'D', null]].map(([market, symbol, chg]) => ({ market, symbol, px: { chg } }));
  assert.equal(app.bigMover({ hj: { items } }, 'US').symbol, 'A');
  assert.equal(app.bigMover(null, 'US'), undefined);
});

test('앱: 기준일보다 7일 넘게 오래된 값만 날짜를 붙인다', () => {
  assert.equal(app.staleOf('2026-12-09', '2026-12-31'), '12월 9일 기준');
  assert.equal(app.staleOf('2026-12-24', '2026-12-31'), '');
});

test('앱: 관심종목에 넣으면 가격 수집도 등록한다', () => {
  assert.match(cut('async function toggleWatch', 'function checksOf'), /if \(!ex\) return \(await track\(/);
});
