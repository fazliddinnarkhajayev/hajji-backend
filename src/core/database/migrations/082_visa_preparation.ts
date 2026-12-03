import type { Knex } from 'knex';

exports.up = async function (db: Knex) {
  await db.schema.createTable('visa_preparation_jobs', (t) => {
    t.uuid('id').primary().defaultTo(db.raw('gen_random_uuid()'));
    t.uuid('agency_id').notNullable().references('agencies.id');
    t.uuid('pilgrim_id').notNullable().references('pilgrims.id');
    t.uuid('staff_id').notNullable().references('users.id');
    t.string('workflow', 40).notNullable();
    t.string('status', 30).notNullable().defaultTo('CREATED');
    t.integer('version').notNullable().defaultTo(0);
    t.jsonb('missing_fields').notNullable().defaultTo('[]');
    t.jsonb('filled_fields').notNullable().defaultTo('[]');
    t.string('error_code', 40).nullable();
    t.string('external_status', 20).notNullable().defaultTo('UNKNOWN');
    t.string('external_reference', 120).nullable();
    t.string('external_source', 20).nullable();
    t.timestamp('external_updated_at', { useTz: true }).nullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(db.fn.now());
    t.timestamp('updated_at', { useTz: true }).notNullable().defaultTo(db.fn.now());
    t.timestamp('finished_at', { useTz: true }).nullable();
    t.index(['agency_id', 'pilgrim_id', 'created_at']);
  });
  await db.raw(`CREATE UNIQUE INDEX visa_one_active_job ON visa_preparation_jobs (agency_id, pilgrim_id)
    WHERE status NOT IN ('COMPLETED', 'FAILED', 'CANCELLED')`);
  await db.raw(`ALTER TABLE visa_preparation_jobs ADD CONSTRAINT visa_job_status CHECK
    (status IN ('CREATED','VALIDATING','READY','FILLING','WAITING_FOR_USER','READY_FOR_REVIEW','COMPLETED','FAILED','CANCELLED'))`);
  await db.schema.createTable('visa_preparation_grants', (t) => {
    t.uuid('id').primary().defaultTo(db.raw('gen_random_uuid()'));
    t.uuid('job_id').notNullable().references('visa_preparation_jobs.id').onDelete('CASCADE');
    t.string('code_hash', 64).notNullable().unique();
    t.string('challenge', 64).notNullable();
    t.string('session_hash', 64).nullable().unique();
    t.timestamp('expires_at', { useTz: true }).notNullable();
    t.timestamp('used_at', { useTz: true }).nullable();
    t.timestamp('session_expires_at', { useTz: true }).nullable();
    t.timestamp('revoked_at', { useTz: true }).nullable();
  });
  await db.schema.createTable('visa_preparation_events', (t) => {
    t.uuid('id').primary().defaultTo(db.raw('gen_random_uuid()'));
    t.uuid('job_id').notNullable().references('visa_preparation_jobs.id').onDelete('CASCADE');
    t.uuid('actor_id').notNullable().references('users.id');
    t.string('kind', 40).notNullable();
    t.string('status', 30).nullable();
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(db.fn.now());
  });
};

exports.down = async function (db: Knex) {
  await db.schema.dropTable('visa_preparation_events');
  await db.schema.dropTable('visa_preparation_grants');
  await db.schema.dropTable('visa_preparation_jobs');
};
