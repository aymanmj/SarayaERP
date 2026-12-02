import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ActorType, AppealStatus, PreAuthStatus } from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import {
  AdjudicateBatchDto,
  DecideClaimAppealDto,
  DecidePreAuthDto,
  ReviewSingleClaimDto,
  SettleClaimBatchDto,
} from './clearing.dto';
import { ClearingService } from './clearing.service';

@Controller('payer')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.PAYER)
export class PayerPortalController {
  constructor(private readonly clearingService: ClearingService) {}

  @Get('pre-auths')
  listPreAuths(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('providerCode') providerCode?: string,
    @Query('status') status?: PreAuthStatus,
  ) {
    return this.clearingService.listPayerPreAuths(actor, {
      providerCode,
      status,
    });
  }

  @Get('pre-auths/:id')
  getPreAuthById(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.clearingService.getPayerPreAuthById(actor, id);
  }

  @Post('pre-auths/:id/decision')
  decidePreAuth(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecidePreAuthDto,
  ) {
    return this.clearingService.decidePreAuth(actor, id, dto);
  }

  @Get('claim-batches')
  listClaimBatches(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listPayerClaimBatches(actor);
  }

  @Get('claim-batches/:id')
  getClaimBatchById(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.clearingService.getPayerClaimBatchById(actor, id);
  }

  @Post('claim-batches/:id/claims/:claimId/review')
  reviewSingleClaim(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('claimId', ParseIntPipe) claimId: number,
    @Body() dto: ReviewSingleClaimDto,
  ) {
    return this.clearingService.reviewSingleClaimInBatch(
      actor,
      id,
      claimId,
      dto,
    );
  }

  @Post('claim-batches/:id/adjudicate')
  adjudicateBatch(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AdjudicateBatchDto,
  ) {
    return this.clearingService.adjudicateClaimBatch(actor, id, dto);
  }

  @Post('claim-batches/:id/settle')
  settleClaimBatch(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SettleClaimBatchDto,
  ) {
    return this.clearingService.settleClaimBatch(actor, id, dto);
  }

  @Get('settlements')
  listSettlements(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.listPayerSettlements(actor);
  }

  @Get('appeals')
  listAppeals(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('status') status?: AppealStatus,
  ) {
    return this.clearingService.listPayerAppeals(actor, status);
  }

  @Post('appeals/:id/decision')
  decideAppeal(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideClaimAppealDto,
  ) {
    return this.clearingService.decideClaimAppeal(actor, id, dto);
  }
}
