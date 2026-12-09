const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

async function call(path: string) {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
  });
  await res.arrayBuffer().catch(() => {});
  return { path, ok: res.ok, status: res.status };
}

function krMarketOpen(): boolean {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Seoul", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date());
  const wd = p.find((x) => x.type === "weekday")?.value;
  if (wd === "Sat" || wd === "Sun") return false;
  const hh = +(p.find((x) => x.type === "hour")?.value ?? "0");
  const mm = +(p.find((x) => x.type === "minute")?.value ?? "0");
  const mins = hh * 60 + mm;
  return mins >= 9 * 60 && mins < 15 * 60 + 30;
}

function isUpbitSlot(minute: number): boolean {
  return minute % 15 < 5;
}

Deno.serve(async (req) => {
  try { if (JSON.parse(atob((req.headers.get("Authorization") ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role !== "service_role") throw 0; } catch { return new Response("unauthorized", { status: 401 }); }
  const startMinute = new Date().getUTCMinutes();
  const results = [];
  if (krMarketOpen()) {
    results.push(await call("kis-index"));
    results.push(await call("kis-stock-quote"));
  }
  results.push(await call("forex-quote"));
  if (isUpbitSlot(startMinute)) results.push(await call("upbit-quote"));
  return Response.json({ results });
});
