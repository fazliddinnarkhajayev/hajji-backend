import { BadRequestException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Knex } from 'knex';
import { KNEX_CONNECTION } from 'src/core/database/database.constants';
import { TABLE_NAMES } from '../constants/table-names';
import { effectiveStatusSql } from '../dao/group-status';
import { PaginatedResult } from '../interfaces/pagination.interface';

/** Money is kept with 2 decimals (numeric(…,2) columns); pg returns it as a string. */
export const money = (v: number | string | null | undefined): number => Math.round(Number(v ?? 0) * 100) / 100;

/** numeric columns come from pg as strings; the API sends numbers. */
export function moneyRow<R extends Record<string, any>>(row: R): R {
  const out: Record<string, any> = { ...row };
  for (const k of ['amount', 'balance', 'balance_after', 'pilgrim_price', 'previous_balance', 'paid_amount']) {
    if (out[k] !== null && out[k] !== undefined) out[k] = money(out[k]);
  }
  return out as R;
}

/** REUSED: an unused activation that was carried over to a new row for the next group. */
export const ACTIVATION_STATUSES = ['IN_USE', 'FREE', 'CONSUMED', 'REFUND_PENDING', 'REFUNDED', 'REUSED'] as const;
export type ActivationStatus = (typeof ACTIVATION_STATUSES)[number];
/** Statuses covered by the partial unique index: at most one per pilgrim and agency. */
export const LIVE_ACTIVATION_STATUSES: ActivationStatus[] = ['IN_USE', 'FREE', 'REFUND_PENDING'];

/** Where an activation came from; copied unchanged when it is reused. */
export const ACTIVATION_SOURCES = ['PAID', 'TRIAL', 'LEGACY'] as const;
export type ActivationSource = (typeof ACTIVATION_SOURCES)[number];

/** CURRENCY_CHANGE: an admin moved the agency to another currency and set the balance in it. */
export const TRANSACTION_TYPES = ['TOPUP', 'ACTIVATION', 'REFUND', 'ADJUSTMENT', 'CURRENCY_CHANGE'] as const;
export type TransactionType = (typeof TRANSACTION_TYPES)[number];

export const REFUND_REASONS = ['WRONG_PILGRIM', 'TRIP_CANCELLED', 'DOUBLE_CHARGE', 'OTHER'] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export interface PilgrimActivation {
  id: string;
  agency_id: string;
  pilgrim_id: string;
  status: ActivationStatus;
  source: ActivationSource;
  /**
   * What was charged, in currency_code: the agency's pilgrim price at that moment. Fixed forever (a
   * later price change does not touch it) and copied onto the rows it is reused into, so a refund
   * gives back exactly that. 0 for trial, legacy (coin-era) and free-price rows. numeric → string.
   */
  amount: string;
  currency_code: string | null;
  group_id: string | null;
  transaction_id: string | null;
  reused_from_id: string | null;
  created_at: Date;
  updated_at: Date;
  consumed_at: Date | null;
  closed_at: Date | null;
}

const A = TABLE_NAMES.PILGRIM_ACTIVATIONS;
const T = TABLE_NAMES.WALLET_TRANSACTIONS;
const AG = TABLE_NAMES.AGENCIES;

