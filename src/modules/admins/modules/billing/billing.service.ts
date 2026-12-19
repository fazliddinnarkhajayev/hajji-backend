import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Knex } from 'knex';
import { KNEX_CONNECTION } from 'src/core/database/database.constants';
import { TABLE_NAMES } from 'src/shared/constants';
import { BillingService, money, moneyRow } from 'src/shared/services/billing.service';
import {
  AdjustDto, CreateCurrencyDto, DecideRefundDto, RefundRequestsQueryDto, SetAgencyPricingDto, TopupDto, UpdateCurrencyDto,
} from './dto/billing.dto';

const C = TABLE_NAMES.BILLING_CURRENCIES;
const AG = TABLE_NAMES.AGENCIES;
const R = TABLE_NAMES.REFUND_REQUESTS;
const A = TABLE_NAMES.PILGRIM_ACTIVATIONS;
const T = TABLE_NAMES.WALLET_TRANSACTIONS;

/** Admin side of billing: currencies, each agency's currency and pilgrim price, top-ups and refund decisions. */
@Injectable()
export class AdminBillingService {
  constructor(
    @Inject(KNEX_CONNECTION) private readonly db: Knex,
    private readonly billing: BillingService,
  ) {}

  // ── Currencies ─────────────────────────────────────────────

  async currencies() {
    return this.db(`${C} as c`)
      .select('c.*', this.db.raw(`(SELECT COUNT(*)::int FROM ${AG} a WHERE a.currency_code = c.code AND a.is_deleted = false) as agencies_count`))
      .orderBy([{ column: 'c.is_active', order: 'desc' }, { column: 'c.code' }]);
  }

  async createCurrency(dto: CreateCurrencyDto, userId?: string) {
    const exists = await this.db(C).where({ code: dto.code }).first();
    if (exists) throw new ConflictException('Currency already exists');
    const [row] = await this.db(C).insert({ ...dto, updated_by_id: userId ?? null }).returning('*');
    return row;
  }

  async updateCurrency(code: string, dto: UpdateCurrencyDto, userId?: string) {
    if (dto.is_active === false) {
      const used = await this.db(AG).where({ currency_code: code, is_deleted: false }).first('id');
      if (used) throw new BadRequestException('Agencies still use this currency');
    }
    const [row] = await this.db(C).where({ code }).update({ ...dto, updated_at: new Date(), updated_by_id: userId ?? null }).returning('*');
    if (!row) throw new NotFoundException('Currency not found');
    return row;
  }

  // ── Agency wallets ─────────────────────────────────────────

  /** Every agency with its currency, pilgrim price and balance, for the admin "To'lovlar" page. */
  async agencies() {
    const rows = await this.db(`${AG} as a`)
      .leftJoin(`${C} as c`, 'c.code', 'a.currency_code')
      .where('a.is_deleted', false)
      .whereNull('a.deleted_at')
      .select(
        'a.id', 'a.name', 'a.status', 'a.balance', 'a.pilgrim_price', 'a.currency_code', 'c.symbol as currency_symbol',
        this.db.raw(`to_char(a.trial_until, 'YYYY-MM-DD') as trial_until`),
        this.db.raw('(a.trial_until IS NOT NULL AND a.trial_until >= CURRENT_DATE) as trial_active'),
      )
      .orderBy('a.name');
    return rows.map(moneyRow);
  }

  private async agency(trx: Knex | Knex.Transaction, id: string, lock = false) {
    const q = trx(AG).where({ id, is_deleted: false });
    if (lock) q.forUpdate();
    const row = await q.first('id', 'currency_code', 'balance', 'pilgrim_price');
    if (!row) throw new NotFoundException('Agency not found');
    return row;
  }

  wallet(agencyId: string) {
    return this.billing.wallet(agencyId);
  }

  async transactions(agencyId: string, pageIndex = 1, pageSize = 20, type?: string) {
    await this.agency(this.db, agencyId);
    return this.billing.transactions(agencyId, pageIndex, pageSize, type);
  }

