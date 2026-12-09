import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TIKR_WRITE_SECRET = Deno.env.get("TIKR_WRITE_SECRET") ?? "";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  if (!TIKR_WRITE_SECRET || req.headers.get("x-tikr-write") !== TIKR_WRITE_SECRET) return new Response("unauthorized", { status: 401, headers: CORS_HEADERS });

  const { symbol, summary, sources } = await req.json().catch(() => ({}));
  if (!symbol || !summary) {
    return Response.json({ error: "symbol, summary 필요" }, { status: 400, headers: CORS_HEADERS });
  }
  if (typeof summary !== "string" || summary.length > 4000) {
    return Response.json({ error: "summary는 4000자 이하 문자열이어야 함" }, { status: 400, headers: CORS_HEADERS });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  const { error } = await supabase.from("stock_summaries").insert({
    symbol,
    summary,
    sources: sources ?? {},
    model: "claude-tikr-analyst",
  });

  if (error) return Response.json({ error: error.message }, { status: 500, headers: CORS_HEADERS });
  return Response.json({ ok: true, symbol }, { headers: CORS_HEADERS });
});
