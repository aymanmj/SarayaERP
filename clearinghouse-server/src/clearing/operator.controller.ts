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
import { ActorType, OutboxStatus } from '@prisma/client';
import { AuditChainService } from '../audit/audit-chain.service';
import {
  ActorScopes,
  ClearinghouseAuthGuard,
  CurrentActor,
} from '../auth/auth.guard';
import type { ClearinghouseJwtPayload } from '../auth/auth.types';
import { OutboxService } from '../outbox/outbox.service';
import {
  CreateBeneficiaryPolicyDto,
  CreateIntegrationClientDto,
  CreateNetworkContractDto,
  CreatePayerOrgDto,
  CreateProviderOrgDto,
} from './clearing.dto';
import { ClearingService } from './clearing.service';

@Controller('operator')
@UseGuards(ClearinghouseAuthGuard)
@ActorScopes(ActorType.CLEARINGHOUSE_OPERATOR)
export class OperatorConsoleController {
  constructor(
    private readonly clearingService: ClearingService,
    private readonly outboxService: OutboxService,
    private readonly auditChainService: AuditChainService,
  ) {}

  @Get('providers')
  listProviders() {
    return this.clearingService.listProviders();
  }

  @Post('providers')
  createProvider(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateProviderOrgDto,
  ) {
    return this.clearingService.createProvider(actor, dto);
  }

  @Get('payers')
  listPayers() {
    return this.clearingService.listPayers();
  }

  @Post('payers')
  createPayer(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreatePayerOrgDto,
  ) {
    return this.clearingService.createPayer(actor, dto);
  }

  @Get('contracts')
  listContracts() {
    return this.clearingService.listContracts();
  }

  @Post('contracts')
  createContract(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateNetworkContractDto,
  ) {
    return this.clearingService.createContract(actor, dto);
  }

  @Get('policies')
  listPolicies() {
    return this.clearingService.listPolicies();
  }

  @Post('policies')
  createPolicy(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateBeneficiaryPolicyDto,
  ) {
    return this.clearingService.createPolicy(actor, dto);
  }

  @Post('clients')
  createIntegrationClient(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateIntegrationClientDto,
  ) {
    return this.clearingService.createIntegrationClient(actor, dto);
  }

  @Get('outbox')
  listOutbox(@Query('status') status?: OutboxStatus) {
    return this.outboxService.listDeliveries(status);
  }

  @Post('outbox/dispatch')
  dispatchOutbox() {
    return this.outboxService.dispatchDueDeliveries();
  }

  @Post('outbox/:id/replay')
  replayOutbox(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.outboxService.replayDeadLetter(
      id,
      typeof actor.sub === 'number' ? actor.sub : 0,
    );
  }

  @Get('audit/verify')
  verifyAuditChain() {
    return this.auditChainService.verifyChainIntegrity();
  }
}
