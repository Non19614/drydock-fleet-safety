export const API_BASE: string = (
  import.meta.env.VITE_API_BASE?.trim() ||
  (import.meta.env.DEV ? "http://127.0.0.1:3085" : "https://drydock-fleet-safety.onrender.com")
).replace(/\/$/, "");

export const EXPLORER_TX = "https://stellar.expert/explorer/testnet/tx/";
export const EXPLORER_CONTRACT = "https://stellar.expert/explorer/testnet/contract/";
export const HORIZON_TX = "https://horizon-testnet.stellar.org/transactions/";
export const HORIZON_ACCOUNT = "https://horizon-testnet.stellar.org/accounts/";
export const REPO_URL = "https://github.com/Non19614/drydock-fleet-safety";
export const REPO_BLOB = `${REPO_URL}/blob/main/`;
export const MAX_WASM_BYTES = 64 * 1024;
