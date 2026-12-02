import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ActorType } from '@prisma/client';
import { ActorScopes, ClearinghouseAuthGuard } from '../auth/auth.guard';
import { ClearingService } from './clearing.service';

@Controller('regulator')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.REGULATOR)
export class RegulatorPortalController {
  constructor(private readonly clearingService: ClearingService) {}

  @Get('overview')
  getOverview() {
    return this.clearingService.getRegulatorOverview();
  }

  @Get('audit-log')
  getAuditLog(@Query('limit') limit?: string) {
    const parsed = limit ? Number(limit) : 50;
    return this.clearingService.getRegulatorAuditLog(
      Number.isFinite(parsed) ? parsed : 50,
    );
  }
}
