// Proves a stock x402 client library can pay our example seller through the LIVE facilitator. Spends 1 cent of USDG from the payer you pass in. OWNER/ASSISTANT-RUN, with a throwaway wallet.
//   PAYER_KEY=0x... node client-lib-test.mjs --to 0xRECEIVER [--go]       (without --go it only fetches the 402 and decodes it)
import { createRequire } from "node:module";
import { makeSeller } from "./seller.mjs";
const req = createRequire(import.meta.url);
const { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } = req("@x402/fetch");
const { registerExactEvmScheme } = req("@x402/evm/exact/client");
const { privateKeyToAccount } = req("viem/accounts");
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
const to = arg("--to"), go = process.argv.includes("--go");
if (!process.env.PAYER_KEY || !/^0x[0-9a-fA-F]{40}$/.test(to || "")) { console.error("usage: PAYER_KEY=0x... node client-lib-test.mjs --to 0xRECEIVER [--go]"); process.exit(2); }
const srv = makeSeller({ payTo: to }); await new Promise(r => srv.listen(0, r)); const url = `http://127.0.0.1:${srv.address().port}/answer`;
const raw = await fetch(url); console.log("unpaid request:", raw.status, "PAYMENT-REQUIRED:", JSON.stringify(JSON.parse(Buffer.from(raw.headers.get("payment-required"), "base64").toString()).accepts[0]));
if (go) {
  const account = privateKeyToAccount(process.env.PAYER_KEY), client = x402Client.fromConfig({ schemes: [], spendControls: { allowedAssets: [{ network: "eip155:4663", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", maxAmountPerPayment: "1000000" }] } }); registerExactEvmScheme(client, { signer: account });
  const r = await wrapFetchWithPayment(fetch, client)(url); const j = await r.json().catch(() => null);
  console.log("paid request:", r.status, JSON.stringify(j)); const ph = r.headers.get("payment-response"); if (ph) console.log("payment-response:", JSON.stringify(decodePaymentResponseHeader(ph)));
  if (j && j.paidTx) console.log("explorer: https://robinhoodchain.blockscout.com/tx/" + j.paidTx);
}
srv.close();
