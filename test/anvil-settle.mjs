// Fork-style proof against a LOCAL anvil (chain id 4663) with a mock EIP-3009 token: a real signed authorization settles through the facilitator's own chain code,
// which proves the EIP-712 domain ("Global Dollar","1") and the transferWithAuthorization(bytes) encoding. Throwaway keys only; nothing leaves this machine.
// Run: node test/anvil-settle.mjs      (needs ~/.foundry/bin/anvil and the cached solc 0.8.28 from foundry's svm)
import { spawn, execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Wallet, JsonRpcProvider, ContractFactory, Contract, TypedDataEncoder, randomBytes, hexlify } from "ethers";
import { handle } from "../src/index.js";
import { memStore } from "../src/store.js";
import { DOMAIN, CHAIN_ID } from "../src/config.js";

const ANVIL = homedir() + "/.foundry/bin/anvil", SOLC = homedir() + "/Library/Application Support/svm/0.8.28/solc-0.8.28", PORT = 18545, URL_ = `http://127.0.0.1:${PORT}`;
const out = JSON.parse(execFileSync(SOLC, ["--combined-json", "abi,bin", "--optimize", new URL("./anvil/MockUSDG.sol", import.meta.url).pathname], { encoding: "utf8" })).contracts;
const art = out[Object.keys(out).find(k => k.endsWith(":MockUSDG"))];
const node = spawn(ANVIL, ["--port", String(PORT), "--chain-id", String(CHAIN_ID), "--silent"], { stdio: "ignore" });
const provider = new JsonRpcProvider(URL_, undefined, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 100 });
try {
  for (let i = 0; i < 50; i++) { try { await provider.getBlockNumber(); break; } catch { await new Promise(r => setTimeout(r, 200)); } }
  const relayerKey = Wallet.createRandom().privateKey, relayer = new Wallet(relayerKey, provider), deployer = new Wallet(Wallet.createRandom().privateKey, provider), payer = Wallet.createRandom(), seller = Wallet.createRandom().address;
  for (const w of [relayer, deployer]) await provider.send("anvil_setBalance", [w.address, "0x56BC75E2D63100000"]);
  const token = await (await new ContractFactory(art.abi, "0x" + art.bin, deployer).deploy()).waitForDeployment(), usdg = await token.getAddress();
  await (await token.mint(payer.address, 5_000_000n)).wait();
  // 1. the domain our code signs/verifies on equals the contract's DOMAIN_SEPARATOR
  assert.equal(TypedDataEncoder.hashDomain({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: usdg }), await token.DOMAIN_SEPARATOR());
  // 2. a real settle through the facilitator
  const nonce = hexlify(randomBytes(32)), now = Math.floor(Date.now() / 1000), value = 10_000n;
  const TYPES = { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] };
  const m = { from: payer.address, to: seller, value, validAfter: 0n, validBefore: BigInt(now + 300), nonce };
  const signature = await payer.signTypedData({ ...DOMAIN, chainId: CHAIN_ID, verifyingContract: usdg }, TYPES, m);
  const reqs = { scheme: "exact", network: "eip155:4663", amount: value.toString(), asset: usdg, payTo: seller, maxTimeoutSeconds: 60, extra: DOMAIN };
  const body = { x402Version: 2, paymentRequirements: reqs, paymentPayload: { x402Version: 2, accepted: reqs, payload: { signature, authorization: { from: m.from, to: m.to, value: "10000", validAfter: "0", validBefore: String(now + 300), nonce } } } };
  const env = { RELAYER_KEY: relayerKey, RPC_URL: URL_, USDG_ADDRESS: usdg, ALLOWED_PAYTO: seller }, store = memStore();
  const call = (p, b) => handle(new Request("https://f.test" + p, { method: "POST", body: JSON.stringify(b) }), env, { store }).then(r => r.json());
  assert.equal((await call("/verify", body)).isValid, true, "verify");
  const s = await call("/settle", body); assert.equal(s.success, true, JSON.stringify(s));
  const bal = new Contract(usdg, art.abi, provider);
  assert.equal(await bal.balanceOf(seller), value); assert.equal(await bal.balanceOf(payer.address), 5_000_000n - value);
  assert.equal(await bal.authorizationState(payer.address, nonce), true);
  const again = await call("/verify", body); assert.equal(again.isValid, false); assert.equal(again.invalidReason, "nonce_already_used");   // on-chain state
  const log = await (await handle(new Request("https://f.test/settlements"), env, { store })).json(); assert.equal(log.settlements[0].tx, s.transaction);
  console.log("OK: domain matches DOMAIN_SEPARATOR; settled", s.transaction, "seller got", String(await bal.balanceOf(seller)), "atomic; replay refused on chain");
} finally { node.kill(); provider.destroy(); }
