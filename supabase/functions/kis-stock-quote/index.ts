import { createClient } from "jsr:@supabase/supabase-js@2";
import { kisGet } from "../_shared/kis.ts";
import { latestQuotes } from "../_shared/util.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  if (req.headers.get("Authorization") !== `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`) return new Response("unauthorized", { status: 401 });

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const { data: watchlist, error } = await supabase.from("watchlist").select("symbol");
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const krSymbols = (watchlist ?? []).map((w) => w.symbol).filter((s) => /\.(KS|KQ)$/.test(s));
  if (!krSymbols.length) return Response.json({ quotes: [] });

  const results = [];
  for (const symbol of krSymbols) {
    try {
      const out = (await kisGet("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100",
        { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: symbol.split(".")[0] }, { gap: 1100 })).output ?? {};
      const isDown = out.prdy_vrss_sign === "4" || out.prdy_vrss_sign === "5";
      const rawChange = Math.abs(parseFloat(out.prdy_vrss ?? "0"));
      const rawPct = Math.abs(parseFloat(out.prdy_ctrt ?? "0"));
      results.push({
        symbol,
        price: parseFloat(out.stck_prpr ?? "0"),
        change: isDown ? -rawChange : rawChange,
        percent_change: isDown ? -rawPct : rawPct,
        fetched_at: new Date().toISOString(),
      });
    } catch (e) {
      results.push({ symbol, error: (e as Error).message });
    }
  }

  const ok = results.filter((r): r is { symbol: string; price: number; change: number; percent_change: number; fetched_at: string } => !("error" in r));
  const last = await latestQuotes(supabase, ok.map((r) => r.symbol));
  const inserts = ok.filter((r) => last[r.symbol]?.price !== r.price);

  if (inserts.length > 0) await supabase.from("quote_history").insert(inserts);

  return Response.json({ quotes: results, inserted: inserts.length });
});
