import { Module } from '@nestjs/common';
import { AdminsModule } from './admins/admins.module';
import { ReferencesModule } from './references/references.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { PilgrimsModule } from './pilgrims/pilgrims.module';
import { MobileModule } from './mobile/mobile.module';
import { AgenciesModule } from './agencies/agencies.module';
import { WebSocketModule } from './websocket/websocket.module';
import { NotificationsModule } from './notifications/notifications.module';
import { ChatModule } from './chat/chat.module';
import { VisaPreparationModule } from './visa-preparation/visa.module';

@Module({
  imports: [AdminsModule, ReferencesModule, AuthModule, UsersModule, PilgrimsModule, MobileModule, AgenciesModule, WebSocketModule, NotificationsModule, ChatModule, VisaPreparationModule],
})
export class ModulesModule { }
