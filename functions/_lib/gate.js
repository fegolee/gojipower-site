import { tokenBalance, MINT, TOKEN_DECIMALS } from "./solana.js";

// 2027-01-01: owner-approved holding requirement, replacing the dollar/NFT gate.
// One immutable minimum in whole tokens; comparisons use raw SPL integer units.
export const THRESHOLD_TOKENS = 1000;
const MIN_RAW = BigInt(THRESHOLD_TOKENS) * 10n ** BigInt(TOKEN_DECIMALS);
// Version cache keys so results evaluated under the old NFT/USD policy never unlock content.
export const gateCacheKey = (address) => `gate:token-v2:${address}`;

export const gateSpec = () => ({
  mint: MINT,
  decimals: TOKEN_DECIMALS,
  thresholdTokens: THRESHOLD_TOKENS,
  thresholdRaw: MIN_RAW.toString(),
  thresholdUnit: "GOJIPOWER",
  nftEligible: false,
  rules: [{ id: "token", test: "GOJIPOWER raw token balance >= thresholdRaw" }],
  combine: "all",
  note: "Public chain data. Anyone can read the same chain and get the same answer; " +
        "this endpoint only saves implementing it. The chain is the source of truth, not us. " +
        "All directly owned initialized token accounts are counted when public owner indexing works; otherwise only the associated account is read, a conservative lower bound. " +
        "Genesis NFT eligibility is paused. USD value is not an eligibility criterion.",
});

export async function evaluate(address, env) {
  let balance = null, readFailed = null;
  try { balance = await tokenBalance(address, env); }
  catch { readFailed = [{ read: "balance", error: "finalized GOJIPOWER balance unavailable or invalid" }]; }
  const meets = balance === null ? null : BigInt(balance.raw) >= MIN_RAW;
  return {
    address,
    meets,
    by: { token: meets, nft: false },
    balance: balance ? balance.amount : null,
    balanceRaw: balance ? balance.raw : null,
    exists: balance ? balance.exists : null,
    balanceSource: balance ? balance.source : null,
    thresholdTokens: THRESHOLD_TOKENS,
    thresholdUnit: "GOJIPOWER",
    nftEligible: false,
    nft: { held: null, reason: "eligibility-paused" },
    readFailed,
    asOf: new Date().toISOString(),
  };
}
