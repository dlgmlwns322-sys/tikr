import { createClient } from "jsr:@supabase/supabase-js@2";

const FINNHUB_API_KEY = Deno.env.get("FINNHUB_API_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

interface FinnhubQuote {
  c: number;
  d: number;
  dp: number;
  h: number;
  l: number;
  o: number;
  pc: number;
  t: number;
}

async function fetchQuote(symbol: string): Promise<FinnhubQuote> {
  const res = await fetch(
    `https://finnhub.io/api/v1/quote?symbol=${symbol}&token=${FINNHUB_API_KEY}`,
  );
  if (!res.ok) {
    throw new Error(`Finnhub 시세 조회 실패 (${symbol}, ${res.status}): ${await res.text()}`);
  }
  return await res.json();
}

function usMarketOpen(): boolean {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const wd = p.find((x) => x.type === "weekday")?.value;
  if (wd === "Sat" || wd === "Sun") return false;
  const hh = +(p.find((x) => x.type === "hour")?.value ?? "0");
  const mm = +(p.find((x) => x.type === "minute")?.value ?? "0");
  const mins = hh * 60 + mm;
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

Deno.serve(async (req) => {
  if (req.headers.get("Authorization") !== `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`) return new Response("unauthorized", { status: 401 });
  if (!usMarketOpen()) return Response.json({ skipped: "us market closed" });
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const { data: watchlist, error } = await supabase
    .from("watchlist")
    .select("symbol")
    .eq("market", "nasdaq");

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }

  const symbols = (watchlist ?? []).map((w) => w.symbol);

  const quotes = (await Promise.allSettled(symbols.map(async (symbol) => ({ symbol, quote: await fetchQuote(symbol) }))))
    .flatMap((r) => r.status === "fulfilled" ? [r.value] : []);

  const lastRows = await Promise.all(
    symbols.map(async (symbol) => {
      const { data } = await supabase
        .from("quote_history")
        .select("price")
        .eq("symbol", symbol)
        .order("fetched_at", { ascending: false })
        .limit(1);
      return { symbol, lastPrice: (data ?? [])[0]?.price };
    }),
  );
  const lastPriceBySymbol = Object.fromEntries(lastRows.map((r) => [r.symbol, r.lastPrice]));

  const now = new Date().toISOString();
  const inserts = quotes
    .filter(({ symbol, quote }) => lastPriceBySymbol[symbol] === undefined || lastPriceBySymbol[symbol] !== quote.c)
    .map(({ symbol, quote }) => ({
      symbol,
      price: quote.c,
      change: quote.d,
      percent_change: quote.dp,
      fetched_at: now,
    }));

  if (inserts.length > 0) {
    await supabase.from("quote_history").insert(inserts);
  }

  return Response.json({
    quotes: quotes.map(({ symbol, quote }) => ({ symbol, price: quote.c, change: quote.d, percent_change: quote.dp })),
    inserted: inserts.length,
  });
});
