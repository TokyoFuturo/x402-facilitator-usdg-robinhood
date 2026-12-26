# Tokyo Futuro x402 facilitator

Settles USDG `exact` payments (EIP-3009, x402 v2) on Robinhood Chain mainnet (`eip155:4663`). Sellers answer 402 with their own `payTo`; our relayer sends the transfer and pays the gas. Open to any payee address, inside published limits.

- Live: https://tokyofuturo-facilitator.gate-server.workers.dev
- Endpoints: `GET /supported`, `GET /health`, `GET /settlements`, `POST /verify`, `POST /settle`
- Asset: USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` (6 decimals)
- Seller guide with request and response examples: `docs/seller.md`
- A whole seller in one file: `example-seller/seller.mjs`

## Safety limits (see `/health` for the numbers in force)
Per settlement, per day in total, per payer per day and per hour, per payee per day, a minimum amount, a daily relayer gas cap, a per-IP rate limit, a pause switch, and the on-chain nonce as the replay guard. Defaults are in `src/config.js`; overrides are Worker vars.

## Run the tests
```
npm install && npm test        # mocked chain, 33 tests
node test/anvil-settle.mjs                       # local fork check of the token domain
```

## Watch it
`node scripts/watch.mjs` prints health, mode, relayer balance, today's settlements and the gas paid. Read-only.

## Not covered
The facilitator holds no seller or buyer funds and no keys other than the relayer's gas key (a Worker secret). It settles one network and one token. Counts in `/settlements` can include wallets paying each other; check distinct payers before quoting numbers.
