import { createClient } from "jsr:@supabase/supabase-js@2";

const GOLDAPI_KEY = Deno.env.get("GOLDAPI_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

Deno.serve(async (req) => {
  try { if (JSON.parse(atob((req.headers.get("Authorization") ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role !== "service_role") throw 0; } catch { return new Response("unauthorized", { status: 401 }); }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  const res = await fetch("https://www.goldapi.io/api/XAU/USD", {
    headers: { "x-access-token": GOLDAPI_KEY },
  });
  if (!res.ok) {
    throw new Error(`GoldAPI 조회 실패 (${res.status}): ${await res.text()}`);
  }
  const body = await res.json();
  const gold = {
    symbol: "XAUUSD",
    price: body.price,
    change: body.ch ?? null,
    percent_change: body.chp ?? null,
    fetched_at: new Date((body.timestamp ?? Date.now() / 1000) * 1000).toISOString(),
  };

  await supabase.from("quote_history").insert([gold]);

  return Response.json({ quotes: [gold] });
});
