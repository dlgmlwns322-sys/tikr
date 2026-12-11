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

export const isService = (req: Request) => bearerRole(req.headers.get("Authorization")) === "service_role";

export function maskSecrets(msg: string): string {
  return msg.replace(/([?&](?:api_key|token)=)[^&\s)"']+/gi, "$1***");
}

export function addDays(d: string, n: number): string {
  return new Date(Date.parse(d + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
}

type Quote = { price: number; percent_change: number; fetched_at: string };
export async function latestQuotes(sb: any, symbols: string[]): Promise<Record<string, Quote>> {
  const out: Record<string, Quote> = {};
  const { data } = await sb.from("quote_history").select("symbol, price, percent_change, fetched_at")
    .in("symbol", symbols).order("fetched_at", { ascending: false }).limit(symbols.length * 2);
  for (const r of data ?? []) out[r.symbol] ??= r;
  await Promise.all(symbols.filter((s) => !out[s]).map(async (s) => {
    const { data } = await sb.from("quote_history").select("price, percent_change, fetched_at")
      .eq("symbol", s).order("fetched_at", { ascending: false }).limit(1);
    if (data?.[0]) out[s] = data[0];
  }));
  return out;
}
