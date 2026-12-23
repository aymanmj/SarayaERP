// src/integration/integration.module.ts

import { Module } from '@nestjs/common';
import { IntegrationService } from './integration.service';
import { IntegrationController } from './integration.controller';
import { ThermalLabelsController } from './thermal-labels.controller';
import { ThermalLabelsService } from './thermal-labels.service';
import { PrismaModule } from '../prisma/prisma.module';
import { CDSSModule } from '../cdss/cdss.module';
import { BullModule } from '@nestjs/bullmq';
import { AnalyzerMessageProcessorService } from './analyzer-message-processor.service';
import { Hl7Consumer } from './hl7.consumer';
import { IntegrationListener } from './integration.listener';
import { ConfigModule, ConfigService } from '@nestjs/config';

import { FhirService } from './fhir/fhir.service';
import { FhirController } from './fhir/fhir.controller';

import { JwtModule } from '@nestjs/jwt';
import { FhirAuthService } from './fhir/fhir.auth.service';
import { FhirAuthGuard } from './fhir/fhir.auth.guard';
import { PatientAuthGuard } from '../patient-portal/auth/patient-auth.guard';

// ✅ [NEW] Offline-First Outbound Queue
import { OutboundQueueService } from './outbound-queue.service';
import { OutboundConsumer } from './outbound.consumer';
import { OutboxRelayService } from './outbox-relay.service';

@Module({
  imports: [
    PrismaModule,
    CDSSModule,
    JwtModule.register({}),
    BullModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        connection: {
          host: configService.get('REDIS_HOST') || 'localhost',
          port: configService.get('REDIS_PORT')
            ? Number(configService.get('REDIS_PORT'))
            : 6379,
          password: configService.get('REDIS_PASSWORD'),
        },
      }),
      inject: [ConfigService],
    }),
    BullModule.registerQueue(
      { name: 'hl7-queue' },
      { name: 'outbound-queue' }, // ✅ [NEW] Offline-First Outbound Queue
    ),
  ],
  controllers: [IntegrationController, ThermalLabelsController, FhirController],
  providers: [
    IntegrationService,
    ThermalLabelsService,
    AnalyzerMessageProcessorService,
    Hl7Consumer,
    IntegrationListener,
    FhirService,
    FhirAuthService,
    FhirAuthGuard,
    PatientAuthGuard,
    OutboundQueueService, // ✅ [NEW] Outbound queue management
    OutboundConsumer, // ✅ [NEW] Outbound queue processor
    OutboxRelayService, // ✅ [NEW] Transactional Outbox Relay
  ],
  exports: [
    IntegrationService,
    ThermalLabelsService,
    AnalyzerMessageProcessorService,
    FhirService,
    FhirAuthService,
    OutboundQueueService,
  ],
})
export class IntegrationModule {}
