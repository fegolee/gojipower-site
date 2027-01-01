// 跑法：node test/auth.mjs（需要 Node 20+，无依赖）
const B = new URL("../functions", import.meta.url).pathname;
const { onRequestGet: nonceGet } = await import(`${B}/api/auth/nonce.js`);
const { onRequestPost: walletPost } = await import(`${B}/api/auth/wallet.js`);
const { onRequestGet: sessionGet } = await import(`${B}/api/auth/session.js`);
const { b58encode } = await import(`${B}/_lib/b58.js`);

// 最小 KV 替身：put/get/delete + TTL
const store = new Map();
const KV = {
  async put(k, v, o) { store.set(k, { v, exp: o?.expirationTtl ? Date.now() + o.expirationTtl * 1000 : null }); },
  async get(k) { const e = store.get(k); if (!e) return null; if (e.exp && Date.now() > e.exp) { store.delete(k); return null; } return e.v; },
  async delete(k) { store.delete(k); },
};
const env = { GOJI_KV: KV, SESSION_SECRET: "test-secret-not-the-real-one" };
const ORIGIN = "https://gojipower.xyz";
const PREFIX = "beagle-meet-wallet";
const enc = new TextEncoder();
// Offline fixture: signed-in wallet holds no original tokens.
globalThis.fetch = async (_url, opts) => {
  const {method,params}=JSON.parse(opts.body);
  if (method !== "getTokenAccountsByOwner" || params[2].commitment !== "finalized") throw new Error("unexpected RPC");
  if (params[0] === "hsXgR17RR3NFD4gSBCSbUR6S31QQVdDwLmh3VbhuEDe") {
    return Response.json({result:{value:[{pubkey:"fixture",account:{owner:"TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",data:{parsed:{info:{owner:params[0],mint:params[1].mint,state:"initialized",tokenAmount:{amount:"1000000000",decimals:6}}}}}}]}});
  }
  return Response.json({result:{value:[]}});
};
const req = (headers = {}) => new Request("https://gojipower.xyz/x", { headers });

let pass = 0, fail = 0;
const t = (name, ok, extra = "") => { ok ? pass++ : fail++; console.log(`${ok ? "  ok  " : "FAIL  "}${name}${extra ? "  — " + extra : ""}`); };

// 造一个 Solana 风格的 Ed25519 钱包
const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
const address = b58encode(pubRaw);
const signMsg = async (m) => b58encode(new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, enc.encode(m))));

console.log("测试钱包:", address, `(${address.length} 字符)\n`);

// 1. 发 nonce
const n1 = await (await nonceGet({ env })).json();
t("nonce 端点返回 nonce", n1.ok && typeof n1.nonce === "string" && n1.nonce.length === 64, `len=${n1.nonce?.length} ttl=${n1.expiresIn}`);

// 2. 正常登录
const sig1 = await signMsg(`${PREFIX}\n${ORIGIN}\n${n1.nonce}`);
const r1 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n1.nonce, sig: sig1 }) }), env });
const j1 = await r1.json();
t("正确签名 → 200", r1.status === 200 && j1.ok === true, `status=${r1.status} ${j1.code || ""}`);
t("返回钱包地址", j1.wallet === address);
t("读到链上余额", j1.balance === 0);
t("门槛 1000，空余额不达标", j1.thresholdTokens === 1000 && j1.meets === false);
t("NFT 资格暂停且不查询", j1.nft?.reason === "eligibility-paused" && j1.nftEligible === false);
t("网页钱包提示需要补 Beagle 登录", j1.needsBeagleSignIn === true);
const setCookie = r1.headers.get("set-cookie") || "";
t("下发 HttpOnly+Secure+SameSite 会话", /HttpOnly/.test(setCookie) && /Secure/.test(setCookie) && /SameSite=Lax/.test(setCookie));

// 3. 同一个 nonce 重放
const r2 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n1.nonce, sig: sig1 }) }), env });
t("nonce 重放 → 401 bad-nonce", r2.status === 401 && (await r2.json()).code === "bad-nonce");

// 4. 签了别的 origin
const n2 = (await (await nonceGet({ env })).json()).nonce;
const sigEvil = await signMsg(`${PREFIX}\nhttps://evil.example\n${n2}`);
const r3 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n2, sig: sigEvil }) }), env });
t("错误 origin → 401", r3.status === 401 && (await r3.json()).code === "bad-signature");

// 5. body 里塞一个假 origin 想绕过（服务端写死，应无效）
const n3 = (await (await nonceGet({ env })).json()).nonce;
const sigEvil2 = await signMsg(`${PREFIX}\nhttps://evil.example\n${n3}`);
const r4 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n3, sig: sigEvil2, origin: "https://evil.example" }) }), env });
t("body 里传 origin 无法覆盖服务端写死的 → 401", r4.status === 401);

