import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../supabase/${p}`, import.meta.url), 'utf8').replace(/\r/g, '');
const CRON = ['bond-korea', 'bond-us', 'commodity-quote', 'macro-poll', 'check-price-alerts', 'tikr-collect', 'tikr-extra'];

for (const fn of CRON) {
  test(`예약 작업이 부르는 ${fn}: 서명 확인을 켜고 service_role 역할로 검사`, () => {
    assert.match(read(`functions/${fn}/index.ts`), /if \(!isService\(req\)\) return/);
    assert.match(read('config.toml'), new RegExp(`\\[functions\\.${fn}\\]\\nverify_jwt = true`));
  });
}
