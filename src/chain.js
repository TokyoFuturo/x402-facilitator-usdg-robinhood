// Minimal JSON-RPC chain access for Robinhood Chain. The relayer key is only ever held inside a Wallet object here and is never logged or returned.
import { Interface, Wallet, Transaction } from "ethers";
import { CHAIN_ID, UA } from "./config.js";

export const USDG_IFACE = new Interface([
  "function balanceOf(address) view returns (uint256)",
  "function authorizationState(address,bytes32) view returns (bool)",
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,bytes signature)",
]);

export function createChain({ rpcUrls, usdg, relayerKey, fetchFn = fetch, chainId = CHAIN_ID }) {
  const wallet = relayerKey ? new Wallet(relayerKey) : null;
  let id = 0;
  async function rpc(method, params) {
    let last;
    for (const url of rpcUrls) {
      try {
        const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json", "user-agent": UA }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
        const j = await r.json();
        if (j.error) { last = new Error("rpc_error:" + (j.error.message || j.error.code)); continue; }
        return j.result;
      } catch (e) { last = e; }
    }
    throw last || new Error("rpc_unreachable");
  }
  const call = data => rpc("eth_call", [{ to: usdg, data }, "latest"]);
  return {
    relayerAddress: () => (wallet ? wallet.address : null),
    async balanceOf(a) { return BigInt(await call(USDG_IFACE.encodeFunctionData("balanceOf", [a]))); },
    async authUsed(from, nonce) { return USDG_IFACE.decodeFunctionResult("authorizationState", await call(USDG_IFACE.encodeFunctionData("authorizationState", [from, nonce])))[0]; },
    authData: (a, signature) => USDG_IFACE.encodeFunctionData("transferWithAuthorization", [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, signature]),
    async gasPrice() { return BigInt(await rpc("eth_gasPrice", [])); },
    async estimateGas(data) { return BigInt(await rpc("eth_estimateGas", [{ from: wallet.address, to: usdg, data }])); },
    async sendTx(data, gasLimit, gasPrice) {
      if (!wallet) throw new Error("no_relayer_key");
      const nonce = Number(BigInt(await rpc("eth_getTransactionCount", [wallet.address, "pending"])));
      const raw = await wallet.signTransaction(Transaction.from({ type: 0, chainId, nonce, to: usdg, data, gasLimit, gasPrice, value: 0n }));
      return rpc("eth_sendRawTransaction", [raw]);
    },
    async waitReceipt(hash, tries = 30, delayMs = 1000) {
      for (let i = 0; i < tries; i++) {
        const r = await rpc("eth_getTransactionReceipt", [hash]);
        if (r) return { status: Number(BigInt(r.status)), gasUsed: BigInt(r.gasUsed), price: BigInt(r.effectiveGasPrice || "0x0") };
        await new Promise(res => setTimeout(res, delayMs));
      }
      return null;
    },
  };
}