// 6. 错误前缀
const n4 = (await (await nonceGet({ env })).json()).nonce;
const sigPrefix = await signMsg(`decent-auth\n${ORIGIN}\n${n4}`);
const r5 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n4, sig: sigPrefix }) }), env });
t("错误 prefix（decent-auth 当钱包门用）→ 401", r5.status === 401);

// 7. 未知 nonce
const r6 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: "never-issued", sig: sig1 }) }), env });
t("伪造 nonce → 401", r6.status === 401);

// 8. 以太坊明确拒绝
const r7 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "ethereum", address, nonce: "x", sig: "y" }) }), env });
t("walletType=ethereum → 400 明确拒绝", r7.status === 400 && (await r7.json()).code === "unsupported-wallet");

// 9. 字段名写成 signature（文档里的错名）应当被拒
const n5 = (await (await nonceGet({ env })).json()).nonce;
const r8 = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: n5, signature: await signMsg(`${PREFIX}\n${ORIGIN}\n${n5}`) }) }), env });
t("用 signature 而非 sig → 400 缺字段", r8.status === 400 && (await r8.json()).code === "missing-fields");

// 10. 会话 cookie 能被读回
const token = setCookie.split(";")[0].split("=")[1];
const s1 = await (await sessionGet({ request: req({ cookie: `goji_session=${token}` }), env })).json();
t("会话 cookie 验得过", s1.signedIn === true && s1.wallet === address, `proven=${JSON.stringify(s1.proven)}`);

// 11. 篡改会话
const s2 = await (await sessionGet({ request: req({ cookie: `goji_session=${token.slice(0, -4)}AAAA` }), env })).json();
t("篡改会话 → 未登录", s2.signedIn === false);

// 12. 无 cookie
const s3 = await (await sessionGet({ request: req(), env })).json();
t("无 cookie → 未登录", s3.signedIn === false);

// 13. 把 GOJI_KV 配成文本变量（面板上最容易点错的那一步）
const { onRequestGet: nonceGet2 } = await import(`${B}/api/auth/nonce.js`);
const rCfg = await nonceGet2({ env: { GOJI_KV: "some-namespace-id", SESSION_SECRET: "x" } });
const jCfg = await rCfg.json();
t("GOJI_KV 填成文本 → 503 并说清原因，不是 500", rCfg.status === 503 && /not a KV namespace binding/.test(jCfg.message));

// 14. 完全没配
const rCfg2 = await nonceGet2({ env: {} });
t("完全没配 → 503", rCfg2.status === 503);

// 15-17. 直读路径：用已知持仓的地址验证 ATA 推导 + getAccountInfo 真的读得出非零余额。
// 测试钱包余额是 0，光靠它证明不了读取是对的 —— 0 也可能是读失败的伪装。
const { tokenBalance } = await import(`${B}/_lib/solana.js`);
const { deriveAta } = await import(`${B}/_lib/ata.js`);

const KNOWN_OWNER = "hsXgR17RR3NFD4gSBCSbUR6S31QQVdDwLmh3VbhuEDe";   // NFT 金库
const KNOWN_ATA = "G7RymqGpUhoG7UbfRdBs8hQw9Tp4ZZVuUoh8tz3Pck6Q";     // 链上查到的实际地址
const d = await deriveAta(KNOWN_OWNER, "DYCLLejhtfyCDUY8ygBx7YuwfcdaRzLo7nHHVGdApump");
t("ATA 推导命中链上实际地址（bump 不是 255，曲线判断确实在起作用）", d.address === KNOWN_ATA, `bump=${d.bump}`);

const known = await tokenBalance(KNOWN_OWNER, {});
t("已知持仓地址读出非零余额", known.amount > 0 && known.exists === true, `amount=${known.amount}`);

// 一个确定没有这个代币的地址：系统程序。应当是「存在地读出 0」，不是报错。
const none = await tokenBalance("11111111111111111111111111111111", {});
t("无持仓地址 → 0 且 exists=false（账户不存在≠读取失败）", none.amount === 0 && none.exists === false);

