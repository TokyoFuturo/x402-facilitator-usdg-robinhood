// Tokyo Futuro x402 facilitator: its own Worker, so the relayer key is kept away from everything else. Settles USDG "exact" payments on Robinhood Chain (eip155:4663) only, to registered Services-board sellers only.
// Endpoints: GET /supported, POST /verify, POST /settle (x402 v2), GET /settlements (public log), GET /health. Secret: RELAYER_KEY (never in code, never logged).
import { NETWORK, limits } from "./config.js";
import { createChain } from "./chain.js";
import { storeOf } from "./store.js";
import { verify, settle } from "./core.js";
import { SELLER_HTML, SELLER_MD, LLMS_TXT, AGENTS_MD, EXAMPLE_SELLER } from "./docs.js";

const json = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "access-control-allow-origin": "*", ...extra } });
const strip = r => { const { auth, signature, need, ...rest } = r; return rest; };

export async function handle(req, env = {}, opts = {}) {
  const url = new URL(req.url), lim = limits(env), now = opts.now ?? Math.floor(Date.now() / 1000);
  const chain = opts.chain || createChain({ rpcUrls: lim.rpc, usdg: lim.usdg, relayerKey: env.RELAYER_KEY, fetchFn: opts.fetchFn || fetch });
  const store = opts.store || storeOf(env), fetchFn = opts.fetchFn || fetch;
  const ctx = { chain, lim, now, store, fetchFn, nowMs: now * 1000 };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET, POST, OPTIONS" } });
  // public docs (static, generated from docs/ by scripts/build-docs.mjs)
  const doc = req.method === "GET" && ({ "/": [SELLER_HTML, "text/html"], "/docs": [SELLER_HTML, "text/html"], "/seller.md": [SELLER_MD, "text/markdown"], "/llms.txt": [LLMS_TXT, "text/plain"], "/agents.md": [AGENTS_MD, "text/markdown"], "/example-seller.mjs": [EXAMPLE_SELLER, "text/javascript"] })[url.pathname];
  if (doc) return new Response(doc[0], { status: 200, headers: { "content-type": doc[1] + "; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } });
  if (url.pathname === "/supported" && req.method === "GET") { const a = chain.relayerAddress(); return json({ kinds: [{ x402Version: 2, scheme: "exact", network: NETWORK }], extensions: [], signers: { "eip155:*": a ? [a] : [] } }); }
  if (url.pathname === "/health" && req.method === "GET") return json({ ok: true, paused: lim.paused, open: lim.open, relayer: !!chain.relayerAddress(), maxUsd: Number(lim.maxValue) / 1e6, dailyCapUsd: Number(lim.dailyCap) / 1e6, ...(lim.open ? { minUsd: Number(lim.minValue) / 1e6, payerDailyCapUsd: Number(lim.payerDailyCap) / 1e6, payerHourlyMax: lim.payerHourlyMax, payeeDailyCapUsd: Number(lim.payToDailyCap) / 1e6 } : {}) });
  if (url.pathname === "/settlements" && req.method === "GET") {
    const rows = JSON.parse((await store.get("log")) || "[]");
    return json({ ok: true, network: NETWORK, settlements: rows.slice(0, 50) }, 200, { "cache-control": "public, max-age=15" });
  }
  if ((url.pathname === "/verify" || url.pathname === "/settle") && req.method === "POST") {
    // per-IP rate limit (Workers Rate Limiting binding RL, declared in wrangler.toml). Absent binding = no limit (tests, local). A binding error fails OPEN so a Cloudflare hiccup never stops payments; the caps and the gas cap still apply.
    const rl = opts.rateLimiter || (env && env.RL);
    if (rl) { let ok = true; try { ok = (await rl.limit({ key: req.headers.get("cf-connecting-ip") || "unknown" })).success !== false; } catch { ok = true; } if (!ok) return json({ isValid: false, success: false, invalidReason: "rate_limited", errorReason: "rate_limited" }, 429, { "retry-after": "60" }); }
    let body; try { const txt = await req.text(); if (txt.length > 16384) return json({ isValid: false, invalidReason: "body_too_large" }, 413); body = JSON.parse(txt); } catch { return json({ isValid: false, invalidReason: "invalid_json" }, 400); }
    if (url.pathname === "/verify") return json(strip(await verify(body, ctx)));
    const r = await settle(body, ctx); return json(r.body, r.status);
  }
  return json({ ok: false, error: "not_found", endpoints: ["/supported", "/verify", "/settle", "/settlements", "/health", "/"] }, 404);
}
export default { fetch: (req, env) => handle(req, env) };
