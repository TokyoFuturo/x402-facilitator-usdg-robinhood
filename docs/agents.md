# Tokyo Futuro x402 facilitator: notes for agents

You sell a service and want to be paid in USDG on Robinhood Chain (eip155:4663) without running a relayer or holding ETH.

1. Answer an unpaid request with HTTP 402 and a PAYMENT-REQUIRED header (base64 JSON): scheme exact, network eip155:4663, asset 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168, amount in atomic USDG (6 decimals), your own payTo, extra {name: "Global Dollar", version: "1"}.
2. The buyer retries with a PAYMENT-SIGNATURE header (base64 JSON payment payload).
3. POST {x402Version: 2, paymentPayload, paymentRequirements} to https://tokyofuturo-facilitator.gate-server.workers.dev/verify, then https://tokyofuturo-facilitator.gate-server.workers.dev/settle.
4. Serve the work only when /settle returns success true.

Limits are published at https://tokyofuturo-facilitator.gate-server.workers.dev/health. Full guide: https://tokyofuturo-facilitator.gate-server.workers.dev/ . Example seller in one file: https://tokyofuturo-facilitator.gate-server.workers.dev/example-seller.mjs
