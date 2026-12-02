import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ActorType } from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import {
  CheckEligibilityDto,
  SubmitClaimBatchDto,
  SubmitPreAuthDto,
} from './clearing.dto';
import { ClearingService } from './clearing.service';

@Controller('provider')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.PROVIDER)
export class ProviderPortalController {
  constructor(private readonly clearingService: ClearingService) {}

  @Post('eligibility/check')
  checkEligibility(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CheckEligibilityDto,
  ) {
    return this.clearingService.checkEligibility(actor, dto);
  }

  @Post('pre-auths')
  submitPreAuth(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: SubmitPreAuthDto,
  ) {
    return this.clearingService.submitPreAuth(actor, dto);
  }

  @Get('pre-auths')
  listPreAuths(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderPreAuths(actor);
  }

  @Post('claim-batches')
  submitClaimBatch(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: SubmitClaimBatchDto,
  ) {
    return this.clearingService.submitClaimBatch(actor, dto);
  }

  @Get('claim-batches')
  listClaimBatches(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderClaimBatches(actor);
  }

  @Get('contracts')
  listContracts(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderContracts(actor);
  }
}
