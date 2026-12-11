const KIS = Deno.env.get("KIS_BASE_URL") ?? "https://openapi.koreainvestment.com:9443";
const KIS_APP_KEY = Deno.env.get("KIS_APP_KEY")!;
const KIS_APP_SECRET = Deno.env.get("KIS_APP_SECRET")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let token: string | null = null;
let last = 0;

export async function kisGet(path: string, trId: string, params: Record<string, string>,
                             opt: { gap?: number; timeout?: () => number } = {}): Promise<any> {
  const signal = () => opt.timeout ? AbortSignal.timeout(opt.timeout()) : undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!token) {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/kis-auth`, {
        method: "POST", headers: { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` }, signal: signal(),
      });
      if (!res.ok) { await res.body?.cancel(); throw new Error(`kis-auth 호출 실패 (${res.status})`); }
      token = (await res.json()).access_token;
      if (!token) throw new Error("kis-auth 토큰 없음");
    }
    const wait = last + (opt.gap ?? 250) - Date.now();
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const url = new URL(KIS + path);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      headers: {
        "content-type": "application/json", authorization: `Bearer ${token}`,
        appkey: KIS_APP_KEY, appsecret: KIS_APP_SECRET, tr_id: trId, custtype: "P",
      },
      signal: signal(),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.rt_cd === "0") return body;
    if (body?.msg_cd === "EGW00123" || body?.msg_cd === "EGW00121") { token = null; continue; }
    if (body?.msg_cd !== "EGW00201" && res.status < 500) {
      throw Object.assign(new Error(`KIS ${trId} ${res.status} ${body?.msg_cd ?? ""} ${body?.msg1 ?? ""}`.trim()), { rejected: body !== null });
    }
    await sleep(1_000 * (attempt + 1));
  }
  throw new Error(`KIS ${trId} 재시도 초과`);
}
