# Changelog

Notable changes to the AtomicMarket 1.3 maintenance line.

Entry headings keep the `## [X.Y.Z]` form. Each entry opens with a summary
line, then carries the sections defined in `RELEASING.md` on `main`, in that
order.

## [1.3.6]

Security fix for 1.3 deployments from `v1.3.3` on: `acceptbuyo` could release an NFT that the contract held for an auction.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `9b1a40cc0203bcfbdfa24cebfcedb78a4eb1a5d816c2b7bf2cc8169801a972e6` |
| `atomicmarket.abi` | `1f3120b3f7e4c7884b26b87f220c5738237450d93bc6e5ce4058dbaa81907285` |

- Affected: `v1.3.3`, `v1.3.3-xpr`, `v1.3.4` and `v1.3.5`. The 2.x releases are not affected. No configuration setting on an affected version closes the defect.
- The wasm sha256 equals the on-chain code hash, so `get_code_hash` confirms which bytes are running. The attached `SHA256SUMS` carries the same two values.
- The ABI is byte-identical to `v1.3.5`, with 45 actions and 10 tables. Wallets, indexers and SDKs that work with `v1.3.5` need no change.
- Against `v1.3.3-xpr` the ABI is additive: it adds the actions `freezetoken`, `refundbal`, `updconftoken` and `deldelphi` and the table `frozentokens`. No existing action or table changes shape.
- The deploy is a `setcode` plus `setabi`, with no migration step. Existing sales, auctions, buyoffers, template buyoffers and balances keep working, bundles included.
- The contract account needs about 3 KB more RAM than with `v1.3.5`, and about 173 KB more than with `v1.3.3-xpr`.
- `setversion` takes `1.3.6`. The action is optional for the fix and updates only the version in the `config` table.
- A chain that moves from `v1.3.3-xpr` also receives the changes of 1.3.4 and 1.3.5. The stricter delphioracle checks and the positive seller payout check in 1.3.5 can reject a purchase that `v1.3.3-xpr` accepted, so read both entries before the deploy.

### Bug fixes

- `acceptbuyo` requires the AtomicAssets offer to contain all assets of the buyoffer and no others. The previous comparison did not check that both lists had the same length, so an offer with fewer assets could pass. The contract then sent the buyer every asset of the buyoffer, and took a missing one from its own holdings when that NFT was in custody for an auction. The auction's highest bidder could then no longer claim the NFT. `507e47c`
- `acceptbuyo` rejects an `expected_asset_ids` list whose length differs from the buyoffer. A longer list could pass before. `507e47c`
- `assertsale` and `assertauct` reject an `asset_ids_to_assert` list whose length differs from the listing. An empty or partial list could pass before, so a transaction that relied on the assertion did not confirm the full contents of a bundle. `507e47c`
- All four comparisons still accept the same assets in any order, and the error messages are unchanged. `507e47c`

### Other changes

- Regression tests cover shorter, longer, empty and reordered lists for the three actions, and an offer that omits an NFT held for an auction with a bid. `507e47c`

## [1.3.5]

Delphioracle pair removal and settlement validation, template buyoffer self-fulfillment guard, marketplace lookup validation, and positive seller payout enforcement.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `879f3487949ba4641f07fd2ff64be9aca7fd0a005e7272f31470c21d5c3c3986` |
| `atomicmarket.abi` | `1f3120b3f7e4c7884b26b87f220c5738237450d93bc6e5ce4058dbaa81907285` |

- The wasm sha256 equals the on-chain code hash, so `get_code_hash` confirms which bytes are running. The attached `SHA256SUMS` carries the same two values.
- The ABI is additive against `v1.3.4`: nothing is removed and no existing struct changes shape. The published ABI is the legacy-compat build (`uint8[]`) at `eosio::abi/1.2`.
- The final surface is 45 actions and 10 tables. No tables are added or modified.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing sales, auctions, buyoffers, and template buyoffers keep working.
- `setversion` takes `1.3.5`.