  /**
   * Sets the agency's pilgrim price and/or moves it to another currency. A currency change needs
   * the balance in the new currency and the price in it (both converted by the admin) and writes a
   * CURRENCY_CHANGE ledger row with the old currency and balance. Pilgrims already paid for keep
   * the amount they were charged.
   */
  async setPricing(agencyId: string, dto: SetAgencyPricingDto, userId?: string) {
    await this.db.transaction(async (trx) => {
      const agency = await this.agency(trx, agencyId, true);
      const changesCurrency = dto.currency_code !== undefined && dto.currency_code !== agency.currency_code;

      if (changesCurrency) {
        const currency = await trx(C).where({ code: dto.currency_code, is_active: true }).first();
        if (!currency) throw new BadRequestException('Unknown or inactive currency');
        if (dto.balance === undefined || dto.pilgrim_price === undefined) {
          throw new BadRequestException({
            message: 'Changing the currency needs the balance and the pilgrim price in the new currency',
            code: 'CURRENCY_CHANGE_NEEDS_AMOUNTS',
          });
        }
        const balance = money(dto.balance);
        await trx(AG).where({ id: agencyId }).update({
          currency_code: dto.currency_code,
          balance,
          pilgrim_price: money(dto.pilgrim_price),
          updated_at: new Date(),
        });
        await trx(T).insert({
          agency_id: agencyId,
          type: 'CURRENCY_CHANGE',
          amount: 0,
          balance_after: balance,
          currency_code: dto.currency_code,
          previous_currency_code: agency.currency_code,
          previous_balance: agency.balance,
          pilgrim_price: money(dto.pilgrim_price),
          note: dto.note ?? null,
          created_by_id: userId ?? null,
        });
        return;
      }

      if (dto.balance !== undefined && money(dto.balance) !== money(agency.balance)) {
        throw new BadRequestException('The balance is set here only with a currency change; use a top-up or an adjustment');
      }
      if (dto.pilgrim_price !== undefined) {
        await trx(AG).where({ id: agencyId }).update({ pilgrim_price: money(dto.pilgrim_price), updated_at: new Date() });
      }
    });
    return this.billing.wallet(agencyId);
  }

  /**
   * Starts or extends the agency's free test period. null ends it now: a running trial gets
   * yesterday as its last day (so both panels still show when it ended), otherwise nothing changes.
   */
  async setTrial(agencyId: string, trialUntil: string | null) {
    await this.agency(this.db, agencyId);
    const q = this.db(AG).where({ id: agencyId });
    if (trialUntil === null) {
      await q.where('trial_until', '>=', this.db.raw('CURRENT_DATE'))
        .update({ trial_until: this.db.raw(`CURRENT_DATE - 1`), updated_at: new Date() });
    } else {
      await q.update({ trial_until: trialUntil, updated_at: new Date() });
    }
    return this.billing.wallet(agencyId);
  }

  /** One pilgrim's activations in every agency, newest first (one row per group). */
  async pilgrimActivations(pilgrimId: string) {
    const rows = await this.db(`${A} as pa`)
      .join(`${AG} as ag`, 'ag.id', 'pa.agency_id')
      .leftJoin(`${TABLE_NAMES.GROUPS} as g`, 'g.id', 'pa.group_id')
      .where('pa.pilgrim_id', pilgrimId)
      .select(
        'pa.id', 'pa.agency_id', 'ag.name as agency_name', 'pa.group_id', 'g.name as group_name', 'pa.status', 'pa.source',
        'pa.amount', 'pa.currency_code', 'pa.reused_from_id', 'pa.transaction_id', 'pa.created_at', 'pa.consumed_at', 'pa.closed_at',
      )
      .orderBy('pa.created_at', 'desc');
    return rows.map(moneyRow);
  }

  async topup(agencyId: string, dto: TopupDto, userId?: string) {
    await this.db.transaction(async (trx) => {
      await this.agency(trx, agencyId);
      await this.billing.move(trx, agencyId, dto.amount, {
        type: 'TOPUP',
        paid_amount: money(dto.amount),
        reference: dto.reference ?? null,
        note: dto.note ?? null,
        created_by_id: userId ?? null,
      });
    });
    return this.billing.wallet(agencyId);
  }

  async adjust(agencyId: string, dto: AdjustDto, userId?: string) {
    await this.db.transaction(async (trx) => {
      await this.agency(trx, agencyId);
      await this.billing.move(trx, agencyId, dto.amount, { type: 'ADJUSTMENT', note: dto.note, created_by_id: userId ?? null });
    });
    return this.billing.wallet(agencyId);
  }

  // ── Refund requests ────────────────────────────────────────

  async refundRequests(q: RefundRequestsQueryDto) {
    const pageIndex = q.page_index ?? 1;
    const pageSize = q.page_size ?? 20;
    const base = this.db(`${R} as r`);
    if (q.status) base.where('r.status', q.status);
    if (q.agency_id) base.where('r.agency_id', q.agency_id);
    const [{ count }] = await base.clone().count('* as count');
    const items = await refundRequestSelect(this.db, base.clone())
      .orderByRaw(`(r.status = 'PENDING') DESC, r.created_at DESC`)
      .limit(pageSize)
      .offset((pageIndex - 1) * pageSize);
    return this.billing.page(items.map(moneyRow), Number(count), pageIndex, pageSize);
  }

