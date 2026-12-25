// Read-only check (eth_call only, no transaction): does our EIP-712 domain hash equal the real USDG DOMAIN_SEPARATOR on Robinhood Chain? Run: node test/check-domain.mjs
import { TypedDataEncoder } from "ethers";
import { DOMAIN, CHAIN_ID, USDG, DEFAULT_RPC, UA } from "../src/config.js";
const r = await fetch(DEFAULT_RPC, { method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: USDG, data: "0x3644e515" }, "latest"] }) });
const onchain = (await r.json()).result, ours = TypedDataEncoder.hashDomain({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: USDG });
console.log("on-chain", onchain, "\nours    ", ours, "\n" + (onchain && onchain.toLowerCase() === ours.toLowerCase() ? "MATCH: domain name/version are right" : "MISMATCH"));
