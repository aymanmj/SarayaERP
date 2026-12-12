import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Header,
  StreamableFile,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ActorType,
  AppealStatus,
  CommunicationStatus,
  PreAuthStatus,
} from '@prisma/client';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { OutboxService } from '../outbox/outbox.service';
import {
  AdjudicateBatchDto,
  CreateCommunicationRequestDto,
  DecideClaimAppealDto,
  DecidePreAuthDto,
  ReviewSingleClaimDto,
  SettleClaimBatchDto,
  SettlementCorrectionDto,
} from './clearing.dto';
import { ClearingService } from './clearing.service';

@Controller('payer')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.PAYER)
export class PayerPortalController {
  constructor(
    private readonly clearingService: ClearingService,
    private readonly outboxService: OutboxService,
  ) {}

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

  @Post('claim-batches/:id/settlement-corrections')
  issueCorrection(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SettlementCorrectionDto,
  ) {
    return this.clearingService.issueCorrection(actor, id, dto);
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

  @Post('appeals/:id/settle')
  settleAppeal(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: SettleClaimBatchDto,
  ) {
    return this.clearingService.settleAppeal(actor, id, dto);
  }

  @Post('appeals/:id/decision')
  decideAppeal(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: DecideClaimAppealDto,
  ) {
    return this.clearingService.decideClaimAppeal(actor, id, dto);
  }

  @Get('events/poll')
  pollEvents(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('limit') limit?: string,
    @Query('includeAll') includeAll?: string,
  ) {
    if (!actor.payerOrgId) {
      throw new BadRequestException('هوية الجهة الضامنة غير مكتملة');
    }
    return this.outboxService.pollDeliveriesForActor(
      ActorType.PAYER,
      actor.payerOrgId,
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
    if (!actor.payerOrgId) {
      throw new BadRequestException('هوية الجهة الضامنة غير مكتملة');
    }
    const actorLabel =
      actor.username || actor.clientId || `payer:${actor.payerOrgId}`;
    return this.outboxService.acknowledgeDeliveryForActor(
      ActorType.PAYER,
      actor.payerOrgId,
      deliveryId,
      actorLabel,
    );
  }

  @Get('communications')
  listCommunications(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Query('status') status?: CommunicationStatus,
  ) {
    return this.clearingService.listPayerCommunications(actor, status);
  }

  @Get('communications/:id/attachments/:fileId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async downloadAttachment(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    const bytes = await this.clearingService.getPayerCommunicationFile(actor, id, fileId);
    return new StreamableFile(bytes, { type: 'application/octet-stream', disposition: 'attachment' });
  }

  @Post('communications')
  createCommunicationRequest(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateCommunicationRequestDto,
  ) {
    return this.clearingService.createPayerCommunicationRequest(actor, dto);
  }

  @Post('communications/:id/close')
  closeCommunication(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.clearingService.closePayerCommunication(actor, id);
  }
}
