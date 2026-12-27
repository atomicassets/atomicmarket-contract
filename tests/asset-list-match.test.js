/*
 * Asset list comparison coverage for v1.3.6: acceptbuyo, assertsale and
 * assertauct accept the same assets in any order and reject a list of another
 * length.
 */
const { Blockchain, nameToBigInt, mintTokens } = require('@vaulta/vert');
const { Name, TimePointSec } = require('@wharfkit/antelope');
const fs = require('fs');

const WAX = (amount) => `${amount.toFixed(8)} WAX`;
const MARKET = 'atomicmarket';
const AA = 'atomicassets';
const COL = 'testcollect1';
const ASSET1 = '1099511627776';
const ASSET2 = '1099511627777';
const ASSET3 = '1099511627778';

describe('atomicmarket asset list comparison (v1.3.6)', () => {
    let blockchain;
    let atomicmarket, atomicassets, token;
    let seller, buyer, bidder;

    const assetsOf = (scope) =>
        atomicassets.tables
            .assets(nameToBigInt(Name.from(scope)))
            .getTableRows()
            .map((row) => String(row.asset_id))
            .sort();
    const marketRows = (table) =>
        atomicmarket.tables[table](nameToBigInt(atomicmarket.name)).getTableRows();
    const deposit = (account, amount) =>
        token.actions.transfer([account, MARKET, WAX(amount), 'deposit']).send(`${account}@active`);
    const createBuyoffer = async (assetIds) => {
        await deposit('buyer', 10);
        await atomicmarket.actions
            .createbuyo(['buyer', 'seller', WAX(10), assetIds, '', ''])
            .send('buyer@active');
    };
    const offerToMarket = (assetIds, memo) =>
        atomicassets.actions.createoffer(['seller', MARKET, assetIds, [], memo]).send('seller@active');
    const acceptBuyoffer = (expectedAssetIds) =>
        atomicmarket.actions.acceptbuyo([1, expectedAssetIds, WAX(10), '']).send('seller@active');

    beforeAll(async () => {
        blockchain = new Blockchain();
        atomicassets = blockchain.createContract(AA, './tests/fixtures/atomicassets/atomicassets');
        atomicmarket = blockchain.createContract(MARKET, './build/atomicmarket');
        token = blockchain.createAccount({
            name: Name.from('eosio.token'),
            wasm: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.wasm'),
            abi: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.abi', 'utf8'),
        });
        blockchain.createAccount('author');
        seller = blockchain.createAccount('seller');
        buyer = blockchain.createAccount('buyer');
        bidder = blockchain.createAccount('bidder');
        blockchain.createAccount('fees.atomic');
    });

    beforeEach(async () => {
        blockchain.resetTables();
        blockchain.setTime(TimePointSec.from(1700000000));
        await atomicassets.actions.init([]).send(`${AA}@active`);
        await atomicmarket.actions.init([]).send(`${MARKET}@active`);
        await atomicmarket.actions.addconftoken(['eosio.token', '8,WAX']).send(`${MARKET}@active`);
        await mintTokens(token, 'WAX', 8, 1000000000, 10000, [buyer, seller, bidder]);
        await atomicassets.actions
            .createcol(['author', COL, true, ['author'], [], 0.1, []])
            .send('author@active');
        await atomicassets.actions
            .createschema(['author', COL, 'testschema', [{ name: 'name', type: 'string' }]])
            .send('author@active');
        for (let i = 0; i < 3; i++) {
            await atomicassets.actions
                .mintasset(['author', COL, 'testschema', -1, 'seller', [], [], []])
                .send('author@active');
        }
    });

    test('acceptbuyo rejects an offer that omits an asset held for an auction', async () => {
        await createBuyoffer([ASSET1, ASSET2]);
        await atomicmarket.actions
            .announceauct(['seller', [ASSET2], WAX(1), 600, ''])
            .send('seller@active');
        await atomicassets.actions
            .transfer(['seller', MARKET, [ASSET2], 'auction'])
            .send('seller@active');
        await deposit('bidder', 5);
        await atomicmarket.actions.auctionbid(['bidder', 1, WAX(5), '']).send('bidder@active');

        await offerToMarket([ASSET1], 'buyoffer');
        await expect(acceptBuyoffer([ASSET1, ASSET2])).rejects.toThrow(
            /must contain the assets of the buyoffer/
        );
        expect(assetsOf(MARKET)).toEqual([ASSET2]);
        expect(assetsOf('buyer')).toEqual([]);
        expect(marketRows('buyoffers')).toHaveLength(1);

        blockchain.addTime(TimePointSec.from(3600));
        await atomicmarket.actions.auctclaimbuy([1]).send('bidder@active');
        expect(assetsOf('bidder')).toEqual([ASSET2]);
    });

    test('acceptbuyo rejects an offer with an extra asset', async () => {
        await createBuyoffer([ASSET1, ASSET2]);
        await offerToMarket([ASSET1, ASSET2, ASSET3], 'buyoffer');
        await expect(acceptBuyoffer([ASSET1, ASSET2])).rejects.toThrow(
            /must contain the assets of the buyoffer/
        );
    });

    test.each([
        ['shorter', [ASSET1]],
        ['longer', [ASSET1, ASSET2, ASSET3]],
        ['empty', []],
    ])('acceptbuyo rejects a %s expected list', async (_label, expected) => {
        await createBuyoffer([ASSET1, ASSET2]);
        await offerToMarket([ASSET1, ASSET2], 'buyoffer');
        await expect(acceptBuyoffer(expected)).rejects.toThrow(
            /differ from the expected asset ids/
        );
    });

    test('acceptbuyo settles a bundle with the assets in another order', async () => {
        await createBuyoffer([ASSET1, ASSET2]);
        await offerToMarket([ASSET2, ASSET1], 'buyoffer');
        await acceptBuyoffer([ASSET2, ASSET1]);
        expect(assetsOf('buyer')).toEqual([ASSET1, ASSET2]);
        expect(marketRows('buyoffers')).toHaveLength(0);
    });

    const badLists = [
        ['shorter', [ASSET1]],
        ['longer', [ASSET1, ASSET2, ASSET3]],
        ['empty', []],
    ];

    test.each(badLists)('assertsale rejects a %s list', async (_label, list) => {
        await atomicmarket.actions
            .announcesale(['seller', [ASSET1, ASSET2], WAX(1), '8,WAX', ''])
            .send('seller@active');
        await expect(
            atomicmarket.actions.assertsale([1, list, WAX(1), '8,WAX']).send('buyer@active')
        ).rejects.toThrow(/differ from the asset ids of this sale/);
    });

    test.each(badLists)('assertauct rejects a %s list', async (_label, list) => {
        await atomicmarket.actions
            .announceauct(['seller', [ASSET1, ASSET2], WAX(1), 600, ''])
            .send('seller@active');
        await expect(
            atomicmarket.actions.assertauct([1, list]).send('buyer@active')
        ).rejects.toThrow(/differ from the asset ids of this auction/);
    });

    test('assertsale and assertauct accept the assets in another order', async () => {
        await atomicmarket.actions
            .announcesale(['seller', [ASSET1, ASSET2], WAX(1), '8,WAX', ''])
            .send('seller@active');
        await atomicmarket.actions
            .assertsale([1, [ASSET2, ASSET1], WAX(1), '8,WAX'])
            .send('buyer@active');
        await atomicmarket.actions
            .announceauct(['seller', [ASSET1, ASSET2], WAX(1), 600, ''])
            .send('seller@active');
        await atomicmarket.actions.assertauct([1, [ASSET2, ASSET1]]).send('buyer@active');
    });
});
