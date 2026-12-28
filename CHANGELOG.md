# Changelog

Notable changes to the AtomicMarket contract. This file starts at 2.0.0; the
releases published before it live in
[GitHub Releases](https://github.com/atomicassets/atomicmarket-contract/releases).

Entry headings keep the `## [X.Y.Z] - YYYY-MM-DD` form. Each entry opens with a
summary line, then carries the sections that `RELEASING.md` defines, in that
order; the entry is the editorial text of the version's GitHub Release. This
project follows semantic versioning.

## [2.2.1]

Author-first royalty recipient configuration with same-symbol settlement RAM protection.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `5a0888d50bfdffbf739121549ede9849726c73692d722332a4b3b100c2b5895d` |
| `atomicmarket.abi` | `7442d0e324a2babcbc5cc1f4d31caf63115996b3c9be7f137254986654d4a77b` |

- To check a `setabi` action in a proposal, compare its ABI hash with `d2d09a04adffb8a412572d3b9874972f5e87b663bfe1eeb7113d3195f2e74f91`. This is the sha256 of the packed binary ABI that the chain stores, and `get_raw_abi` returns it as `abi_hash`. The `atomicmarket.abi` row above is the hash of the JSON file and does not match it.
- The ABI action and table schemas are unchanged from v2.2.0 (57 actions and 14 tables). Ricardian contract text updates change the `atomicmarket.abi` sha256.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing sales, auctions, buyoffers, template buyoffers, and `royrecips` registrations keep working.
- `setversion` takes `2.2.1`.

### Other changes

- Allow collection authors to configure non-author royalty recipients in `setroyalconf`, `settemplroy`, and `setattrroy` before those accounts call `regroyrecv`. Settlement enforces zero contract-paid RAM growth for unregistered recipients by requiring either a `royrecips` row or an existing `balances` entry for the settlement token symbol, routing ineligible shares to the collection author via `logroydust`. (#26)

## [2.2.0]

Royalty recipient opt-in registration, delphioracle pair removal and settlement validation, template buyoffer self-fulfillment guard, and legacy bundle auction refund decoupling.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `245e20be0e0cf5f505810447434da36b7b72200e8af72a3b3e570dcfe98a9e9e` |
| `atomicmarket.abi` | `d0f3f0576db98815d816389472ed94410fc24a3c9c36967243d31067365e6d0d` |

- The ABI is additive against v2.1.0: nothing is removed and no existing struct changes shape. The published ABI is the legacy-compat build (`uint8[]`) at `eosio::abi/1.2`.
- The final surface is 57 actions and 14 tables. Existing tables keep their layout, and the added table is `royrecips`.
- Non-author accounts must call `regroyrecv(owner)` before a collection author can add them to a royalty configuration. At settlement, a configured non-author recipient that has neither a `royrecips` row nor an existing `balances` row falls back to the collection author's share so existing configurations stay settleable.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing sales, auctions, buyoffers, and template buyoffers keep working.
- `setversion` takes `2.2.0`.

### Features

- `regroyrecv(owner)` and `delroyrecv(owner)` manage opt-in royalty recipient registration in the owner-paid `royrecips` table under `require_auth(owner)`. Collection royalty configuration validates that every non-author recipient is registered, and settlement folds unregistered recipients without an existing `balances` row into the collection author's share while keeping `logroyfound`, `logroytempl`, `logroyattr`, and `logroydust` sums exact.
- `deldelphi(listing_symbol, settlement_symbol)` removes a configured pair from `config.supported_symbol_pairs` under contract authority.

### Bug fixes

- Delphioracle settlement requires `intended_delphi_median > 0`, verifies that the matched datapoint timestamp is within 600 seconds of the current block time and not in the future, requires an active `delphioracle::pairs` row, uses signed arithmetic for the decimal-place exponent, and verifies that the calculated settlement amount is finite and within valid `asset` bounds.
- `fulfilltbuyo` rejects fulfilling a template buyoffer when `seller == buyer`.
- Legacy bundle auction dissolution refunds and clears `current_bidder` and `current_bid` without pushing an inline asset transfer to the seller in the same action; returning custodied assets to the seller completes through the permissionless no-bid `cancelauct` path.
- `internal_payout_sale` validates maker and taker marketplace rows with `require_find`.

## [2.1.0]

Safe in-place updates of a configured token's contract account through deposit freeze, per-account balance refund, and zero-balance verification.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `150675131dd00c040843094a265cd4f1894994204dc6c95e49ddc6be4fd1f643` |
| `atomicmarket.abi` | `345c817f39a51b80126e8d7a91c1db908afcb3a71bc602b7d798a288bbe4c9f` |

- The ABI is additive against v2.0.0: nothing is removed and no existing struct changes shape. The published ABI is the legacy-compat build (`uint8[]`) at `eosio::abi/1.2`.
- The final surface is 54 actions and 13 tables. The existing tables keep their layout, and the added table is `frozentokens`.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing sales, auctions, buyoffers, and template buyoffers keep working.
- `setversion` takes `2.1.0`.

### Features

- `freezetoken(token_symbol, frozen)` inserts or removes a token symbol in `frozentokens` (keyed by `token_symbol.raw()`) and rejects incoming token deposits while frozen, closing the window for concurrent deposits or external token-contract mutation during a migration. (#24)
- `refundbal(owner, token_symbol)` returns an account's stored market balance for `token_symbol` directly to `owner` through the standard `"AtomicMarket Withdrawal"` transfer path so remaining holders can be drained before a token-contract swap. (#24)
- `updconftoken(token_contract, token_symbol)` updates an existing entry in `config.supported_tokens` in place after requiring that `token_symbol` is frozen, that both the old and new token contracts declare `token_symbol` with exact precision in their `stat` tables, and that the contract's `accounts` balance on the old token contract is absent or zero with exact symbol match, then unfreezes `token_symbol`. (#24)

## [2.0.0] - 2026-08-03

The AtomicMarket v2 contract: royalty splits, single-asset listings, and a collection fee charged at execution time.

### Breaking changes

- A sale, auction or buyoffer references exactly one asset, and `announcesale`, `announceauct` and `createbuyo` reject more than one. Listing several assets in one transaction covers what bundles were used for, and single-asset rows keep per-asset attribution of the collection fee and the royalty split exact. (#1)
- A pre-v2 row holding more than one asset cancels when it is touched, rather than migrating. `purchasesale` cancels the sale and charges the buyer nothing, a bid or claim on a bundle auction dissolves it with the bid refunded and the assets returned, and `acceptbuyo` refunds the buyer. `cancelsale` and `cancelauct` on a bundle may be called by anyone, and activating a bundle through the `sale` offer memo or the `auction` transfer memo aborts. (#1)
- A partially claimed bundle auction finishes through the normal claim actions, because one side was already served. The collection fee goes to the author in full and no royalty logs are emitted. (#2)
- Settlement reads the collection's `market_fee` live from AtomicAssets at execution time, not the value stored when the listing was created. A fee change by the author, up or down within the 15% cap, applies at once to every existing listing, and the listing row's `collection_fee` is informational only. The buyer always pays the listed price and only the split between seller and collection moves, so a front end shows the live fee at the point of sale. (#3)

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `5016d9560574cce18f511de41d4ba1e81c4d30526c4452f0f70c3e59d64e7ed3` |
| `atomicmarket.abi` | `e1b480faeb6f59f8f474af28677907a25d0d58e455d5a951f2315a87012177a9` |

- The wasm sha256 equals the on-chain code hash, so `get_code_hash` confirms which bytes are running. The attached `SHA256SUMS` carries the same two values.
- The ABI is additive against v1.3.3: nothing is removed and no existing struct changes shape. The published ABI is the legacy-compat build, where `vector<uint8_t>` fields render as `uint8[]`, so a v1 reader keeps working unchanged. The ABI version moves from `eosio::abi/1.1` to `1.2`, and the behavior changes above are not expressed in the ABI at all.
- The final surface is 51 actions and 12 tables. The existing tables (`sales`, `auctions`, `buyoffers`, `tbuyoffers`, `config`, `balances`, `marketplaces`, `bonusfees`, counters) keep their layout, and the added tables are `royaltyconf`, `royaltytemp` and `royaltyattr`.
- Deploy AtomicAssets v2 on the chain first. Settlement reads the AtomicAssets `templates2` table for royalty attribute matching, and the collections row for the live market fee.
- A chain that does not yet run template buyoffers also gains `createtbuyo`, `canceltbuyo`, `fulfilltbuyo`, `lognewtbuyo` and the `tbuyoffers` table with this upgrade.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing single-asset sales, auctions and buyoffers keep working.
- `setversion` takes `2.0.0`.
- These bytes ran on the WAX testnet and jungle4 as rc2, where the on-chain code hash matched the table above. That was the first AtomicMarket v2 deployment on any chain.
- Signers of an msig proposal check the proposal's wasm sha256 against the table above, and its packed ABI against the published `.abi`, because the chain does not validate `setabi` payloads.

### Features

- By default the collection fee goes to the collection author, and an author can instead split it across weighted categories: a global founders list, per-template recipient lists, and attribute rules that match a `(field, value)` on the asset such as `rarity = legendary`. Configuration lives in the new `royaltyconf`, `royaltytemp` and `royaltyattr` tables. (#1)
- Settlement emits `logroyfound`, `logroytempl`, `logroyattr` and `logroydust`, whose amounts sum exactly to the collection fee, so an indexer records the final per-recipient amounts without reimplementing the split. These actions notify no account, so read them from action traces, and a `logroyattr` rule id is never reused. Payouts accrue to balances and are claimed with `withdraw`, and nothing is transferred inline, so a recipient contract cannot block a collection's settlements. (#1)
- `setdefmktcr` redirects the empty-name default marketplace's fee recipient at runtime, and `migratebal` merges accumulated balances, so one binary runs on a chain where the seeded `fees.atomic` account does not exist. `migratebal` rejects `from == to`, which would otherwise double a balance. (#7)
- Tables are constructed lazily per action, the config singleton is deserialized at most once per action, the AtomicAssets collections row is read through a size-capped partial read that takes only the author and the market fee, and notification handlers bind with `[[eosio::on_notify]]`. (#1)

### Bug fixes

- `assertsale`, `assertauct` and `acceptbuyo` compare asset lists with the four-iterator `std::is_permutation`, which checks the lengths and cannot read past the shorter list. `6da1ed7`
- Settlement re-asserts the execution-time fee between 0 and 15 percent, because a negative double cast to `uint64_t` is undefined behavior, and `acceptbuyo` and `fulfilltbuyo` check the AtomicAssets offers table before reading its last row. `2b0338f`

### Other changes

- `setmarketfee` and `addbonusfee` reject a fee configuration whose fees plus the maximum collection fee exceed the sale price, and `internal_payout_sale` asserts a positive seller payout as the runtime backstop. (#4)
- Custodial rentals are not part of v2. The implementation is preserved on the [`archive/v2-custodial-rentals`](https://github.com/atomicassets/atomicmarket-contract/tree/archive/v2-custodial-rentals) branch. (#13)
