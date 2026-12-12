import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ActorType, CommunicationStatus } from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { OutboxService } from '../outbox/outbox.service';
import {
  CheckEligibilityDto,
  SupplementResultDto,
  SettlementResultDto,
  RespondCommunicationDto,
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
  constructor(
    private readonly clearingService: ClearingService,
    private readonly outboxService: OutboxService,
  ) {}

  @Post('supplement-results')
  recordSupplementResult(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: SupplementResultDto,
    @Headers('x-saraya-delivery-id') deliveryId: string,
    @Headers('x-saraya-signature') signature: string,
    @Headers('x-saraya-timestamp') timestamp: string,
  ) {
    return this.clearingService.recordSupplementResult(actor, dto, deliveryId, signature, timestamp);
  }

  @Post('settlement-results')
  recordSettlementResult(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: SettlementResultDto,
    @Headers('x-saraya-delivery-id') deliveryId: string,
    @Headers('x-saraya-signature') signature: string,
    @Headers('x-saraya-timestamp') timestamp: string,
  ) {
    return this.clearingService.recordSettlementResult(actor, dto, deliveryId, signature, timestamp);
  }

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

  @Get('events/poll')
  pollEvents(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('limit') limit?: string,
    @Query('includeAll') includeAll?: string,
  ) {
    if (!actor.providerOrgId) {
      throw new BadRequestException('هوية مقدم الخدمة غير مكتملة');
    }
    return this.outboxService.pollDeliveriesForActor(
      ActorType.PROVIDER,
      actor.providerOrgId,
      {
        limit: limit ? Number(limit) : 25,
        includeAll: includeAll === 'true',
      },
    );
  }

  @Post('events/:deliveryId/ack')
  acknowledgeEvent(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('deliveryId') deliveryId: string,
  ) {
    if (!actor.providerOrgId) {
      throw new BadRequestException('هوية مقدم الخدمة غير مكتملة');
    }
    const actorLabel =
      actor.username || actor.clientId || `provider:${actor.providerOrgId}`;
    return this.outboxService.acknowledgeDeliveryForActor(
      ActorType.PROVIDER,
      actor.providerOrgId,
      deliveryId,
      actorLabel,
    );
  }

  @Get('communications')
  listCommunications(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('status') status?: CommunicationStatus,
  ) {
    return this.clearingService.listProviderCommunications(actor, status);
  }

  @Post('communications/:id/respond')
  respondToCommunication(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RespondCommunicationDto,
  ) {
    return this.clearingService.respondToCommunication(actor, id, dto);
  }
}
