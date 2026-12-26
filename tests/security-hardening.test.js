/*
 * Security hardening coverage for v2.2.0:
 *  - Royalty recipient opt-in registry (regroyrecv / delroyrecv), re-registration, and
 *    settlement fallback with exact royalty log conservation
 *  - Delphi oracle pair withdrawal (deldelphi) and median/freshness/pair-state/bounds checks
 *  - Template buyoffer self-fulfillment guard (fulfilltbuyo)
 *  - Legacy bundle auction dissolve decoupling across cancelauct, auctionbid, auctclaimbuy, auctclaimsel
 *  - Maker and taker marketplace require_find guards in internal_payout_sale
 */
const { Blockchain, nameToBigInt, mintTokens } = require('@vaulta/vert');
const { Asset, Name, TimePoint, TimePointSec } = require('@wharfkit/antelope');
const fs = require('fs');

const WAX = (amount) => `${amount.toFixed(8)} WAX`;
const MARKET = 'atomicmarket';
const AA = 'atomicassets';
const COL = 'testcollect1';
const ASSET1 = '1099511627776';
const ASSET2 = '1099511627777';

describe('atomicmarket security hardening (v2.2.0)', () => {
    let blockchain;
    let atomicmarket, atomicassets, token, delphi;
    let author, seller, buyer, recip1, recip2, recip3, stranger, unauthorized;

    const aaTables = {
        assets: (scope) => atomicassets.tables.assets(nameToBigInt(Name.from(scope))).getTableRows(),
    };
    const marketTables = {
        config: () => atomicmarket.tables.config(nameToBigInt(atomicmarket.name)).getTableRows()[0],
        royrecips: () => atomicmarket.tables.royrecips(nameToBigInt(atomicmarket.name)).getTableRows(),
        balances: () => atomicmarket.tables.balances(nameToBigInt(atomicmarket.name)).getTableRows(),
        auctions: () => atomicmarket.tables.auctions(nameToBigInt(atomicmarket.name)).getTableRows(),
    };
    const balanceOf = (account) => {
        const row = marketTables.balances().find((r) => r.owner === account);
        return row ? row.quantities : null;
    };
    const deposit = (account, amount) =>
        token.actions.transfer([account, MARKET, WAX(amount), 'deposit']).send(`${account}@active`);

    const sumRoyaltyLogUnits = () => {
        let total = 0n;
        const byAction = { logroyfound: 0n, logroytempl: 0n, logroyattr: 0n, logroydust: 0n };
        for (const trace of blockchain.executionTraces) {
            const act = trace.action.toString();
            if (act === 'logroyfound' || act === 'logroytempl' || act === 'logroyattr') {
                for (const p of trace.data.payouts) {
                    const units = BigInt(Asset.from(p.amount).units.toString());
                    byAction[act] += units;
                    total += units;
                }
            } else if (act === 'logroydust') {
                const units = BigInt(Asset.from(trace.data.amount).units.toString());
                byAction[act] += units;
                total += units;
            }
        }
        return { total, byAction };
    };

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
        recip1 = blockchain.createAccount('recip1');
        recip2 = blockchain.createAccount('recip2');
        recip3 = blockchain.createAccount('recip3');
        stranger = blockchain.createAccount('stranger');
        unauthorized = blockchain.createAccount('unauthorized');
        blockchain.createAccount('fees.atomic');
    });

    beforeEach(async () => {
        blockchain.resetTables();
        blockchain.setTime(TimePointSec.from(1700000000));

        await atomicassets.actions.init([]).send(`${AA}@active`);
        await atomicmarket.actions.init([]).send(`${MARKET}@active`);
        await atomicmarket.actions.addconftoken(['eosio.token', '8,WAX']).send(`${MARKET}@active`);

        await mintTokens(token, 'WAX', 8, 1000000000, 10000, [buyer, seller, author, recip2]);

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

    describe('royalty recipient registry', () => {
        test('regroyrecv and delroyrecv require owner auth, validate state, and allow re-registration', async () => {
            await expect(
                atomicmarket.actions.regroyrecv(['recip1']).send('unauthorized@active')
            ).rejects.toThrow(/missing required authority/);

            await expect(
                atomicmarket.actions.delroyrecv(['recip1']).send('recip1@active')
            ).rejects.toThrow(/not registered as a royalty recipient/);

            await atomicmarket.actions.regroyrecv(['recip1']).send('recip1@active');
            expect(marketTables.royrecips()).toEqual([{ owner: 'recip1' }]);

            await expect(
                atomicmarket.actions.regroyrecv(['recip1']).send('recip1@active')
            ).rejects.toThrow(/already registered as a royalty recipient/);

            await expect(
                atomicmarket.actions.delroyrecv(['recip1']).send('unauthorized@active')
            ).rejects.toThrow(/missing required authority/);

            await atomicmarket.actions.delroyrecv(['recip1']).send('recip1@active');
            expect(marketTables.royrecips()).toEqual([]);

            await atomicmarket.actions.regroyrecv(['recip1']).send('recip1@active');
            expect(marketTables.royrecips()).toEqual([{ owner: 'recip1' }]);
        });

        test('authors can configure unregistered non-author recipients first, and payouts activate once the recipient calls regroyrecv', async () => {
            // Author configures stranger across founders, template, and attribute rules without prior regroyrecv.
            await atomicmarket.actions.setroyalconf([
                COL, [{ recipient: 'stranger', weight: 1 }], 0, 1, 1, 1,
            ]).send('author@active');
            await atomicmarket.actions.settemplroy([
                COL, 1, [{ recipient: 'stranger', weight: 1 }],
            ]).send('author@active');
            await atomicmarket.actions.setattrroy([
                COL, 0, 'name', ['string', 'Item'], 1, [{ recipient: 'stranger', weight: 1 }],
            ]).send('author@active');

            // First sale settles before stranger opts in: zero balance row allocated for stranger, full fee routes to author.
            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);
            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            expect(balanceOf('stranger')).toBeNull();
            expect(balanceOf('author')).toEqual([WAX(1)]);
            const firstLogs = sumRoyaltyLogUnits();
            expect(firstLogs.byAction.logroyfound).toBe(0n);
            expect(firstLogs.byAction.logroytempl).toBe(0n);
            expect(firstLogs.byAction.logroyattr).toBe(0n);
            expect(firstLogs.byAction.logroydust).toBe(100000000n);
            expect(firstLogs.total).toBe(100000000n);

            // Stranger accepts payouts via regroyrecv; next settlement pays stranger with no second author action.
            await atomicmarket.actions.regroyrecv(['stranger']).send('stranger@active');
            await atomicmarket.actions.announcesale(['buyer', [ASSET1], WAX(10), '8,WAX', '']).send('buyer@active');
            await atomicassets.actions.createoffer(['buyer', MARKET, [ASSET1], [], 'sale']).send('buyer@active');
            await deposit('seller', 10);
            await atomicmarket.actions.purchasesale(['seller', 2, 0, '']).send('seller@active');

            // 10% fee = 100000000 split 3 ways (33333333 * 3 = 99999999 to stranger, 1 dust to author).
            expect(balanceOf('stranger')).toEqual(['0.99999999 WAX']);
            expect(balanceOf('author')).toEqual(['1.00000001 WAX']);
            const afterLogs = sumRoyaltyLogUnits();
            expect(afterLogs.byAction.logroyfound).toBe(33333333n);
            expect(afterLogs.byAction.logroytempl).toBe(33333333n);
            expect(afterLogs.byAction.logroyattr).toBe(33333333n);
            expect(afterLogs.byAction.logroydust).toBe(1n);
            expect(afterLogs.total).toBe(100000000n);
        });

        test('collection author receives configured split via logroyfound without regroyrecv', async () => {
            await atomicmarket.actions.setroyalconf([
                COL, [{ recipient: 'author', weight: 1 }], 0, 1, 0, 0,
            ]).send('author@active');

            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);
            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            expect(balanceOf('author')).toEqual([WAX(1)]);
            const { total, byAction } = sumRoyaltyLogUnits();
            expect(byAction.logroyfound).toBe(100000000n);
            expect(byAction.logroydust).toBe(0n);
            expect(total).toBe(100000000n);
        });

        test('unregistered recipient with same-symbol balance receives payout, while different-symbol balance falls back to author', async () => {
            // Configure a second supported token (USDC) and give recip2 a USDC balance only.
            await mintTokens(token, 'USDC', 4, 1_000_000, 10, [recip2]);
            await atomicmarket.actions.addconftoken(['eosio.token', '4,USDC']).send(`${MARKET}@active`);
            await token.actions.transfer(['recip2', MARKET, '1.0000 USDC', 'deposit']).send('recip2@active');

            // Give recip1 an existing WAX balance directly without ever calling regroyrecv.
            await token.actions.transfer(['buyer', 'recip1', WAX(2), '']).send('buyer@active');
            await deposit('recip1', 1);

            await atomicmarket.actions.setroyalconf([
                COL,
                [{ recipient: 'recip1', weight: 1 }, { recipient: 'recip2', weight: 1 }],
                0, 1, 0, 0,
            ]).send('author@active');

            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);
            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            // recip1 already holds WAX -> receives 0.5 WAX via logroyfound (0 contract RAM delta).
            // recip2 holds only USDC -> WAX share falls back to author via logroydust (no WAX entry appended).
            expect(balanceOf('recip1')).toEqual(['1.50000000 WAX']);
            expect(balanceOf('recip2')).toEqual(['1.0000 USDC']);
            expect(balanceOf('author')).toEqual(['0.50000000 WAX']);
            const { total, byAction } = sumRoyaltyLogUnits();
            expect(byAction.logroyfound).toBe(50000000n);
            expect(byAction.logroydust).toBe(50000000n);
            expect(total).toBe(100000000n);
        });

        test('unregistered founder, template, and attribute recipients fold into author fallback with exact log conservation', async () => {
            await atomicmarket.actions.regroyrecv(['recip1']).send('recip1@active');
            await atomicmarket.actions.regroyrecv(['recip2']).send('recip2@active');
            await atomicmarket.actions.regroyrecv(['recip3']).send('recip3@active');
            await atomicmarket.actions.setroyalconf([
                COL,
                [{ recipient: 'recip1', weight: 1 }, { recipient: 'recip2', weight: 1 }],
                0, 1, 1, 1,
            ]).send('author@active');
            await atomicmarket.actions.settemplroy([
                COL, 1, [{ recipient: 'recip1', weight: 1 }, { recipient: 'recip2', weight: 1 }],
            ]).send('author@active');
            await atomicmarket.actions.setattrroy([
                COL, 0, 'name', ['string', 'Item'], 1,
                [{ recipient: 'recip1', weight: 1 }, { recipient: 'recip3', weight: 1 }],
            ]).send('author@active');

            // recip2 and recip3 unregister before settlement without balance rows.
            await atomicmarket.actions.delroyrecv(['recip2']).send('recip2@active');
            await atomicmarket.actions.delroyrecv(['recip3']).send('recip3@active');

            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);

            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            // 10% collection fee = 100000000 units (1.00000000 WAX).
            // Each of the 3 categories gets 33333333; each half is 16666666.
            // recip1 gets 3 * 16666666 = 49999998; author gets 3 * 16666666 + 4 dust = 50000002.
            expect(balanceOf('recip1')).toEqual(['0.49999998 WAX']);
            expect(balanceOf('recip2')).toBeNull();
            expect(balanceOf('recip3')).toBeNull();
            expect(balanceOf('author')).toEqual(['0.50000002 WAX']);

            const { total, byAction } = sumRoyaltyLogUnits();
            expect(byAction.logroyfound).toBe(16666666n);
            expect(byAction.logroytempl).toBe(16666666n);
            expect(byAction.logroyattr).toBe(16666666n);
            expect(byAction.logroydust).toBe(50000002n);
            expect(total).toBe(100000000n);
        });

        test('when all recipients in a category are ineligible, no category log is emitted and author receives full fee', async () => {
            await atomicmarket.actions.regroyrecv(['recip1']).send('recip1@active');
            await atomicmarket.actions.setroyalconf([
                COL, [{ recipient: 'recip1', weight: 1 }], 0, 1, 0, 0,
            ]).send('author@active');
            await atomicmarket.actions.delroyrecv(['recip1']).send('recip1@active');

            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);

            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            expect(balanceOf('recip1')).toBeNull();
            expect(balanceOf('author')).toEqual([WAX(1)]);
            const { total, byAction } = sumRoyaltyLogUnits();
            expect(blockchain.executionTraces.map((t) => t.action.toString())).not.toContain('logroyfound');
            expect(byAction.logroyfound).toBe(0n);
            expect(byAction.logroydust).toBe(100000000n);
            expect(total).toBe(100000000n);
        });

        test('unregistered recipient that already holds a balance row still receives payouts', async () => {
            await atomicmarket.actions.regroyrecv(['recip2']).send('recip2@active');
            await atomicmarket.actions.setroyalconf([
                COL, [{ recipient: 'recip2', weight: 1 }], 0, 1, 0, 0,
            ]).send('author@active');
            await atomicmarket.actions.delroyrecv(['recip2']).send('recip2@active');

            await deposit('recip2', 1);

            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);

            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            expect(balanceOf('recip2')).toEqual([WAX(2)]);
            expect(balanceOf('author')).toBeNull();
            const { total, byAction } = sumRoyaltyLogUnits();
            expect(byAction.logroyfound).toBe(100000000n);
            expect(byAction.logroydust).toBe(0n);
            expect(total).toBe(100000000n);
        });
    });

    describe('delphi oracle hardening and deldelphi', () => {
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

        test('rejects zero median even when a zero-median datapoint is present', async () => {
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

            // Future timestamp is rejected.
            const dpScope = nameToBigInt(Name.from('waxpusd'));
            const origRow = delphi.tables.datapoints(dpScope).getTableRows()[0];
            delphi.tables.datapoints(dpScope).set(1n, delphi.name, {
                ...origRow,
                timestamp: TimePoint.fromMilliseconds((1700000000 + 10) * 1000),
            });
            await expect(
                atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
            ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

            // Epoch-0 timestamp is rejected cleanly without underflow.
            delphi.tables.datapoints(dpScope).set(1n, delphi.name, {
                ...origRow,
                timestamp: TimePoint.fromMilliseconds(0),
            });
            await expect(
                atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active')
            ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

            // Restore original timestamp; at exact 600s boundary it succeeds.
            delphi.tables.datapoints(dpScope).set(1n, delphi.name, origRow);
            blockchain.addTime(TimePointSec.from(600));
            await atomicmarket.actions.purchasesale(['buyer', 1, 500, '']).send('buyer@active');
            expect(aaTables.assets('buyer').length).toBe(1);

            // Advance 1 more second (601s total since datapoint #1): rejected.
            await atomicmarket.actions.announcesale(['seller', [ASSET2], '10.00 USD', '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET2], [], 'sale']).send('seller@active');
            blockchain.addTime(TimePointSec.from(1));
            await expect(
                atomicmarket.actions.purchasesale(['buyer', 2, 500, '']).send('buyer@active')
            ).rejects.toThrow(/No datapoint with the intended median was found within the allowed age window/);

            // Fresh datapoint #2 with the same median succeeds while stale #1 still exists.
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
            // Inverted pair with quoted_precision=8, settlement=8, listing=2 -> exponent = -8 + 8 - 2 = -2.
            await setupDelphi(200, true, 8);
            await listUsdSale('10.00 USD');
            await deposit('buyer', 200);

            // 1000 * 200 * 10^-2 = 2000 units = 0.00002000 WAX.
            await atomicmarket.actions.purchasesale(['buyer', 1, 200, '']).send('buyer@active');
            expect(balanceOf('buyer')).toEqual(['199.99998000 WAX']);

            // Overflow on inverted pair: huge median exceeds asset::max_amount.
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
    });

    describe('fulfilltbuyo, bundle auction dissolve, and marketplace guards', () => {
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

        test('legacy bundle auction dissolve decouples bid refund from asset return across all four entrypoints and guards partial claims', async () => {
            const mintCustodyPair = async () => {
                const beforeIds = new Set(aaTables.assets(MARKET).map((a) => a.asset_id));
                await atomicassets.actions
                    .mintasset(['author', COL, 'testschema', 1, MARKET, [], [], []])
                    .send('author@active');
                await atomicassets.actions
                    .mintasset(['author', COL, 'testschema', 1, MARKET, [], [], []])
                    .send('author@active');
                return aaTables.assets(MARKET)
                    .map((a) => a.asset_id)
                    .filter((id) => !beforeIds.has(id));
            };

            const seedBundleAuction = (id, assetIds, overrides = {}) => {
                atomicmarket.tables.auctions(nameToBigInt(atomicmarket.name)).set(BigInt(id), atomicmarket.name, {
                    auction_id: id,
                    seller: 'seller',
                    asset_ids: assetIds,
                    end_time: 1699999000,
                    assets_transferred: true,
                    current_bid: WAX(5),
                    current_bidder: 'buyer',
                    claimed_by_seller: false,
                    claimed_by_buyer: false,
                    maker_marketplace: '',
                    taker_marketplace: '',
                    collection_name: COL,
                    collection_fee: 0.1,
                    ...overrides,
                });
            };

            // 1. auctclaimbuy dissolves by refunding bidder, leaving assets for cancelauct.
            const pair1 = await mintCustodyPair();
            seedBundleAuction(1, pair1);
            await atomicmarket.actions.auctclaimbuy([1]).send('buyer@active');
            expect(balanceOf('buyer')).toEqual([WAX(5)]);
            expect(marketTables.auctions().find((a) => a.auction_id === 1).current_bidder).toBe('');
            expect(marketTables.auctions().find((a) => a.auction_id === 1).current_bid).toBe(WAX(0));
            expect(aaTables.assets(MARKET).length).toBe(2);
            await expect(
                atomicmarket.actions.auctclaimbuy([1]).send('buyer@active')
            ).rejects.toThrow(/The auction does not have any bids/);
            await atomicmarket.actions.cancelauct([1]).send('stranger@active');
            expect(aaTables.assets(MARKET).length).toBe(0);

            // 2. auctclaimsel dissolves by refunding bidder without transferring assets inline.
            const pair2 = await mintCustodyPair();
            seedBundleAuction(2, pair2);
            await atomicmarket.actions.auctclaimsel([2]).send('seller@active');
            expect(balanceOf('buyer')).toEqual([WAX(10)]);
            expect(marketTables.auctions().find((a) => a.auction_id === 2).current_bidder).toBe('');
            expect(aaTables.assets(MARKET).length).toBe(2);
            await expect(
                atomicmarket.actions.auctclaimsel([2]).send('seller@active')
            ).rejects.toThrow(/The auction does not have any bids/);
            await atomicmarket.actions.cancelauct([2]).send('stranger@active');
            expect(aaTables.assets(MARKET).length).toBe(0);

            // 3. cancelauct with bid refunds bidder first, second cancelauct returns assets.
            const pair3 = await mintCustodyPair();
            seedBundleAuction(3, pair3);
            await atomicmarket.actions.cancelauct([3]).send('stranger@active');
            expect(balanceOf('buyer')).toEqual([WAX(15)]);
            expect(marketTables.auctions().find((a) => a.auction_id === 3).current_bidder).toBe('');
            expect(aaTables.assets(MARKET).length).toBe(2);
            await atomicmarket.actions.cancelauct([3]).send('stranger@active');
            expect(aaTables.assets(MARKET).length).toBe(0);

            // 4. auctionbid on active bundle auction with bid refunds previous bidder without charging new bidder.
            const pair4 = await mintCustodyPair();
            seedBundleAuction(4, pair4, { end_time: 1800000000 });
            await deposit('seller', 10);
            await atomicmarket.actions.auctionbid(['seller', 4, WAX(10), '']).send('seller@active');
            expect(balanceOf('buyer')).toEqual([WAX(20)]);
            expect(balanceOf('seller')).toEqual([WAX(10)]);
            expect(marketTables.auctions().find((a) => a.auction_id === 4).current_bidder).toBe('');
            expect(aaTables.assets(MARKET).length).toBe(2);
            await atomicmarket.actions.cancelauct([4]).send('stranger@active');
            expect(aaTables.assets(MARKET).length).toBe(0);

            // 5. Partial-claim bundle auctions cannot be cancelled or bid-dissolved.
            const pair5 = await mintCustodyPair();
            seedBundleAuction(5, pair5, { claimed_by_seller: true });
            await expect(
                atomicmarket.actions.cancelauct([5]).send('stranger@active')
            ).rejects.toThrow(/Partially claimed legacy bundle auctions/);
            await expect(
                atomicmarket.actions.auctionbid(['seller', 5, WAX(10), '']).send('seller@active')
            ).rejects.toThrow(/Partially claimed legacy bundle auctions/);

            const pair6 = await mintCustodyPair();
            seedBundleAuction(6, pair6, { claimed_by_buyer: true });
            await expect(
                atomicmarket.actions.cancelauct([6]).send('stranger@active')
            ).rejects.toThrow(/Partially claimed legacy bundle auctions/);
            await expect(
                atomicmarket.actions.auctionbid(['seller', 6, WAX(10), '']).send('seller@active')
            ).rejects.toThrow(/Partially claimed legacy bundle auctions/);
        });

        test('internal_payout_sale throws clear errors when maker or taker marketplace row is missing', async () => {
            await atomicmarket.actions.regmarket(['author', 'takermarket1']).send('author@active');

            // Missing maker marketplace: default '' maker deleted while taker 'takermarket1' stays valid.
            await atomicmarket.actions.announcesale(['seller', [ASSET1], WAX(10), '8,WAX', '']).send('seller@active');
            await atomicassets.actions.createoffer(['seller', MARKET, [ASSET1], [], 'sale']).send('seller@active');
            await deposit('buyer', 10);

            atomicmarket.tables.marketplaces(nameToBigInt(atomicmarket.name)).tab.delete(0n);

            await expect(
                atomicmarket.actions.purchasesale(['buyer', 1, 0, 'takermarket1']).send('buyer@active')
            ).rejects.toThrow(/The maker marketplace does not exist/);

            // Missing taker marketplace: auction bid with 'takermarket1', then delete 'takermarket1' before auctclaimsel.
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
});
