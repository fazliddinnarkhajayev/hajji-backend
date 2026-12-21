import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer } from 'ws';
import { MAX_GUIDE_FRAME, RelaySocket } from './relay-hub';
import { VoiceService } from './voice.service';

const PING_MS = 20_000;

/**
 * Raw WebSocket endpoint `/<API_PREFIX>/mobile/voice/relay?ticket=…` on the same HTTP server.
 * Plain WebSocket (not socket.io) because the phones' native code speaks it directly.
 * The socket.io gateway keeps its own path; upgrades for other paths are left alone.
 */
@Injectable()
export class VoiceRelayGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('VoiceRelay');
  private wss: WebSocketServer | null = null;
  private server: Server | null = null;
  private pinger: NodeJS.Timeout | null = null;
  private readonly alive = new WeakMap<WebSocket, boolean>();

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly voice: VoiceService,
    private readonly config: ConfigService,
  ) {}

  private get path(): string {
    const prefix = (this.config.get<string>('API_PREFIX') ?? 'api').replace(/^\/+|\/+$/g, '');
    return `/${prefix ? `${prefix}/` : ''}mobile/voice/relay`;
  }

  onApplicationBootstrap(): void {
    const server = this.adapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server) return;
    this.server = server;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_GUIDE_FRAME + 1024 });
    server.on('upgrade', this.onUpgrade);
    this.pinger = setInterval(() => this.ping(), PING_MS);
    this.pinger.unref?.();
  }

  onModuleDestroy(): void {
    if (this.pinger) clearInterval(this.pinger);
    this.server?.off('upgrade', this.onUpgrade);
    this.wss?.close();
  }

  private onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(req.url ?? '/', 'http://relay');
    if (url.pathname !== this.path || !this.wss) return; // someone else's upgrade (socket.io)
    const ticket = this.voice.verifyTicket(url.searchParams.get('ticket'));
    if (!ticket) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.alive.set(ws, true);
      ws.on('pong', () => this.alive.set(ws, true));
      const rs: RelaySocket = {
        send: (text) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(text);
        },
        close: (code, reason) => {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(code, reason);
        },
      };
      const hub = this.voice.hub;
      if (ticket.role === 'guide') {
        if (!hub.attachGuide(ticket.code, rs)) {
          ws.close(4410, 'session_ended');
          return;
        }
        ws.on('message', (data, isBinary) => {
          if (!isBinary) hub.guideMessage(ticket.code, rs, data.toString());
        });
        ws.on('close', () => hub.guideClosed(ticket.code, rs));
      } else {
        const cid = hub.attachPilgrim(ticket.code, ticket.mid, rs);
        if (!cid) return;
        ws.on('message', (data, isBinary) => {
          if (!isBinary) hub.pilgrimMessage(ticket.code, cid, data.toString());
        });
        ws.on('close', () => hub.pilgrimClosed(ticket.code, cid));
      }
      ws.on('error', (e) => this.log.warn(`socket error: ${e.message}`));
    });
  };

  /** Keeps proxies / mobile NATs from dropping idle sockets; terminates sockets that stopped answering. */
  private ping(): void {
    for (const ws of this.wss?.clients ?? []) {
      if (this.alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      this.alive.set(ws, false);
      ws.ping();
    }
  }
}
