# Name and domain shortlist

Checked on **2026-12-22**. No domain or handle was bought. Nothing was registered.

## How this was checked

- **.com** and **.xyz**: RDAP registry lookups (`rdap.verisign.com/com/v1` for .com,
  `rdap.centralnic.com/xyz` for .xyz). HTTP 404 means no registration record was found
  at check time (looks free). HTTP 200 means registered (taken). This is a registry
  check, not a purchase quote.
- **GitHub**: `api.github.com/users/<name>`. 404 = free, 200 = taken.
- **Farcaster**: `fnames.farcaster.xyz/transfers/current?name=<name>`. 404 = free,
  200 = taken.
- **X**: **not checked automatically.** X blocks public profile checks (x.com returns
  the same login shell for every handle and the public lookup endpoints need a key).
  Open `https://x.com/<name>` in a browser: a profile means taken; "This account
  doesn't exist" means the handle is likely free (X may still hold suspended or
  reserved names). The table shows `?` for X for this reason.

Domains and handles change daily. Check again in a browser before you pay for anything.

## Table

| Name | .com | .xyz | X | GitHub | Farcaster | Short note |
| --- | --- | --- | --- | --- | --- | --- |
| **Kinder** | taken | taken | ? | taken | taken | Working name. Warm and short. Crowded: other crypto/tech accounts use similar names. |
| **Giveback** | taken | taken | ? | taken | free | Clearest plain English. Generic word, so domains and GitHub are gone. |
| **RefundFi** | **free** | **free** | ? | **free** | **free** | Every channel checked here is free. "Fi" is a little jargon. |
| **LiquidBack** | taken | taken | ? | free | free | Mixes "liquidate" and "back". Harder to say. |
| **DebtBack** | taken | taken | ? | free | free | Plain meaning. .com and .xyz are taken. |
| **HalfBack** | taken | taken | ? | taken | free | Sports term. .com, .xyz and GitHub are taken. |
| **BorrowBack** | taken | free | ? | free | free | Says who gets the money. A bit long. |
| **PenaltyBack** | taken | free | ? | free | free | Says what comes back. The longest of the list. |

## Top two (short opinion)

1. **RefundFi** - the only name on the list with .com, .xyz, GitHub and Farcaster all
   free at check time. The meaning is clear in a word: a refund, in finance. The "Fi"
   ending is common in crypto and can sound like jargon to a normal person, but it is
   easy to explain once: "refund for DeFi borrowers".
2. **Giveback** - the easiest name to say and the most human. "We give part of the
   liquidation profit back." The problem is cost: .com, .xyz and GitHub are taken, so
   the brand would have to live at a longer domain (for example `giveback.xyz` is also
   taken; try `usegiveback.com` or `getgiveback.xyz`). Farcaster is free.

**Top pick: RefundFi** (cheapest path: no need to buy a premium domain, all checked
handles are free), with **Giveback** as the friendlier fallback if the owner finds a
good longer domain.

**Do not rename yet.** The working name stays Kinder until the owner finishes the
name check (trademark search, X check, quick web search). Renaming is small in code:
change `projectName` in `config/owner.config.json`, rebuild, and replace the name in
`marketing/` drafts. The main cost is the domain and handles, not the code.
