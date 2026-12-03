import { Module } from '@nestjs/common';
import { VisaExtensionController, VisaPreparationController } from './visa.controller';
import { VisaPreparationService } from './visa.service';
@Module({ controllers: [VisaPreparationController, VisaExtensionController], providers: [VisaPreparationService] })
export class VisaPreparationModule {}
