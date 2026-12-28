import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AuditModule } from './audit/audit-chain.service';
import { AuthModule } from './auth/auth.module';
import { ClearingModule } from './clearing/clearing.module';
import { FhirModule } from './fhir/fhir.module';
import { IntelligenceModule } from './intelligence/intelligence.module';
import { ObservabilityModule } from './observability/observability.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { OutboxModule } from './outbox/outbox.module';
import { PrismaModule } from './prisma/prisma.module';

import { RateLimitModule } from './common/rate-limit';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    RateLimitModule,
    PrismaModule,
    AuditModule,
    AuthModule,
    FhirModule,
    IntelligenceModule,
    ObservabilityModule,
    OnboardingModule,
    OutboxModule,
    ClearingModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
