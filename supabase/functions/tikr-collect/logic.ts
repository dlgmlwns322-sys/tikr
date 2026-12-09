
export type Market = "US" | "KR";
export type Bar = { d: string; close: number; volume: number | null; amount: number | null };
export type Point = { d: string; v: number };

const DAY = 86_400_000;


const TZ: Record<Market, string> = { US: "America/New_York", KR: "Asia/Seoul" };
const READY_MIN: Record<Market, number> = { US: 16 * 60 + 30, KR: 16 * 60 };

export function zoned(now: Date, tz: string): { date: string; minutes: number; weekday: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
    }).formatToParts(now).map((x) => [x.type, x.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: +p.hour * 60 + +p.minute, weekday };
}

export function addDays(d: string, n: number): string {
  return new Date(Date.parse(d + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
}

function weekdayOf(d: string): number {
  return new Date(d + "T00:00:00Z").getUTCDay();
}

function prevWeekday(d: string): string {
  let x = addDays(d, -1);
  while (weekdayOf(x) === 0 || weekdayOf(x) === 6) x = addDays(x, -1);
  return x;
}

export function lastSession(now: Date, market: Market): string {
  const z = zoned(now, TZ[market]);
  if (z.weekday >= 1 && z.weekday <= 5 && z.minutes >= READY_MIN[market]) return z.date;
  return prevWeekday(z.date);
}

export function dropIncomplete<T extends { d: string }>(rows: T[], now: Date, market: Market): T[] {
  const z = zoned(now, TZ[market]);
  return rows.filter((r) => r.d < z.date || (r.d === z.date && z.minutes >= READY_MIN[market]));
}

export function bearerRole(auth: string | null): string | null {
  const part = (auth ?? "").replace(/^Bearer\s+/i, "").split(".")[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const role = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)))?.role;
    return typeof role === "string" ? role : null;
  } catch {
    return null;
  }
}

