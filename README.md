# gojipower.xyz

The site is a single static `index.html` — no build step, no dependencies, no backend.
Market and chain figures are read live in the browser from DexScreener and a public
Solana RPC; anything that cannot be read live carries the date it was read and a link
to its source.

**This history is part of what the site claims.** Section 02 publishes a bar the
strategy must clear before anything is sold, and states that any change to it is
logged with its date, its reason, and how far the strategy was from clearing it at
that moment. A public commit history is what makes that checkable rather than merely
asserted — including for changes nobody announced.

## Research gate policy (2027-01-01)

Briefs uses a wallet-signature session and finalized on-chain holdings of at least
**1,000 original GOJIPOWER** (mint `DYCLLejhtfyCDUY8ygBx7YuwfcdaRzLo7nHHVGdApump`,
6 decimals, raw threshold `1000000000`). This replaces the former USD-value or
Genesis NFT option; NFT eligibility is temporarily paused. Ownership of existing
NFTs and separate holder perks are unchanged. No payment, transfer or staking is
required. The same server rule is used for gated feed reads, subscription, and
subscriber re-checks. The public API publishes the rule at `/api/gate`.

The free Solana mainnet owner index is attempted with a bounded timeout and
counts directly owned initialized accounts for the exact mint; if unavailable,
the existing verified associated token account is a conservative lower bound.
A non-associated-only holding may therefore not qualify while that index is
unavailable. Neither USD prices nor NFT holdings are read by this gate, and
unreadable holdings never unlock gated Briefs. Stocks and Club verify their own
wallet independently under the same 1,000-token minimum.

Policy change log: 2027-01-01, owner instruction to unify research gates with
Club and temporarily pause NFT eligibility; the former policy remains in Git
history. Existing subscriptions and authentication records are retained.

## Deploy

Cloudflare Pages, build command: none, output directory: `/`.

## Local

Open `index.html` in a browser. There is nothing to install.
