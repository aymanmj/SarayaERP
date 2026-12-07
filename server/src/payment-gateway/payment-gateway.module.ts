import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AccountingModule } from '../accounting/accounting.module';
import { EncryptionModule } from '../common/encryption/encryption.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PaymentGatewayController } from './payment-gateway.controller';
import { PaymentGatewayService } from './payment-gateway.service';
import { PaymentWebhookController } from './payment-webhook.controller';
import { DpayProvider } from './providers/dpay.provider';
import { MockSandboxProvider } from './providers/mock-sandbox.provider';
import { PlutuProvider } from './providers/plutu.provider';

@Module({
  imports: [PrismaModule, EncryptionModule, AccountingModule, ConfigModule],
  controllers: [PaymentGatewayController, PaymentWebhookController],
  providers: [
    MockSandboxProvider,
    PlutuProvider,
    DpayProvider,
    PaymentGatewayService,
  ],
  exports: [PaymentGatewayService],
})
export class PaymentGatewayModule {}
