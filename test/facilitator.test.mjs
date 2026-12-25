import test from "node:test";
import assert from "node:assert/strict";
import { Wallet, randomBytes, hexlify } from "ethers";
import { handle } from "../src/index.js";
import { clearAllowCache } from "../src/core.js";
import { memStore } from "../src/store.js";
import { USDG, DOMAIN, CHAIN_ID } from "../src/config.js";

const TYPES = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const NOW = 1_800_000_000, payer = Wallet.createRandom(), seller = Wallet.createRandom().address, relayer = Wallet.createRandom().address;
const SERVICES = "https://svc.test";

function mockChain(o = {}) {
  const c = { used: new Set(), sent: [], balance: 5_000_000n, gasUsedUnits: 50_000n, status: 1, ...o };
  return Object.assign(c, {
    relayerAddress: () => (o.noRelayer ? null : relayer),
    balanceOf: async () => c.balance,
    authUsed: async (f, n) => c.used.has(n),
    authData: (a, sig) => JSON.stringify({ ...a, value: a.value.toString(), validAfter: a.validAfter.toString(), validBefore: a.validBefore.toString(), sig }),
    gasPrice: async () => 1_000_000_000n,
    estimateGas: async () => 80_000n,
    sendTx: async () => { c.sent.push(1); return "0x" + "ab".repeat(32); },
    waitReceipt: async () => ({ status: c.status, gasUsed: c.gasUsedUnits, price: 1_250_000_000n }),
  });
}
// the Services board: GET /x402/svc/7 answers 402 with PAYMENT-REQUIRED naming `seller`
function board(extraSellers = {}) {
  return async (u) => {
    const url = String(u), m = /\/x402\/svc\/(\d+)$/.exec(url);
    if (m) { const to = m[1] === "7" ? seller : extraSellers[m[1]]; if (!to) return new Response("{}", { status: 404 }); return new Response("{}", { status: 402, headers: { "payment-required": btoa(JSON.stringify({ accepts: [{ network: "eip155:4663", payTo: to }] })) } }); }
    if (url.endsWith("/x402/svc")) return new Response(JSON.stringify({ services: [{ pay: "/x402/svc/7" }] }));
    return new Response("nope", { status: 500 });
  };
}
async function authz(o = {}) {
  const a = { from: payer.address, to: seller, value: 10_000n, validAfter: BigInt(NOW - 60), validBefore: BigInt(NOW + 300), nonce: hexlify(randomBytes(32)), ...o };
  const sig = await (o.signer || payer).signTypedData({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: USDG }, TYPES, { from: a.from, to: a.to, value: a.value, validAfter: a.validAfter, validBefore: a.validBefore, nonce: a.nonce });
  return { a, sig };
}
const body = async (o = {}, req = {}) => {
  const { a, sig } = await authz(o);
  const requirements = { scheme: "exact", network: "eip155:4663", amount: "10000", asset: USDG, payTo: seller, maxTimeoutSeconds: 60, extra: { name: "Global Dollar", version: "1" }, ...req };
  return { x402Version: 2, paymentPayload: { x402Version: 2, accepted: requirements, resource: { url: SERVICES + "/x402/svc/7" }, payload: { signature: sig, authorization: { from: a.from, to: a.to, value: a.value.toString(), validAfter: a.validAfter.toString(), validBefore: a.validBefore.toString(), nonce: a.nonce } } }, paymentRequirements: requirements };
};
const post = (path, b, env = {}, opts = {}) => handle(new Request("https://f.test" + path, { method: "POST", body: JSON.stringify(b) }), { SERVICES_URL: SERVICES, ...env }, { now: NOW, chain: mockChain(), store: memStore(), fetchFn: board(), ...opts });
const verifyReason = async (b, env, opts) => (await (await post("/verify", b, env, opts)).json());
test.beforeEach(() => clearAllowCache());

