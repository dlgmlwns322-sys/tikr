import { createClient } from "jsr:@supabase/supabase-js@2";
import * as L from "./logic.ts";


const KIS = Deno.env.get("KIS_BASE_URL") ?? "https://openapi.koreainvestment.com:9443";
const KIS_APP_KEY = Deno.env.get("KIS_APP_KEY")!;
const KIS_APP_SECRET = Deno.env.get("KIS_APP_SECRET")!;
const FRED_API_KEY = Deno.env.get("FRED_API_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const BUDGET_MS = 110_000;
const KIS_GAP_MS = 250;
const HTTP_MS = 10_000;

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastKis = 0;

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await sb.rpc(name, args).abortSignal(AbortSignal.timeout(HTTP_MS));
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

let kisToken: string | null = null;
async function token(timeLeft: () => number): Promise<string> {
  if (kisToken) return kisToken;
  if (timeLeft() < L.START_MIN_MS) throw new Error("시간 부족");
  const res = await fetch(`${SUPABASE_URL}/functions/v1/kis-auth`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
    signal: AbortSignal.timeout(L.reqTimeout(timeLeft())),
  });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`kis-auth 호출 실패 (${res.status})`); }
  kisToken = (await res.json()).access_token;
  if (!kisToken) throw new Error("kis-auth 토큰 없음");
  return kisToken;
}

async function kisGet(path: string, trId: string, params: Record<string, string>, timeLeft: () => number): Promise<any | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (timeLeft() < L.START_MIN_MS) throw new Error("시간 부족");
    const tk = await token(timeLeft);
    if (timeLeft() < L.START_MIN_MS) throw new Error("시간 부족");
    const wait = lastKis + KIS_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    lastKis = Date.now();
    const url = new URL(KIS + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      headers: {
        "content-type": "application/json", authorization: `Bearer ${tk}`,
        appkey: KIS_APP_KEY, appsecret: KIS_APP_SECRET, tr_id: trId, custtype: "P",
      },
      signal: AbortSignal.timeout(L.reqTimeout(timeLeft())),
    });
    let body: any;
    try { body = await res.json(); } catch { body = undefined; }
    if (body === undefined) {
      if (res.status >= 500) { await sleep(1_000 * (attempt + 1)); continue; }
      throw new Error(`KIS ${trId} 응답 읽기 실패 (${res.status})`);
    }
    if (res.ok && body?.rt_cd === "0") return body;
    if (body?.msg_cd === "EGW00123" || body?.msg_cd === "EGW00121") { kisToken = null; continue; }
    if (body?.msg_cd !== "EGW00201" && res.status < 500) return null;
    await sleep(1_000 * (attempt + 1));
  }
  throw new Error(`KIS ${trId} 재시도 초과`);
}

async function usName(symbol: string, excd: string | null, timeLeft: () => number): Promise<string | null> {
  const pdno = symbol.replace(".", "/");
  for (const code of L.usTypeCodes(excd)) {
    const body = await kisGet("/uapi/overseas-price/v1/quotations/search-info", "CTPF1702R",
      { PRDT_TYPE_CD: code, PDNO: pdno }, timeLeft);
    const name = L.pickName(body?.output, "US");
    if (name) return name;
  }
  return null;
}

async function krName(symbol: string, timeLeft: () => number): Promise<string | null> {
  const body = await kisGet("/uapi/domestic-stock/v1/quotations/search-stock-info", "CTPF1002R",
    { PRDT_TYPE_CD: "300", PDNO: symbol }, timeLeft);
  return L.pickName(body?.output, "KR");
}

async function doVix(stats: Record<string, number>) {
  const state = await rpc("tikr_extra_state");
  const today = new Date().toISOString().slice(0, 10);
  const url = new URL("https://api.stlouisfed.org/fred/series/observations");
  url.searchParams.set("series_id", "VIXCLS");
  url.searchParams.set("file_type", "json");
  url.searchParams.set("observation_start", L.vixStart(state?.vix_last ?? null, today));
  url.searchParams.set("api_key", FRED_API_KEY);
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) { await res.body?.cancel(); throw new Error(`FRED VIXCLS ${res.status}`); }
  const rows = L.parseFred(await res.json());
  if (rows.length) stats.vix = (await rpc("tikr_extra_ingest", { p: { macro: rows } }))?.macro ?? 0;
}

async function doNames(stats: Record<string, number>, timeLeft: () => number) {
  let after: string | null = null;
  while (timeLeft() > L.START_MIN_MS + L.SAVE_RESERVE_MS) {
    const state = await rpc("tikr_extra_state", { p_after: after });
    const todo = (state?.names_missing ?? []) as { market: "US" | "KR"; symbol: string; excd: string | null; key: string }[];
    if (todo.length === 0) return;
    const names: [string, string, string][] = [];
    const miss: [string, string][] = [];
    let failed: unknown = null;
    for (const t of todo) {
      if (timeLeft() < L.START_MIN_MS) break;
      try {
        const name = t.market === "US" ? await usName(t.symbol, t.excd, timeLeft) : await krName(t.symbol, timeLeft);
        if (name) names.push([t.market, t.symbol, name]);
        else miss.push([t.market, t.symbol]);
      } catch (e) {
        failed = e;
        break;
      }
      after = t.key;
    }
    if (names.length || miss.length) {
      const r = await rpc("tikr_extra_ingest", { p: { names, miss } });
      stats.names = (stats.names ?? 0) + (r?.names ?? 0);
      stats.miss = (stats.miss ?? 0) + (r?.miss ?? 0);
    }
    if (failed) throw failed;
    if (names.length + miss.length < todo.length) return;
  }
}

Deno.serve(async (req) => {
  if (L.bearerRole(req.headers.get("Authorization")) !== "service_role") {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  const t0 = Date.now();
  const timeLeft = () => BUDGET_MS - (Date.now() - t0);
  const body = await req.json().catch(() => ({}));
  const job = String(body.job ?? "");
  if (!["daily", "vix", "names"].includes(job)) {
    return Response.json({ error: "job은 daily·vix·names 중 하나" }, { status: 400 });
  }
  const stats: Record<string, number> = {};
  const errors: string[] = [];
  const note = (e: unknown) => errors.push(L.maskSecrets(String((e as Error)?.message ?? e)).slice(0, 200));
  if (job === "daily" || job === "vix") {
    try { await doVix(stats); } catch (e) { note(e); }
  }
  if (job === "daily" || job === "names") {
    try { await doNames(stats, timeLeft); } catch (e) { note(e); }
  }
  return Response.json({ job, ms: Date.now() - t0, ...stats, errors });
});
