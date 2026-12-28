# AtomicMarket V2.0
AtomicMarket is a marketplace to sell and auction [AtomicAssets](https://github.com/pinknetworkx/atomicassets-contract) NFTs. V2.0 builds on the AtomicAssets V2.0 contract.

### [Documentation can be found here.](docs/wiki/Home.md)

(V1 documentation for the upstream contract: [pinknetworkx wiki](https://github.com/pinknetworkx/atomicmarket-contract/wiki))

## Useful links
- API: https://github.com/pinknetworkx/eosio-contract-api
- Live API example: https://wax.api.atomicassets.io/atomicmarket/docs/
- Javascript module: https://www.npmjs.com/package/atomicmarket
- Test cases (using Hydra framework): https://github.com/pinknetworkx/atomicmarket-contract-tests
- Telegram group: https://t.me/atomicassets

## Key Features
	
- **NFTs do not have to be transferred for sales**

	Instead of using transfers, AtomicAssets **offers** are used for sales. These offers are only accepted when someone buys the NFTs for sale. Therefore, sellers keep ownership over their NFTs while they are listed on the AtomicMarket.

- **Royalty splits**

	On top of the collection fee, collection authors can configure how that fee is distributed: globally weighted founder accounts, per-template recipient lists, and attribute-matching rules (e.g. `rarity = legendary`), each with their own weights. Non-author recipients opt in to receiving royalty splits with `regroyrecv` (register royalty recipient) and opt out with `delroyrecv` (delete royalty recipient). The collection fee applied at settlement is always the fee at execution time, so author fee changes, discounts *and* increases, take effect immediately on all existing listings.

- **Single-asset listings**

	Every sale, auction and buyoffer contains exactly one asset (bundle listings were removed in V2.0; legacy bundle listings are cancelled when interacted with). To trade multiple assets at once, create multiple listings within a single transaction.

- **Support for any standard token**

	The AtomicMarket supports adding any number of standard tokens to support. This means that the market is not limited to a chain's core token (e.g. WAX), but instead new tokens can be added, which can then be used to sell and auction NFTs for. Contract administration also includes `freezetoken` to pause incoming deposits for a token during migration, `refundbal` (refund balance) to return a holder's stored balance directly to that account, and `updconftoken` (update configured token) to swap the frozen symbol's token contract once the old contract balance is zero.

- **Delphioracle Sales**

	On top of normal sales for standard tokens, the AtomicMarket contract can also use the [delphioracle](https://github.com/eostitan/delphioracle) to allow selling assets for any symbol which is then converted into an on-chain token at the time of purchase. An example would be listing an NFT for USD, which is then paid in WAX tokens at the exchange rate at the time of the purchase. Contract administration includes `adddelphi` to configure a pair and `deldelphi` (delete delphioracle pair) to remove one.
	
- **Decentralized fee structure**

	There is no central account that receives fees for sales / auctions. Instead, anyone can register as a marketplace and receive fees for the sales / auctions they facilitate. By default, the maker marketplace (facilitating the listing) and the taker marketplace (facilitating the purchase) both receive **1% each** of any sale / auction.
	
- **Collection fees**

	Collections can define a market fee between 0 and 15% in the AtomicAssets contract. This fee is respected by the AtomicMarket and paid to the authors of the collection.

## Releases

Tagged versions are published as GitHub Releases with the `atomicmarket.wasm`,
`atomicmarket.abi` and `SHA256SUMS` assets attached. Releases
after v2.2.1 also carry `atomicmarket.abi.packed`, the ABI bytes that the chain
stores and hashes.
[RELEASING.md](RELEASING.md) covers how a release is cut and what its notes
carry, and [CHANGELOG.md](CHANGELOG.md) holds the notes for each version.

## Credits

AtomicMarket is the work of many contributors, recorded in
[AUTHORS.md](AUTHORS.md).
