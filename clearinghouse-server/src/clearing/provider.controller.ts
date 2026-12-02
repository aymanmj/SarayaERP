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
  SubmitClaimAppealDto,
  SubmitClaimBatchDto,
  SubmitPreAuthDto,
  ValidateClaimBatchDto,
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

  @Post('claim-batches/validate')
  validateClaimBatch(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: ValidateClaimBatchDto,
  ) {
    return this.clearingService.validateClaimBatch(actor, dto);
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

  @Post('appeals')
  submitClaimAppeal(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: SubmitClaimAppealDto,
  ) {
    return this.clearingService.submitClaimAppeal(actor, dto);
  }

  @Get('appeals')
  listAppeals(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderAppeals(actor);
  }

  @Get('settlements')
  listSettlements(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderSettlements(actor);
  }

  @Get('contracts')
  listContracts(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listProviderContracts(actor);
  }
}
