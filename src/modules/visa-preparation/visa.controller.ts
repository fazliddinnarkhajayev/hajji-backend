import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Patch, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { IsPublic } from '../../shared/decorators/is-public.decorator';
import { VisaPreparationService } from './visa.service';
import { CreateVisaDto, ExchangeVisaDto, ExternalVisaDto, PairVisaDto, ProgressVisaDto } from './visa.dto';

@Controller('agencies/visa-preparations')
export class VisaPreparationController {
  constructor(private readonly service: VisaPreparationService) {}
  @Post('validate') validate(@Req() req: any, @Body() dto: CreateVisaDto) { return this.service.validate(req.user, dto); }
  @Post() create(@Req() req: any, @Body() dto: CreateVisaDto) { return this.service.create(req.user, dto); }
  @Get('pilgrim/:id') list(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.list(req.user, id); }
  @Get(':id') @Header('Cache-Control', 'no-store') payload(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.payload(req.user, id); }
  @Post(':id/pair') @Header('Cache-Control', 'no-store') pair(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PairVisaDto) { return this.service.pair(req.user, id, dto.challenge); }
  @Patch(':id/progress') progress(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProgressVisaDto) { return this.service.progress(req.user, id, dto); }
  @Post(':id/cancel') cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.cancel(req.user, id); }
  @Post(':id/revoke') revoke(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { return this.service.revoke(req.user, id); }
  @Post(':id/external-reference') external(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ExternalVisaDto) { return this.service.external(req.user, id, dto); }
}

// Bypasses the *admin JWT* guard only. Every session endpoint authenticates a scoped
// opaque capability and rechecks live agency membership, ownership and pilgrim scope.
@IsPublic()
@Controller('visa-extension')
export class VisaExtensionController {
  constructor(private readonly service: VisaPreparationService) {}
  @Post('exchange') @Header('Cache-Control', 'no-store') exchange(@Body() dto: ExchangeVisaDto) { return this.service.exchange(dto.code, dto.verifier); }
  @Get('job') @Header('Cache-Control', 'no-store') async payload(@Headers('authorization') auth: string) {
    const { actor, job } = await this.service.session(auth); return this.service.payload(actor, job.id);
  }
  @Patch('progress') async progress(@Headers('authorization') auth: string, @Body() dto: ProgressVisaDto) {
    const { actor, job } = await this.service.session(auth); return this.service.progress(actor, job.id, dto);
  }
  @Post('cancel') async cancel(@Headers('authorization') auth: string) {
    const { actor, job } = await this.service.session(auth); return this.service.cancel(actor, job.id);
  }
  @Post('disconnect') async disconnect(@Headers('authorization') auth: string) {
    const { actor, job } = await this.service.session(auth); return this.service.revoke(actor, job.id);
  }
  @Get('passport') async passport(@Headers('authorization') auth: string, @Res() res: Response) {
    const { actor, job } = await this.service.session(auth);
    const file = await this.service.document(actor, job.id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(file, 'passport' + require('path').extname(file));
  }
}
