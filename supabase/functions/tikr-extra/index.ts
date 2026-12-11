import { createClient } from "jsr:@supabase/supabase-js@2";
import * as L from "./logic.ts";
import { kisGet } from "../_shared/kis.ts";
import { isService, maskSecrets } from "../_shared/util.ts";

const FRED_API_KEY = Deno.env.get("FRED_API_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const BUDGET_MS = 110_000;
const HTTP_MS = 10_000;

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function rpc(name: string, args: Record<string, unknown> = {}) {
  const { data, error } = await sb.rpc(name, args).abortSignal(AbortSignal.timeout(HTTP_MS));
  if (error) throw new Error(`${name}: ${error.message}`);
  return data;
}

function kis(path: string, trId: string, params: Record<string, string>, timeLeft: () => number): Promise<any | null> {
  const timeout = () => {
    if (timeLeft() < L.START_MIN_MS) throw new Error("시간 부족");
    return L.reqTimeout(timeLeft());
  };
  return kisGet(path, trId, params, { timeout }).catch((e) => { if (e.rejected) return null; throw e; });
}

async function usName(symbol: string, excd: string | null, timeLeft: () => number): Promise<string | null> {
  const pdno = symbol.replace(".", "/");
  for (const code of L.usTypeCodes(excd)) {
    const body = await kis("/uapi/overseas-price/v1/quotations/search-info", "CTPF1702R",
      { PRDT_TYPE_CD: code, PDNO: pdno }, timeLeft);
    const name = L.pickName(body?.output, "US");
    if (name) return name;
  }
  return null;
}

async function krName(symbol: string, timeLeft: () => number): Promise<string | null> {
  const body = await kis("/uapi/domestic-stock/v1/quotations/search-stock-info", "CTPF1002R",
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
  if (!isService(req)) return Response.json({ error: "forbidden" }, { status: 403 });
  const t0 = Date.now();
  const timeLeft = () => BUDGET_MS - (Date.now() - t0);
  const body = await req.json().catch(() => ({}));
  const job = String(body.job ?? "");
  if (!["daily", "vix", "names"].includes(job)) {
    return Response.json({ error: "job은 daily·vix·names 중 하나" }, { status: 400 });
  }
  const stats: Record<string, number> = {};
  const errors: string[] = [];
  const note = (e: unknown) => errors.push(maskSecrets(String((e as Error)?.message ?? e)).slice(0, 200));
  if (job === "daily" || job === "vix") {
    try { await doVix(stats); } catch (e) { note(e); }
  }
  if (job === "daily" || job === "names") {
    try { await doNames(stats, timeLeft); } catch (e) { note(e); }
  }
  return Response.json({ job, ms: Date.now() - t0, ...stats, errors });
});