/** Thrown when the balance is too low. The filter passes `code`, `need`, `have` and `currency` to the client. */
export class InsufficientBalanceException extends HttpException {
  constructor(need: number, have: number, currency: string) {
    super(
      {
        message: `Not enough balance: ${need} ${currency} needed, ${have} ${currency} available`,
        code: 'INSUFFICIENT_BALANCE',
        need,
        have,
        currency,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}

/**
 * The billing rules shared by the agency and admin modules. The agency has a balance in its own
 * currency and a per-agency pilgrim price; adding a pilgrim to a group takes that price. Every
 * method that changes money takes the caller's transaction, so a failed group add or refund never
 * leaves a half-written balance.
 */
@Injectable()
export class BillingService {
  constructor(@Inject(KNEX_CONNECTION) private readonly db: Knex) {}

  // ── Balance and ledger ─────────────────────────────────────

  /**
   * Adds `amount` (negative to take) to the balance and writes the ledger row in the agency's
   * currency. The balance check is part of the UPDATE, so two operators clicking at once can't push
   * it below zero.
   */
  async move(
    trx: Knex.Transaction,
    agencyId: string,
    amount: number,
    entry: {
      type: TransactionType;
      created_by_id?: string | null;
      pilgrim_count?: number | null;
      group_id?: string | null;
      pilgrim_price?: number | null;
      paid_amount?: number | null;
      reference?: string | null;
      note?: string | null;
    },
  ): Promise<{ id: string; balance_after: string; currency_code: string }> {
    const value = money(amount);
    const q = trx(AG).where({ id: agencyId });
    if (value < 0) q.where('balance', '>=', -value);
    const [row] = await q.update({ balance: trx.raw('balance + ?', [value]) }).returning(['balance', 'currency_code']);
    if (!row) {
      const agency = await trx(AG).where({ id: agencyId }).first('balance', 'currency_code');
      if (!agency) throw new NotFoundException('Agency not found');
      throw new InsufficientBalanceException(-value, money(agency.balance), agency.currency_code);
    }
    const [tx] = await trx(T)
      .insert({ agency_id: agencyId, amount: value, balance_after: row.balance, currency_code: row.currency_code, ...entry })
      .returning(['id', 'balance_after', 'currency_code']);
    return tx;
  }

  // ── Activations ────────────────────────────────────────────

  async findLive(trx: Knex.Transaction | Knex, agencyId: string, pilgrimId: string): Promise<PilgrimActivation | undefined> {
    return trx(A)
      .where({ agency_id: agencyId, pilgrim_id: pilgrimId })
      .whereIn('status', LIVE_ACTIVATION_STATUSES)
      .forUpdate()
      .first();
  }

  /** True while the agency's test period lasts (trial_until is the last free day, inclusive). */
  async isTrialActive(trx: Knex.Transaction | Knex, agencyId: string): Promise<boolean> {
    const row: { active?: boolean } | undefined = await trx(AG)
      .where({ id: agencyId })
      .first(trx.raw('(trial_until IS NOT NULL AND trial_until >= CURRENT_DATE) as active')) as any;
    return Boolean(row?.active);
  }

  /**
   * Called inside the group-add transaction, before the membership row is written. Every group
   * gets its own activation row; rows are never moved to another group or agency.
   *
   *   - The pilgrim holds a live activation in this agency (FREE: left a group before visa/ticket
   *     work): it is closed as REUSED and a new row is opened from it, free of charge, keeping its
   *     source and the amount it was paid at (the current price does not matter).
   *   - The agency is in its test period: a TRIAL row, nothing taken.
   *   - Otherwise the agency's current pilgrim_price is taken and stored on a PAID row, or the whole
   *     add fails with 402. A price of 0 opens a PAID row worth 0 without a ledger row.
   *
   * `agencyId` must be the group's agency.
   */
  async activateForGroup(
    trx: Knex.Transaction,
    agencyId: string,
    pilgrimId: string,
    groupId: string,
    userId?: string | null,
  ): Promise<{ charged: number; currency_code: string | null; activation_id: string; source: ActivationSource }> {
    const live = await this.findLive(trx, agencyId, pilgrimId);
    if (live?.status === 'REFUND_PENDING') {
      throw new BadRequestException({ message: 'A refund request for this pilgrim is pending', code: 'REFUND_PENDING' });
    }

    const open = async (row: Partial<PilgrimActivation>): Promise<string> => {
      const [created] = await trx(A)
        .insert({ agency_id: agencyId, pilgrim_id: pilgrimId, group_id: groupId, status: 'IN_USE', ...row })
        .returning('id');
      return created.id;
    };

    if (live) {
      // Close the old row first: the partial unique index allows one live row per pilgrim and agency.
      const now = new Date();
      await trx(A).where({ id: live.id }).update({ status: 'REUSED', closed_at: now, updated_at: now });
      const id = await open({ source: live.source, amount: live.amount, currency_code: live.currency_code, reused_from_id: live.id });
      return { charged: 0, currency_code: live.currency_code, activation_id: id, source: live.source };
    }

    const agency = await trx(AG).where({ id: agencyId }).first('pilgrim_price', 'currency_code');
    if (!agency) throw new NotFoundException('Agency not found');
    const currency: string = agency.currency_code;

    if (await this.isTrialActive(trx, agencyId)) {
      const id = await open({ source: 'TRIAL', amount: '0', currency_code: currency });
      return { charged: 0, currency_code: currency, activation_id: id, source: 'TRIAL' };
    }

    const price = money(agency.pilgrim_price);
    let transactionId: string | null = null;
    if (price > 0) {
      const tx = await this.move(trx, agencyId, -price, {
        type: 'ACTIVATION',
        pilgrim_count: 1,
        group_id: groupId,
        pilgrim_price: price,
        created_by_id: userId ?? null,
      });
      transactionId = tx.id;
    }
    const id = await open({ source: 'PAID', amount: String(price), currency_code: currency, transaction_id: transactionId });
    return { charged: price, currency_code: currency, activation_id: id, source: 'PAID' };
  }

  /** IN_TRIP / TRIP_ENDED etc. for one group, read from the same rules the lists use. */
  private async groupStatus(trx: Knex.Transaction, groupId: string): Promise<string | undefined> {
    const row: { status?: string } | undefined = await trx(`${TABLE_NAMES.GROUPS} as g`)
      .where('g.id', groupId)
      .first(trx.raw(`${effectiveStatusSql('g')} as status`)) as any;
    return row?.status;
  }

  /**
   * What the activation becomes when the pilgrim leaves the group: FREE (usable for the next
   * group) if no visa/ticket work was started and the trip hasn't begun, CONSUMED otherwise.
   * Call it before the membership row is deleted.
   */
  async releaseMember(trx: Knex.Transaction, groupId: string, pilgrimId: string): Promise<ActivationStatus | null> {
    const member = await trx(TABLE_NAMES.GROUP_MEMBERS).where({ group_id: groupId, pilgrim_id: pilgrimId }).first('visa_status', 'ticket_status');
    if (!member) return null;
    const group = await trx(TABLE_NAMES.GROUPS).where({ id: groupId }).first('agency_id');
    if (!group) return null;
    const live = await trx(A)
      .where({ agency_id: group.agency_id, pilgrim_id: pilgrimId, group_id: groupId, status: 'IN_USE' })
      .forUpdate()
      .first();
    if (!live) return null;
    const status = await this.groupStatus(trx, groupId);
    const started = status === 'IN_TRIP' || status === 'TRIP_ENDED';
    const hadDocs = member.visa_status !== 'NONE' || member.ticket_status !== 'NONE';
    const next: ActivationStatus = started || hadDocs ? 'CONSUMED' : 'FREE';
    await trx(A).where({ id: live.id }).update({
      status: next,
      updated_at: new Date(),
      consumed_at: next === 'CONSUMED' ? new Date() : null,
    });
    return next;
  }

  /** releaseMember for every member of a group that is being deleted. */
  async releaseGroup(trx: Knex.Transaction, groupId: string): Promise<void> {
    const members = await trx(TABLE_NAMES.GROUP_MEMBERS).where({ group_id: groupId }).pluck('pilgrim_id');
    for (const pilgrimId of members) await this.releaseMember(trx, groupId, pilgrimId);
  }

  /** Visa/ticket edits are only for activated members (current ones were migrated as activated). */
  async assertMembersActivated(groupId: string, pilgrimIds: string[]): Promise<void> {
    if (pilgrimIds.length === 0) return;
    // Only the group's own agency's activation counts.
    const ok: string[] = await this.db(`${A} as pa`)
      .join(`${TABLE_NAMES.GROUPS} as g`, function () {
        this.on('g.id', '=', 'pa.group_id').andOn('g.agency_id', '=', 'pa.agency_id');
      })
      .where({ 'pa.group_id': groupId, 'pa.status': 'IN_USE' })
      .whereIn('pa.pilgrim_id', pilgrimIds)
      .pluck('pa.pilgrim_id');
    const missing = pilgrimIds.filter((id) => !ok.includes(id));
    if (missing.length) {
      throw new HttpException(
        { message: 'Pilgrim is not activated for this group', code: 'PILGRIM_NOT_ACTIVATED', pilgrim_ids: missing },
        HttpStatus.FORBIDDEN,
      );
    }
  }

  // ── Wallet views ───────────────────────────────────────────

  async wallet(agencyId: string) {
    const row = await this.db(`${AG} as a`)
      .leftJoin(`${TABLE_NAMES.BILLING_CURRENCIES} as c`, 'c.code', 'a.currency_code')
      .where('a.id', agencyId)
      .first(
        'a.id as agency_id', 'a.balance', 'a.pilgrim_price', 'a.currency_code',
        this.db.raw(`to_char(a.trial_until, 'YYYY-MM-DD') as trial_until`),
        'c.name as currency_name', 'c.symbol as currency_symbol',
        this.db.raw('(a.trial_until IS NOT NULL AND a.trial_until >= CURRENT_DATE) as trial_active'),
      );
    if (!row) throw new NotFoundException('Agency not found');
    const balance = money(row.balance);
    const price = money(row.pilgrim_price);
    const stats: Record<string, number> | undefined = await this.db(A)
      .where({ agency_id: agencyId })
      .first(
        this.db.raw(`COUNT(*) FILTER (WHERE status = 'IN_USE')::int as in_use`),
        this.db.raw(`COUNT(*) FILTER (WHERE status = 'FREE')::int as free`),
        this.db.raw(`COUNT(*) FILTER (WHERE source = 'TRIAL' AND reused_from_id IS NULL)::int as trial_activations`),
        this.db.raw(`COUNT(*) FILTER (WHERE source = 'TRIAL' AND status = 'IN_USE')::int as trial_in_use`),
        this.db.raw(`COUNT(*) FILTER (WHERE source = 'TRIAL' AND status = 'FREE')::int as trial_free`),
      ) as any;
    // Totals come from the ledger (reused rows carry the amount too, so summing rows would double
    // it), in the current currency only: totals in an earlier currency can't be added to it.
    const ledger: Record<string, string> | undefined = await this.db(T)
      .where({ agency_id: agencyId, currency_code: row.currency_code })
      .whereNull('legacy_coins')
      .first(
        this.db.raw(`COALESCE(SUM(amount) FILTER (WHERE type = 'TOPUP'), 0) as topped_up`),
        this.db.raw(`COALESCE(-SUM(amount) FILTER (WHERE type = 'ACTIVATION'), 0) as activated`),
        this.db.raw(`COALESCE(SUM(amount) FILTER (WHERE type = 'REFUND'), 0) as refunded`),
      ) as any;
    return {
      agency_id: row.agency_id,
      balance,
      pilgrim_price: price,
      currency: { code: row.currency_code, name: row.currency_name, symbol: row.currency_symbol },
      /** How many more pilgrims the balance pays for; null when the price is 0 (no limit). */
      pilgrims_left: price > 0 ? Math.floor(balance / price) : null,
      topped_up: money(ledger?.topped_up),
      spent: money(Number(ledger?.activated ?? 0) - Number(ledger?.refunded ?? 0)),
      in_use: stats?.in_use ?? 0,
      free: stats?.free ?? 0,
      trial: {
        active: Boolean(row.trial_active),
        until: row.trial_until ?? null,
        activations: stats?.trial_activations ?? 0,
        in_use: stats?.trial_in_use ?? 0,
        free: stats?.trial_free ?? 0,
      },
    };
  }

  /** Money-era ledger rows (coin-era rows stay in the table with legacy_* columns but are not shown). */
  async transactions(agencyId: string, pageIndex = 1, pageSize = 20, type?: string) {
    const base = this.db(`${T} as t`).where('t.agency_id', agencyId).whereNull('t.legacy_coins');
    if (type) base.where('t.type', type);
    const [{ count }] = await base.clone().count('* as count');
    const items = await base
      .clone()
      .leftJoin(`${TABLE_NAMES.GROUPS} as g`, 'g.id', 't.group_id')
      .leftJoin(`${TABLE_NAMES.USERS} as u`, 'u.id', 't.created_by_id')
      .select(
        't.id', 't.agency_id', 't.type', 't.amount', 't.balance_after', 't.currency_code', 't.pilgrim_price',
        't.previous_currency_code', 't.previous_balance', 't.pilgrim_count', 't.group_id', 't.paid_amount',
        't.reference', 't.note', 't.created_by_id', 't.created_at',
        'g.name as group_name', 'u.username as created_by_name',
      )
      .orderBy('t.created_at', 'desc')
      .limit(pageSize)
      .offset((pageIndex - 1) * pageSize);
    return this.page(items.map(moneyRow), Number(count), pageIndex, pageSize);
  }

  page<T>(items: T[], total: number, pageIndex: number, pageSize: number): PaginatedResult<T> {
    return new PaginatedResult(items, this.meta(total, pageIndex, pageSize));
  }

  meta(total: number, pageIndex: number, pageSize: number) {
    return { total_items_count: total, total_pages_count: Math.ceil(total / pageSize) || 1, page_size: pageSize, page_index: pageIndex };
  }
}
