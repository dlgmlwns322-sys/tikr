import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const TELEGRAM_BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN")!;
const TELEGRAM_CHAT_ID = Deno.env.get("TELEGRAM_CHAT_ID")!;

function isKrSymbol(symbol: string): boolean {
  return /\.(KS|KQ)$/.test(symbol) || ["KOSPI", "KOSDAQ", "KR_BOND_3Y"].includes(symbol);
}
function sessionKeyFor(symbol: string, at: Date = new Date()): string {
  const tz = isKrSymbol(symbol) ? "Asia/Seoul" : "America/New_York";
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
}

function priceFmt(symbol: string, n: number): string {
  const s = Math.abs(n).toLocaleString("ko-KR", { maximumFractionDigits: 2 });
  if (/\.(KS|KQ)$/.test(symbol) || symbol === "USD_KRW" || symbol === "BTC_KRW") return s + "원";
  if (symbol === "KR_BOND_3Y" || symbol === "US_BOND_10Y") return s + "%";
  if (symbol === "KOSPI" || symbol === "KOSDAQ") return s;
  return "$" + s;
}

async function sendTelegram(text: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text }),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return body?.ok === true;
  } catch {
    return false;
  }
}

async function revert(run: () => PromiseLike<{ error: unknown }>): Promise<boolean> {
  for (let i = 0; i < 2; i++) {
    const { error } = await run();
    if (!error) return true;
  }
  return false;
}

const DAILY_SYMBOLS = ["KR_BOND_3Y", "US_BOND_10Y", "XAUUSD", "BRENT_CRUDE"];
function isFresh(symbol: string, kind: string, fetchedAt: string, now: Date): boolean {
  const t = new Date(fetchedAt);
  if (!Number.isFinite(t.getTime())) return false;
  const age = now.getTime() - t.getTime();
  if (kind === "price") return age <= 5 * 86400_000;
  if (DAILY_SYMBOLS.includes(symbol)) return age <= 26 * 3600_000;
  return sessionKeyFor(symbol, t) === sessionKeyFor(symbol, now);
}

Deno.serve(async (req) => {
  try { if (JSON.parse(atob((req.headers.get("Authorization") ?? "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role !== "service_role") throw 0; } catch { return new Response("unauthorized", { status: 401 }); }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

  await fetch(`${SUPABASE_URL}/functions/v1/finnhub-quote`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` },
  }).catch(() => {});

  const { data: alerts, error } = await supabase
    .from("price_alerts")
    .select("id,symbol,kind,direction,threshold,last_fired_session")
    .eq("enabled", true);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!alerts || alerts.length === 0) return Response.json({ checked: 0, fired: [] });

  const symbols = [...new Set(alerts.map((a) => a.symbol))];

  const latestBySymbol: Record<string, { price: number; percent_change: number; fetched_at: string }> = {};
  const { data: recent } = await supabase
    .from("quote_history")
    .select("symbol, price, percent_change, fetched_at")
    .in("symbol", symbols)
    .order("fetched_at", { ascending: false })
    .limit(symbols.length * 2);
  for (const row of recent ?? []) {
    if (!latestBySymbol[row.symbol]) {
      latestBySymbol[row.symbol] = { price: row.price, percent_change: row.percent_change, fetched_at: row.fetched_at };
    }
  }
  await Promise.all(
    symbols.filter((symbol) => !latestBySymbol[symbol]).map(async (symbol) => {
      const { data } = await supabase
        .from("quote_history")
        .select("price, percent_change, fetched_at")
        .eq("symbol", symbol)
        .order("fetched_at", { ascending: false })
        .limit(1);
      if (data && data[0]) latestBySymbol[symbol] = data[0];
    }),
  );

  const now = new Date();
  const fired: string[] = [];
  const failed: string[] = [];
  const revertFailed: string[] = [];
  for (const alert of alerts) {
    const quote = latestBySymbol[alert.symbol];
    if (!quote || !isFresh(alert.symbol, alert.kind, quote.fetched_at, now)) continue;

    const value = alert.kind === "pct" ? quote.percent_change : quote.price;
    const conditionMet = alert.direction === "below" ? value <= alert.threshold : value >= alert.threshold;
    if (!conditionMet) continue;

    if (alert.kind === "price") {
      const { data: updated } = await supabase
        .from("price_alerts")
        .update({ enabled: false })
        .eq("id", alert.id)
        .eq("enabled", true)
        .select("id");
      if (updated && updated.length > 0) {
        const sent = await sendTelegram(
          `🎯 목표가 도달\n${alert.symbol} ${priceFmt(alert.symbol, quote.price)}\n기준: ${alert.direction === "below" ? "이하" : "이상"} ${priceFmt(alert.symbol, alert.threshold)}`,
        );
        if (sent) {
          fired.push(`${alert.symbol}(price)`);
        } else {
          const ok = await revert(() => supabase.from("price_alerts").update({ enabled: true }).eq("id", alert.id).eq("enabled", false));
          failed.push(`${alert.symbol}(price)`);
          if (!ok) revertFailed.push(`${alert.symbol}(price)`);
        }
      }
    } else {
      const session = sessionKeyFor(alert.symbol);
      if (alert.last_fired_session === session) continue;

      const prevSession = alert.last_fired_session;
      const { data: claimed } = await supabase
        .from("price_alerts")
        .update({ last_fired_session: session })
        .eq("id", alert.id)
        .or(prevSession == null ? "last_fired_session.is.null" : `last_fired_session.eq.${prevSession}`)
        .select("id");
      if (!claimed || claimed.length === 0) continue;
      const sent = await sendTelegram(
        `📉 알림\n${alert.symbol} ${quote.percent_change.toFixed(2)}% (${priceFmt(alert.symbol, quote.price)})\n기준: ${alert.direction === "below" ? "이하" : "이상"} ${alert.threshold}%`,
      );
      if (sent) {
        fired.push(`${alert.symbol}(pct)`);
      } else {
        const ok = await revert(() => supabase.from("price_alerts").update({ last_fired_session: prevSession }).eq("id", alert.id).eq("last_fired_session", session));
        failed.push(`${alert.symbol}(pct)`);
        if (!ok) revertFailed.push(`${alert.symbol}(pct)`);
      }
    }
  }

  if (revertFailed.length) console.error("price-alerts revert failed", revertFailed);
  return Response.json({ checked: alerts.length, fired, failed, ...(revertFailed.length ? { revertFailed } : {}) });
});
