// Tiny key-value store. KV (binding STATE) when declared, otherwise memory (per isolate; fine for tests and a single instance). KV is not atomic: the on-chain authorizationState is the real replay guard, this is a second layer.
export function memStore() {
  const m = new Map();
  return { async get(k) { const e = m.get(k); if (!e) return null; if (e.exp && e.exp < Date.now()) { m.delete(k); return null; } return e.v; }, async put(k, v, ttl) { m.set(k, { v: String(v), exp: ttl ? Date.now() + ttl * 1000 : 0 }); }, async del(k) { m.delete(k); } };
}
export function kvStore(kv) {
  return { get: k => kv.get(k), put: (k, v, ttl) => kv.put(k, String(v), ttl ? { expirationTtl: Math.max(60, ttl) } : undefined), del: k => kv.delete(k) };
}
const MEM = memStore();
export const storeOf = env => (env && env.STATE ? kvStore(env.STATE) : MEM);
export const dayKey = now => new Date(now * 1000).toISOString().slice(0, 10);