  /** For the badge on the "Qaytarish arizalari" tab. */
  async pendingCount() {
    const [{ pending }] = await this.db(R).where({ status: 'PENDING' }).count('* as pending');
    return { pending: Number(pending) };
  }

  private async pendingRequest(trx: Knex.Transaction, id: string) {
    const req = await trx(R).where({ id }).forUpdate().first();
    if (!req) throw new NotFoundException('Refund request not found');
    if (req.status !== 'PENDING') throw new BadRequestException('Refund request is already decided');
    const activation = await trx(A).where({ id: req.activation_id }).forUpdate().first();
    if (!activation) throw new NotFoundException('Activation not found');
    return { req, activation };
  }

  /**
   * Gives back the amount the activation was charged (not today's price) and closes it. An
   * activation paid in a currency the agency no longer uses can't be refunded automatically.
   */
  async approve(id: string, dto: DecideRefundDto, userId?: string) {
    await this.db.transaction(async (trx) => {
      const { req, activation } = await this.pendingRequest(trx, id);
      const amount = money(activation.amount);
      let transactionId: string | null = null;
      if (amount > 0) {
        const agency = await this.agency(trx, req.agency_id, true);
        if (activation.currency_code && activation.currency_code !== agency.currency_code) {
          throw new BadRequestException({
            message: `Paid in ${activation.currency_code}, the agency now uses ${agency.currency_code}; refund it with an adjustment`,
            code: 'REFUND_CURRENCY_MISMATCH',
          });
        }
        const tx = await this.billing.move(trx, req.agency_id, amount, {
          type: 'REFUND',
          pilgrim_count: 1,
          group_id: activation.group_id,
          note: `Ariza #${req.number}`,
          created_by_id: userId ?? null,
        });
        transactionId = tx.id;
      }
      await trx(A).where({ id: activation.id }).update({ status: 'REFUNDED', updated_at: new Date() });
      await trx(R).where({ id }).update({
        status: 'APPROVED', admin_comment: dto.admin_comment ?? null, decided_by_id: userId ?? null, decided_at: new Date(), transaction_id: transactionId,
      });
    });
    return this.one(id);
  }

  /** Nothing back: the activation returns to what it was when the request was sent. */
  async reject(id: string, dto: DecideRefundDto, userId?: string) {
    await this.db.transaction(async (trx) => {
      const { req, activation } = await this.pendingRequest(trx, id);
      const restored = req.previous_status;
      await trx(A).where({ id: activation.id }).update({
        status: restored, updated_at: new Date(), consumed_at: restored === 'CONSUMED' ? new Date() : null,
      });
      await trx(R).where({ id }).update({
        status: 'REJECTED', admin_comment: dto.admin_comment ?? null, decided_by_id: userId ?? null, decided_at: new Date(),
      });
    });
    return this.one(id);
  }

  private async one(id: string) {
    const row = await refundRequestSelect(this.db, this.db(`${R} as r`).where('r.id', id)).first();
    return row && moneyRow(row);
  }
}

/** Refund request rows with agency, pilgrim and group names (shared with the agency side). */
export function refundRequestSelect(db: Knex, q: Knex.QueryBuilder) {
  return q
    .join(`${A} as pa`, 'pa.id', 'r.activation_id')
    .join(`${AG} as ag`, 'ag.id', 'r.agency_id')
    .leftJoin(`${TABLE_NAMES.PILGRIMS} as p`, 'p.id', 'pa.pilgrim_id')
    .leftJoin(`${TABLE_NAMES.GROUPS} as g`, 'g.id', 'pa.group_id')
    .leftJoin(`${TABLE_NAMES.USERS} as du`, 'du.id', 'r.decided_by_id')
    .select(
      'r.id', 'r.number', 'r.agency_id', 'ag.name as agency_name', 'r.activation_id', 'r.reason', 'r.comment', 'r.status',
      'r.previous_status', 'r.had_documents', 'r.admin_comment', 'r.created_at', 'r.decided_at', 'du.username as decided_by_name',
      'pa.amount', 'pa.currency_code', 'pa.source', 'pa.pilgrim_id', 'pa.group_id', 'g.name as group_name', 'p.passport_number',
      db.raw(`NULLIF(TRIM(CONCAT_WS(' ', p.last_name, p.first_name, p.middle_name)), '') as pilgrim_name`),
    );
}