### Features

- `deldelphi(listing_symbol, settlement_symbol)` removes a configured pair from `config.supported_symbol_pairs` under contract authority.

### Bug fixes

- Delphioracle settlement requires `intended_delphi_median > 0`, verifies that the matched datapoint timestamp is within 600 seconds of the current block time and not in the future, requires an active `delphioracle::pairs` row, uses signed arithmetic for the decimal-place exponent, and verifies that the calculated settlement amount is finite and within valid `asset` bounds.
- `fulfilltbuyo` rejects fulfilling a template buyoffer when `seller == buyer`.
- `internal_payout_sale` validates maker and taker marketplace rows with `require_find` and enforces a positive seller payout (`seller_cut_quantity.amount > 0`).

## [1.3.4]

Safe in-place updates of a configured token's contract account through deposit freeze, per-account balance refund, and zero-balance verification, plus a self-migration guard on `migratebal`.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `4a2054f8e8efcf890ae3faedbd9299cb7d7e59bd8400695c656c9be084534bb5` |
| `atomicmarket.abi` | `d89fbb9bb04dada41ccb4eda280fdc71f2fc5a0177b912c48b45308ecca85d95` |

- The wasm sha256 equals the on-chain code hash, so `get_code_hash` confirms which bytes are running. The attached `SHA256SUMS` carries the same two values.
- The ABI is additive against `v1.3.3-xpr`: nothing is removed and no existing struct changes shape. The published ABI is the legacy-compat build (`uint8[]`) at `eosio::abi/1.2`.
- The final surface is 44 actions and 10 tables. The existing tables keep their layout, and the added table is `frozentokens`.
- The deploy is a `setcode` plus `setabi`. On-chain state is preserved, and existing sales, auctions, buyoffers, and template buyoffers keep working.
- `setversion` takes `1.3.4`.

### Features

- `freezetoken(token_symbol, frozen)` inserts or removes a token symbol in `frozentokens` (keyed by `token_symbol.raw()`) and rejects incoming token deposits while frozen, closing the window for concurrent deposits or external token-contract mutation during a migration. `139f81c`
- `refundbal(owner, token_symbol)` returns an account's stored market balance for `token_symbol` directly to `owner` through the standard `"AtomicMarket Withdrawal"` transfer path so remaining holders can be drained before a token-contract swap. `139f81c`
- `updconftoken(token_contract, token_symbol)` updates an existing entry in `config.supported_tokens` in place after requiring that `token_symbol` is frozen, that both the old and new token contracts declare `token_symbol` with exact precision in their `stat` tables, and that the contract's `accounts` balance on the old token contract is absent or zero with exact symbol match, then unfreezes `token_symbol`. `139f81c`

### Bug fixes

- `migratebal(from, to)` rejects `from == to`, which would otherwise merge a balance onto the same row it then erases. `139f81c`

## [1.3.3]

Maintenance baseline on the 1.3 line carrying runtime default marketplace redirection and balance migration.

### Upgrading

| Asset | sha256 |
| --- | --- |
| `atomicmarket.wasm` | `6997b5233e3162fd2e9203f9a00aefe0dde42ed8cc960f59930eb60794132754` |
| `atomicmarket.abi` | `240325a4fc46ca962ba001c7be487f54ba231520501f8187ef3ee38d25952058` |

- The wasm sha256 equals the on-chain code hash, so `get_code_hash` confirms which bytes are running. The attached `SHA256SUMS` carries the same two values.
- The ABI is additive against upstream `v1.3.3` with 41 actions and 9 tables (`setdefmktcr` and `migratebal` added). Existing table layouts are unchanged.
- `setversion` takes `1.3.3`.

### Features

- `setdefmktcr(new_creator)` redirects the empty-name default marketplace's fee recipient at runtime, and `migratebal(from, to)` moves accumulated balances between accounts. `8966e85`
