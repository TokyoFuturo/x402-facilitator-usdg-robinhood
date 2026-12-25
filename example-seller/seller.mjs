// A complete x402 seller in one file. No libraries: Node 18+ only. It sells one answer for 0.01 USDG on Robinhood Chain, and uses the Tokyo Futuro facilitator to check and send the payment.
//   PAY_TO=0xYourWallet node seller.mjs        then:  curl -i http://localhost:8402/answer
import http from "node:http";
export const FACILITATOR = process.env.FACILITATOR || "https://tokyofuturo-facilitator.gate-server.workers.dev";
export const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64");

export function makeSeller({ payTo, amount = "10000", facilitator = FACILITATOR }) {
  const requirements = { scheme: "exact", network: "eip155:4663", amount, asset: USDG, payTo, maxTimeoutSeconds: 60, extra: { name: "Global Dollar", version: "1" } };
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname !== "/answer") { res.writeHead(404).end("not found"); return; }
    const sig = req.headers["payment-signature"];
    // 1. no payment yet: answer 402 with the requirements in the PAYMENT-REQUIRED header
    if (!sig) {
      const pr = { x402Version: 2, error: "payment required", resource: { url: "http://" + req.headers.host + "/answer", description: "one answer", mimeType: "application/json" }, accepts: [requirements] };
      res.writeHead(402, { "content-type": "application/json", "payment-required": b64(pr) }).end("{}"); return;
    }
    // 2. a payment came: decode it, ask the facilitator to check it, then to send it
    let paymentPayload; try { paymentPayload = JSON.parse(Buffer.from(sig, "base64").toString()); } catch { res.writeHead(400).end("bad payment header"); return; }
    const body = JSON.stringify({ x402Version: 2, paymentPayload, paymentRequirements: requirements });
    const call = async p => (await fetch(facilitator + p, { method: "POST", headers: { "content-type": "application/json" }, body })).json();
    const v = await call("/verify");
    if (!v.isValid) { res.writeHead(402, { "content-type": "application/json" }).end(JSON.stringify({ error: v.invalidReason })); return; }
    const s = await call("/settle");
    if (!s.success) { res.writeHead(402, { "content-type": "application/json" }).end(JSON.stringify({ error: s.errorReason, transaction: s.transaction || undefined })); return; }
    // 3. only now serve the work
    res.writeHead(200, { "content-type": "application/json", "payment-response": b64({ success: true, transaction: s.transaction, network: s.network, payer: s.payer }) }).end(JSON.stringify({ answer: 42, paidTx: s.transaction }));
  });
}
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(process.env.PAY_TO || "")) { console.error("set PAY_TO=0x... (your wallet)"); process.exit(2); }
  makeSeller({ payTo: process.env.PAY_TO }).listen(8402, () => console.log("seller on http://localhost:8402/answer, paid to", process.env.PAY_TO));
}
