import { ForbiddenException, Injectable, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ProfileService } from '../profile/profile.service';
import { RelayHub, SESSION_MAX_MS } from './relay-hub';

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** What a phone needs to join the relay (guide or pilgrim). */
export interface RelayAccess {
  /** QR payload code (guide) / the scanned code (pilgrim). */
  code: string;
  /** End-to-end session id (the guide's phone chose it). */
  sid: string;
  /** WebSocket URL with the relay ticket in the query string. */
  url: string;
  ice_servers: IceServer[];
  expires_at: string;
}

export interface RelayTicket {
  typ: 'rv-relay';
  role: 'guide' | 'pilgrim';
  code: string;
  mid: string;
}

const DEFAULT_ICE: IceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const SID = /^[0-9a-f]{32}$/;
const CODE = /^[A-Z2-9]{10}$/;

/** Request facts needed to build the relay URL when VOICE_RELAY_URL is not set. */
export interface RequestOrigin {
  host?: string;
  proto?: string;
}

@Injectable()
export class VoiceService implements OnModuleDestroy {
  readonly hub = new RelayHub();
  private readonly sweeper = setInterval(() => this.hub.sweep(), 30_000);

  constructor(
    private readonly profileService: ProfileService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {
    this.sweeper.unref?.();
  }

  onModuleDestroy(): void {
    clearInterval(this.sweeper);
  }

  /** Guide: open an internet broadcast for the guide's own group. */
  async createSession(userId: string, sid: string, origin: RequestOrigin): Promise<RelayAccess> {
    if (!SID.test(sid ?? '')) throw new ForbiddenException({ code: 'BAD_SESSION_ID', message: 'Invalid session id' });
    const profile = await this.profileService.getUserProfile(userId);
    const groupId = this.activeGroupId(profile);
    if (!profile.is_guide) throw new ForbiddenException({ code: 'NOT_GUIDE', message: 'Only the group guide can broadcast' });
    const s = this.hub.create(groupId, profile.id, sid);
    return this.access(s.code, s.sid, 'guide', profile.id, origin);
  }

  /** Pilgrim: join the broadcast whose QR was scanned. Only members of that group may join. */
  async join(userId: string, code: string, origin: RequestOrigin): Promise<RelayAccess> {
    const normalized = (code ?? '').trim().toUpperCase();
    const s = CODE.test(normalized) ? this.hub.get(normalized) : undefined;
    if (!s) throw new NotFoundException({ code: 'SESSION_NOT_FOUND', message: 'This broadcast has ended' });
    const profile = await this.profileService.getUserProfile(userId);
    const groupId = this.activeGroupId(profile);
    if (groupId !== s.groupId) throw new ForbiddenException({ code: 'OTHER_GROUP', message: 'This broadcast belongs to another group' });
    if (profile.id === s.guideMemberId) throw new ForbiddenException({ code: 'OWN_SESSION', message: 'This is your own broadcast' });
    return this.access(s.code, s.sid, 'pilgrim', profile.id, origin);
  }

  /** Verifies a relay ticket from the WebSocket URL. Null when invalid or expired. */
  verifyTicket(token: string | null): RelayTicket | null {
    if (!token) return null;
    try {
      const t = this.jwt.verify<RelayTicket>(token, { secret: this.ticketSecret() });
      if (t.typ !== 'rv-relay' || (t.role !== 'guide' && t.role !== 'pilgrim') || !t.code || !t.mid) return null;
      return t;
    } catch {
      return null;
    }
  }

  private access(code: string, sid: string, role: RelayTicket['role'], mid: string, origin: RequestOrigin): RelayAccess {
    const ticket: RelayTicket = { typ: 'rv-relay', role, code, mid };
    const token = this.jwt.sign(ticket, { secret: this.ticketSecret(), expiresIn: Math.floor(SESSION_MAX_MS / 1000) });
    return {
      code,
      sid,
      url: `${this.relayUrl(origin)}?ticket=${encodeURIComponent(token)}`,
      ice_servers: this.iceServers(),
      expires_at: new Date(Date.now() + SESSION_MAX_MS).toISOString(),
    };
  }

  private activeGroupId(profile: { group?: { id?: string; status?: string | null } | null }): string {
    const g = profile.group;
    if (!g?.id || g.status === 'CANCELLED') throw new ForbiddenException({ code: 'NO_GROUP', message: 'You are not in an active group' });
    return g.id;
  }

  /** Separate from the access-token secret, so a ticket is never accepted as a login. */
  private ticketSecret(): string {
    return `${this.config.get<string>('ACCESS_TOKEN_SECRET') || 'change_me_access'}|rv-relay`;
  }

  private relayUrl(origin: RequestOrigin): string {
    const fixed = this.config.get<string>('VOICE_RELAY_URL');
    if (fixed) return fixed;
    const prefix = (this.config.get<string>('API_PREFIX') ?? 'api').replace(/^\/+|\/+$/g, '');
    const secure = (origin.proto ?? '').split(',')[0].trim() === 'https';
    return `${secure ? 'wss' : 'ws'}://${origin.host ?? 'localhost'}/${prefix ? `${prefix}/` : ''}mobile/voice/relay`;
  }

  private iceServers(): IceServer[] {
    const raw = this.config.get<string>('VOICE_ICE_SERVERS');
    if (!raw) return DEFAULT_ICE;
    try {
      const list = JSON.parse(raw) as IceServer[];
      return Array.isArray(list) && list.length ? list : DEFAULT_ICE;
    } catch {
      return DEFAULT_ICE;
    }
  }
}
