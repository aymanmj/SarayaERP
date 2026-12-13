// src/billing/billing.controller.ts

import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Delete,
  UseGuards,
  Query,
  Res,
  Body, // ✅ [NEW]
} from '@nestjs/common';
import type { Response } from 'express';
import { Permissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { BillingService } from './billing.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import { InvoiceStatus } from '@prisma/client';
import { PdfService } from '../pdf/pdf.service';
import { PrismaService } from '../prisma/prisma.service';
import { PatientDepositService } from './patient-deposit.service';
import { AuditInTransaction } from '../audit/audit.decorator';
import { Money } from '../common/utils/money.util';
import { tafqeetArabic } from '../common/utils/tafqeet.util';
import { groupInvoiceCharges } from './invoice-grouping.util';
import {
  resolveHospitalAddress,
  resolveHospitalDisplayName,
} from '../common/utils/hospital-identity.util';
import {
  CreatePatientDepositDto,
  ApplyDepositDto,
  RefundDepositDto,
  CreateInterimInvoiceDto,
} from './dto/patient-deposit.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('billing')
export class BillingController {
  constructor(
    private readonly billingService: BillingService,
    private readonly pdfService: PdfService,
    private readonly prisma: PrismaService,
    private readonly patientDepositService: PatientDepositService,
  ) {}

  @Permissions('billing:view', 'billing:manage')
  @Get('encounters/:encounterId')
  async getForEncounter(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.getEncounterBilling(
      encounterId,
      user.hospitalId,
    );
  }

  @Post('encounters/:encounterId/invoices')
  @Permissions('billing:manage')
  async createInvoice(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.createInvoiceForEncounter(
      encounterId,
      user.hospitalId,
      user.sub,
    );
  }

  @Post('encounters/:encounterId/interim-invoice')
  @Permissions('billing:manage')
  async createInterimInvoice(
    @Param('encounterId', ParseIntPipe) encounterId: number,
    @Body() dto: CreateInterimInvoiceDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.createInterimInvoice(
      encounterId,
      user.hospitalId,
      dto,
      user.sub,
    );
  }

  @Post('deposits')
  @AuditInTransaction()
  @Permissions('billing:manage')
  async createDeposit(
    @Body() dto: CreatePatientDepositDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.patientDepositService.createDeposit(
      user.hospitalId,
      user.sub,
      dto,
    );
  }

  @Get('patients/:patientId/deposits')
  @Permissions('billing:view', 'billing:manage')
  async getPatientDeposits(
    @Param('patientId', ParseIntPipe) patientId: number,
    @Query('encounterId') encounterId: string | undefined,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.patientDepositService.getPatientDepositBalance(
      user.hospitalId,
      patientId,
      encounterId ? Number(encounterId) : undefined,
    );
  }

  @Post('invoices/:id/apply-deposit')
  @AuditInTransaction()
  @Permissions('billing:manage')
  async applyDeposit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApplyDepositDto,
    @CurrentUser() user: JwtPayload,
  ) {
    dto.invoiceId = id;
    return this.patientDepositService.applyDepositToInvoice(
      user.hospitalId,
      user.sub,
      dto,
    );
  }

  @Post('deposits/refund')
  @AuditInTransaction()
  @Permissions('billing:manage')
  async refundDeposit(
    @Body() dto: RefundDepositDto,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.patientDepositService.refundDeposit(
      user.hospitalId,
      user.sub,
      dto,
    );
  }

  @Delete('charges/:id')
  @Permissions('billing:manage')
  async deleteCharge(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.deleteCharge(user.hospitalId, id);
  }

  @Post('invoices/:id/return')
  @Permissions('billing:manage')
  async createReturn(
    @Param('id', ParseIntPipe) id: number,
    @Body('reason') reason: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.createCreditNote(
      user.hospitalId,
      id,
      user.sub,
      reason,
    );
  }

  @Permissions('billing:view', 'billing:manage')
  @Get('invoices/:id/print')
  async getInvoicePrint(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.getInvoicePrintData({
      invoiceId: id,
      hospitalId: user.hospitalId,
    });
  }

  @Permissions('billing:view', 'billing:manage')
  @Get('invoices')
  async listInvoices(
    @CurrentUser() user: JwtPayload,
    @Query('page') page?: string,
    @Query('search') search?: string,
    @Query('status') status?: InvoiceStatus,
    @Query('financialYearId') fyId?: string,
    @Query('financialPeriodId') fpId?: string,
  ) {
    return this.billingService.listInvoices({
      hospitalId: user.hospitalId,
      page: page ? Number(page) : 1,
      search,
      status,
      financialYearId: fyId ? Number(fyId) : undefined,
      financialPeriodId: fpId ? Number(fpId) : undefined,
    });
  }

  @Permissions('billing:view', 'billing:manage')
  @Get('payments/:id/receipt')
  async getPaymentReceipt(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.getPaymentReceiptData({
      hospitalId: user.hospitalId,
      paymentId: id,
    });
  }

  @Post('invoices/:id/cancel')
  @Permissions('billing:manage')
  async cancel(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.billingService.cancelInvoice(user.hospitalId, id, user.sub);
  }

  @Get('invoices/:id/pdf')
  @Permissions('billing:manage')
  async downloadInvoicePdf(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    // 1. Get Invoice Data
    const invoiceData = await this.billingService.getInvoicePrintData({
      invoiceId: id,
      hospitalId: user.hospitalId,
    });

    // 2. Get Hospital Settings from DB
    const hospital = await this.prisma.hospital.findUnique({
      where: { id: user.hospitalId },
    });

    const hospitalInfo = {
      name: resolveHospitalDisplayName(hospital, 'ar'),
      nameEn: resolveHospitalDisplayName(hospital, 'en'),
      address: resolveHospitalAddress(hospital, 'ar'),
      phone: hospital?.phone || '',
      email: hospital?.email || '',
      logoUrl: hospital?.logoUrl || '',
      printHeaderFooter: hospital?.printHeaderFooter ?? true,
    };

    const insuranceShareDec = Money.decimal(
      invoiceData.invoice.effectiveInsuranceShare ??
        invoiceData.invoice.insuranceShare ??
        0,
    );
    const patientShareDec = Money.decimal(
      invoiceData.invoice.effectivePatientShare ??
        invoiceData.invoice.patientShare ??
        0,
    );
    const totalAmountDec = Money.decimal(invoiceData.invoice.totalAmount ?? 0);
    const discountAmountDec = Money.decimal(
      invoiceData.invoice.discountAmount ?? 0,
    );
    const paidAmountDec = Money.decimal(
      invoiceData.invoice.netPaidAmount ?? invoiceData.invoice.paidAmount ?? 0,
    );
    const netAmountDec = Money.subtractDecimal(
      totalAmountDec,
      discountAmountDec,
    );
    const remainingAmountDec = Money.subtractDecimal(
      netAmountDec,
      paidAmountDec,
    );
    const currency = invoiceData.invoice.currency || 'LYD';
    const rawStatus = String(invoiceData.invoice.status || '');
    const statusMap: Record<string, string> = {
      PAID: 'مدفوعة بالكامل · PAID',
      PARTIALLY_PAID: 'مدفوعة جزئياً · PARTIALLY PAID',
      ISSUED: 'صادرة · ISSUED',
      DRAFT: 'مسودة · DRAFT',
      CANCELLED: 'ملغاة · CANCELLED',
    };
    const distinctEnName =
      hospitalInfo.nameEn &&
      hospitalInfo.nameEn.trim() &&
      hospitalInfo.nameEn.trim() !== hospitalInfo.name.trim()
        ? hospitalInfo.nameEn.trim()
        : '';
    const isInpatient = invoiceData.encounter?.type === 'IPD';
    const latestReceipt = invoiceData.payments?.[0] ?? null;
    const chargeGroups = isInpatient
      ? groupInvoiceCharges(invoiceData.charges)
      : [];

    // 3. Prepare Data for Template
    const pdfData = {
      // Organization data (flat structure for template)
      hospitalName: String(hospitalInfo.name || ''),
      hospitalNameEn: distinctEnName,
      logoUrl: hospitalInfo.logoUrl,
      address: String(hospitalInfo.address || ''),
      phone: String(hospitalInfo.phone || ''),
      email: String(hospitalInfo.email || ''),
      printHeaderFooter: hospitalInfo.printHeaderFooter,

      invoiceId: Number(invoiceData.invoice.id),
      invoiceType: String(invoiceData.invoice.type || ''),
      isInpatient,
      admissionDate: invoiceData.encounter?.admissionDate || null,
      dischargeDate: invoiceData.encounter?.dischargeDate || null,
      wardName: invoiceData.encounter?.wardName || null,
      latestReceiptId: latestReceipt?.id ?? null,
      latestReceiptDate: latestReceipt?.paidAt ?? null,
      originalInvoiceId: invoiceData.invoice.originalInvoiceId
        ? Number(invoiceData.invoice.originalInvoiceId)
        : null,
      invoiceDate: new Date(invoiceData.invoice.createdAt),
      status: rawStatus,
      statusLabel: statusMap[rawStatus] || rawStatus,
      isPaid: rawStatus === 'PAID',
      currency,

      // Patient data (flat structure for template)
      patientName: String(invoiceData.patient.fullName || ''),
      mrn: String(invoiceData.patient.mrn || ''),
      isInsured: insuranceShareDec.gt(0),
      insuranceProvider: insuranceShareDec.gt(0) ? 'تأمين صحي' : 'نقدي (مريض)',

      // Items data
      items: invoiceData.charges.map((c) => ({
        serviceName: String(c.serviceItem.name || ''),
        code: c.serviceItem.code ? String(c.serviceItem.code) : null,
        createdAt: c.createdAt ?? null,
        quantity: Number(c.quantity || 0),
        unitPrice: Money.toUnitDb(c.unitPrice ?? 0),
        totalAmount: Money.toDb(c.totalAmount ?? 0),
      })),
      chargeGroups,

      // Totals (passing both subTotal & totalAmount to keep template contract consistent)
      subTotal: Money.toDb(totalAmountDec),
      totalAmount: Money.toDb(totalAmountDec),
      discountAmount: Money.toDb(discountAmountDec),
      netAmount: Money.toDb(netAmountDec),
      paidAmount: Money.toDb(paidAmountDec),
      remainingAmount: Money.toDb(remainingAmountDec),
      insuranceShare: Money.toDb(insuranceShareDec),
      patientShare: Money.toDb(patientShareDec),
      amountInWords: tafqeetArabic(netAmountDec, { currency }),

      currentDateTime: new Date(),
    };

    // 4. Generate PDF
    const buffer = await this.pdfService.generatePdf('invoice-modern', pdfData);

    // 5. Send Response
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename=invoice-${id}.pdf`,
      'Content-Length': buffer.length,
    });

    res.end(buffer);
  }
}
