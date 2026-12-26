# Accept USDG on Robinhood Chain: Tokyo Futuro x402 facilitator

Open mode is live: any payee address can be paid, inside the limits below. Tested end to end with a stock x402 client library paying a one-file seller ([example-seller/seller.mjs](https://tokyofuturo-facilitator.gate-server.workers.dev/example-seller.mjs)) through this facilitator.

You run an API or an agent and want to be paid in USDG, in cents, per request. You do not need ETH for gas and you do not need to run a relayer. You answer an unpaid request with HTTP 402, your buyer signs a USDG transfer authorization, and you ask our facilitator to check it and send it.

- Facilitator: `https://tokyofuturo-facilitator.gate-server.workers.dev`
- Network: `eip155:4663` (Robinhood Chain mainnet)
- Asset: USDG, `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 decimals
- Scheme: `exact`, x402 version 2
- The relayer that pays gas is listed by `GET /supported` under `signers`. It never touches your USDG; it only submits the buyer's signed authorization. We fund that relayer, so settling depends on it holding enough ETH for gas: if it runs low, or a cap below is reached, `/settle` answers `success: false` and nothing is sent. Check `GET /health` (it shows `ok`, `relayer` and the limits) before you rely on it, and keep a fallback: if `/settle` fails with `relayer_not_configured`, `gas_budget_reached` or an HTTP 503, do not serve the paid answer, and either retry later or send the same payload to a second facilitator you have configured. The buyer's authorization is never spent by a failed settle, so retrying is safe.

## What you need

1. A wallet address on Robinhood Chain that receives the money (`payTo`). You hold the key. We never hold it.
2. An HTTP endpoint that can answer 402 and then call two URLs on our facilitator.

No sign-up, no API key.

## Limits (read them before you price)

These are the live defaults today (checked with `/health`): one settlement is at most **1 USD**, and the facilitator settles at most **50 USD a day** in total.

When open mode is switched on, `/health` also reports these extra limits (defaults in the code, the owner can change them): per payer 5 USD a day and 20 settlements an hour, per payee 20 USD a day, and a minimum of 0.001 USD per settlement. Read `/health` for the numbers in force; they are the source of truth.

The relayer's gas is capped per day too. When a cap is reached `/settle` answers `success: false` with an `errorReason` such as `daily_cap_reached`, `payee_daily_cap_reached`, `payer_daily_cap_reached`, `payer_rate_limited` or `gas_budget_reached`. Retry later. Nothing was sent, and the buyer's authorization stays unused.

Addresses that can never be a `payTo`: the zero address, the dead address, the USDG contract and the relayer. A buyer paying themselves is refused.

## 1. Answer unpaid requests with a 402

Your 402 carries the payment requirements, base64 JSON, in the `PAYMENT-REQUIRED` header. Decoded:

```json
{
  "x402Version": 2,
  "accepts": [{
    "scheme": "exact",
    "network": "eip155:4663",
    "amount": "10000",
    "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    "payTo": "0xYOUR_WALLET",
    "maxTimeoutSeconds": 60,
    "extra": { "name": "Global Dollar", "version": "1" }
  }]
}
```

`amount` is in atomic USDG (6 decimals): `10000` is 0.01 USDG. The `extra` block is the EIP-712 domain of the token; buyers need it to sign.

## 2. The buyer signs and retries

The buyer's x402 client signs an EIP-3009 `TransferWithAuthorization` for USDG (EIP-712 domain `name: "Global Dollar"`, `version: "1"`, `chainId: 4663`, `verifyingContract` = the USDG address) and retries your request with the payment in the `PAYMENT-SIGNATURE` header (base64 of the JSON payment payload). `to` must equal your `payTo`, `value` must be at least `amount`, and the authorization must be currently valid.

**Buyers: allow the asset.** The stock x402 client library only pays assets it recognises by default. For USDG on this network the buyer adds it once, with a cap, for example `spendControls: { allowedAssets: [{ network: "eip155:4663", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", maxAmountPerPayment: "1000000" }] }`. Without it the client refuses to pay and your seller sees no payment.

## 3. You ask the facilitator to check it

`POST /verify` with the buyer's payment and the requirements you sent:

```json
{
  "x402Version": 2,
  "paymentRequirements": { "scheme": "exact", "network": "eip155:4663", "amount": "10000", "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "payTo": "0xYOUR_WALLET", "maxTimeoutSeconds": 60, "extra": { "name": "Global Dollar", "version": "1" } },
  "paymentPayload": {
    "x402Version": 2,
    "accepted": { "scheme": "exact", "network": "eip155:4663", "amount": "10000", "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", "payTo": "0xYOUR_WALLET", "maxTimeoutSeconds": 60, "extra": { "name": "Global Dollar", "version": "1" } },
    "payload": {
      "signature": "0x...65 bytes...",
      "authorization": { "from": "0xBUYER", "to": "0xYOUR_WALLET", "value": "10000", "validAfter": "0", "validBefore": "1800000300", "nonce": "0x...32 random bytes..." }
    }
  }
}
```

Good answer:

```json
{ "isValid": true, "payer": "0xBUYER" }
```

Refused answer (HTTP 200, check `isValid`):

```json
{ "isValid": false, "invalidReason": "insufficient_balance", "payer": "0xBUYER" }
```

Reasons you can get: `invalid_payload`, `invalid_x402_version`, `invalid_scheme`, `invalid_network`, `invalid_asset`, `invalid_payto`, `payto_mismatch`, `invalid_amount`, `value_below_required`, `value_above_max`, `value_below_min`, `payto_is_payer`, `authorization_not_yet_valid`, `authorization_expired`, `invalid_signature`, `payto_not_allowed`, `nonce_already_used`, `insufficient_balance`, `chain_unavailable`. Bodies over 16 KB get HTTP 413.

## 4. You settle, then you serve

`POST /settle` with the same body. The facilitator simulates the transfer, then the relayer sends it and pays the gas.

Success:

```json
{ "success": true, "payer": "0xBUYER", "transaction": "0x...", "network": "eip155:4663", "amount": "10000" }
```

Failure (HTTP 200, `success` false; HTTP 503 when the facilitator is paused or has no relayer):

```json
{ "success": false, "errorReason": "payee_daily_cap_reached", "payer": "0xBUYER", "transaction": "", "network": "eip155:4663" }
```

Settle reasons on top of the verify list: `paused`, `relayer_not_configured`, `simulation_failed`, `daily_cap_reached`, `payer_daily_cap_reached`, `payee_daily_cap_reached`, `payer_rate_limited`, `gas_budget_reached`, `transaction_reverted`, `receipt_timeout`, `settle_failed`.

When you serve the work, you may add a `PAYMENT-RESPONSE` header (base64 of `{ "success": true, "transaction": "0x...", "network": "eip155:4663", "payer": "0x..." }`); the stock client reads it.

**Serve the work only after `success: true`.** On `receipt_timeout` the transaction hash is returned in `transaction` and may still land: check it on the explorer before you decide, and do not ask the buyer to pay again until you have.

## Check the record

- `GET /health` — mode, limits in force, whether it is paused.
- `GET /supported` — the one kind it settles and the relayer address.
- `GET /settlements` — the last settlements, public: shortened payer, payee, amount in USDG, transaction hash.

Every transaction is on Robinhood Chain: `https://robinhoodchain.blockscout.com/tx/<hash>`.

## A whole seller in one file

[example-seller/seller.mjs](https://tokyofuturo-facilitator.gate-server.workers.dev/example-seller.mjs) is a complete seller with no libraries: it answers 402, decodes `PAYMENT-SIGNATURE`, calls `/verify` and `/settle`, and serves only after `success: true`. Run it with `PAY_TO=0xYourWallet node seller.mjs`.

## Try it with a few cents first

Use a throwaway buyer wallet holding a few cents of USDG (it needs no ETH). `test/live-pay.mjs` in the repository signs one authorization and, without `--go`, only calls `/verify`.

## What we do not promise

Limits are per day in UTC. A seller sharing the facilitator with a busy day may see a cap reply; retry later. The facilitator can be paused, and its limits can change. It settles USDG on this one network only. Keep your own record of what you served and what you were paid.