export function maskSecrets(msg: string): string {
  return msg.replace(/([?&]token=)[^&\s)"']+/gi, "$1***");
}

export const kisUsSymbol = (s: string) => s.replace(/\./g, "/");


function ymd(s: unknown): string | null {
  const t = typeof s === "string" ? s.trim() : "";
  if (!/^\d{8}$/.test(t)) return null;
  const d = `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  return Number.isNaN(Date.parse(d + "T00:00:00Z")) || addDays(d, 0) !== d ? null : d;
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const s = typeof v === "string" ? v.trim() : v;
  if (s === "") return null;
  const x = typeof s === "number" ? s : Number(s);
  return Number.isFinite(x) ? x : null;
}
const pos = (v: unknown) => { const x = num(v); return x !== null && x > 0 ? x : null; };
const nonneg = (v: unknown) => { const x = num(v); return x !== null && x >= 0 ? x : null; };

function toBars(list: unknown, key: { d: string; c: string; v?: string; a?: string }): Bar[] {
  const out = new Map<string, Bar>();
  for (const r of Array.isArray(list) ? list : []) {
    const d = ymd(r?.[key.d]);
    const close = pos(r?.[key.c]);
    if (!d || close === null) continue;
    out.set(d, { d, close, volume: key.v ? nonneg(r[key.v]) : null, amount: key.a ? nonneg(r[key.a]) : null });
  }
  return [...out.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
}

export const parseUsDaily = (o: unknown) => toBars(o, { d: "xymd", c: "clos", v: "tvol", a: "tamt" });
export const parseKrDaily = (o: unknown) => toBars(o, { d: "stck_bsop_date", c: "stck_clpr", v: "acml_vol", a: "acml_tr_pbmn" });
export const parseOverseasChart = (o: unknown): Point[] =>
  toBars(o, { d: "stck_bsop_date", c: "ovrs_nmix_prpr" }).map((b) => ({ d: b.d, v: b.close }));
export const parseKrIndex = (o: unknown): Point[] =>
  toBars(o, { d: "stck_bsop_date", c: "bstp_nmix_prpr" }).map((b) => ({ d: b.d, v: b.close }));

export function recentForIngest<T extends { d: string }>(bars: T[], lastD: string | null, overlapDays = 7): T[] {
  if (!lastD) return bars;
  const from = addDays(lastD, -overlapDays);
  return bars.filter((b) => b.d >= from);
}


export type Window = { from: string; to: string };

export function seriesWindows(today: string, from?: string): Window[] {
  const start = from ?? addDays(today, -52);
  const out: Window[] = [];
  for (let end = addDays(today, 4); addDays(end, -24) > addDays(start, -20); end = addDays(end, -20)) {
    out.push({ from: addDays(end, -24), to: end });
  }
  return out;
}

export function mergeSeries(results: Point[][]): { rows: Point[]; conflicts: { d: string; vals: number[] }[] } {
  const byDate = new Map<string, number[]>();
  for (const pts of results) for (const p of pts) byDate.set(p.d, [...(byDate.get(p.d) ?? []), p.v]);
  const rows: Point[] = [];
  const conflicts: { d: string; vals: number[] }[] = [];
  for (const [d, vals] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const r = new Set(vals.map((v) => Math.round(v * 1e8) / 1e8));
    if (r.size === 1) rows.push({ d, v: [...r][0] });
    else conflicts.push({ d, vals });
  }
  return { rows, conflicts };
}

export type FhQuote = { c?: number; pc?: number; t?: number };

export function finnhubSameDay(q: FhQuote, d: string): { price: number; field: "c" | "pc"; date: string } | null {
  const t = num(q?.t);
  if (t === null || t <= 0) return null;
  const tz = zoned(new Date(t * 1000), TZ.US);
  const tDate = tz.date;
  const c = pos(q.c), pc = pos(q.pc);
  if (tDate === d && tz.minutes <= 16 * 60 + 5 && c !== null) return { price: c, field: "c", date: tDate };
  if (tDate > d && prevWeekday(tDate) === d && pc !== null) return { price: pc, field: "pc", date: d };
  return null;
}

export function price2Source(kis: number, ref: number, tol = 0.005): { ok: boolean; diff: number } {
  const diff = Math.abs(kis / ref - 1);
  return { ok: diff <= tol, diff };
}


export type FundRow = {
  market: Market; symbol: string; as_of: string;
  eps_ttm: number | null; rev_growth: number | null; debt_ratio_x: number | null; roe: number | null;
  equity_positive: boolean | null; pe_now: number | null; pe_hist: number[] | null;
  market_cap_usd: number | null; market_cap_krw: number | null; cap_source: string | null;
};

export function marketCapUsd(fhCapM: unknown, fhCurrency: string | null, kisTomv: unknown, kisCurrency: string | null) {
  if (fhCurrency === "USD") {
    const m = num(fhCapM);
    return m !== null ? { cap: m * 1e6, source: "Finnhub" } : { cap: null, source: null };
  }
  const t = num(kisTomv);
  if (fhCurrency && t !== null && kisCurrency === "USD") return { cap: t, source: "KIS 대체(비USD 보고 · 상장 주식 기준)" };
  return { cap: null, source: null };
}

export function usFund(symbol: string, asOf: string, body: any, currency: string | null,
                       kisTomv: unknown = null, kisCurrency: string | null = null): FundRow {
  const m = body?.metric ?? {};
  const bv = num(m.bookValuePerShareQuarterly) ?? num(m.bookValuePerShareAnnual);
  const hist = (Array.isArray(body?.series?.quarterly?.peTTM) ? body.series.quarterly.peTTM : [])
    .filter((x: any) => typeof x?.period === "string")
    .sort((a: any, b: any) => (a.period < b.period ? 1 : -1))
    .map((x: any) => num(x.v))
    .slice(0, 20);
  const cap = marketCapUsd(m.marketCapitalization, currency, kisTomv, kisCurrency);
  return {
    market: "US", symbol, as_of: asOf,
    eps_ttm: num(m.epsTTM), rev_growth: num(m.revenueGrowthTTMYoy),
    debt_ratio_x: num(m["totalDebt/totalEquityQuarterly"]), roe: num(m.roeTTM),
    equity_positive: bv === null ? null : bv > 0,
    pe_now: num(m.peTTM), pe_hist: hist.length ? hist : null,
    market_cap_usd: cap.cap, market_cap_krw: null, cap_source: cap.source,
  };
}

export function krFund(symbol: string, asOf: string, price: any, ratios: unknown): FundRow {
  const latest = (Array.isArray(ratios) ? ratios : [])
    .filter((r: any) => typeof r?.stac_yymm === "string" && r.stac_yymm.trim() !== "")
    .sort((a: any, b: any) => (a.stac_yymm < b.stac_yymm ? 1 : -1))[0] ?? {};
  const bps = num(price?.bps);
  const lblt = num(latest.lblt_rate);
  const avls = num(price?.hts_avls);
  return {
    market: "KR", symbol, as_of: asOf,
    eps_ttm: num(price?.eps), rev_growth: num(latest.grs),
    debt_ratio_x: lblt === null ? null : lblt / 100, roe: num(latest.roe_val),
    equity_positive: bps === null ? null : bps > 0,
    pe_now: num(price?.per), pe_hist: null,
    market_cap_usd: null, market_cap_krw: avls === null ? null : avls * 1e8, cap_source: avls === null ? null : "KIS",
  };
}
