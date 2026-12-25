// verify + settle for the x402 v2 "exact" EVM scheme on Robinhood Chain (USDG, EIP-3009). Pure logic: the chain, the store, the clock and fetch are all injected so every limit is testable.
import { verifyTypedData, getAddress, isAddress } from "ethers";
import { NETWORK, CHAIN_ID, DOMAIN, UA, CENT } from "./config.js";
import { dayKey } from "./store.js";

const TYPES = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const HEX32 = /^0x[0-9a-fA-F]{64}$/, SKEW = 6;
const bad = (reason, payer) => ({ isValid: false, invalidReason: reason, ...(payer ? { payer } : {}) });
const lc = s => String(s || "").toLowerCase();

// ---- allowed sellers -------------------------------------------------------------------------------------------------------------------------------------
// The Services board (main Worker) lists services but NOT seller wallets, so the wallet is read from the board's own 402: GET /x402/svc/<id> unpaid answers PAYMENT-REQUIRED with payTo = that seller's wallet.
// A payTo is allowed when it is in ALLOWED_PAYTO (static, optional), or the board's 402 for the payment's own resource id (or one of the board's listed ids) names it. Cached 60 s.
const allowCache = new Map();   // payTo -> expiry ms
const svcId = (url, base) => { try { const u = new URL(url), b = new URL(base); if (u.origin !== b.origin) return 0; const m = /^\/x402\/svc\/(\d{1,9})$/.exec(u.pathname); return m ? Number(m[1]) : 0; } catch { return 0; } };
async function payToOfService(base, id, fetchFn) {
  try {
    const r = await fetchFn(`${base}/x402/svc/${id}`, { headers: { "user-agent": UA, accept: "application/json" } });
    const h = r.headers.get("payment-required"); if (r.status !== 402 || !h) return null;
    const pr = JSON.parse(atob(h)); const a = (pr.accepts || []).find(x => x.network === NETWORK);
    return a && isAddress(a.payTo) ? lc(a.payTo) : null;
  } catch { return null; }
}
const DEAD = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);
const isBlockedPayTo = (p, lim, relayerLc) => DEAD.has(p) || p === lc(lim.usdg) || (relayerLc && p === relayerLc) || lim.blockedPayTo.includes(p);
export async function isAllowedPayTo(payTo, resourceUrl, lim, fetchFn = fetch, nowMs = Date.now(), relayerLc = "") {
  const p = lc(payTo); if (!isAddress(payTo)) return false;
  if (lim.allowedStatic.includes(p)) return true;
  if (lim.open) return !isBlockedPayTo(p, lim, relayerLc);   // open mode: any payee that is not blocked
  const hit = allowCache.get(p); if (hit && hit > nowMs) return true;
  const ok = async id => id && (await payToOfService(lim.servicesUrl, id, fetchFn)) === p;
  let found = await ok(svcId(resourceUrl, lim.servicesUrl));
  if (!found) {   // fall back to the board's own list (first 25 ids)
    try {
      const j = await (await fetchFn(lim.servicesUrl + "/x402/svc", { headers: { "user-agent": UA } })).json();
      for (const s of (j.services || []).slice(0, 25)) { if (await ok(Number(String(s.pay || "").split("/").pop()))) { found = true; break; } }
    } catch { /* board unreachable: refuse */ }
  }
  if (found) allowCache.set(p, nowMs + lim.allowTtl * 1000);
  return !!found;
}
export const clearAllowCache = () => allowCache.clear();

