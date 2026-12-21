/**
 * "Internet orqali" ratsiya relay: a dumb pipe between the guide's phone and its pilgrims' phones.
 *
 * The phones speak the same end-to-end protocol as on the group router (hajji-guide
 * docs/router-voice.md §5): mutual HMAC handshake over the group key, then AES-GCM envelopes. The
 * relay never sees the group key and cannot read or forge those frames; it only forwards them.
 *
 * Guide socket (one per session) carries every pilgrim, multiplexed:
 *   relay → guide  {"op":"ready"} | {"op":"open","cid","peer"} | {"op":"msg","cid","d"} | {"op":"close","cid"}
 *   guide → relay  {"op":"msg","cid","d"} | {"op":"close","cid","code"?,"reason"?} | {"op":"end"}
 * Pilgrim socket (one per pilgrim): raw protocol frames both ways.
 */
import { randomBytes, randomInt } from 'crypto';

export interface RelaySocket {
  send(text: string): void;
  close(code: number, reason: string): void;
}

export interface RelaySession {
  code: string;
  /** End-to-end session id chosen by the guide's phone (also inside every handshake). */
  sid: string;
  groupId: string;
  guideMemberId: string;
  createdAt: number;
  guide: RelaySocket | null;
  /** When the guide's socket dropped (null while connected). */
  guideLostAt: number | null;
  pilgrims: Map<string, { socket: RelaySocket; memberId: string }>;
}

/** Pilgrim frames are protocol frames: same limit as the phones (RvProtocol.MAX_FRAME). */
export const MAX_PILGRIM_FRAME = 64 * 1024;
/** Guide frames wrap one pilgrim frame in a small JSON envelope. */
export const MAX_GUIDE_FRAME = 200 * 1024;
export const MAX_PILGRIMS_PER_SESSION = 60;
/** A session whose guide stays away this long is closed (its QR stops working). */
export const GUIDE_AWAY_MS = 10 * 60 * 1000;
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;

