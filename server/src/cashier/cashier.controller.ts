import { AuditInTransaction } from '../audit/audit.decorator';
import type { Request } from 'express';
// src/cashier/cashier.controller.ts

import {
  Body,
  Controller,
  Get,
  Param,
  HttpCode,
  Query,
  Req,
  ParseIntPipe,
  Post,
  UseGuards,
  BadRequestException,
  Res,
} from '@nestjs/common';
import { CashierService } from './cashier.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { Permissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { JwtPayload } from '../auth/jwt-payload.type';
import {
  IsNumber,
  IsOptional,
  IsString,
  IsEnum,
  IsUUID,
} from 'class-validator';
import { PaymentMethod } from '@prisma/client';
import type { PaymentReceiptDto } from './cashier.service';
import { PdfService } from '../pdf/pdf.service';
import { PrismaService } from '../prisma/prisma.service';
import { Money } from '../common/utils/money.util';
import { tafqeetArabic } from '../common/utils/tafqeet.util';
import {
  resolveHospitalAddress,
  resolveHospitalDisplayName,
} from '../common/utils/hospital-identity.util';
import type { Response } from 'express';

class RecordPaymentDto {
  @IsNumber()
  amount!: number;

  @IsEnum(PaymentMethod)
  method!: PaymentMethod;

  @IsOptional()
  @IsUUID()
  requestId?: string;

  @IsOptional()
  @IsString()
  reference?: string;
}

class CloseShiftDto {
  @IsString()
  date!: string; // بصيغة YYYY-MM-DD

  @IsString()
  from!: string; // بصيغة HH:mm

  @IsString()
  to!: string; // بصيغة HH:mm

  @IsNumber()
  actualCash!: number;

  @IsOptional()
  @IsString()
  note?: string;
}

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('cashier')
export class CashierController {
  constructor(
    private readonly cashierService: CashierService,
    private readonly pdfService: PdfService,
    private readonly prisma: PrismaService,
  ) {}

  // 1) Worklist للكاشير
  @Get('worklist')
  @Permissions('cashier:view')
  async getWorklist(@CurrentUser() user: JwtPayload) {
    return this.cashierService.getWorklist(user.hospitalId);
  }

  // 2) تسجيل دفعة على فاتورة
  @Post('invoices/:id/payments')
  @AuditInTransaction()
  @Permissions('cashier:manage')
  async recordPayment(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RecordPaymentDto,
    @CurrentUser() user: JwtPayload,
    @Req() req?: Request,
  ) {
    return this.cashierService.recordPayment({
      hospitalId: user.hospitalId,
      invoiceId: id,
      amount: dto.amount,
      method: dto.method,
      reference: dto.reference,
      requestId: dto.requestId,
      userId: user.sub,
      ...(req
        ? {
            ipAddress: req.ip,
            clientName: req.get('user-agent'),
          }
        : {}),
    });
  }

  // 3) كشف حساب مريض
  @Get('patients/:patientId/statement')
  @Permissions('cashier:view')
  async getPatientStatement(
    @Param('patientId', ParseIntPipe) patientId: number,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.cashierService.getPatientStatement(user.hospitalId, patientId);
  }

  // ✅ تفاصيل فاتورة معيّنة
  @Get('invoices/:invoiceId/details')
  @Permissions('cashier:manage')
  async getInvoiceDetails(
    @Req() req: { user: JwtPayload },
    @Param('invoiceId', ParseIntPipe) invoiceId: number,
  ) {
    const hospitalId = req.user.hospitalId;
    return this.cashierService.getInvoiceDetails(hospitalId, invoiceId);
  }

  @Permissions('cashier:view', 'cashier:manage')
  @Get('payments/:id/receipt')
  @HttpCode(200)
  async getPaymentReceipt(
    @Req() req: { user: JwtPayload },
    @Param('id', ParseIntPipe) id: number,
  ): Promise<PaymentReceiptDto> {
    const user = req.user;
    return this.cashierService.getPaymentReceipt(user.hospitalId, id);
  }

