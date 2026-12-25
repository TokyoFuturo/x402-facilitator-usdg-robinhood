// READ-ONLY monitor for the Tokyo facilitator. Prints /health, /supported, /settlements, the relayer's ETH balance and the gas the relayer paid today (UTC) for the settlements still in the public log.
// It sends nothing, signs nothing and reads no key file. Usage:  node watch.mjs [--facilitator URL] [--rpc URL] [--watch 300]   (--watch N repeats every N seconds)
// Gas is summed from the on-chain receipts of the logged settlements (the public log keeps the last 50 rows), so it is a floor: gas burned by a reverted tx that is not in the log is not seen here. The Worker's own counter (the real cap) is not exposed over HTTP.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const FAC = arg("--facilitator", "https://tokyofuturo-facilitator.gate-server.workers.dev").replace(/\/+$/, "");
const RPC = arg("--rpc", "https://rpc.mainnet.chain.robinhood.com"), EVERY = Number(arg("--watch", "0"));
const SNAP = new URL("./watch-snapshots.json", import.meta.url).pathname;
const get = async p => { const r = await fetch(FAC + p, { headers: { "user-agent": "tokyofuturo-watch" } }); return { status: r.status, body: await r.json().catch(() => null) }; };
let id = 0; const rpc = async (method, params) => { const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json", "user-agent": "tokyofuturo-watch" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };
const eth = w => (Number(w) / 1e18).toFixed(6);
async function once() {
  const now = new Date(), day = now.toISOString().slice(0, 10), dayStart = Date.parse(day + "T00:00:00Z") / 1000;
  console.log("\n==== facilitator watch", now.toISOString(), FAC);
  const [h, s, l] = await Promise.all([get("/health"), get("/supported"), get("/settlements")]);
  console.log("health   ", h.status, JSON.stringify(h.body));
  if (h.body && h.body.paused) console.log("  !! PAUSED");
  console.log("mode     ", h.body && h.body.open ? "OPEN (any payee)" : "closed (Services-board sellers only)");
  const relayer = s.body && s.body.signers && s.body.signers["eip155:*"] && s.body.signers["eip155:*"][0];
  console.log("supported", s.status, JSON.stringify(s.body && s.body.kinds), "relayer", relayer);
  let bal = null;
  if (relayer) { try { bal = BigInt(await rpc("eth_getBalance", [relayer, "latest"])); console.log("relayer ETH balance:", eth(bal), bal < 500_000_000_000_000n ? "  !! LOW (under 0.0005 ETH)" : ""); } catch (e) { console.log("relayer balance: could not read (" + e.message + ")"); } }
  const rows = (l.body && l.body.settlements) || [];
  const today = rows.filter(r => r.at >= dayStart);
  console.log("settlements in public log:", rows.length, "| today (UTC):", today.length, "| USDG today:", today.reduce((a, r) => a + r.usdg, 0).toFixed(4));
  const sellers = new Map(); for (const r of today) sellers.set(r.seller, (sellers.get(r.seller) || 0) + r.usdg);
  const payers = new Map(); for (const r of today) payers.set(r.payer, (payers.get(r.payer) || 0) + 1);
  console.log("distinct payees today:", sellers.size, "| distinct payers today:", payers.size);
  for (const [a, v] of [...sellers].sort((x, y) => y[1] - x[1]).slice(0, 5)) console.log("  payee", a, v.toFixed(4), "USDG");
  const worstPayer = [...payers].sort((x, y) => y[1] - x[1])[0]; if (worstPayer) console.log("  busiest payer today:", worstPayer[0], worstPayer[1], "settles");
  let gas = 0n, ok = 0, miss = 0;
  for (const r of today.slice(0, 50)) { try { const rc = await rpc("eth_getTransactionReceipt", [r.tx]); if (rc) { gas += BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice || "0x0"); ok++; } else miss++; } catch { miss++; } }
  console.log("relayer gas paid today (from receipts):", eth(gas), "ETH over", ok, "txs" + (miss ? " (" + miss + " receipts not read)" : ""), "| configured daily cap in wrangler.toml: 0.002 ETH (not readable live)");
  if (bal !== null) {
    const snaps = existsSync(SNAP) ? JSON.parse(readFileSync(SNAP, "utf8")) : [];
    const last = snaps[snaps.length - 1];
    if (last) console.log("balance change since last run (" + last.at + "):", eth(bal - BigInt(last.wei)), "ETH");
    snaps.push({ at: now.toISOString(), wei: bal.toString(), settlesToday: today.length }); writeFileSync(SNAP, JSON.stringify(snaps.slice(-500), null, 1));
  }
  console.log("latest:"); for (const r of rows.slice(0, 5)) console.log("  ", new Date(r.at * 1000).toISOString(), r.payer, "->", r.seller, r.usdg, "USDG", r.tx);
}
do { try { await once(); } catch (e) { console.log("watch error:", e.message); } if (EVERY > 0) await new Promise(r => setTimeout(r, EVERY * 1000)); } while (EVERY > 0);
