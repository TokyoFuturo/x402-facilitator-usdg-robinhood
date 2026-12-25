// Facilitator configuration. Everything is a wrangler var with a safe default. Secrets (RELAYER_KEY) are read from env only and never logged.
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
export const NETWORK = "eip155:4663", CHAIN_ID = 4663;
// EIP-712 domain of USDG. The proxy hides version(), so this is the value @priors/x402's registerUsdg uses, which its README says matches the on-chain DOMAIN_SEPARATOR. test/anvil-settle.mjs and scripts/check-domain.mjs re-check it.
export const DOMAIN = { name: "Global Dollar", version: "1" };
export const DEFAULT_RPC = "https://rpc.mainnet.chain.robinhood.com";
export const DEFAULT_SERVICES_URL = "https://tokyofuturo-syndicates.gate-server.workers.dev";   // the pattern x402.js discovery() uses for the main Worker
export const UA = "Mozilla/5.0 (compatible; tokyofuturo-facilitator)";

const int = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : d; };
const big = (v, d) => { try { const b = BigInt(String(v)); return b >= 0n ? b : d; } catch { return d; } };
export const CENT = 10_000n;   // 1 US cent in atomic USDG (6 decimals)

export function limits(env = {}) {
  return {
    maxValue: BigInt(int(env.MAX_VALUE_USD_CENTS, 100)) * CENT,        // one dollar per settlement
    dailyCap: BigInt(int(env.DAILY_CAP_USD_CENTS, 5000)) * CENT,       // fifty dollars a day
    gasCapWei: big(env.GAS_CAP_DAILY_WEI, 2_000_000_000_000_000n),     // 0.002 ETH of gas a day
    paused: ["1", "true", "on", "yes"].includes(String(env.PAUSE || "").toLowerCase()),
    allowedStatic: String(env.ALLOWED_PAYTO || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean),
    servicesUrl: String(env.SERVICES_URL || DEFAULT_SERVICES_URL).replace(/\/+$/, ""),
    allowTtl: 60,
    // 25 Dec 2026 OPEN MODE (default OFF; the owner sets OPEN_MODE=on in wrangler vars and redeploys): any payee, but never the zero/dead address, the USDG contract itself, the relayer, or a listed BLOCKED_PAYTO.
    // Abuse limits that only apply in open mode: a per-payer daily dollar cap, a per-payer hourly settle count and a per-payee daily dollar cap. The global daily cap and the relayer gas cap still apply on top.
    open: ["1", "true", "on", "yes"].includes(String(env.OPEN_MODE || "").toLowerCase()),
    blockedPayTo: String(env.BLOCKED_PAYTO || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean),
    payerDailyCap: BigInt(int(env.PAYER_DAILY_CAP_USD_CENTS, 500)) * CENT,    // five dollars per payer per day
    payerHourlyMax: int(env.PAYER_HOURLY_MAX_SETTLES, 20),                    // twenty settlements per payer per hour
    minValue: BigInt(int(env.MIN_VALUE_ATOMIC, 1000)),                         // open mode only: no dust settlements (default 0.001 USDG), each one costs relayer gas
    payToDailyCap: BigInt(int(env.PAYTO_DAILY_CAP_USD_CENTS, 2000)) * CENT,   // twenty dollars per payee per day
    rpc: [env.RPC_URL, DEFAULT_RPC].filter(Boolean),
    usdg: String(env.USDG_ADDRESS || USDG),
  };
}
