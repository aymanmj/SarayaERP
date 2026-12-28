import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AuthModule } from '../auth/auth.module';
import {
  HealthObservabilityController,
  OperatorSlaController,
} from './observability.controller';
import { PartnerTelemetryInterceptor } from './partner-telemetry.interceptor';
import { SlaMetricsService } from './sla-metrics.service';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [HealthObservabilityController, OperatorSlaController],
  providers: [
    SlaMetricsService,
    {
      provide: APP_INTERCEPTOR,
      useClass: PartnerTelemetryInterceptor,
    },
  ],
  exports: [SlaMetricsService],
})
export class ObservabilityModule {}
