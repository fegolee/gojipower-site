import { deriveAta } from "./ata.js";

// 从 Worker 里实测（2026-10-10，/api/diag/rpc）：
//   api.mainnet-beta.solana.com  403  "Your IP or provider is blocked from this endpoint"
//   solana-rpc.publicnode.com    200  可用，约 220ms        ← 唯一能用的
//   drpc 400（免费不含此链）/ ankr 403（要 key）/ onfinality 429 / omniatech 429
// 所以 publicnode 排第一。SOLANA_RPC 环境变量可以覆盖（例如将来上 Helius）。
const DEFAULT_RPCS = ["https://solana-rpc.publicnode.com"];

export const MINT = "DYCLLejhtfyCDUY8ygBx7YuwfcdaRzLo7nHHVGdApump";
export const TOKEN_DECIMALS = 6;
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const COLLECTION = "5znqnBGEnEFJB11YsAVN85uPShfu6vXd5Egx9GKoTo58";

function endpoints(env) {
  return env && env.SOLANA_RPC ? [env.SOLANA_RPC, ...DEFAULT_RPCS] : DEFAULT_RPCS;
}

async function rpc(method, params, urls, timeoutMs = 1200) {
  let lastErr;
  for (const url of urls) {
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await r.json();
      // 「拿到了一个 JSON」和「拿到了答案」是两件事：403 与 -32602 的响应体一样能解析。
      if (!r.ok || !j || j.result === undefined || j.error) { lastErr = new Error(j?.error?.message || `${url}: no result`); continue; }
      return j.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error("all RPC endpoints failed");
}

// Read all directly owned accounts of the exact mint when the public mainnet
// endpoint permits indexed access. Publicnode may reject owner indexes (403);
// keep the existing canonical ATA fallback. The fallback may conservatively
// undercount non-ATA holdings; expose the source so callers can distinguish.
const PUBLIC_OWNER_RPC = "https://api.mainnet-beta.solana.com";
function rawToken(value, address) {
  const info = value?.data?.parsed?.info;
  const amt = info?.tokenAmount;
  if (value?.owner !== TOKEN_PROGRAM || info?.mint !== MINT ||
      info?.owner !== address || !["initialized", "frozen"].includes(info?.state) ||
      amt?.decimals !== TOKEN_DECIMALS || typeof amt?.amount !== "string" ||
      !/^(0|[1-9][0-9]{0,19})$/.test(amt.amount) ||
      BigInt(amt.amount) > 18446744073709551615n) {
    throw new Error("invalid GOJIPOWER token account");
  }
  return info.state === "initialized" ? BigInt(amt.amount) : 0n;
}

function balanceResult(raw, exists, source) {
  return { amount: Number(raw) / 10 ** TOKEN_DECIMALS, raw: raw.toString(), exists, source };
}

export async function tokenBalance(address, env) {
  try {
    const res = await rpc("getTokenAccountsByOwner",
      [address, { mint: MINT }, { encoding: "jsonParsed", commitment: "finalized" }],
      [PUBLIC_OWNER_RPC], 900);
    if (!Array.isArray(res?.value) || res.value.length > 256) throw new Error("invalid token account list");
    const seen = new Set();
    let sum = 0n;
    for (const item of res.value) {
      if (typeof item?.pubkey !== "string" || seen.has(item.pubkey)) throw new Error("duplicate or invalid token account");
      seen.add(item.pubkey);
      sum += rawToken(item.account, address);
    }
    return balanceResult(sum, res.value.length > 0, "owner-index");
  } catch {
    // The existing canonical ATA read remains a conservative lower bound if
    // the owner-index request fails. No other account is ever assumed owned.
  }
  const { address: ata } = await deriveAta(address, MINT);
  const res = await rpc("getAccountInfo", [ata, { encoding: "jsonParsed", commitment: "finalized" }], endpoints(env), 900);
  // Only an explicit null is zero; malformed or missing RPC data is unknown.
  if (res?.value === null) return balanceResult(0n, false, "associated-account");
  return balanceResult(rawToken(res?.value, address), true, "associated-account");
}

// Genesis NFT 是 Metaplex Core 资产，不是 SPL token，按 owner 列出来需要 DAS 索引，
// 公共 RPC 不提供。没有 DAS_RPC 时返回 held: null 而不是 false ——
// 「查不到」不等于「没有」。
export async function holdsGenesisNft(address, env) {
  const das = env && env.DAS_RPC;
  if (!das) return { held: null, reason: "no-das-endpoint" };
  // DAS 的 params 是**对象**，不是数组 —— 普通 JSON-RPC 方法是数组，这一族不是。
  const res = await rpc("getAssetsByOwner", { ownerAddress: address, page: 1, limit: 1000 }, [das]);
  const items = (res && res.items) || [];
  const mine = items.filter((it) => {
    if ((it?.grouping || []).some((g) => g.group_key === "collection" && g.group_value === COLLECTION)) return true;
    // 不同索引器对 Core 资产的字段不完全一致，留一条回退，但只认明确等于本集合的。
    return it?.collection === COLLECTION || it?.collection?.key === COLLECTION;
  });
  // 带上资产地址：Core 资产的持有人可以用免费的 getAccountInfo 单独复核，
  // 所以这个答案是可以被独立验证的，不必只靠索引器自己说。
  return { held: mine.length > 0, count: mine.length, assets: mine.map((a) => a.id).slice(0, 10) };
}

// 单价。**两个源并行，拿不到就抛。**
//
// 这个函数原先只打 DexScreener，而且「失败就 return null」。两件事叠起来
// 造成了一个 2026-12-12 才发现的、一直在挡人的故障：
//
//   · DexScreener 把这个 mint 整个丢了 —— `/latest/dex/tokens/<mint>` 回的是
//     **HTTP 200** + `{"schemaVersion":"1.0.0","pairs":null}`（38 字节），
//     `/latest/dex/search` 也是 0 条。不是限流、不是 UA（不带 UA 今天照样 200），
//     所以任何「换 UA / 加重试」的修法都治不了。
//   · 而 return null 不抛，于是 gate.js 里的 `Promise.allSettled` 认为它成功了，
//     `readFailed` 一个字都没有。端点于是报告「什么都没失败」，同时
//     `by.token` 恒为 null —— 而 null 的意思是「判不了」，不是「没达标」。
//
//   后果不是显示错数字：按 Beagle 的 room gate 契约，读不到走 onError 且**默认 deny**，
//   所以**只凭代币达标、不持 Genesis NFT 的人会被挡在门外**，理由还显示成「稍后再试」。
//
// 所以这里改两点，缺一不可：
//   ① 两个源。Jupiter 排第一，因为 2026-12-12 实测只有它有数
//     （usdPrice 0.00087418…、liquidity 29908）；DexScreener 留着当第二源，
//     它将来可能把这个对重新收录，而两个源也正好满足本项目
//     「『查不到/为零』必须在第二个来源复核」那条规矩。
//   ② **拿不到就抛**，并把两个源各自的原因都带上，让 readFailed 能说出是谁坏了。
//      「悄悄返回 null」是这次故障里真正危险的那一半。
//
// 并行而不是串行，是因为 Beagle 调我们的预算只有 **3 秒**（他们 2026-10-22 给的契约：
// 3s 超时 / 64KB / 不跟重定向）。两个源各 1.5 秒上限并行，最坏约 1.5 秒而不是 3 秒。
const PRICE_TIMEOUT_MS = 1500;

async function priceFromJupiter() {
  const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${MINT}`, {
    headers: { "user-agent": "gojipower-site/1.0" },
    signal: AbortSignal.timeout(PRICE_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`jupiter: HTTP ${r.status}`);
  const j = await r.json();
  const p = j?.[MINT]?.usdPrice;
  // 「拿到了一个 JSON」和「拿到了答案」是两件事 —— 这是本项目反复踩的那一类。
  if (typeof p !== "number" || !(p > 0)) throw new Error("jupiter: no usdPrice for this mint");
  return p;
}

async function priceFromDexScreener() {
  const r = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${MINT}`, {
    headers: { "user-agent": "gojipower-site/1.0" },
    signal: AbortSignal.timeout(PRICE_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`dexscreener: HTTP ${r.status}`);
  const j = await r.json();
  const p = j?.pairs?.[0]?.priceUsd;
  // pairs:null 配 HTTP 200 就是这次故障的源头，所以这里必须抛而不是 return null。
  if (p == null || !(Number(p) > 0)) throw new Error("dexscreener: no pair for this mint (pairs:null)");
  return Number(p);
}

export async function priceUsd() {
  const sources = [["jupiter", priceFromJupiter], ["dexscreener", priceFromDexScreener]];
  const settled = await Promise.allSettled(sources.map(([, f]) => f()));
  for (let i = 0; i < settled.length; i++) {
    if (settled[i].status === "fulfilled") return settled[i].value;
  }
  const why = settled
    .map((r, i) => `${sources[i][0]}: ${String((r.reason && r.reason.message) || r.reason).slice(0, 80)}`)
    .join("; ");
  throw new Error(`no price source answered — ${why}`);
}