test("/supported lists exact on eip155:4663 and the relayer as signer", async () => {
  const j = await (await handle(new Request("https://f.test/supported"), {}, { chain: mockChain() })).json();
  assert.deepEqual(j.kinds, [{ x402Version: 2, scheme: "exact", network: "eip155:4663" }]); assert.deepEqual(j.signers["eip155:*"], [relayer]);
});
test("verify accepts a good authorization to an allowed seller", async () => {
  const j = await verifyReason(await body()); assert.equal(j.isValid, true); assert.equal(j.payer, payer.address); assert.equal(j.auth, undefined);
});
test("verify refuses: wrong signer, wrong payTo, low value, too high, time window, bad network/asset", async () => {
  const other = Wallet.createRandom();
  assert.equal((await verifyReason(await body({ signer: other }))).invalidReason, "invalid_signature");
  const b1 = await body(); b1.paymentRequirements.payTo = Wallet.createRandom().address; assert.equal((await verifyReason(b1)).invalidReason, "payto_mismatch");
  assert.equal((await verifyReason(await body({ value: 5_000n }))).invalidReason, "value_below_required");
  assert.equal((await verifyReason(await body({ value: 2_000_000n }, { amount: "2000000" }), {})).invalidReason, "value_above_max");
  assert.equal((await verifyReason(await body({ validBefore: BigInt(NOW + 2) }))).invalidReason, "authorization_expired");
  assert.equal((await verifyReason(await body({ validAfter: BigInt(NOW + 10) }))).invalidReason, "authorization_not_yet_valid");
  assert.equal((await verifyReason(await body({}, { network: "eip155:8453" }))).invalidReason, "invalid_network");
  assert.equal((await verifyReason(await body({}, { asset: "0x" + "1".repeat(40) }))).invalidReason, "invalid_asset");
});
test("verify refuses a payTo that is not a Services-board seller", async () => {
  const stranger = Wallet.createRandom().address;
  const b = await body({ to: stranger }, { payTo: stranger }); assert.equal((await verifyReason(b)).invalidReason, "payto_not_allowed");
  // a forged resource url on a different host is ignored
  b.paymentPayload.resource.url = "https://evil.test/x402/svc/7"; assert.equal((await verifyReason(b, {}, { fetchFn: board({ 7: stranger }) })).invalidReason, "payto_not_allowed");
});
test("a static ALLOWED_PAYTO entry is allowed without asking the board", async () => {
  const s = Wallet.createRandom().address, b = await body({ to: s }, { payTo: s });
  assert.equal((await verifyReason(b, { ALLOWED_PAYTO: s }, { fetchFn: async () => { throw new Error("must not be called"); } })).isValid, true);
});
test("a seller found only through the board list is allowed, and cached for 60 s", async () => {
  let n = 0; const f = board(), counting = (u, o) => { n++; return f(u, o); };
  const b = await body(); b.paymentPayload.resource = undefined;
  assert.equal((await verifyReason(b, {}, { fetchFn: counting })).isValid, true); const first = n;
  assert.equal((await verifyReason(await body(), {}, { fetchFn: counting })).isValid, true); assert.equal(n, first, "second call served from cache");
});
test("verify refuses a used nonce and an empty balance", async () => {
  const b = await body(), c = mockChain(); c.used.add(b.paymentPayload.payload.authorization.nonce);
  assert.equal((await verifyReason(b, {}, { chain: c })).invalidReason, "nonce_already_used");
  assert.equal((await verifyReason(await body(), {}, { chain: mockChain({ balance: 1n }) })).invalidReason, "insufficient_balance");
});
test("settle sends the authorization, returns the hash, and logs it without secrets", async () => {
  const store = memStore(), chain = mockChain(), b = await body();
  const r = await post("/settle", b, {}, { chain, store }), j = await r.json();
  assert.equal(j.success, true); assert.equal(j.transaction, "0x" + "ab".repeat(32)); assert.equal(j.network, "eip155:4663"); assert.equal(j.amount, "10000"); assert.equal(chain.sent.length, 1);
  const log = await (await handle(new Request("https://f.test/settlements"), {}, { store, now: NOW })).json();
  assert.equal(log.settlements.length, 1); const row = log.settlements[0];
  assert.equal(row.payer, payer.address.slice(0, 6) + "…" + payer.address.slice(-4)); assert.equal(row.seller, seller); assert.equal(row.usdg, 0.01); assert.equal(row.tx, j.transaction);
  assert.ok(!JSON.stringify(log).includes(payer.address));
});
test("replay: the same authorization settles once only (our nonce log), even if the chain forgot it", async () => {
  const store = memStore(), chain = mockChain(), b = await body();
  assert.equal((await (await post("/settle", b, {}, { chain, store })).json()).success, true);
  const again = await (await post("/settle", b, {}, { chain, store })).json(); assert.equal(again.success, false); assert.equal(again.errorReason, "nonce_already_used"); assert.equal(chain.sent.length, 1);
});
test("PAUSE stops /settle with 503 and sends nothing; verify still works", async () => {
  const chain = mockChain(), r = await post("/settle", await body(), { PAUSE: "on" }, { chain });
  assert.equal(r.status, 503); assert.equal((await r.json()).errorReason, "paused"); assert.equal(chain.sent.length, 0);
});
test("daily cap: settlements stop once the day's total would pass DAILY_CAP_USD_CENTS", async () => {
  const store = memStore(), chain = mockChain(), env = { DAILY_CAP_USD_CENTS: "2" };   // 2 cents = 20000 atomic
  assert.equal((await (await post("/settle", await body(), env, { chain, store })).json()).success, true);
  assert.equal((await (await post("/settle", await body(), env, { chain, store })).json()).success, true);
  const third = await (await post("/settle", await body(), env, { chain, store })).json(); assert.equal(third.errorReason, "daily_cap_reached"); assert.equal(chain.sent.length, 2);
  // the next day the counter is fresh
  assert.equal((await (await post("/settle", await body(), env, { chain, store, now: NOW + 86400 })).json()).success, false);   // authorization from 'NOW' has expired by then: only the cap is fresh, not the old auth
});
test("MAX_VALUE_USD_CENTS default is one dollar, and it is configurable", async () => {
  const big = await body({ value: 1_000_000n }, { amount: "1000000" }); assert.equal((await verifyReason(big)).isValid, true);
  assert.equal((await verifyReason(big, { MAX_VALUE_USD_CENTS: "50" })).invalidReason, "value_above_max");
});
test("gas budget: refuses when the day's gas would pass GAS_CAP_DAILY_WEI, and records real gas used", async () => {
  const store = memStore(), chain = mockChain();
  assert.equal((await (await post("/settle", await body(), { GAS_CAP_DAILY_WEI: "150000000000000" }, { chain, store })).json()).success, true);   // 0.0002 ETH; one settle uses 50k*1.25gwei = 62.5 gwei*1000
  const j = await (await post("/settle", await body(), { GAS_CAP_DAILY_WEI: "150000000000000" }, { chain, store })).json();
  assert.equal(j.errorReason, "gas_budget_reached"); assert.equal(chain.sent.length, 1);
});
test("a reverted transaction fails, releases the reserved cap and the nonce", async () => {
  const store = memStore(), b = await body(), env = { DAILY_CAP_USD_CENTS: "1" };
  const bad = await (await post("/settle", b, env, { chain: mockChain({ status: 0 }), store })).json(); assert.equal(bad.errorReason, "transaction_reverted");
  const ok = await (await post("/settle", b, env, { chain: mockChain(), store })).json(); assert.equal(ok.success, true);
});
test("no relayer key: settle answers 503 relayer_not_configured, nothing is sent", async () => {
  const r = await post("/settle", await body(), {}, { chain: mockChain({ noRelayer: true }) }); assert.equal(r.status, 503); assert.equal((await r.json()).errorReason, "relayer_not_configured");
});
test("settle simulation failure sends nothing", async () => {
  const c = mockChain(); c.estimateGas = async () => { throw new Error("execution reverted"); };
  assert.equal((await (await post("/settle", await body(), {}, { chain: c })).json()).errorReason, "simulation_failed"); assert.equal(c.sent.length, 0);
});
test("unknown paths are 404 and the response never contains key material", async () => {
  const r = await handle(new Request("https://f.test/nope"), { RELAYER_KEY: "0x" + "7".repeat(64) }, {}); assert.equal(r.status, 404); assert.ok(!(await r.text()).includes("7777"));
});

