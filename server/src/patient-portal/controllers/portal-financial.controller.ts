/**
 * Patient Portal — Financial Controller
 *
 * Read-only access to patient's financial data:
 * invoices, payments, outstanding balance, insurance info.
 */

import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseGuards,
  ParseIntPipe,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { PatientPortalService } from '../patient-portal.service';
import { PatientAuthGuard } from '../auth/patient-auth.guard';
import { CurrentPatient } from '../auth/current-patient.decorator';
import { SensitiveThrottle } from '../../common/security/sensitive-throttle';
import { SystemFeature } from '../../licensing/enums/system-features.enum';
import { RequireFeature } from '../../licensing/license.decorator';
import {
  ConfirmGatewayOtpDto,
  PortalInitiatePaymentDto,
  ReturnCallbackDto,
} from '../../payment-gateway/dto/payment-gateway.dto';
import { PaymentGatewayService } from '../../payment-gateway/payment-gateway.service';

type PortalPatientPayload = { sub: number; hospitalId: number };

@ApiTags('Patient Portal — Financial')
@ApiBearerAuth()
@UseGuards(PatientAuthGuard)
@Controller('patient-portal/v1/financial')
export class PortalFinancialController {
  constructor(
    private readonly portalService: PatientPortalService,
    private readonly paymentGatewayService: PaymentGatewayService,
  ) {}

  @Get('invoices')
  @ApiOperation({ summary: 'قائمة الفواتير' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getInvoices(
    @CurrentPatient() patient: PortalPatientPayload,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.portalService.getInvoices(
      patient.sub,
      Number(page) || 1,
      Number(limit) || 20,
    );
  }

  @Get('invoices/:id')
  @ApiOperation({ summary: 'تفصيل فاتورة' })
  async getInvoiceById(
    @CurrentPatient() patient: PortalPatientPayload,
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.portalService.getInvoiceById(patient.sub, id);
  }

  @Get('payments')
  @ApiOperation({ summary: 'سجل الدفعات' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async getPayments(
    @CurrentPatient() patient: PortalPatientPayload,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
  ) {
    return this.portalService.getPayments(
      patient.sub,
      Number(page) || 1,
      Number(limit) || 20,
    );
  }

  @Get('balance')
  @ApiOperation({ summary: 'الرصيد المستحق' })
  async getBalance(@CurrentPatient() patient: PortalPatientPayload) {
    return this.portalService.getOutstandingBalance(patient.sub);
  }

  @Get('insurance')
  @ApiOperation({ summary: 'بيانات التأمين' })
  async getInsurance(@CurrentPatient() patient: PortalPatientPayload) {
    return this.portalService.getInsuranceInfo(patient.sub);
  }

  @Post('pay/:id')
  @ApiOperation({ summary: 'دفع فاتورة' })
  async payInvoice(
    @CurrentPatient() patient: PortalPatientPayload,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: { amount: number; paymentMethod: string },
  ) {
    return this.portalService.processPayment(
      patient.sub,
      id,
      dto.amount,
      dto.paymentMethod || 'PORTAL_SIMULATED',
    );
  }

  @Get('payment-gateways/available')
  @RequireFeature(SystemFeature.PAYMENT_GATEWAY)
  @ApiOperation({ summary: 'البوابات الإلكترونية المفعّلة للمستشفى' })
  async getAvailableGateways(
    @CurrentPatient() patient: { sub: number; hospitalId: number },
  ) {
    return this.paymentGatewayService.getAvailableGateways(patient.hospitalId);
  }

  @Post('invoices/:id/pay-online')
  @RequireFeature(SystemFeature.PAYMENT_GATEWAY)
  @SensitiveThrottle(10)
  @ApiOperation({ summary: 'بدء الدفع الإلكتروني لفاتورة المريض' })
  async initiateOnlinePayment(
    @CurrentPatient() patient: { sub: number; hospitalId: number },
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: PortalInitiatePaymentDto,
  ) {
    return this.paymentGatewayService.initiatePortalPayment(
      patient.sub,
      id,
      dto,
    );
  }

  @Post('payment-transactions/:txId/confirm-otp')
  @RequireFeature(SystemFeature.PAYMENT_GATEWAY)
  @SensitiveThrottle(5)
  @ApiOperation({ summary: 'تأكيد رمز OTP للدفع الإلكتروني' })
  async confirmOnlinePaymentOtp(
    @CurrentPatient() patient: { sub: number; hospitalId: number },
    @Param('txId', ParseIntPipe) txId: number,
    @Body() dto: ConfirmGatewayOtpDto,
  ) {
    return this.paymentGatewayService.confirmOtp(
      patient.hospitalId,
      txId,
      dto,
      {
        patientId: patient.sub,
      },
    );
  }

  @Post('payment-transactions/:txId/verify')
  @RequireFeature(SystemFeature.PAYMENT_GATEWAY)
  @SensitiveThrottle(15)
  @ApiOperation({ summary: 'التحقق من حالة معاملة الدفع الإلكتروني' })
  async verifyOnlinePayment(
    @CurrentPatient() patient: { sub: number; hospitalId: number },
    @Param('txId', ParseIntPipe) txId: number,
  ) {
    return this.paymentGatewayService.verifyTransaction(
      patient.hospitalId,
      txId,
      { patientId: patient.sub },
    );
  }

  @Post('payment-gateways/return-callback/:provider')
  @RequireFeature(SystemFeature.PAYMENT_GATEWAY)
  @SensitiveThrottle(20)
  @ApiOperation({ summary: 'تأكيد إشعار العودة من بوابة الدفع للمريض' })
  async handleGatewayReturnCallback(
    @CurrentPatient() patient: { sub: number; hospitalId: number },
    @Param('provider') provider: string,
    @Body() dto: ReturnCallbackDto,
  ) {
    return this.paymentGatewayService.handleReturnCallback(
      patient.hospitalId,
      provider,
      dto.params,
    );
  }
}
