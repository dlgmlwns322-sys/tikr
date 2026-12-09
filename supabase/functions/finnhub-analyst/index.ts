const FINNHUB_API_KEY = Deno.env.get("FINNHUB_API_KEY")!;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.headers.get("Authorization") !== `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`) return new Response("unauthorized", { status: 401 });
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });

  const { symbol } = await req.json().catch(() => ({}));

  if (!symbol) {
    return Response.json({ error: "symbol is required" }, { status: 400, headers: CORS_HEADERS });
  }

  const recRes = await fetch(
    `https://finnhub.io/api/v1/stock/recommendation?symbol=${symbol}&token=${FINNHUB_API_KEY}`,
  );

  if (!recRes.ok) {
    return Response.json({ error: "recommendation", detail: await recRes.text() }, { status: recRes.status, headers: CORS_HEADERS });
  }

  const recommendations = await recRes.json();

  return Response.json({
    symbol,
    latest_recommendation: recommendations?.[0] ?? null,
    price_target: null,
  }, { headers: CORS_HEADERS });
});
