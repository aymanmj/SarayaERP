import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ActorType, OutboxStatus, PlatformInvoiceStatus } from '@prisma/client';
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
  CreatePortalUserDto,
  CreateProviderOrgDto,
  GeneratePlatformInvoiceDto,
  RecordPlatformInvoicePaymentDto,
  TestWebhookDto,
  UpdateContractStatusDto,
  UpdateOrgSettingsDto,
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

  @Get('dashboard')
  getDashboard() {
    return this.clearingService.getOperatorDashboard();
  }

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

  @Patch('providers/:id')
  updateProvider(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOrgSettingsDto,
  ) {
    return this.clearingService.updateProvider(actor, id, dto);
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

  @Patch('payers/:id')
  updatePayer(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateOrgSettingsDto,
  ) {
    return this.clearingService.updatePayer(actor, id, dto);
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

  @Patch('contracts/:id/status')
  updateContractStatus(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateContractStatusDto,
  ) {
    return this.clearingService.updateContractStatus(actor, id, dto);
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

  @Get('clients')
  listIntegrationClients() {
    return this.clearingService.listIntegrationClients();
  }

  @Post('clients')
  createIntegrationClient(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreateIntegrationClientDto,
  ) {
    return this.clearingService.createIntegrationClient(actor, dto);
  }

  @Post('clients/:id/rotate')
  rotateIntegrationClient(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.clearingService.rotateIntegrationClient(actor, id);
  }

  @Get('users')
  listPortalUsers() {
    return this.clearingService.listPortalUsers();
  }

  @Post('users')
  createPortalUser(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: CreatePortalUserDto,
  ) {
    return this.clearingService.createPortalUser(actor, dto);
  }

  @Post('test-webhook')
  testWebhook(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: TestWebhookDto,
  ) {
    return this.clearingService.testOrgWebhook(actor, dto);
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

  @Post('reservations/expire-stale')
  expireStaleReservations(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.clearingService.expireStaleReservations(actor);
  }

  @Get('audit/verify')
  verifyAuditChain() {
    return this.auditChainService.verifyChainIntegrity();
  }

  @Get('billing/invoices')
  listPlatformBillingInvoices(@Query('status') status?: PlatformInvoiceStatus) {
    return this.clearingService.listPlatformBillingInvoices(status);
  }

  @Post('billing/invoices/generate')
  generatePlatformBillingInvoice(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Body() dto: GeneratePlatformInvoiceDto,
  ) {
    return this.clearingService.generatePlatformBillingInvoice(actor, dto);
  }

  @Post('billing/invoices/:id/payments')
  recordPlatformBillingPayment(
    @CurrentActor() actor: ClearinghouseJwtPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordPlatformInvoicePaymentDto,
  ) {
    return this.clearingService.recordPlatformBillingPayment(actor, id, dto);
  }
}