  @Get('payments/:id/receipt/pdf')
  @Permissions('cashier:manage')
  async downloadPaymentReceiptPdf(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: JwtPayload,
    @Res() res: Response,
  ) {
    // 1. Get Payment Receipt Data
    const receiptData = await this.cashierService.getPaymentReceipt(
      user.hospitalId,
      id,
    );

    // 2. Get Hospital Settings from DB
    const hospital = await this.prisma.hospital.findUnique({
      where: { id: user.hospitalId },
    });

    const displayNameAr = resolveHospitalDisplayName(hospital, 'ar');
    const displayNameEnRaw = resolveHospitalDisplayName(hospital, 'en');
    const displayNameEn =
      displayNameEnRaw &&
      displayNameEnRaw.trim() &&
      displayNameEnRaw.trim() !== displayNameAr.trim()
        ? displayNameEnRaw.trim()
        : '';

    const organization = {
      displayName: displayNameAr,
      displayNameEn,
      logoUrl: hospital?.logoUrl || '',
      address: resolveHospitalAddress(hospital, 'ar'),
      phone: hospital?.phone || '',
      email: hospital?.email || '',
    };

    const paymentCurrency = receiptData.invoice.currency || 'LYD';
    const fixedPayment = Money.toFixed(receiptData.payment.amount ?? 0, 3);
    const [rawDinar, fallbackDirham] = fixedPayment.split('.');
    const dinarPart =
      receiptData.payment.dinarPart ||
      rawDinar.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const dirhamPart = receiptData.payment.dirhamPart || fallbackDirham;
    const amountInWords =
      receiptData.payment.amountInWords ||
      tafqeetArabic(Money.decimal(receiptData.payment.amount ?? 0), {
        currency: paymentCurrency,
      });
    const purpose =
      receiptData.payment.purpose ||
      (receiptData.encounter?.type === 'IPD'
        ? `فاتورة إيواء #${receiptData.invoice.id}`
        : `فاتورة خدمات طبية #${receiptData.invoice.id}`);
    const paymentMethodLabels: Record<string, string> = {
      CASH: 'نقدًا',
      CARD: 'بطاقة مصرفية',
      TRANSFER: 'تحويل بنكي',
      BANK_TRANSFER: 'تحويل بنكي',
      INSURANCE: 'تأمين',
      OTHER: 'أخرى',
    };
    const methodKey = String(receiptData.payment.method || '').toUpperCase();
    const resolvedMethod = receiptData.payment.isDepositApplication
      ? 'تطبيق أمانة / عربون'
      : receiptData.payment.isGatewayPayment ||
          String(receiptData.payment.reference || '').startsWith('sb_txn_')
        ? 'دفع إلكتروني (بوابة الدفع)'
        : paymentMethodLabels[methodKey] || receiptData.payment.method;

    // 3. Prepare Data for Template
    const pdfData = {
      paymentId: receiptData.payment.id,
      amount: receiptData.payment.amount,
      dinarPart,
      dirhamPart,
      amountInWords,
      purpose,
      cashierName: receiptData.payment.cashierName || '',
      currency: paymentCurrency,
      paymentMethod: resolvedMethod,
      paymentDate: receiptData.payment.paidAt,
      reference: receiptData.payment.reference,

      patient: {
        fullName: receiptData.patient?.fullName || '—',
        mrn: receiptData.patient?.mrn || '—',
      },

      encounter: {
        type: receiptData.encounter?.type || '',
      },

      invoiceId: receiptData.invoice.id,
      invoiceDate: receiptData.invoice.createdAt,
      invoiceStatus: receiptData.invoice.status,
      totalAmount: receiptData.invoice.totalAmount,
      discountAmount: receiptData.invoice.discountAmount,
      netAmount: Money.toDb(
        Money.subtractDecimal(
          receiptData.invoice.totalAmount ?? 0,
          receiptData.invoice.discountAmount ?? 0,
        ),
      ),
      paidAmount:
        receiptData.settlementSummary?.totalCollected ??
        receiptData.invoice.paidAmount,
      remainingAmount:
        receiptData.settlementSummary?.totalRemaining ??
        receiptData.invoice.remainingAmount,

      organization,
      currentDateTime: new Date(),
    };

    // 4. Generate PDF
    const buffer = await this.pdfService.generatePdf(
      'payment-receipt-modern',
      pdfData,
    );

    // 5. Send Response
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename=receipt-${id}.pdf`,
      'Content-Length': buffer.length,
    });

    res.end(buffer);
  }

  // تقرير يومي للكاشير (بدون تحديد مستخدم)
  @Permissions('cashier:view', 'cashier:manage')
  @Get('reports/daily')
  async getDailyReport(
    @Req() req: { user: JwtPayload },
    @Query('date') date?: string,
  ) {
    const hospitalId = req.user.hospitalId;

    let target: Date;
    if (date) {
      target = new Date(date + 'T00:00:00');
    } else {
      target = new Date();
    }

    const start = new Date(target);
    start.setHours(0, 0, 0, 0);

    const end = new Date(target);
    end.setHours(23, 59, 59, 999);

    return this.cashierService.getDailyReport(hospitalId, { start, end });
  }

  // 🔹 قائمة المستخدمين (للاختيار في تقرير الكاشير) - للـ ADMIN فقط
  @Get('users')
  @Permissions('cashier:view')
  async listCashierUsers(@Req() req: { user: JwtPayload }) {
    const hospitalId = req.user.hospitalId;
    return this.cashierService.listCashierUsers(hospitalId);
  }

  // 🔹 تقرير الكاشير حسب المستخدم والفترة (يدعم اختيار كاشير + شفت من/إلى)
  @Get('reports/by-cashier')
  @Permissions('cashier:manage')
  async getCashierUserReport(
    @Req() req: { user: JwtPayload },
    @Query('date') dateStr?: string,
    @Query('from') fromTime?: string,
    @Query('to') toTime?: string,
    @Query('cashierId') cashierIdStr?: string,
  ) {
    const user = req.user;
    const hospitalId = user.hospitalId;

    // تحديد الكاشير الهدف
    let cashierId = user.sub;

    if (cashierIdStr) {
      const parsed = Number(cashierIdStr);
      if (!parsed || Number.isNaN(parsed)) {
        throw new BadRequestException('معرّف الكاشير غير صالح.');
      }

      // غير الـ ADMIN لا يُسمح له باختيار مستخدم آخر
      if (!user.roles?.includes('ADMIN') && parsed !== user.sub) {
        throw new BadRequestException(
          'لا يمكنك عرض تقرير مستخدم آخر غير حسابك.',
        );
      }

      cashierId = parsed;
    }

    // حساب الفترة الزمنية بناءً على (تاريخ + من/إلى) مع دعم الشفت الليلي
    const baseDate = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date();

    const [fromH, fromM] = (fromTime || '00:00').split(':').map(Number);
    const [toH, toM] = (toTime || '23:59').split(':').map(Number);

    const start = new Date(baseDate);
    start.setHours(fromH || 0, fromM || 0, 0, 0);

    const end = new Date(baseDate);
    end.setHours(toH || 0, toM || 0, 59, 999);

    // لو وقت النهاية <= البداية نمد الفترة لليوم التالي (شفت ليلي)
    if (end <= start) {
      end.setDate(end.getDate() + 1);
    }

    return this.cashierService.getCashierUserReport(hospitalId, cashierId, {
      start,
      end,
    });
  }

  // 🔹 إغلاق الشفت للكاشير
  @Permissions('cashier:manage')
  @Post('shifts/close')
  async closeShift(
    @Req() req: { user: JwtPayload & { id?: number } },
    @Body() body: CloseShiftDto,
  ) {
    const hospitalId = req.user.hospitalId;

    const rawId = req.user?.id ?? req.user?.sub;
    const cashierId = Number(rawId);

    if (!cashierId || Number.isNaN(cashierId)) {
      throw new BadRequestException('معرّف المستخدم غير صالح.');
    }

    const { date, from, to, actualCash, note } = body;

    // ✅ التحقق من وجود القيم الأساسية
    if (!date || !from || !to) {
      throw new BadRequestException('صيغة التاريخ/الوقت غير صحيحة.');
    }

    // ✅ تحويل تاريخ اليوم
    const baseDate = new Date(date + 'T00:00:00');
    if (Number.isNaN(baseDate.getTime())) {
      throw new BadRequestException('صيغة التاريخ/الوقت غير صحيحة.');
    }

    // ✅ دالة مساعدة لتحويل HH:mm إلى (ساعة/دقيقة)
    const parseTime = (timeStr: string, label: string) => {
      const [hStr, mStr] = timeStr.split(':');
      const h = Number(hStr);
      const m = Number(mStr);

      if (
        Number.isNaN(h) ||
        Number.isNaN(m) ||
        h < 0 ||
        h > 23 ||
        m < 0 ||
        m > 59
      ) {
        throw new BadRequestException(`صيغة الوقت غير صحيحة للحقل: ${label}.`);
      }

      return { h, m };
    };

    const { h: fromH, m: fromM } = parseTime(from, 'from');
    const { h: toH, m: toM } = parseTime(to, 'to');

    // ✅ بناء وقت البداية والنهاية على نفس اليوم
    const start = new Date(baseDate);
    start.setHours(fromH, fromM, 0, 0);

    const end = new Date(baseDate);
    end.setHours(toH, toM, 0, 0);

    // ✅ دعم الشفتات العابر لمنتصف الليل
    if (end <= start) {
      end.setDate(end.getDate() + 1);
    }

    return this.cashierService.closeCashierShift(hospitalId, cashierId, {
      start,
      end,
      actualCash,
      note,
    });
  }

  // 🔹 قائمة الشفتات المقفولة (مع فلترة بالتاريخ والكاشير)
  @Get('shifts')
  @Permissions('cashier:manage')
  async listShifts(
    @Req() req: { user: JwtPayload & { id?: number } },
    @Query('fromDate') fromDateStr?: string,
    @Query('toDate') toDateStr?: string,
    @Query('cashierId') cashierIdStr?: string,
  ) {
    const user = req.user;
    const hospitalId = user.hospitalId;

    // 🗓️ إعداد نطاق التاريخ الافتراضي (آخر 7 أيام) لو ما فيه قيم من الكلاينت
    const today = new Date();
    let fromDate: Date;
    let toDate: Date;

    if (fromDateStr) {
      fromDate = new Date(fromDateStr + 'T00:00:00');
    } else {
      fromDate = new Date();
      fromDate.setDate(today.getDate() - 7);
    }
    if (toDateStr) {
      toDate = new Date(toDateStr + 'T00:00:00');
    } else {
      toDate = new Date(today);
    }

    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      throw new BadRequestException('صيغة التاريخ غير صحيحة.');
    }

    // ضبط اليوم من/إلى
    const start = new Date(fromDate);
    start.setHours(0, 0, 0, 0);

    const end = new Date(toDate);
    end.setHours(23, 59, 59, 999);

    // 👤 فلترة حسب الكاشير
    const currentUserId = user.id ?? user.sub;
    let cashierId: number | undefined;

    if (cashierIdStr) {
      const parsed = Number(cashierIdStr);
      if (!parsed || Number.isNaN(parsed)) {
        throw new BadRequestException('معرّف الكاشير غير صالح.');
      }

      // غير الـ ADMIN لا يمكنه مشاهدة شفتات كاشير آخر
      if (!user.roles?.includes('ADMIN') && parsed !== currentUserId) {
        throw new BadRequestException('لا يمكنك استعراض شفتات مستخدم آخر.');
      }

      cashierId = parsed;
    } else {
      // لو المستخدم ليس ADMIN وما اخترش كاشير -> نفلتر على نفسه
      if (!user.roles?.includes('ADMIN')) {
        cashierId = Number(currentUserId);
      }
    }

    return this.cashierService.listCashierShifts(hospitalId, {
      start,
      end,
      cashierId,
    });
  }
}
