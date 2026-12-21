import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ProfileModule } from '../profile/profile.module';
import { VoiceController } from './voice.controller';
import { VoiceRelayGateway } from './voice-relay.gateway';
import { VoiceService } from './voice.service';

@Module({
  imports: [ProfileModule, JwtModule.register({})],
  controllers: [VoiceController],
  providers: [VoiceService, VoiceRelayGateway],
})
export class MobileVoiceModule {}
