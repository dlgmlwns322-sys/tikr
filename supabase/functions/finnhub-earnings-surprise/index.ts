import { quotaOk } from "../_shared/util.ts";

const FINNHUB_API_KEY = Deno.env.get("FINNHUB_API_KEY")!;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const fail = (error: string, status: number) => Response.json({ error }, { status, headers: CORS_HEADERS });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  const { symbol } = await req.json().catch(() => ({}));
  if (typeof symbol !== "string" || !/^[A-Z0-9][A-Z0-9.\-]{0,14}$/.test(symbol)) return fail("symbol 형식이 아님", 400);
  if (!(await quotaOk("finnhub", 20))) return fail("잠시 뒤 다시", 429);

  try {
    const url = new URL("https://finnhub.io/api/v1/stock/earnings");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("token", FINNHUB_API_KEY);
    const res = await fetch(url);
    if (!res.ok) return fail("실적 조회 실패", 502);
    const body = await res.json();
    const surprises = (Array.isArray(body) ? body : []).slice(0, 4).map((e: Record<string, unknown>) => ({
      period: e.period,
      actual: e.actual,
      estimate: e.estimate,
      surprisePercent: e.surprisePercent,
    }));
    return Response.json({ symbol, surprises }, { headers: CORS_HEADERS });
  } catch {
    return fail("실적 조회 실패", 502);
  }
});