/** Close codes the phones understand: 4000 = resumable (retry), others end the attempt. */
export const CLOSE = {
  RESUMABLE: 4000,
  GUIDE_OFFLINE: 4404,
  SESSION_ENDED: 4410,
  REPLACED: 4409,
  FULL: 4429,
  BAD_FRAME: 4400,
} as const;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newSessionCode(): string {
  let s = '';
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

const validCloseCode = (c: unknown): c is number =>
  typeof c === 'number' && Number.isInteger(c) && (c === 1000 || (c >= 3000 && c <= 4999));

export class RelayHub {
  private readonly byCode = new Map<string, RelaySession>();
  private readonly byGroup = new Map<string, string>();

  constructor(private readonly now: () => number = Date.now) {}

  get size(): number {
    return this.byCode.size;
  }

  get(code: string): RelaySession | undefined {
    return this.byCode.get(code);
  }

  /** New broadcast for a group. An older session of the same group ends (one broadcast per group). */
  create(groupId: string, guideMemberId: string, sid: string): RelaySession {
    const old = this.byGroup.get(groupId);
    if (old) this.end(old, CLOSE.REPLACED, 'replaced');
    let code = newSessionCode();
    while (this.byCode.has(code)) code = newSessionCode();
    const s: RelaySession = {
      code, sid, groupId, guideMemberId, createdAt: this.now(), guide: null, guideLostAt: this.now(), pilgrims: new Map(),
    };
    this.byCode.set(code, s);
    this.byGroup.set(groupId, code);
    return s;
  }

  /** The guide's phone (re)connects. A second guide socket replaces the first. */
  attachGuide(code: string, socket: RelaySocket): RelaySession | null {
    const s = this.byCode.get(code);
    if (!s) return null;
    if (s.guide && s.guide !== socket) {
      const old = s.guide;
      s.guide = null;
      this.dropPilgrims(s, CLOSE.RESUMABLE, 'guide_reconnected');
      old.close(CLOSE.REPLACED, 'replaced');
    }
    s.guide = socket;
    s.guideLostAt = null;
    socket.send(JSON.stringify({ op: 'ready' }));
    return s;
  }

  guideMessage(code: string, socket: RelaySocket, text: string): void {
    const s = this.byCode.get(code);
    if (!s || s.guide !== socket) return;
    if (text.length > MAX_GUIDE_FRAME) {
      socket.close(CLOSE.BAD_FRAME, 'too_large');
      return;
    }
    let m: { op?: string; cid?: string; d?: unknown; code?: unknown; reason?: unknown };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.op === 'end') {
      this.end(code, CLOSE.SESSION_ENDED, 'guide_ended');
      return;
    }
    const p = typeof m.cid === 'string' ? s.pilgrims.get(m.cid) : undefined;
    if (!p) return;
    if (m.op === 'msg' && typeof m.d === 'string' && m.d.length <= MAX_PILGRIM_FRAME) {
      p.socket.send(m.d);
    } else if (m.op === 'close') {
      s.pilgrims.delete(m.cid as string);
      const reason = typeof m.reason === 'string' ? m.reason.slice(0, 60) : '';
      p.socket.close(validCloseCode(m.code) ? m.code : 1000, reason);
    }
  }

  guideClosed(code: string, socket: RelaySocket): void {
    const s = this.byCode.get(code);
    if (!s || s.guide !== socket) return;
    s.guide = null;
    s.guideLostAt = this.now();
    // Pilgrims retry with backoff and resume once the guide is back (media may survive meanwhile).
    this.dropPilgrims(s, CLOSE.RESUMABLE, 'guide_away');
  }

  /** A pilgrim's phone connects. Returns its connection id, or null (socket already closed). */
  attachPilgrim(code: string, memberId: string, socket: RelaySocket): string | null {
    const s = this.byCode.get(code);
    if (!s) {
      socket.close(CLOSE.SESSION_ENDED, 'session_ended');
      return null;
    }
    if (!s.guide) {
      socket.close(CLOSE.GUIDE_OFFLINE, 'guide_offline');
      return null;
    }
    if (s.pilgrims.size >= MAX_PILGRIMS_PER_SESSION) {
      socket.close(CLOSE.FULL, 'full');
      return null;
    }
    const cid = randomBytes(8).toString('hex');
    s.pilgrims.set(cid, { socket, memberId });
    s.guide.send(JSON.stringify({ op: 'open', cid, peer: memberId }));
    return cid;
  }

  pilgrimMessage(code: string, cid: string, text: string): void {
    const s = this.byCode.get(code);
    const p = s?.pilgrims.get(cid);
    if (!s || !p) return;
    if (text.length > MAX_PILGRIM_FRAME) {
      s.pilgrims.delete(cid);
      p.socket.close(CLOSE.BAD_FRAME, 'too_large');
      s.guide?.send(JSON.stringify({ op: 'close', cid }));
      return;
    }
    s.guide?.send(JSON.stringify({ op: 'msg', cid, d: text }));
  }

  pilgrimClosed(code: string, cid: string): void {
    const s = this.byCode.get(code);
    if (!s || !s.pilgrims.delete(cid)) return;
    s.guide?.send(JSON.stringify({ op: 'close', cid }));
  }

  end(code: string, closeCode: number = CLOSE.SESSION_ENDED, reason = 'session_ended'): void {
    const s = this.byCode.get(code);
    if (!s) return;
    this.byCode.delete(code);
    if (this.byGroup.get(s.groupId) === code) this.byGroup.delete(s.groupId);
    this.dropPilgrims(s, closeCode, reason);
    const g = s.guide;
    s.guide = null;
    g?.close(closeCode, reason);
  }

  /** Closes sessions whose guide has been away too long or that are too old. */
  sweep(): void {
    const now = this.now();
    for (const s of [...this.byCode.values()]) {
      if (now - s.createdAt > SESSION_MAX_MS) this.end(s.code, CLOSE.SESSION_ENDED, 'expired');
      else if (s.guideLostAt !== null && now - s.guideLostAt > GUIDE_AWAY_MS) this.end(s.code, CLOSE.SESSION_ENDED, 'guide_away');
    }
  }

  private dropPilgrims(s: RelaySession, code: number, reason: string): void {
    const all = [...s.pilgrims.values()];
    s.pilgrims.clear();
    for (const p of all) p.socket.close(code, reason);
  }
}