// 18-20. origin 白名单
const nW = (await (await nonceGet({ env })).json()).nonce;
const sigW = await signMsg(`${PREFIX}\nhttps://www.gojipower.xyz\n${nW}`);
const rW = await walletPost({ request: new Request("https://www.gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: nW, sig: sigW }) }), env });
t("从 www 进来、签 www → 200（否则 www 的访客永远登不上）", rW.status === 200);

const nX = (await (await nonceGet({ env })).json()).nonce;
const sigX = await signMsg(`${PREFIX}\nhttps://gojipower-site.pages.dev\n${nX}`);
const rX = await walletPost({ request: new Request("https://gojipower-site.pages.dev/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: nX, sig: sigX }) }), env });
t("非白名单 host（pages.dev）→ 400 bad-origin", rX.status === 400 && (await rX.json()).code === "bad-origin");

const nY = (await (await nonceGet({ env })).json()).nonce;
const sigY = await signMsg(`${PREFIX}\nhttps://gojipower.xyz\n${nY}`);
const rY = await walletPost({ request: new Request("https://www.gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: nY, sig: sigY }) }), env });
t("签 apex 却发到 www → 401（两个 origin 不互通）", rY.status === 401);

// 21-22. vendored 副本必须和 functions/_lib 下的来源一致。
// 浏览器拿不到 functions/ 目录，所以共用模块在 assets/vendor/ 有一份副本；
// 「忘了跑 bump-assets.sh」应该是一个会失败的测试，而不是一个靠记性的约定。
const { readFileSync } = await import("node:fs");
const root = new URL("..", import.meta.url).pathname;
for (const f of ["b58.js", "xeddsa.js"]) {
  const a = readFileSync(root + "functions/_lib/" + f, "utf8");
  const b = readFileSync(root + "assets/vendor/" + f, "utf8");
  t(`assets/vendor/${f} 与 functions/_lib/${f} 一致`, a === b, a === b ? "" : "跑 ./bump-assets.sh");
}

// 23-25. 重连钱包不该丢掉已经链接过的 Beagle 身份。
// 实测踩到：用户在 apex 上链接了 Beagle，换到 www 之后会话里只有钱包门，
// 面板又显示「补上 Beagle 登录」，而「订阅研报」按钮根本不出现。
// 绑定一直在 KV 里，只是登录时没去读。会话按域名分，绑定按钱包存，所以跨域名也该通。
await KV.put(`bind:wallet:${address}`, JSON.stringify({
  decentUserid: "BVuiTvzuNTscma9uFZVy9auMb4doc64X6Qu5eaUNAzkU",
  carrierAddress: "Q5M2Hr7BtLHNz3GV5C3AEXwzBUyA4yaJfc1wJNepxDteG9tvXTaC",
  t: new Date().toISOString(),
}));
const nB = (await (await nonceGet({ env })).json()).nonce;
const sigB = await signMsg(`${PREFIX}\nhttps://gojipower.xyz\n${nB}`);
const rB = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: nB, sig: sigB }) }), env });
const jB = await rB.json();
t("重连钱包恢复已绑定的 Beagle 身份", jB.decentUserid === "BVuiTvzuNTscma9uFZVy9auMb4doc64X6Qu5eaUNAzkU");
t("可达地址一并恢复，needsBeagleSignIn 变 false", !!jB.carrierAddress && jB.needsBeagleSignIn === false);
t("proven 记上两道门", JSON.stringify(jB.proven) === JSON.stringify(["wallet", "decent"]), JSON.stringify(jB.proven));

// 换一个从没绑过的钱包，不应该凭空长出身份
await KV.delete(`bind:wallet:${address}`);
const nC = (await (await nonceGet({ env })).json()).nonce;
const sigC = await signMsg(`${PREFIX}\nhttps://gojipower.xyz\n${nC}`);
const rC = await walletPost({ request: new Request("https://gojipower.xyz/api/auth/wallet", { method: "POST", body: JSON.stringify({ walletType: "solana", address, nonce: nC, sig: sigC }) }), env });
const jC = await rC.json();
t("没绑过就不恢复（不会凭空出现身份）", jC.decentUserid === null && jC.needsBeagleSignIn === true);

// 26-28. 刷新页面（session 端点）也要能补上绑定。
// 这是实测卡住的那一条：只在钱包门修的话，已经登录的人刷新多少次都修不好，
// 因为刷新读的是现有 cookie，而那里面本来就没有身份。
const { sign: signSess } = await import(`${B}/_lib/session.js`);
const nowS = Math.floor(Date.now() / 1000);
const walletOnlyCookie = await signSess(
  { v: 1, wallet: address, proven: ["wallet"], iat: nowS, exp: nowS + 3600 }, env.SESSION_SECRET);

let sNo = await (await sessionGet({ request: req({ cookie: `goji_session=${walletOnlyCookie}` }), env })).json();
t("没有绑定时，session 如实说还需要 Beagle 登录", sNo.needsBeagleSignIn === true && sNo.decentUserid === null);

await KV.put(`bind:wallet:${address}`, JSON.stringify({
  decentUserid: "BVuiTvzuNTscma9uFZVy9auMb4doc64X6Qu5eaUNAzkU",
  carrierAddress: "Q5M2Hr7BtLHNz3GV5C3AEXwzBUyA4yaJfc1wJNepxDteG9tvXTaC",
  t: new Date().toISOString(),
}));
let sYes = await (await sessionGet({ request: req({ cookie: `goji_session=${walletOnlyCookie}` }), env })).json();
t("有绑定时，**仅刷新**就补上可达地址", sYes.needsBeagleSignIn === false && !!sYes.carrierAddress);
t("两道门都记上", JSON.stringify(sYes.proven) === JSON.stringify(["wallet", "decent"]), JSON.stringify(sYes.proven));
await KV.delete(`bind:wallet:${address}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
