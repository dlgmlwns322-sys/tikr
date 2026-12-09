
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
  return msg.replace(/([?&](?:api_key|token)=)[^&\s)"']+/gi, "$1***");
}

export const START_MIN_MS = 25_000;
export const SAVE_RESERVE_MS = 15_000;
export function reqTimeout(left: number, cap = 10_000): number {
  if (!Number.isFinite(left)) return 2_000;
  return Math.max(2_000, Math.min(cap, left - SAVE_RESERVE_MS));
}

export function addDays(d: string, n: number): string {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function vixStart(last: string | null, today: string): string {
  return last && /^\d{4}-\d{2}-\d{2}$/.test(last) ? addDays(last, -10) : addDays(today, -400);
}

export function parseFred(body: unknown): [string, string, number][] {
  const obs = (body as { observations?: unknown })?.observations;
  if (!Array.isArray(obs)) return [];
  const out: [string, string, number][] = [];
  for (const o of obs) {
    const d = (o as { date?: unknown })?.date;
    const v = (o as { value?: unknown })?.value;
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (typeof v !== "string" || !/^[0-9]+(\.[0-9]+)?$/.test(v)) continue;
    const x = Number(v);
    if (!(x > 0) || !Number.isFinite(x)) continue;
    out.push(["VIX", d, x]);
  }
  return out;
}

export function usTypeCodes(excd: string | null): string[] {
  const m: Record<string, string> = { NAS: "512", NYS: "513", AMS: "529" };
  const first = excd ? m[excd] : undefined;
  return first ? [first, ...["512", "513", "529"].filter((c) => c !== first)] : ["512", "513", "529"];
}

export function pickName(output: Record<string, unknown> | null | undefined, market: "US" | "KR"): string | null {
  if (!output) return null;
  const keys = market === "KR" ? ["prdt_abrv_name", "prdt_name"] : ["prdt_name", "prdt_eng_name"];
  for (const k of keys) {
    const v = output[k];
    if (typeof v === "string") {
      const s = v.replace(/\s+/g, " ").trim();
      if (s) return s.slice(0, 60);
    }
  }
  return null;
}
