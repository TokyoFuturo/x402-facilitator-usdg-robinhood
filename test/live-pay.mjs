// LIVE agent-to-agent test through the Tokyo facilitator on Robinhood Chain. OWNER-RUN: it signs with a THROWAWAY wallet whose key you pass in the environment (it is never printed or stored).
//   PAYER_KEY=0x... node test/live-pay.mjs --to 0xRECIPIENT            -> dry run: signs and calls /verify only, nothing is sent
//   PAYER_KEY=0x... node test/live-pay.mjs --to 0xRECIPIENT --go        -> calls /settle: moves 1 cent USDG (or --cents N, max 100) from the payer to the recipient, relayer pays the gas
// Needs the payer to hold a few cents of USDG (no ETH). Needs OPEN_MODE on at the facilitator for a recipient that is not a Services-board seller.
import { Wallet, randomBytes, hexlify } from "ethers";
import { DOMAIN, CHAIN_ID, USDG } from "../src/config.js";
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const FAC = arg("--facilitator", "https://tokyofuturo-facilitator.gate-server.workers.dev"), to = arg("--to"), cents = Number(arg("--cents", "1")), go = process.argv.includes("--go");
if (!process.env.PAYER_KEY || !/^0x[0-9a-fA-F]{40}$/.test(String(to || "")) || !(cents >= 1 && cents <= 100)) { console.error("usage: PAYER_KEY=0x... node test/live-pay.mjs --to 0xRECIPIENT [--cents 1] [--go]"); process.exit(2); }
const payer = new Wallet(process.env.PAYER_KEY), value = BigInt(cents) * 10_000n, now = Math.floor(Date.now() / 1000), nonce = hexlify(randomBytes(32));
const TYPES = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
const m = { from: payer.address, to, value, validAfter: 0n, validBefore: BigInt(now + 300), nonce };
const signature = await payer.signTypedData({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: USDG }, TYPES, m);
const reqs = { scheme: "exact", network: "eip155:4663", amount: value.toString(), asset: USDG, payTo: to, maxTimeoutSeconds: 60, extra: DOMAIN };
const body = { x402Version: 2, paymentRequirements: reqs, paymentPayload: { x402Version: 2, accepted: reqs, payload: { signature, authorization: { from: m.from, to, value: value.toString(), validAfter: "0", validBefore: String(now + 300), nonce } } } };
const post = async p => (await fetch(FAC + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
console.log("payer", payer.address, "->", to, cents, "cent(s)", go ? "(LIVE settle)" : "(dry run: verify only)");
const v = await post("/verify"); console.log("verify:", JSON.stringify(v));
if (go && v.isValid) { const s = await post("/settle"); console.log("settle:", JSON.stringify(s)); if (s.success) console.log("explorer: https://robinhoodchain.blockscout.com/tx/" + s.transaction); }
