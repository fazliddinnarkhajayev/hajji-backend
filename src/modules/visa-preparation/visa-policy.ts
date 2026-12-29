export const STATUSES = ['CREATED', 'VALIDATING', 'READY', 'FILLING', 'WAITING_FOR_USER', 'READY_FOR_REVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'] as const;
export type Status = typeof STATUSES[number];
export const TERMINAL = ['COMPLETED', 'FAILED', 'CANCELLED'];
export const WORKFLOWS = ['MOFA_V1', 'MOFA_UNVERIFIED', 'FIXTURE_V1'];
export const SUPPORTED = ['MOFA_V1', 'FIXTURE_V1'];
export const FIELDS = ['first_name', 'last_name', 'passport_number', 'birth_date', 'passport_issued_at', 'passport_expires_at', 'citizenship', 'passport_document', 'hajj_reference', 'workflow_verification'];
export const ERRORS = ['UNSUPPORTED_WORKFLOW', 'MISSING_DATA', 'USER_PAUSED', 'TAB_CLOSED', 'PAGE_CHANGED', 'FIELD_CONFLICT', 'FORM_CHANGED', 'PARTIAL_FILL', 'MANUAL_ACTION', 'BACKEND_UNAVAILABLE'];
const transitions: Record<Status, Status[]> = {
  CREATED: ['VALIDATING', 'CANCELLED', 'FAILED'],
  VALIDATING: ['READY', 'WAITING_FOR_USER', 'CANCELLED', 'FAILED'],
  READY: ['FILLING', 'WAITING_FOR_USER', 'CANCELLED', 'FAILED'],
  FILLING: ['WAITING_FOR_USER', 'READY_FOR_REVIEW', 'CANCELLED', 'FAILED'],
  WAITING_FOR_USER: ['VALIDATING', 'READY', 'FILLING', 'CANCELLED', 'FAILED'],
  READY_FOR_REVIEW: ['COMPLETED', 'WAITING_FOR_USER', 'CANCELLED'],
  COMPLETED: [], FAILED: [], CANCELLED: [],
};
export const allowedTransition = (from: Status, to: Status) => from === to || !!transitions[from]?.includes(to);
export function dateOnly(value: unknown): string | null {
  const s = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === 'string' ? value : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s ? s : null;
}
export function requirements(p: Record<string, any>, workflow: string) {
  const data = {
    first_name: String(p.first_name ?? '').trim().replace(/\s+/g, ' ').toUpperCase(),
    last_name: String(p.last_name ?? '').trim().replace(/\s+/g, ' ').toUpperCase(),
    passport_number: String(p.passport_number ?? '').trim().toUpperCase(),
    citizenship: String(p.citizenship ?? '').trim().toUpperCase(),
    birth_date: dateOnly(p.birth_date), passport_issued_at: dateOnly(p.passport_issued_at), passport_expires_at: dateOnly(p.passport_expires_at),
  };
  const missing = Object.entries(data).filter(([, v]) => !v).map(([k]) => k);
  for (const k of ['first_name', 'last_name'] as const) if (data[k] && !/^[A-Z '\-]+$/.test(data[k])) missing.push(k);
  if (data.passport_number && !/^[A-Z0-9]{3,20}$/.test(data.passport_number)) missing.push('passport_number');
  // The demonstration has deliberately explicit mappings. No nationality inference.
  if (data.citizenship && !['UZB', 'KAZ', 'KGZ', 'TJK'].includes(data.citizenship)) missing.push('citizenship');
  const today = new Date().toISOString().slice(0, 10);
  if (data.birth_date && data.birth_date >= today) missing.push('birth_date');
  if (data.passport_expires_at && data.passport_expires_at <= today) missing.push('passport_expires_at');
  if (data.passport_issued_at && (data.passport_issued_at > today || (data.passport_expires_at && data.passport_issued_at >= data.passport_expires_at))) missing.push('passport_issued_at');
  // MOFA_UNVERIFIED is the legacy placeholder: it never becomes fillable. MOFA_V1 is the
  // verified visa.mofa.gov.sa workflow and needs only the passport fields above.
  if (workflow === 'MOFA_UNVERIFIED') missing.push('workflow_verification', 'hajj_reference');
  return { data, missing_fields: [...new Set(missing)], supported: SUPPORTED.includes(workflow), documents: { passport: !!p.passport_photo_path, upload: 'MANUAL' } };
}
