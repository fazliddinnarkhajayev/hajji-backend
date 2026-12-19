import type { Knex } from 'knex';

/**
 * Billing moves from Hajji coins to money in the agency's own currency.
 *
 *   agencies.balance          money on the agency's account, in agencies.currency_code
 *   agencies.pilgrim_price    what one pilgrim trip costs this agency (set by admins, per agency;
 *                             0 = free). Taken from the balance when a pilgrim is added to a group.
 *   wallet_transactions       amount / balance_after in money; currency_code on every row;
 *                             pilgrim_price = the price an ACTIVATION was charged at.
 *                             CURRENCY_CHANGE: an admin moved the agency to another currency and set
 *                             the balance in it (previous_currency_code / previous_balance keep the old).
 *   pilgrim_activations       amount + currency_code: what was charged, fixed forever, so a refund
 *                             gives back exactly that even after the price changes.
 *
 * Billing starts from zero: every balance is 0 and the coin columns are kept only as legacy_*
 * (coin-era ledger rows are hidden from the panels; coin-era activations are worth 0).
 */
exports.up = async function (knex: Knex) {
  // ── agencies ──
  await knex.raw('ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_coin_balance_check');
  await knex.schema.alterTable('agencies', (t) => {
    t.renameColumn('coin_balance', 'legacy_coin_balance');
  });
  await knex.schema.alterTable('agencies', (t) => {
    t.decimal('balance', 16, 2).notNullable().defaultTo(0);
    t.decimal('pilgrim_price', 14, 2).notNullable().defaultTo(0);
  });
  await knex.raw('ALTER TABLE agencies ADD CONSTRAINT agencies_balance_check CHECK (balance >= 0)');
  await knex.raw('ALTER TABLE agencies ADD CONSTRAINT agencies_pilgrim_price_check CHECK (pilgrim_price >= 0)');

  // ── billing_currencies: only a list of currencies now ──
  await knex.raw('ALTER TABLE billing_currencies DROP CONSTRAINT IF EXISTS billing_currencies_price_check');
  await knex.schema.alterTable('billing_currencies', (t) => {
    t.dropColumn('coin_price');
  });

  // ── wallet_transactions ──
  await knex.schema.alterTable('wallet_transactions', (t) => {
    t.renameColumn('coins', 'legacy_coins');
    t.renameColumn('coins_after', 'legacy_coins_after');
    t.renameColumn('coin_price', 'legacy_coin_price');
  });
  await knex.raw('ALTER TABLE wallet_transactions ALTER COLUMN legacy_coins DROP NOT NULL');
  await knex.raw('ALTER TABLE wallet_transactions ALTER COLUMN legacy_coins_after DROP NOT NULL');
  await knex.schema.alterTable('wallet_transactions', (t) => {
    t.decimal('amount', 16, 2).notNullable().defaultTo(0);
    t.decimal('balance_after', 16, 2).notNullable().defaultTo(0);
    t.decimal('pilgrim_price', 14, 2).nullable();
    t.string('previous_currency_code', 3).nullable();
    t.decimal('previous_balance', 16, 2).nullable();
  });
  await knex.raw('ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_type_check');
  await knex.raw(
    "ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_type_check CHECK (type IN ('TOPUP','ACTIVATION','REFUND','ADJUSTMENT','CURRENCY_CHANGE'))",
  );

  // ── pilgrim_activations ──
  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.renameColumn('coins', 'legacy_coins');
  });
  await knex.raw('ALTER TABLE pilgrim_activations ALTER COLUMN legacy_coins DROP NOT NULL');
  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.decimal('amount', 14, 2).notNullable().defaultTo(0);
    t.string('currency_code', 3).nullable();
  });
  await knex.raw(
    'UPDATE pilgrim_activations pa SET currency_code = a.currency_code FROM agencies a WHERE a.id = pa.agency_id',
  );
};

exports.down = async function (knex: Knex) {
  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.dropColumns('amount', 'currency_code');
  });
  await knex.raw('UPDATE pilgrim_activations SET legacy_coins = 0 WHERE legacy_coins IS NULL');
  await knex.raw('ALTER TABLE pilgrim_activations ALTER COLUMN legacy_coins SET NOT NULL');
  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.renameColumn('legacy_coins', 'coins');
  });

  // Money-era ledger rows have no coin meaning.
  await knex('wallet_transactions').whereNull('legacy_coins').delete();
  await knex.raw('ALTER TABLE wallet_transactions DROP CONSTRAINT wallet_transactions_type_check');
  await knex.raw(
    "ALTER TABLE wallet_transactions ADD CONSTRAINT wallet_transactions_type_check CHECK (type IN ('TOPUP','ACTIVATION','REFUND','ADJUSTMENT'))",
  );
  await knex.schema.alterTable('wallet_transactions', (t) => {
    t.dropColumns('amount', 'balance_after', 'pilgrim_price', 'previous_currency_code', 'previous_balance');
  });
  await knex.raw('ALTER TABLE wallet_transactions ALTER COLUMN legacy_coins SET NOT NULL');
  await knex.raw('ALTER TABLE wallet_transactions ALTER COLUMN legacy_coins_after SET NOT NULL');
  await knex.schema.alterTable('wallet_transactions', (t) => {
    t.renameColumn('legacy_coins', 'coins');
    t.renameColumn('legacy_coins_after', 'coins_after');
    t.renameColumn('legacy_coin_price', 'coin_price');
  });

  await knex.schema.alterTable('billing_currencies', (t) => {
    t.decimal('coin_price', 14, 2).notNullable().defaultTo(1);
  });
  await knex.raw('ALTER TABLE billing_currencies ADD CONSTRAINT billing_currencies_price_check CHECK (coin_price > 0)');

  await knex.raw('ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_pilgrim_price_check');
  await knex.raw('ALTER TABLE agencies DROP CONSTRAINT IF EXISTS agencies_balance_check');
  await knex.schema.alterTable('agencies', (t) => {
    t.dropColumns('balance', 'pilgrim_price');
  });
  await knex.schema.alterTable('agencies', (t) => {
    t.renameColumn('legacy_coin_balance', 'coin_balance');
  });
  await knex.raw('ALTER TABLE agencies ADD CONSTRAINT agencies_coin_balance_check CHECK (coin_balance >= 0)');
};
