import type { Knex } from 'knex';

/**
 * Trial period for agencies and a full activation history.
 *
 *   agencies.trial_until            last day (inclusive) of the free test period; NULL = no trial.
 *                                   While it lasts, adding a pilgrim to a group costs no coin.
 *   pilgrim_activations.source      where the activation came from, never changes:
 *                                   PAID (a coin was taken), TRIAL (test period), LEGACY (grouped
 *                                   before billing started). Trial activations stay usable after
 *                                   the trial ends; they are only marked.
 *   pilgrim_activations.reused_from_id / closed_at
 *                                   one row per pilgrim × group: an unused (FREE) activation that is
 *                                   used for a new group is closed as REUSED and a new row is opened
 *                                   that points back to it. group_id / agency_id of a row never change.
 */
exports.up = async function (knex: Knex) {
  await knex.schema.alterTable('agencies', (t) => {
    t.date('trial_until').nullable();
  });

  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.string('source', 10).notNullable().defaultTo('PAID');
    t.uuid('reused_from_id').nullable();
    t.timestamp('closed_at').nullable();
    t.foreign('reused_from_id').references('pilgrim_activations.id').onDelete('SET NULL');
    t.index(['pilgrim_id', 'created_at']);
  });
  // Rows written by migration 079 for pilgrims already in a group cost nothing.
  await knex('pilgrim_activations').where({ coins: 0 }).update({ source: 'LEGACY' });

  await knex.raw(
    "ALTER TABLE pilgrim_activations ADD CONSTRAINT pilgrim_activations_source_check CHECK (source IN ('PAID','TRIAL','LEGACY'))",
  );
  await knex.raw('ALTER TABLE pilgrim_activations DROP CONSTRAINT pilgrim_activations_status_check');
  await knex.raw(
    "ALTER TABLE pilgrim_activations ADD CONSTRAINT pilgrim_activations_status_check CHECK (status IN ('IN_USE','FREE','CONSUMED','REFUND_PENDING','REFUNDED','REUSED'))",
  );
};

exports.down = async function (knex: Knex) {
  // REUSED does not exist before this migration; such rows were used up for a later group.
  await knex('pilgrim_activations').where({ status: 'REUSED' }).update({ status: 'CONSUMED', consumed_at: knex.raw('closed_at') });
  await knex.raw('ALTER TABLE pilgrim_activations DROP CONSTRAINT pilgrim_activations_status_check');
  await knex.raw(
    "ALTER TABLE pilgrim_activations ADD CONSTRAINT pilgrim_activations_status_check CHECK (status IN ('IN_USE','FREE','CONSUMED','REFUND_PENDING','REFUNDED'))",
  );
  await knex.raw('ALTER TABLE pilgrim_activations DROP CONSTRAINT IF EXISTS pilgrim_activations_source_check');
  await knex.schema.alterTable('pilgrim_activations', (t) => {
    t.dropIndex(['pilgrim_id', 'created_at']);
    t.dropForeign(['reused_from_id']);
    t.dropColumns('source', 'reused_from_id', 'closed_at');
  });
  await knex.schema.alterTable('agencies', (t) => {
    t.dropColumn('trial_until');
  });
};
