/*
 * Security hardening coverage for v1.3.5:
 *  - Delphi oracle pair withdrawal (deldelphi) and median/freshness/pair-state/bounds checks
 *  - Template buyoffer self-fulfillment guard (fulfilltbuyo)
 *  - Positive seller payout backstop and maker/taker marketplace require_find guards in internal_payout_sale
 */
const { Blockchain, nameToBigInt, mintTokens } = require('@vaulta/vert');
const { Name, TimePoint, TimePointSec } = require('@wharfkit/antelope');
const fs = require('fs');

const WAX = (amount) => `${amount.toFixed(8)} WAX`;
const MARKET = 'atomicmarket';
const AA = 'atomicassets';
const COL = 'testcollect1';
const ASSET1 = '1099511627776';
const ASSET2 = '1099511627777';

describe('atomicmarket security hardening (v1.3.5)', () => {
    let blockchain;
    let atomicmarket, atomicassets, token, delphi;
    let author, seller, buyer, unauthorized;

    const aaTables = {
        assets: (scope) => atomicassets.tables.assets(nameToBigInt(Name.from(scope))).getTableRows(),
    };
    const marketTables = {
        config: () => atomicmarket.tables.config(nameToBigInt(atomicmarket.name)).getTableRows()[0],
        balances: () => atomicmarket.tables.balances(nameToBigInt(atomicmarket.name)).getTableRows(),
    };
    const balanceOf = (account) => {
        const row = marketTables.balances().find((r) => r.owner === account);
        return row ? row.quantities : null;
    };
    const deposit = (account, amount) =>
        token.actions.transfer([account, MARKET, WAX(amount), 'deposit']).send(`${account}@active`);

    const setupDelphi = async (median = 500, invert = false, quotedPrecision = 4) => {
        const baseSym = invert ? '2,USD' : '8,WAX';
        const quoteSym = invert ? '8,WAX' : '2,USD';
        await delphi.actions.setpair(['waxpusd', baseSym, quoteSym, quotedPrecision]).send('delphioracle@active');
        await delphi.actions.setdata(['waxpusd', 1, median]).send('delphioracle@active');
        await atomicmarket.actions.adddelphi(['waxpusd', invert, '2,USD', '8,WAX']).send(`${MARKET}@active`);
    };

    const listUsdSale = async (price = '10.00 USD') => {
        await atomicmarket.actions.announcesale(['seller', [ASSET1], price, '8,WAX', '']).send('seller@active');
        await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
    };

    beforeAll(async () => {
        blockchain = new Blockchain();
        atomicassets = blockchain.createContract(AA, './tests/fixtures/atomicassets/atomicassets');
        atomicmarket = blockchain.createContract(MARKET, './build/atomicmarket');
        delphi = blockchain.createContract('delphioracle', './tests/fixtures/delphioracle/delphioracle');
        token = blockchain.createAccount({
            name: Name.from('eosio.token'),
            wasm: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.wasm'),
            abi: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.abi', 'utf8'),
        });

        author = blockchain.createAccount('author');
        seller = blockchain.createAccount('seller');
        buyer = blockchain.createAccount('buyer');
        unauthorized = blockchain.createAccount('unauthorized');
        blockchain.createAccount('fees.atomic');
    });

    beforeEach(async () => {
        blockchain.resetTables();
        blockchain.setTime(TimePointSec.from(1700000000));

        await atomicassets.actions.init([]).send(`${AA}@active`);
        await atomicmarket.actions.init([]).send(`${MARKET}@active`);
        await atomicmarket.actions.addconftoken(['eosio.token', '8,WAX']).send(`${MARKET}@active`);

        await mintTokens(token, 'WAX', 8, 1000000000, 10000, [buyer, seller, author]);

        await atomicassets.actions
            .createcol(['author', COL, true, ['author'], [], 0.1, []])
            .send('author@active');
        await atomicassets.actions
            .createschema(['author', COL, 'testschema', [{ name: 'name', type: 'string' }]])
            .send('author@active');
        await atomicassets.actions
            .createtempl([
                'author', COL, 'testschema', true, true, 0,
                [{ first: 'name', second: ['string', 'Item'] }],
            ])
            .send('author@active');
        await atomicassets.actions
            .mintasset(['author', COL, 'testschema', 1, 'seller', [], [], []])
            .send('author@active');
        await atomicassets.actions
            .mintasset(['author', COL, 'testschema', 1, 'seller', [], [], []])
            .send('author@active');
    });

    test('deldelphi requires contract authority, validates symbols, and disables the removed pair', async () => {
        await setupDelphi(500);

        await expect(
            atomicmarket.actions.deldelphi(['2,USD', '8,WAX']).send('unauthorized@active')
        ).rejects.toThrow(/missing required authority/);

        await expect(
            atomicmarket.actions.deldelphi(['2,EUR', '8,WAX']).send(`${MARKET}@active`)
        ).rejects.toThrow(/No symbol pair with the specified listing - settlement symbol combination exists/);

        await listUsdSale('10.00 USD');
        await deposit('buyer', 200);

        await atomicmarket.actions.deldelphi(['2,USD', '8,WAX']).send(`${MARKET}@active`);
        expect(marketTables.config().supported_symbol_pairs).toEqual([]);

        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/No symbol pair with the specified listing - settlement symbol combination exists/);

        await expect(
            atomicmarket.actions.announcesale(['seller', [ASSET2], '10.00 USD', '8,WAX', '']).send('seller@active')
        ).rejects.toThrow(/The specified listing - settlement symbol combination is not supported/);
    });

    test('rejects zero median even when a zero-median datapoint exists', async () => {
        await setupDelphi(0);
        await listUsdSale('10.00 USD');
        await deposit('buyer', 200);

        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active')
        ).rejects.toThrow(/The intended delphi median must be positive/);
    });

    test('accepts datapoint at exact 600s boundary, rejects at 601s, rejects future/epoch-0 timestamps, and accepts fresh duplicate', async () => {
        await setupDelphi(500);
        await listUsdSale('10.00 USD');
        await deposit('buyer', 400);

        const dpScope = nameToBigInt(Name.from('waxpusd'));
        const origRow = delphi.tables.datapoints(dpScope).getTableRows()[0];
        delphi.tables.datapoints(dpScope).set(1n, delphi.name, {
            ...origRow,
            timestamp: TimePoint.fromMilliseconds((1700000000 + 10) * 1000),
        });
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

        delphi.tables.datapoints(dpScope).set(1n, delphi.name, {
            ...origRow,
            timestamp: TimePoint.fromMilliseconds(0),
        });
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

        delphi.tables.datapoints(dpScope).set(1n, delphi.name, origRow);
        blockchain.addTime(TimePointSec.from(600));
        await atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active');
        expect(aaTables.assets('buyer').length).toBe(1);

        await atomicmarket.actions.announcesale(['seller', [ASSET2], '10.00 USD', '8,WAX', '']).send('seller@active');
        await atomicassets.actions.createoffer(['seller', MARKET, [ASSET2], [], 'sale']).send('seller@active');
        blockchain.addTime(TimePointSec.from(1));
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 2, 500, '']).send('buyer@active')
        ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

        await delphi.actions.setdata(['waxpusd', 2, 500]).send('delphioracle@active');
        await atomicmarket.actions.purchasesale(['buyer', 2, 500, '']).send('buyer@active');
        expect(aaTables.assets('buyer').length).toBe(2);
    });

    test('rejects inactive, missing, or invalid quoted_precision oracle pair rows', async () => {
        await setupDelphi(500);
        await listUsdSale('10.00 USD');
        await deposit('buyer', 200);

        const pairRow = delphi.tables.pairs(nameToBigInt(delphi.name)).getTableRows()[0];
        delphi.tables.pairs(nameToBigInt(delphi.name)).set(
            nameToBigInt(Name.from('waxpusd')),
            delphi.name,
            { ...pairRow, quoted_precision: 19 }
        );
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/The configured delphi oracle pair has an invalid quoted_precision/);

        delphi.tables.pairs(nameToBigInt(delphi.name)).set(
            nameToBigInt(Name.from('waxpusd')),
            delphi.name,
            { ...pairRow, active: false }
        );
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/The configured delphi oracle pair is not active/);

        delphi.tables.pairs(nameToBigInt(delphi.name)).tab.delete(nameToBigInt(Name.from('waxpusd')));
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
        ).rejects.toThrow(/The configured delphi oracle pair does not exist/);
    });

    test('computes inverted pair with negative signed exponent and rejects overflow settlements', async () => {
        await setupDelphi(200, true, 8);
        await listUsdSale('10.00 USD');
        await deposit('buyer', 200);

        await atomicmarket.actions.purchasesale(['buyer', 1, 200, '']).send('buyer@active');
        expect(balanceOf('buyer')).toEqual(['199.99998000 WAX']);

        await delphi.actions.setdata(['waxpusd', 2, '18000000000000000000']).send('delphioracle@active');
        await atomicmarket.actions.announcesale(['seller', [ASSET2], '10000.00 USD', '8,WAX', '']).send('seller@active');
        await atomicassets.actions.createoffer(['seller', MARKET, [ASSET2], [], 'sale']).send('seller@active');
        await expect(
            atomicmarket.actions.purchasesale(['buyer', 2, '18000000000000000000', '']).send('buyer@active')
        ).rejects.toThrow(/Calculated settlement price is out of range/);
    });

    test('rejects extreme median producing zero settlement amount', async () => {
        await setupDelphi(1000000000000000);
        await listUsdSale('0.01 USD');
        await deposit('buyer', 10);

        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 1000000000000000, '']).send('buyer@active')
        ).rejects.toThrow(/Calculated settlement price is out of range/);
    });

    test('fulfilltbuyo rejects fulfilling your own template buyoffer', async () => {
        await deposit('seller', 10);
        await atomicmarket.actions
            .createtbuyo(['seller', WAX(10), COL, 1, ''])
            .send('seller@active');
        await atomicassets.actions
            .createoffer(['seller', MARKET, [ASSET1], [], 'tbuyoffer'])
            .send('seller@active');

        await expect(
            atomicmarket.actions.fulfilltbuyo(['seller', 1, ASSET1, WAX(10), '']).send('seller@active')
        ).rejects.toThrow(/You can't fulfill your own template buyoffer/);
    });

    test('internal_payout_sale enforces positive seller payout when fees exhaust sale price', async () => {
        await atomicmarket.actions.setmarketfee([0.5, 0.5]).send(`${MARKET}@active`);
        await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
        await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
        await deposit('buyer', 10);

        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active')
        ).rejects.toThrow(/Total fees leave no payout for the seller/);
    });

    test('internal_payout_sale throws clear errors when maker or taker marketplace row is missing', async () => {
        await atomicmarket.actions.regmarket(['author', 'takermarket1']).send('author@active');

        await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
        await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
        await deposit('buyer', 10);

        atomicmarket.tables.marketplaces(nameToBigInt(atomicmarket.name)).tab.delete(0n);

        await expect(
            atomicmarket.actions.purchasesale(['buyer', 1, 0, 'takermarket1']).send('buyer@active')
        ).rejects.toThrow(/The maker marketplace does not exist/);

        await atomicmarket.actions.regmarket(['author', 'makermarket1']).send('author@active');
        await atomicmarket.actions.announceauct(['seller', [ASSET2], WAX(5), 600, 'makermarket1']).send('seller@active');
        await atomicassets.actions.transfer(['seller', MARKET, [ASSET2], 'auction']).send('seller@active');
        await atomicmarket.actions.auctionbid(['buyer', 1, WAX(5), 'takermarket1']).send('buyer@active');
        blockchain.addTime(TimePointSec.from(601));

        atomicmarket.tables.marketplaces(nameToBigInt(atomicmarket.name)).tab.delete(
            nameToBigInt(Name.from('takermarket1'))
        );

        await expect(
            atomicmarket.actions.auctclaimsel([1]).send('seller@active')
        ).rejects.toThrow(/The taker marketplace does not exist/);
    });
});
