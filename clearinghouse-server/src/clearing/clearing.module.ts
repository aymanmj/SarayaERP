import { Module } from '@nestjs/common';
import { ClearingService } from './clearing.service';
import { OperatorConsoleController } from './operator.controller';
import { PayerPortalController } from './payer.controller';
import { ProviderPortalController } from './provider.controller';
import { RegulatorPortalController } from './regulator.controller';

@Module({
  controllers: [
    ProviderPortalController,
    PayerPortalController,
    OperatorConsoleController,
    RegulatorPortalController,
  ],
  providers: [ClearingService],
  exports: [ClearingService],
})
export class ClearingModule {}
