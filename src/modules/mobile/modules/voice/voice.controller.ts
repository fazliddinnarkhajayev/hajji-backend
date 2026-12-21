import { Body, Controller, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from 'src/shared/decorators';
import { CreateRelaySessionDto, JoinRelaySessionDto } from './voice.dto';
import { RelayAccess, RequestOrigin, VoiceService } from './voice.service';

const originOf = (req: Request): RequestOrigin => ({
  host: (req.headers['x-forwarded-host'] as string | undefined) ?? req.headers.host,
  proto: (req.headers['x-forwarded-proto'] as string | undefined) ?? req.protocol,
});

/** "Internet orqali" ratsiya: the guide opens a session (shown as a QR), pilgrims join it by scanning. */
@Controller('mobile/voice/relay')
export class VoiceController {
  constructor(private readonly voiceService: VoiceService) {}

  @Post('sessions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createSession(@CurrentUser() user: any, @Body() dto: CreateRelaySessionDto, @Req() req: Request): Promise<RelayAccess> {
    return this.voiceService.createSession(user.id || user.sub, dto.sid, originOf(req));
  }

  @Post('join')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  join(@CurrentUser() user: any, @Body() dto: JoinRelaySessionDto, @Req() req: Request): Promise<RelayAccess> {
    return this.voiceService.join(user.id || user.sub, dto.code, originOf(req));
  }
}
