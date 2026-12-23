import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PaymentGatewayProvider } from '@prisma/client';
import { AuditInTransaction } from '../audit/audit.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { SystemFeature } from '../licensing/enums/system-features.enum';
import { RequireFeature } from '../licensing/license.decorator';
import {
  ConfirmGatewayOtpDto,
  InitiateGatewayPaymentDto,
  ReturnCallbackDto,
  SandboxSimulateOutcomeDto,
  UpsertGatewayConfigDto,
} from './dto/payment-gateway.dto';
import { PaymentGatewayService } from './payment-gateway.service';

@Controller('payment-gateways')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequireFeature(SystemFeature.PAYMENT_GATEWAY)
export class PaymentGatewayController {
  constructor(private readonly paymentGatewayService: PaymentGatewayService) {}

  private parseProviderParam(raw: string): PaymentGatewayProvider {
    const key = raw.trim().toUpperCase();
    if (!(key in PaymentGatewayProvider)) {
      throw new BadRequestException(`مزود الدفع ${raw} غير معروف`);
    }
    return key as PaymentGatewayProvider;
  }

  @Get('configs')
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @Permissions('admin:view', 'admin:manage')
  async listConfigs(@CurrentUser() user: JwtPayload) {
    return this.paymentGatewayService.listConfigs(user.hospitalId);
  }

  @Put('configs/:provider')
  @AuditInTransaction()
  @Permissions('admin:manage')
  async upsertConfig(
    @CurrentUser() user: JwtPayload,
    @Param('provider') providerParam: string,
    @Body() dto: UpsertGatewayConfigDto,
  ) {
    const provider = this.parseProviderParam(providerParam);
    return this.paymentGatewayService.upsertConfig(
      user.hospitalId,
      provider,
      dto,
      user.sub,
    );
  }

  @Post('configs/:provider/test')
  @Permissions('admin:manage')
  async testConfig(
    @CurrentUser() user: JwtPayload,
    @Param('provider') providerParam: string,
  ) {
    const provider = this.parseProviderParam(providerParam);
    return this.paymentGatewayService.testConfig(user.hospitalId, provider);
  }

  @Get('available')
  @Permissions('cashier:view', 'cashier:manage')
  async getAvailable(
    @CurrentUser() user: JwtPayload,
    @Query('invoiceId') invoiceIdRaw?: string,
  ) {
    const invoiceId = invoiceIdRaw ? Number(invoiceIdRaw) : undefined;
    if (
      invoiceIdRaw !== undefined &&
      (!Number.isInteger(invoiceId) || (invoiceId ?? 0) <= 0)
    ) {
      throw new BadRequestException('معرف الفاتورة غير صالح');
    }
    return this.paymentGatewayService.getAvailableGateways(
      user.hospitalId,
      invoiceId,
    );
  }

  @Get('transactions')
  @Permissions('cashier:view', 'cashier:manage', 'admin:view', 'admin:manage')
  async listHospitalTransactions(
    @CurrentUser() user: JwtPayload,
    @Query('status') status?: string,
    @Query('provider') provider?: string,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    return this.paymentGatewayService.listHospitalTransactions(
      user.hospitalId,
      { status, provider, limit: Number.isFinite(limit) ? limit : undefined },
    );
  }

  @Post('transactions/verify-pending')
  @Permissions('cashier:manage', 'admin:manage')
  async verifyPendingTransactions(
    @CurrentUser() user: JwtPayload,
    @Query('limit') limitRaw?: string,
  ) {
    const limit = limitRaw ? Number(limitRaw) : undefined;
    return this.paymentGatewayService.verifyPendingTransactions(
      user.hospitalId,
      user.sub,
      Number.isFinite(limit) ? limit : undefined,
    );
  }

  @Get('invoices/:invoiceId/transactions')
  @Permissions('cashier:view', 'cashier:manage')
  async listInvoiceTransactions(
    @CurrentUser() user: JwtPayload,
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
  ) {
    return this.paymentGatewayService.listInvoiceTransactions(
      user.hospitalId,
      invoiceId,
    );
  }

  @Post('initiate')
  @Permissions('cashier:manage')
  async initiatePayment(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateGatewayPaymentDto,
  ) {
    return this.paymentGatewayService.initiateStaffPayment(
      user.hospitalId,
      user.sub,
      dto,
    );
  }

  @Post('transactions/:txId/confirm-otp')
  @Permissions('cashier:manage')
  async confirmOtp(
    @CurrentUser() user: JwtPayload,
    @Param('txId', ParseIntPipe) txId: number,
    @Body() dto: ConfirmGatewayOtpDto,
  ) {
    return this.paymentGatewayService.confirmOtp(user.hospitalId, txId, dto, {
      userId: user.sub,
    });
  }

  @Post('transactions/:txId/verify')
  @Permissions('cashier:view', 'cashier:manage')
  async verifyTransaction(
    @CurrentUser() user: JwtPayload,
    @Param('txId', ParseIntPipe) txId: number,
  ) {
    return this.paymentGatewayService.verifyTransaction(user.hospitalId, txId, {
      userId: user.sub,
    });
  }

  @Post('transactions/:txId/sandbox-simulate')
  @Permissions('cashier:manage')
  async sandboxSimulate(
    @CurrentUser() user: JwtPayload,
    @Param('txId', ParseIntPipe) txId: number,
    @Body() dto: SandboxSimulateOutcomeDto,
  ) {
    return this.paymentGatewayService.simulateSandboxTransaction(
      user.hospitalId,
      txId,
      dto,
      user.sub,
    );
  }

  @Post('return-callback/:provider')
  @Permissions('cashier:view', 'cashier:manage')
  async handleReturnCallback(
    @CurrentUser() user: JwtPayload,
    @Param('provider') providerParam: string,
    @Body() dto: ReturnCallbackDto,
  ) {
    return this.paymentGatewayService.handleReturnCallback(
      user.hospitalId,
      providerParam,
      dto.params,
    );
  }
}
