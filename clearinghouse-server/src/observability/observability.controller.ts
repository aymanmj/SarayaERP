import {
  Controller,
  Get,
  Header,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ActorType } from '@prisma/client';
import { ActorScopes, ClearinghouseAuthGuard } from '../auth/auth.guard';
import { SlaMetricsService } from './sla-metrics.service';

@Controller('health')
export class HealthObservabilityController {
  constructor(private readonly slaMetrics: SlaMetricsService) {}

  @Get('live')
  getLiveness() {
    return this.slaMetrics.getLiveness();
  }

  @Get('ready')
  async getReadiness() {
    const readiness = await this.slaMetrics.getReadiness();
    if (!readiness.ready) {
      throw new ServiceUnavailableException(readiness);
    }
    return readiness;
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  getMetrics() {
    return this.slaMetrics.getPrometheusMetrics();
  }
}

@Controller('operator')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.CLEARINGHOUSE_OPERATOR, ActorType.REGULATOR)
export class OperatorSlaController {
  constructor(private readonly slaMetrics: SlaMetricsService) {}

  @Get('sla-metrics')
  getSlaMetrics(
    @Query('p95TargetMs') p95TargetMs?: string,
    @Query('maxErrorRatePct') maxErrorRatePct?: string,
  ) {
    const targetMs = p95TargetMs ? Number(p95TargetMs) : 1000;
    const maxErr = maxErrorRatePct ? Number(maxErrorRatePct) : 2;
    return this.slaMetrics.getOperatorSlaReport(
      Number.isFinite(targetMs) && targetMs > 0 ? targetMs : 1000,
      Number.isFinite(maxErr) && maxErr >= 0 ? maxErr : 2,
    );
  }
}