// ---- verify ----------------------------------------------------------------------------------------------------------------------------------------------
export async function verify(body, ctx) {
  const { chain, lim, now, fetchFn } = ctx;
  const pp = body && body.paymentPayload, req = body && body.paymentRequirements;
  if (!pp || !req || !pp.payload || !pp.payload.authorization || typeof pp.payload.signature !== "string") return bad("invalid_payload");
  if (Number(pp.x402Version) !== 2) return bad("invalid_x402_version");
  const a0 = pp.payload.authorization, auth = {};
  try { auth.from = getAddress(a0.from); auth.to = getAddress(a0.to); auth.value = BigInt(a0.value); auth.validAfter = BigInt(a0.validAfter); auth.validBefore = BigInt(a0.validBefore); } catch { return bad("invalid_payload"); }
  auth.nonce = String(a0.nonce); if (!HEX32.test(auth.nonce)) return bad("invalid_payload");
  const payer = auth.from;
  if (req.scheme !== "exact" || (pp.accepted && pp.accepted.scheme && pp.accepted.scheme !== "exact")) return bad("invalid_scheme", payer);
  if (req.network !== NETWORK || (pp.accepted && pp.accepted.network && pp.accepted.network !== NETWORK)) return bad("invalid_network", payer);
  if (lc(req.asset) !== lc(lim.usdg)) return bad("invalid_asset", payer);
  if (!isAddress(req.payTo)) return bad("invalid_payto", payer);
  if (lc(auth.to) !== lc(req.payTo)) return bad("payto_mismatch", payer);
  if (pp.accepted && pp.accepted.payTo && lc(pp.accepted.payTo) !== lc(req.payTo)) return bad("payto_mismatch", payer);
  let need; try { need = BigInt(req.amount); } catch { return bad("invalid_amount", payer); }
  if (need <= 0n) return bad("invalid_amount", payer);
  if (auth.value < need) return bad("value_below_required", payer);
  if (auth.value > lim.maxValue || need > lim.maxValue) return bad("value_above_max", payer);
  if (lim.open && need < lim.minValue) return bad("value_below_min", payer);   // dust settlements burn relayer gas for nothing
  if (lim.open && lc(auth.from) === lc(auth.to)) return bad("payto_is_payer", payer);
  const t = BigInt(now);
  if (auth.validAfter >= t) return bad("authorization_not_yet_valid", payer);
  if (auth.validBefore <= t + BigInt(SKEW)) return bad("authorization_expired", payer);
  let signer; try { signer = verifyTypedData({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: getAddress(lim.usdg) }, TYPES, { from: auth.from, to: auth.to, value: auth.value, validAfter: auth.validAfter, validBefore: auth.validBefore, nonce: auth.nonce }, pp.payload.signature); } catch { return bad("invalid_signature", payer); }
  if (lc(signer) !== lc(auth.from)) return bad("invalid_signature", payer);
  if (!(await isAllowedPayTo(req.payTo, pp.resource && pp.resource.url, lim, fetchFn, ctx.nowMs, lc(chain.relayerAddress())))) return bad("payto_not_allowed", payer);
  try {
    if (await chain.authUsed(auth.from, auth.nonce)) return bad("nonce_already_used", payer);
    if ((await chain.balanceOf(auth.from)) < auth.value) return bad("insufficient_balance", payer);
  } catch { return bad("chain_unavailable", payer); }
  return { isValid: true, payer, auth, signature: pp.payload.signature, need };
}