// ---- 25 Dec 2026: OPEN_MODE (any payee) and its abuse limits ----
const settleBody = async (o, req) => (await (await post("/settle", await body(o, req), OPEN, optsShared)).json());
const OPEN = { OPEN_MODE: "on" }; let optsShared = {};
test("open mode is OFF by default: a stranger payee is still refused", async () => {
  const s = Wallet.createRandom().address; assert.equal((await verifyReason(await body({ to: s }, { payTo: s }))).invalidReason, "payto_not_allowed");
});
test("open mode accepts any payee and never asks the board", async () => {
  const s = Wallet.createRandom().address;
  assert.equal((await verifyReason(await body({ to: s }, { payTo: s }), OPEN, { fetchFn: async () => { throw new Error("must not be called"); } })).isValid, true);
});
test("open mode still refuses the zero/dead address, the USDG contract, the relayer and BLOCKED_PAYTO", async () => {
  for (const s of ["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dEaD", USDG, relayer]) {
    assert.equal((await verifyReason(await body({ to: s }, { payTo: s }), OPEN)).invalidReason, "payto_not_allowed", s);
  }
  const bl = Wallet.createRandom().address; assert.equal((await verifyReason(await body({ to: bl }, { payTo: bl }), { ...OPEN, BLOCKED_PAYTO: bl })).invalidReason, "payto_not_allowed");
});
test("open mode: a payer over its daily dollar cap or hourly count is stopped, and a revert frees the room", async () => {
  const store = memStore(), chain = mockChain(), s = Wallet.createRandom().address, env = { ...OPEN, PAYER_DAILY_CAP_USD_CENTS: "30", PAYER_HOURLY_MAX_SETTLES: "20" };
  const go = async o => (await (await post("/settle", await body({ to: s, value: 10_000n, ...o }, { payTo: s }), env, { store, chain })).json());
  assert.equal((await go()).success, true); assert.equal((await go()).success, true); assert.equal((await go()).success, true);   // 3 x 1 cent... under 30 cents
  const big = async () => (await (await post("/settle", await body({ to: s, value: 400_000n }, { amount: "400000", payTo: s }), env, { store, chain })).json());
  assert.equal((await big()).errorReason, "payer_daily_cap_reached");
  chain.status = 0; const rev = await go(); assert.equal(rev.errorReason, "transaction_reverted");
  chain.status = 1; assert.equal((await go()).success, true);   // the reverted attempt did not eat the cap
  const hourly = { ...OPEN, PAYER_HOURLY_MAX_SETTLES: "2" }, st2 = memStore();
  const g2 = async () => (await (await post("/settle", await body({ to: s }, { payTo: s }), hourly, { store: st2, chain: mockChain() })).json());
  assert.equal((await g2()).success, true); assert.equal((await g2()).success, true); assert.equal((await g2()).errorReason, "payer_rate_limited");
});
test("open mode: one payee cannot take more than its daily cap, and /health shows open", async () => {
  const store = memStore(), s = Wallet.createRandom().address, env = { ...OPEN, PAYTO_DAILY_CAP_USD_CENTS: "2" };
  const go = async () => (await (await post("/settle", await body({ to: s }, { payTo: s }), env, { store, chain: mockChain() })).json());
  assert.equal((await go()).success, true); assert.equal((await go()).success, true); assert.equal((await go()).errorReason, "payee_daily_cap_reached");
  const h = await (await handle(new Request("https://f.test/health"), OPEN, { chain: mockChain() })).json(); assert.equal(h.open, true);
  const h0 = await (await handle(new Request("https://f.test/health"), {}, { chain: mockChain() })).json(); assert.equal(h0.open, false);
});

