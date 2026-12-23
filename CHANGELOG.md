# Changelog

Notable changes to the AtomicMarket 1.3 maintenance line.

Entry headings keep the `## [X.Y.Z]` form. Each entry opens with a summary
line, then carries the sections defined in `RELEASING.md` on `main`, in that
order.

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
