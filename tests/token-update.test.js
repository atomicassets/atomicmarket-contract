/*
 * Token-contract update (freezetoken, updconftoken) and balance refund (refundbal) coverage.
 * Exercises auth, invalid-symbol, deposit freeze, stat/precision, O(1) solvency, drain+swap, and rollback.
 */
const { Blockchain, nameToBigInt, mintTokens } = require('@vaulta/vert');
const { Action, Bytes, Name, Serializer, Transaction } = require('@wharfkit/antelope');
const fs = require('fs');

const WAX = (amount) => `${amount.toFixed(8)} WAX`;
const CYPHR = (amount) => `${amount.toFixed(8)} CYPHR`;
const MARKET = 'atomicmarket';
const AA = 'atomicassets';
const COL = 'testcollect1';
const ASSET1 = '1099511627776';

describe('atomicmarket freezetoken, updconftoken, and refundbal', () => {
    let blockchain;
    let atomicmarket, atomicassets, waxToken, oldToken, newToken, wrongPrecToken, emptyToken;
    let author, seller, buyer, holder, unauthorized;

    const eosioTokenAccount = (name) => ({
        name: Name.from(name),
        wasm: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.wasm'),
        abi: fs.readFileSync('./tests/fixtures/eosio.token/eosio.token.abi', 'utf8'),
    });

    const config = () =>
        atomicmarket.tables.config(nameToBigInt(atomicmarket.name)).getTableRows()[0];

    const frozenTokens = () =>
        atomicmarket.tables.frozentokens(nameToBigInt(atomicmarket.name)).getTableRows();

    const balanceOf = (account) => {
        const row = atomicmarket.tables
            .balances(nameToBigInt(atomicmarket.name))
            .getTableRows()
            .find((r) => r.owner === account);
        return row ? row.quantities : null;
    };

    const tokenBalanceOf = (contract, account, symCode) => {
        const rows = contract.tables.accounts(nameToBigInt(Name.from(account))).getTableRows();
        const match = rows.find((r) => r.balance.endsWith(` ${symCode}`));
        return match ? match.balance : null;
    };

    const deposit = (contract, account, quantity) =>
        contract.actions.transfer([account, MARKET, quantity, 'deposit']).send(`${account}@active`);

    const freeze = (sym = '8,CYPHR', state = true) =>
        atomicmarket.actions.freezetoken([sym, state]).send(`${MARKET}@active`);

    const sendMarketTx = async (actionsSpec) => {
        const actions = actionsSpec.map(({ name, data }) =>
            Action.from(
                {
                    account: MARKET,
                    name,
                    authorization: [{ actor: MARKET, permission: 'active' }],
                    data,
                },
                atomicmarket.abi
            )
        );
        const tx = Transaction.from({
            expiration: '2026-01-01T00:00:00',
            ref_block_num: 0,
            ref_block_prefix: 0,
            actions,
        });
        await blockchain.applyTransaction(tx);
    };

    const sendRawMarketAction = async (name, rawBytes) => {
        const action = Action.from({
            account: MARKET,
            name,
            authorization: [{ actor: MARKET, permission: 'active' }],
            data: rawBytes,
        });
        const tx = Transaction.from({
            expiration: '2026-01-01T00:00:00',
            ref_block_num: 0,
            ref_block_prefix: 0,
            actions: [action],
        });
        await blockchain.applyTransaction(tx);
    };

    beforeAll(async () => {
        blockchain = new Blockchain();
        atomicassets = blockchain.createContract(AA, './tests/fixtures/atomicassets/atomicassets');
        atomicmarket = blockchain.createContract(MARKET, './build/atomicmarket');
        waxToken = blockchain.createAccount(eosioTokenAccount('eosio.token'));
        oldToken = blockchain.createAccount(eosioTokenAccount('tokencreate'));
        newToken = blockchain.createAccount(eosioTokenAccount('cyphrcoin'));
        wrongPrecToken = blockchain.createAccount(eosioTokenAccount('wrongprec'));
        emptyToken = blockchain.createAccount(eosioTokenAccount('emptytoken'));

        author = blockchain.createAccount('author');
        seller = blockchain.createAccount('seller');
        buyer = blockchain.createAccount('buyer');
        holder = blockchain.createAccount('holder');
        unauthorized = blockchain.createAccount('unauthorized');
        blockchain.createAccount('fees.atomic');
    });

    beforeEach(async () => {
        blockchain.resetTables();

        await atomicassets.actions.init([]).send(`${AA}@active`);
        await atomicmarket.actions.init([]).send(`${MARKET}@active`);
        await atomicmarket.actions.addconftoken(['eosio.token', '8,WAX']).send(`${MARKET}@active`);
        await atomicmarket.actions.addconftoken(['tokencreate', '8,CYPHR']).send(`${MARKET}@active`);

        await mintTokens(waxToken, 'WAX', 8, 1000000000, 1000, [buyer, holder]);
        await mintTokens(oldToken, 'CYPHR', 8, 1000000000, 1000, [buyer, holder]);
        await mintTokens(newToken, 'CYPHR', 8, 1000000000, 1000, [buyer, holder]);
        await mintTokens(wrongPrecToken, 'CYPHR', 4, 1000000000, 1000, [buyer]);

        await atomicassets.actions
            .createcol(['author', COL, true, ['author'], [], 0.1, []])
            .send('author@active');
        await atomicassets.actions
            .createschema(['author', COL, 'testschema', [{ name: 'name', type: 'string' }]])
            .send('author@active');
        await atomicassets.actions
            .createtempl([
                'author',
                COL,
                'testschema',
                true,
                true,
                0,
                [{ first: 'name', second: ['string', 'Item'] }],
            ])
            .send('author@active');
        await atomicassets.actions
            .mintasset(['author', COL, 'testschema', 1, 'seller', [], [], []])
            .send('author@active');
    });

    describe('freezetoken', () => {
        test('rejects callers without contract authority', async () => {
            await expect(
                atomicmarket.actions.freezetoken(['8,CYPHR', true]).send('unauthorized@active')
            ).rejects.toThrow(/missing required authority/);
        });

        test('rejects an invalid symbol', async () => {
            const invalidSymbol = new Uint8Array([8, 0x61, 0, 0, 0, 0, 0, 0]);
            const payload = Bytes.from(new Uint8Array([...invalidSymbol, 1]));

            await expect(sendRawMarketAction('freezetoken', payload)).rejects.toThrow(
                /Invalid type token_symbol/
            );
        });

        test('rejects an unsupported symbol', async () => {
            await expect(freeze('4,UNKNOWN', true)).rejects.toThrow(
                /No supported token with this symbol exists/
            );
        });

        test('rejects duplicate freeze and unfreeze of an unfrozen symbol', async () => {
            await expect(freeze('8,CYPHR', false)).rejects.toThrow(
                /This token symbol is not frozen/
            );

            await freeze('8,CYPHR', true);
            await expect(freeze('8,CYPHR', true)).rejects.toThrow(
                /This token symbol is already frozen/
            );
        });

        test('blocks incoming deposits while allowing withdraw, refundbal, and other tokens', async () => {
            await deposit(oldToken, 'holder', CYPHR(20));
            await deposit(oldToken, 'buyer', CYPHR(10));

            await freeze('8,CYPHR', true);
            expect(frozenTokens()).toEqual([{ token_symbol: '8,CYPHR' }]);

            await expect(deposit(oldToken, 'buyer', CYPHR(5))).rejects.toThrow(
                /Deposits for this token are currently frozen/
            );

            // Other tokens stay depositable.
            await deposit(waxToken, 'buyer', WAX(5));
            expect(balanceOf('buyer')).toEqual([CYPHR(10), WAX(5)]);

            // Withdraw and refundbal still work while frozen.
            await atomicmarket.actions.withdraw(['buyer', CYPHR(10)]).send('buyer@active');
            await atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send(`${MARKET}@active`);
            expect(tokenBalanceOf(oldToken, MARKET, 'CYPHR')).toBe(CYPHR(0));

            // Unfreezing restores deposits.
            await freeze('8,CYPHR', false);
            expect(frozenTokens()).toEqual([]);
            await deposit(oldToken, 'buyer', CYPHR(5));
        });
    });

    describe('refundbal', () => {
        test('rejects callers without contract authority', async () => {
            await deposit(oldToken, 'holder', CYPHR(20));

            await expect(
                atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send('unauthorized@active')
            ).rejects.toThrow(/missing required authority/);
        });

        test('rejects an invalid symbol', async () => {
            const nameBytes = Serializer.encode({ object: Name.from('holder') }).array;
            const invalidSymbol = new Uint8Array([8, 0x61, 0, 0, 0, 0, 0, 0]);
            const payload = Bytes.from(new Uint8Array([...nameBytes, ...invalidSymbol]));

            await expect(sendRawMarketAction('refundbal', payload)).rejects.toThrow(
                /Invalid type token_symbol/
            );
        });

        test('rejects an account without a balance row', async () => {
            await expect(
                atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/does not have a balance table row/);
        });

        test('rejects an account that does not hold the requested symbol', async () => {
            await deposit(waxToken, 'holder', WAX(10));

            await expect(
                atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/does not have a balance for the specified symbol/);
        });

        test('refunds only the specified symbol and preserves other balances', async () => {
            await deposit(waxToken, 'holder', WAX(10));
            await deposit(oldToken, 'holder', CYPHR(20));

            await atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send(`${MARKET}@active`);

            expect(balanceOf('holder')).toEqual([WAX(10)]);
            expect(tokenBalanceOf(oldToken, 'holder', 'CYPHR')).toBe(CYPHR(1000));
            expect(tokenBalanceOf(oldToken, MARKET, 'CYPHR')).toBe(CYPHR(0));
        });

        test('erases the balance row when refunding the account last symbol', async () => {
            await deposit(oldToken, 'holder', CYPHR(20));

            await atomicmarket.actions.refundbal(['holder', '8,CYPHR']).send(`${MARKET}@active`);

            expect(balanceOf('holder')).toBeNull();
            expect(tokenBalanceOf(oldToken, 'holder', 'CYPHR')).toBe(CYPHR(1000));
            expect(tokenBalanceOf(oldToken, MARKET, 'CYPHR')).toBe(CYPHR(0));
        });
    });

    describe('updconftoken guards', () => {
        test('rejects callers without contract authority', async () => {
            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send('unauthorized@active')
            ).rejects.toThrow(/missing required authority/);
        });

        test('rejects an invalid symbol', async () => {
            const nameBytes = Serializer.encode({ object: Name.from('cyphrcoin') }).array;
            const invalidSymbol = new Uint8Array([8, 0x61, 0, 0, 0, 0, 0, 0]);
            const payload = Bytes.from(new Uint8Array([...nameBytes, ...invalidSymbol]));

            await expect(sendRawMarketAction('updconftoken', payload)).rejects.toThrow(
                /Invalid type token_symbol/
            );
        });

        test('rejects when token deposits have not been frozen first', async () => {
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/Token deposits must be frozen before updating its token contract/);
        });

        test('rejects a non-existent target token contract account', async () => {
            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['nosuchtoken1', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/token contract account does not exist/);
        });

        test('rejects a symbol that is not configured', async () => {
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '4,UNKNOWN']).send(`${MARKET}@active`)
            ).rejects.toThrow(/No supported token with this symbol exists/);
        });

        test('rejects updating to the same token contract', async () => {
            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['tokencreate', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/already configured for this symbol/);
        });

        test('rejects when the old token contract has no matching stat row', async () => {
            await atomicmarket.actions.addconftoken(['emptytoken', '4,GHOST']).send(`${MARKET}@active`);
            await freeze('4,GHOST', true);
            await mintTokens(newToken, 'GHOST', 4, 1000000, 100, [buyer]);

            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '4,GHOST']).send(`${MARKET}@active`)
            ).rejects.toThrow(/does not exist on the old token contract/);
        });

        test('rejects a target contract that has no stat row for the symbol', async () => {
            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['emptytoken', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/does not exist on the target token contract/);
        });

        test('rejects a target contract whose stat row has a different precision', async () => {
            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['wrongprec', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/does not exist on the target token contract/);
        });
    });

    describe('O(1) solvency guard', () => {
        test('rejects while a balance row holds old tokens', async () => {
            await deposit(oldToken, 'holder', CYPHR(20));
            await freeze();

            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/non-zero balance of this token on the old token contract/);
        });

        test('rejects while an active auction bid escrows old tokens', async () => {
            await atomicmarket.actions
                .announceauct(['seller', [ASSET1], CYPHR(50), 3600, ''])
                .send('seller@active');
            await atomicassets.actions
                .transfer(['seller', MARKET, [ASSET1], 'auction'])
                .send('seller@active');
            await deposit(oldToken, 'buyer', CYPHR(50));
            await atomicmarket.actions.auctionbid(['buyer', 1, CYPHR(50), '']).send('buyer@active');
            await freeze();

            expect(balanceOf('buyer')).toBeNull();
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/non-zero balance of this token on the old token contract/);
        });

        test('rejects while a buyoffer escrows old tokens', async () => {
            await deposit(oldToken, 'buyer', CYPHR(50));
            await atomicmarket.actions
                .createbuyo(['buyer', 'seller', CYPHR(50), [ASSET1], 'offer', ''])
                .send('buyer@active');
            await freeze();

            expect(balanceOf('buyer')).toBeNull();
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/non-zero balance of this token on the old token contract/);
        });

        test('rejects while a template buyoffer escrows old tokens', async () => {
            await deposit(oldToken, 'buyer', CYPHR(50));
            await atomicmarket.actions
                .createtbuyo(['buyer', CYPHR(50), COL, 1, ''])
                .send('buyer@active');
            await freeze();

            expect(balanceOf('buyer')).toBeNull();
            await expect(
                atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/non-zero balance of this token on the old token contract/);
        });
    });

    describe('swap, atomic drain, settlement, and rollback', () => {
        test('updates token_contract in place and unfreezes automatically when old balance is zero', async () => {
            await freeze();
            await atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`);

            expect(frozenTokens()).toEqual([]);
            expect(config().supported_tokens).toEqual([
                { token_contract: 'eosio.token', token_symbol: '8,WAX' },
                { token_contract: 'cyphrcoin', token_symbol: '8,CYPHR' },
            ]);
        });

        test('executes freezetoken, refundbal, and updconftoken atomically in one transaction', async () => {
            await deposit(oldToken, 'holder', CYPHR(20));

            await sendMarketTx([
                { name: 'freezetoken', data: { token_symbol: '8,CYPHR', frozen: true } },
                { name: 'refundbal', data: { owner: 'holder', token_symbol: '8,CYPHR' } },
                { name: 'updconftoken', data: { token_contract: 'cyphrcoin', token_symbol: '8,CYPHR' } },
            ]);

            expect(balanceOf('holder')).toBeNull();
            expect(frozenTokens()).toEqual([]);
            expect(tokenBalanceOf(oldToken, 'holder', 'CYPHR')).toBe(CYPHR(1000));
            expect(tokenBalanceOf(oldToken, MARKET, 'CYPHR')).toBe(CYPHR(0));
            expect(config().supported_tokens).toEqual([
                { token_contract: 'eosio.token', token_symbol: '8,WAX' },
                { token_contract: 'cyphrcoin', token_symbol: '8,CYPHR' },
            ]);
        });

        test('rejects old deposits, settles open sales in new token, and allows rollback once frozen and drained', async () => {
            await atomicmarket.actions
                .announcesale(['seller', [ASSET1], CYPHR(100), '8,CYPHR', ''])
                .send('seller@active');
            await atomicassets.actions
                .createoffer(['seller', MARKET, [ASSET1], [], 'sale'])
                .send('seller@active');

            await freeze();
            await atomicmarket.actions.updconftoken(['cyphrcoin', '8,CYPHR']).send(`${MARKET}@active`);

            await expect(deposit(oldToken, 'buyer', CYPHR(100))).rejects.toThrow(
                /The transferred token is not supported/
            );

            await deposit(newToken, 'buyer', CYPHR(100));
            await atomicmarket.actions.purchasesale(['buyer', 1, 0, '']).send('buyer@active');

            // 100 CYPHR - 1% maker - 1% taker - 10% collection = 88 CYPHR paid directly to seller.
            expect(tokenBalanceOf(newToken, 'seller', 'CYPHR')).toBe(CYPHR(88));
            expect(tokenBalanceOf(oldToken, 'seller', 'CYPHR')).toBeNull();

            await freeze();
            await expect(
                atomicmarket.actions.updconftoken(['tokencreate', '8,CYPHR']).send(`${MARKET}@active`)
            ).rejects.toThrow(/non-zero balance of this token on the old token contract/);

            await sendMarketTx([
                { name: 'refundbal', data: { owner: 'fees.atomic', token_symbol: '8,CYPHR' } },
                { name: 'refundbal', data: { owner: 'author', token_symbol: '8,CYPHR' } },
                { name: 'updconftoken', data: { token_contract: 'tokencreate', token_symbol: '8,CYPHR' } },
            ]);
            expect(frozenTokens()).toEqual([]);
            expect(tokenBalanceOf(newToken, MARKET, 'CYPHR')).toBe(CYPHR(0));
            expect(config().supported_tokens).toEqual([
                { token_contract: 'eosio.token', token_symbol: '8,WAX' },
                { token_contract: 'tokencreate', token_symbol: '8,CYPHR' },
            ]);
        });
    });
});
