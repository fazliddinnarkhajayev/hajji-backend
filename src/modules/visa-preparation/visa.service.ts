import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { Knex } from 'knex';
import { realpath, stat } from 'fs/promises';
import { resolve, relative, isAbsolute, extname } from 'path';
import { KNEX_CONNECTION } from '../../core/database/database.constants';
import { CreateVisaDto, ExternalVisaDto, ProgressVisaDto } from './visa.dto';
import { allowedTransition, requirements, TERMINAL } from './visa-policy';

const J = 'visa_preparation_jobs', G = 'visa_preparation_grants', E = 'visa_preparation_events';
export const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const random = () => randomBytes(32).toString('hex');
type Actor = { user_id: string; agency_id: string; type?: string };

@Injectable()
export class VisaPreparationService {
  constructor(@Inject(KNEX_CONNECTION) private readonly db: Knex) {}
  async member(actor: Actor, db = this.db) {
    if (actor?.type !== 'AGENCY_USER' || !actor.user_id || !actor.agency_id) throw new ForbiddenException('AGENCY_REQUIRED');
    const member = await db('agency_users as au').join('users as u', 'u.id', 'au.user_id').join('agencies as a', 'a.id', 'au.agency_id')
      .where({ 'au.user_id': actor.user_id, 'au.agency_id': actor.agency_id, 'au.is_deleted': false, 'au.status': 'ACTIVE', 'u.is_deleted': false, 'u.is_blocked': false, 'a.is_deleted': false, 'a.status': 'ACTIVE' }).first('au.id');
    if (!member) throw new ForbiddenException('MEMBERSHIP_REQUIRED');
  }
  async pilgrim(actor: Actor, id: string, db = this.db) {
    await this.member(actor, db);
    const p = await db('pilgrims').where({ id, agency_id: actor.agency_id, is_deleted: false }).first();
    if (!p) throw new NotFoundException('PILGRIM_NOT_FOUND');
    return p;
  }
  private workflow(workflow: string) {
    if (!['MOFA_UNVERIFIED', 'FIXTURE_V1'].includes(workflow)) throw new BadRequestException('UNSUPPORTED_WORKFLOW');
    if (workflow === 'FIXTURE_V1' && (process.env.NODE_ENV === 'production' || process.env.VISA_ENABLE_FIXTURE !== 'true')) throw new BadRequestException('FIXTURE_DISABLED');
  }
  async validate(actor: Actor, dto: CreateVisaDto) {
    this.workflow(dto.workflow);
    const { data, ...result } = requirements(await this.pilgrim(actor, dto.pilgrim_id), dto.workflow);
    return result;
  }
  private async event(db: Knex, job: any, kind: string) {
    await db(E).insert({ job_id: job.id, actor_id: job.staff_id, kind, status: job.status });
  }
  async create(actor: Actor, dto: CreateVisaDto) {
    this.workflow(dto.workflow);
    return this.db.transaction(async (t) => {
      await this.pilgrim(actor, dto.pilgrim_id, t);
      // Serialize creation for this pilgrim; the partial unique index also protects other writers.
      const p = await t('pilgrims').where({ id: dto.pilgrim_id, agency_id: actor.agency_id, is_deleted: false }).forUpdate().first();
      if (!p) throw new NotFoundException('PILGRIM_NOT_FOUND');
      const existing = await t(J).where({ agency_id: actor.agency_id, pilgrim_id: p.id }).whereNotIn('status', TERMINAL).first();
      if (existing) {
        if (existing.staff_id !== actor.user_id || existing.workflow !== dto.workflow) throw new ConflictException('ACTIVE_JOB_EXISTS');
        return existing;
      }
      const validation = requirements(p, dto.workflow);
      const [job] = await t(J).insert({ agency_id: actor.agency_id, staff_id: actor.user_id, pilgrim_id: p.id, workflow: dto.workflow }).returning('*');
      await this.event(t, job, 'CREATED');
      await this.event(t, { ...job, status: 'VALIDATING' }, 'VALIDATING');
      const [ready] = await t(J).where({ id: job.id }).update({ status: validation.missing_fields.length ? 'WAITING_FOR_USER' : 'READY', version: 1, missing_fields: JSON.stringify(validation.missing_fields), error_code: !validation.supported ? 'UNSUPPORTED_WORKFLOW' : validation.missing_fields.length ? 'MISSING_DATA' : null }).returning('*');
      await this.event(t, ready, 'VALIDATED');
      return ready;
    });
  }
  async job(actor: Actor, id: string, db = this.db, owner = true) {
    await this.member(actor, db);
    const job = await db(J).where({ id, agency_id: actor.agency_id }).first();
    if (!job || (owner && job.staff_id !== actor.user_id)) throw new NotFoundException('JOB_NOT_FOUND');
    await this.pilgrim(actor, job.pilgrim_id, db);
    return job;
  }
  async list(actor: Actor, pilgrimId: string) {
    await this.pilgrim(actor, pilgrimId);
    return this.db(J).where({ agency_id: actor.agency_id, pilgrim_id: pilgrimId }).orderBy('created_at', 'desc').limit(50);
  }
  async pair(actor: Actor, id: string, challenge: string) {
    return this.db.transaction(async (t) => {
      const job = await this.job(actor, id, t);
      await t(J).where({ id }).forUpdate().first();
      const current = await t(J).where({ id }).first();
      if (TERMINAL.includes(current.status)) throw new ConflictException('JOB_FINISHED');
      // Re-pairing revokes every previous capability, including a previous browser/profile.
      await t(G).where({ job_id: id }).whereNull('revoked_at').update({ revoked_at: new Date() });
      const code = random();
      await t(G).insert({ job_id: id, code_hash: hash(code), challenge, expires_at: new Date(Date.now() + 60_000) });
      await this.event(t, job, 'PAIR_REQUESTED');
      return { code, expires_in: 60 };
    });
  }
  async exchange(code: string, verifier: string) {
    return this.db.transaction(async (t) => {
      const grant = await t(G).where({ code_hash: hash(code) }).forUpdate().first();
      if (!grant || grant.used_at || grant.revoked_at || +new Date(grant.expires_at) <= Date.now() || grant.challenge !== hash(verifier)) throw new UnauthorizedException('PAIR_EXPIRED_OR_USED');
      const job = await t(J).where({ id: grant.job_id }).first();
      const actor: Actor = { user_id: job.staff_id, agency_id: job.agency_id, type: 'AGENCY_USER' };
      await this.job(actor, job.id, t);
      if (TERMINAL.includes(job.status)) throw new UnauthorizedException('JOB_FINISHED');
      const token = random();
      const expires_at = new Date(Date.now() + 15 * 60_000);
      await t(G).where({ id: grant.id }).update({ used_at: new Date(), session_hash: hash(token), session_expires_at: expires_at });
      await this.event(t, job, 'PAIRED');
      return { token, job_id: job.id, expires_at };
    });
  }
  async session(authorization?: string) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException('SESSION_REQUIRED');
    const grant = await this.db(G).where({ session_hash: hash(token) }).whereNull('revoked_at').where('session_expires_at', '>', new Date()).first();
    if (!grant) throw new UnauthorizedException('SESSION_EXPIRED');
    const job = await this.db(J).where({ id: grant.job_id }).first();
    const actor: Actor = { user_id: job.staff_id, agency_id: job.agency_id, type: 'AGENCY_USER' };
    await this.job(actor, job.id);
    return { actor, job, grant };
  }
  async payload(actor: Actor, id: string) {
    const job = await this.job(actor, id);
    const p = await this.pilgrim(actor, job.pilgrim_id);
    const agency = await this.db('agencies').where({ id: actor.agency_id }).first('name');
    const staff = await this.db('agency_users').where({ user_id: actor.user_id, agency_id: actor.agency_id, is_deleted: false }).first('first_name', 'last_name');
    return { job, context: { agency: agency.name, staff: [staff.first_name, staff.last_name].filter(Boolean).join(' ') }, pilgrim: { id: p.id, ...requirements(p, job.workflow) } };
  }
  async progress(actor: Actor, id: string, dto: ProgressVisaDto) {
    return this.db.transaction(async (t) => {
      await this.job(actor, id, t);
      const job = await t(J).where({ id }).forUpdate().first();
      // A retry of an already accepted update is a no-op, without another audit event.
      if (job.status === dto.status && (job.error_code ?? null) === (dto.error_code ?? null) && JSON.stringify(job.filled_fields) === JSON.stringify(dto.filled_fields ?? job.filled_fields)) return job;
      if (job.version !== dto.version) throw new ConflictException('STALE_VERSION');
      if (!allowedTransition(job.status, dto.status)) throw new ConflictException('INVALID_TRANSITION');
      const validation = requirements(await this.pilgrim(actor, job.pilgrim_id, t), job.workflow);
      if (['READY', 'FILLING', 'READY_FOR_REVIEW', 'COMPLETED'].includes(dto.status) && (!validation.supported || validation.missing_fields.length)) throw new ConflictException('REQUIREMENTS_NOT_MET');
      if (job.workflow === 'FIXTURE_V1') this.workflow(job.workflow);
      const [updated] = await t(J).where({ id }).update({ status: dto.status, version: job.version + 1, filled_fields: JSON.stringify(dto.filled_fields ?? job.filled_fields), missing_fields: JSON.stringify(validation.missing_fields), error_code: dto.error_code ?? null, updated_at: new Date(), finished_at: TERMINAL.includes(dto.status) ? new Date() : null }).returning('*');
      await this.event(t, updated, 'PROGRESS');
      if (TERMINAL.includes(dto.status)) await t(G).where({ job_id: id }).update({ revoked_at: new Date() });
      return updated;
    });
  }
  async cancel(actor: Actor, id: string) {
    const job = await this.job(actor, id);
    return this.progress(actor, id, { status: 'CANCELLED', version: job.version });
  }
  async revoke(actor: Actor, id: string) {
    const job = await this.job(actor, id);
    await this.db(G).where({ job_id: id }).update({ revoked_at: new Date() });
    await this.event(this.db, job, 'DISCONNECTED');
    return { revoked: true };
  }
  async external(actor: Actor, id: string, dto: ExternalVisaDto) {
    return this.db.transaction(async (t) => {
      await this.job(actor, id, t);
      const [job] = await t(J).where({ id }).update({ external_reference: dto.reference.trim(), external_status: dto.status, external_source: 'MANUAL', external_updated_at: new Date(), updated_at: new Date() }).returning('*');
      await this.event(t, job, 'EXTERNAL_MANUAL_UPDATE');
      return job;
    });
  }
  async document(actor: Actor, id: string) {
    const job = await this.job(actor, id);
    if (TERMINAL.includes(job.status)) throw new ForbiddenException('JOB_FINISHED');
    const p = await this.pilgrim(actor, job.pilgrim_id);
    if (!p.passport_photo_path) throw new NotFoundException('DOCUMENT_MISSING');
    // Reuse private passport storage; neither absolute paths nor public links leave this service.
    try {
      const root = await realpath(resolve(process.cwd(), 'private', 'passports'));
      const file = await realpath(resolve(process.cwd(), 'private', p.passport_photo_path));
      const rel = relative(root, file);
      if (!rel || rel.startsWith('..') || isAbsolute(rel) || !(await stat(file)).isFile() || !['.pdf', '.jpg', '.jpeg', '.png', '.webp'].includes(extname(file).toLowerCase())) throw new Error();
      return file;
    } catch { throw new NotFoundException('DOCUMENT_MISSING'); }
  }
}
