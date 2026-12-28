import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ActorType,
  FraudAlertStatus,
  FraudRuleType,
  FraudSeverity,
} from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { RunFraudScanDto, UpdateFraudAlertDto } from './intelligence.dto';
import { IntelligenceService } from './intelligence.service';

@Controller('intelligence')
@UseGuards(ClearinghouseAuthGuard)
export class IntelligenceController {
  constructor(private readonly intelligence: IntelligenceService) {}

  @Get('dashboard')
  @ActorScopes(ActorType.REGULATOR, ActorType.CLEARINGHOUSE_OPERATOR)
  getDashboard(@Query('slaDays') slaDays?: string) {
    const parsed = slaDays ? Number(slaDays) : 14;
    return this.intelligence.getNationalIntelligenceDashboard(
      Number.isFinite(parsed) && parsed > 0 ? parsed : 14,
    );
  }

  @Get('fraud-alerts')
  @ActorScopes(ActorType.REGULATOR, ActorType.CLEARINGHOUSE_OPERATOR)
  listFraudAlerts(
    @Query('status') status?: FraudAlertStatus,
    @Query('ruleType') ruleType?: FraudRuleType,
    @Query('severity') severity?: FraudSeverity,
    @Query('providerOrgId') providerOrgId?: string,
    @Query('payerOrgId') payerOrgId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.intelligence.listFraudAlerts({
      status,
      ruleType,
      severity,
      providerOrgId: providerOrgId ? Number(providerOrgId) : undefined,
      payerOrgId: payerOrgId ? Number(payerOrgId) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('fraud-alerts/scan')
  @HttpCode(200)
  @ActorScopes(ActorType.CLEARINGHOUSE_OPERATOR)
  runFraudScan(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: RunFraudScanDto,
  ) {
    return this.intelligence.runFraudScan(actor, dto);
  }

  @Patch('fraud-alerts/:id')
  @ActorScopes(ActorType.CLEARINGHOUSE_OPERATOR)
  updateFraudAlert(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFraudAlertDto,
  ) {
    return this.intelligence.updateFraudAlert(actor, id, dto);
  }
}