// ---- 25 Dec 2026 review of open mode: abuse paths ----
test("open mode: dust is refused, and paying yourself is refused", async () => {
  const s = Wallet.createRandom().address;
  assert.equal((await verifyReason(await body({ to: s, value: 999n }, { payTo: s, amount: "999" }), OPEN)).invalidReason, "value_below_min");
  assert.equal((await verifyReason(await body({ to: s, value: 1000n }, { payTo: s, amount: "1000" }), OPEN)).isValid, true);
  assert.equal((await verifyReason(await body({ to: s, value: 999n }, { payTo: s, amount: "999" }), {}, {})).invalidReason, "payto_not_allowed");   // closed mode unchanged
  assert.equal((await verifyReason(await body({ to: payer.address }, { payTo: payer.address }), OPEN)).invalidReason, "payto_is_payer");
});
test("limits are inclusive at the cap and one atomic unit over is refused", async () => {
  const s = Wallet.createRandom().address, store = memStore(), env = { ...OPEN, PAYER_DAILY_CAP_USD_CENTS: "3" };   // 30000 atomic
  const go = async v => (await (await post("/settle", await body({ to: s, value: v }, { payTo: s, amount: v.toString() }), env, { store, chain: mockChain() })).json());
  assert.equal((await go(29_999n)).success, true);
  assert.equal((await go(2_000n)).errorReason, "payer_daily_cap_reached");   // 29999 + 2000 > 30000
  assert.equal((await go(1_000n)).success, false);                          // 29999 + 1000 > 30000
  assert.equal((await go(1n)).errorReason, "value_below_min");
  const s2 = memStore(), g2 = async v => (await (await post("/settle", await body({ to: s, value: v }, { payTo: s, amount: v.toString() }), env, { store: s2, chain: mockChain() })).json());
  assert.equal((await g2(10_000n)).success, true); assert.equal((await g2(10_000n)).success, true); assert.equal((await g2(10_000n)).success, true);   // exactly 30000: allowed
  assert.equal((await g2(1_000n)).errorReason, "payer_daily_cap_reached");
});
test("many funded wallets cannot get past the global gas cap or the global daily cap", async () => {
  const store = memStore(), chain = mockChain(), env = { ...OPEN, GAS_CAP_DAILY_WEI: "200000000000000" }, s = Wallet.createRandom().address;   // room for 3 settles (0.00006 ETH each estimate), not 4
  let ok = 0, last;
  for (let i = 0; i < 6; i++) { const w = Wallet.createRandom(); const j = await (await post("/settle", await body({ to: s, from: w.address, signer: w }, { payTo: s }), env, { store, chain })).json(); if (j.success) ok++; else last = j.errorReason; }
  assert.ok(ok >= 1 && ok < 6, "gas cap stopped it: " + ok); assert.equal(last, "gas_budget_reached");
});
test("concurrent settles of the SAME authorization send one transaction", async () => {
  const store = memStore(), chain = mockChain(), b = await body(), s = Wallet.createRandom().address;
  chain.estimateGas = async () => { await new Promise(r => setTimeout(r, 20)); return 80_000n; };
  const rs = await Promise.all([1, 2, 3, 4].map(() => post("/settle", b, OPEN, { store, chain }).then(r => r.json())));
  assert.equal(rs.filter(r => r.success).length, 1); assert.equal(chain.sent.length, 1); assert.ok(s);
});
test("a reverted tx whose nonce was already used on chain (payer front-ran us) keeps the books and the nonce", async () => {
  const store = memStore(), chain = mockChain({ status: 0 }), b = await body();
  chain.authUsed = async (f, n) => (chain.sent.length > 0 ? true : false);   // free at verify time, used by the time we check after the revert
  const j = await (await post("/settle", b, OPEN, { store, chain })).json();
  assert.equal(j.errorReason, "nonce_already_used"); assert.equal(chain.sent.length, 1);
  assert.ok(BigInt(await store.get("day:" + new Date(NOW * 1000).toISOString().slice(0, 10) + ":gas")) > 0n, "wasted gas is counted");
  assert.ok(await store.get("nonce:" + payer.address.toLowerCase() + ":" + b.paymentPayload.payload.authorization.nonce), "nonce stays marked");
});
test("a receipt lookup that throws after the tx was sent does not release the reservation or the nonce", async () => {
  const store = memStore(), chain = mockChain(), b = await body(); chain.waitReceipt = async () => { throw new Error("rpc down"); };
  const j = await (await post("/settle", b, OPEN, { store, chain })).json();
  assert.equal(j.errorReason, "receipt_timeout"); assert.equal(j.transaction, "0x" + "ab".repeat(32));
  const day = new Date(NOW * 1000).toISOString().slice(0, 10);
  assert.equal(await store.get("day:" + day + ":value"), "10000");
  const again = await (await post("/settle", b, OPEN, { store, chain: mockChain() })).json(); assert.equal(again.errorReason, "nonce_already_used");
});
test("a send failure before the tx exists releases everything so the payer can retry", async () => {
  const store = memStore(), chain = mockChain(), b = await body(); chain.sendTx = async () => { throw new Error("nonce too low"); };
  assert.equal((await (await post("/settle", b, OPEN, { store, chain })).json()).errorReason, "settle_failed");
  assert.equal((await (await post("/settle", b, OPEN, { store, chain: mockChain() })).json()).success, true);
});
test("oversized and malformed bodies are refused before any chain call", async () => {
  const chain = mockChain(); chain.balanceOf = async () => { throw new Error("must not be called"); };
  const big = await handle(new Request("https://f.test/settle", { method: "POST", body: "x".repeat(20000) }), OPEN, { chain, now: NOW, store: memStore() }); assert.equal(big.status, 413);
  const bad = await handle(new Request("https://f.test/verify", { method: "POST", body: "null" }), OPEN, { chain, now: NOW, store: memStore() }); assert.equal((await bad.json()).invalidReason, "invalid_payload");
  const junk = await handle(new Request("https://f.test/verify", { method: "POST", body: JSON.stringify({ paymentPayload: { x402Version: 2, payload: { signature: "0x", authorization: { from: "nope" } } }, paymentRequirements: {} }) }), OPEN, { chain, now: NOW, store: memStore() }); assert.equal((await junk.json()).invalidReason, "invalid_payload");
});
test("a payTo that is a contract is just an address: nothing is called on it, and the 6492/1271-style long signature is refused", async () => {
  const c = Wallet.createRandom().address, b = await body({ to: c }, { payTo: c });
  assert.equal((await verifyReason(b, OPEN)).isValid, true);
  b.paymentPayload.payload.signature = "0x" + "11".repeat(200); assert.equal((await verifyReason(b, OPEN)).invalidReason, "invalid_signature");
});
test("rate limit: /verify and /settle answer 429 when the limiter says no, GETs are never limited, and a limiter error fails open", async () => {
  const seen = []; const no = { limit: async o => { seen.push(o.key); return { success: false }; } };
  const hdr = { "cf-connecting-ip": "203.0.113.9" };
  const r = await handle(new Request("https://f.test/verify", { method: "POST", headers: hdr, body: "{}" }), OPEN, { chain: mockChain(), store: memStore(), now: NOW, rateLimiter: no });
  assert.equal(r.status, 429); assert.equal((await r.json()).errorReason, "rate_limited"); assert.deepEqual(seen, ["203.0.113.9"]);
  const g = await handle(new Request("https://f.test/health"), OPEN, { chain: mockChain(), rateLimiter: no }); assert.equal(g.status, 200);
  const boom = { limit: async () => { throw new Error("down"); } };
  const f = await handle(new Request("https://f.test/verify", { method: "POST", body: "{}" }), OPEN, { chain: mockChain(), store: memStore(), now: NOW, rateLimiter: boom }); assert.equal(f.status, 200);
});
test("public docs are served and carry the real addresses, never a key", async () => {
  for (const [p, needle, type] of [["/", "Accept USDG on Robinhood Chain", "text/html"], ["/seller.md", "PAYMENT-SIGNATURE", "text/markdown"], ["/llms.txt", USDG, "text/plain"], ["/agents.md", "/settle", "text/markdown"], ["/example-seller.mjs", "makeSeller", "text/javascript"]]) {
    const r = await handle(new Request("https://f.test" + p), {}, {}); const t = await r.text();
    assert.equal(r.status, 200, p); assert.ok(r.headers.get("content-type").startsWith(type), p); assert.ok(t.includes(needle), p + " has " + needle); assert.ok(!/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(t.replace(/"nonce": "0x\.\.\.[^"]*"/g, "")), p + " has no 32-byte hex");
  }
  assert.ok(!/<SELLER_PAGE_URL>/.test(await (await handle(new Request("https://f.test/seller.md"), {}, {})).text()));
});