// ---- settle ----------------------------------------------------------------------------------------------------------------------------------------------
const fail = (reason, payer, extra = {}) => ({ success: false, errorReason: reason, payer, transaction: "", network: NETWORK, ...extra });
const inflight = new Set();
const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
export async function settle(body, ctx) {
  const { chain, lim, now, store } = ctx;
  if (lim.paused) return { status: 503, body: fail("paused", undefined) };
  const v = await verify(body, ctx);
  if (!v.isValid) return { status: 200, body: fail(v.invalidReason, v.payer) };
  const { auth, signature, payer } = v, nk = "nonce:" + lc(auth.from) + ":" + auth.nonce;
  if (inflight.has(nk) || (await store.get(nk))) return { status: 200, body: fail("nonce_already_used", payer) };
  const day = dayKey(now), vk = "day:" + day + ":value", gk = "day:" + day + ":gas";
  const pk = "pd:" + day + ":" + lc(auth.from), hk = "ph:" + Math.floor(now / 3600) + ":" + lc(auth.from), tk = "td:" + day + ":" + lc(auth.to);
  const big = async k => { try { const b = BigInt((await store.get(k)) || "0"); return b < 0n ? 0n : b; } catch { return 0n; } };
  // KV is not atomic. All counters are re-read here and written straight back (no network call in between), so the window for a lost update is a few KV round trips, not a whole gas estimate. The hard stops are the on-chain nonce and the gas cap; these counters are best-effort layers on top.
  const snapshot = async () => ({ spent: await big(vk), gasSpent: await big(gk), pSpent: lim.open ? await big(pk) : 0n, tSpent: lim.open ? await big(tk) : 0n, hCount: lim.open ? Number(await big(hk)) : 0 });
  const over = (s, gasCost) => {
    if (s.spent + auth.value > lim.dailyCap) return "daily_cap_reached";
    if (lim.open) {
      if (s.hCount >= lim.payerHourlyMax) return "payer_rate_limited";
      if (s.pSpent + auth.value > lim.payerDailyCap) return "payer_daily_cap_reached";
      if (s.tSpent + auth.value > lim.payToDailyCap) return "payee_daily_cap_reached";
    }
    if (gasCost !== undefined && s.gasSpent + gasCost > lim.gasCapWei) return "gas_budget_reached";
    return null;
  };
  let r0 = over(await snapshot()); if (r0) return { status: 200, body: fail(r0, payer) };
  if (!chain.relayerAddress()) return { status: 503, body: fail("relayer_not_configured", payer) };
  // claim the nonce with a unique token and read it back: a second isolate that claimed it first leaves its own token here and we stand down
  const tok = "pending:" + rnd();
  inflight.add(nk);
  let reserved = false, keepNonce = false;
  const release = async () => { const sub = async k => store.put(k, ((c => (c > auth.value ? c - auth.value : 0n))(await big(k))).toString(), 2 * 86400); await sub(vk); if (lim.open) { await sub(pk); await sub(tk); } };
  try {
    await store.put(nk, tok, 7 * 86400);
    if ((await store.get(nk)) !== tok) { keepNonce = true; return { status: 200, body: fail("nonce_already_used", payer) }; }
    const data = chain.authData(auth, signature);
    let gasLimit, gasPrice;
    try { gasLimit = (await chain.estimateGas(data)) * 12n / 10n; gasPrice = (await chain.gasPrice()) * 125n / 100n; } catch { return { status: 200, body: fail("simulation_failed", payer) }; }
    const s = await snapshot(), r1 = over(s, gasLimit * gasPrice); if (r1) return { status: 200, body: fail(r1, payer) };
    await store.put(vk, (s.spent + auth.value).toString(), 2 * 86400); reserved = true;
    if (lim.open) { await store.put(pk, (s.pSpent + auth.value).toString(), 2 * 86400); await store.put(tk, (s.tSpent + auth.value).toString(), 2 * 86400); await store.put(hk, String(s.hCount + 1), 2 * 3600); }
    let hash;
    try { hash = await chain.sendTx(data, gasLimit, gasPrice); } catch { await release(); reserved = false; return { status: 200, body: fail("settle_failed", payer) }; }
    // from here the transaction may land whatever happens next: never release the reservation or the nonce on an error
    keepNonce = true;
    let rc = null; try { rc = await chain.waitReceipt(hash); } catch { rc = null; }
    if (!rc) return { status: 200, body: fail("receipt_timeout", payer, { transaction: hash }) };   // stays reserved and nonce-marked: the tx may still land
    const used = rc.gasUsed * (rc.price || gasPrice);
    await store.put(gk, ((await big(gk)) + used).toString(), 2 * 86400);
    if (rc.status !== 1) {
      let usedOnChain = false; try { usedOnChain = await chain.authUsed(auth.from, auth.nonce); } catch { usedOnChain = true; }   // unknown: assume it landed some other way and keep the books as they are
      if (usedOnChain) return { status: 200, body: fail("nonce_already_used", payer, { transaction: hash }) };   // someone else (often the payer) executed the same authorization first; our tx reverted and wasted gas, which is counted above
      await release(); keepNonce = false; return { status: 200, body: fail("transaction_reverted", payer, { transaction: hash }) };
    }
    await store.put(nk, hash, 7 * 86400);
    try {
      const rows = JSON.parse((await store.get("log")) || "[]");
      rows.unshift({ payer: payer.slice(0, 6) + "…" + payer.slice(-4), seller: auth.to, usdg: Number(auth.value) / 1e6, tx: hash, at: now });
      await store.put("log", JSON.stringify(rows.slice(0, 100)));
    } catch { /* the log is cosmetic; the payment is done */ }
    return { status: 200, body: { success: true, payer, transaction: hash, network: NETWORK, amount: auth.value.toString() } };
  } catch {
    if (reserved && !keepNonce) { try { await release(); } catch { /* ignore */ } }
    return { status: 200, body: fail("settle_failed", payer) };
  } finally { inflight.delete(nk); if (!keepNonce) { try { await store.del(nk); } catch { /* ignore */ } } }
}
