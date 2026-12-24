// src/financial-years/financial-years.service.ts

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FinancialYearStatus, InvoiceStatus } from '@prisma/client';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import { Money } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';

export interface PeriodClosingReadiness {
  periodId: number;
  periodCode: string;
  financialYearId: number;
  isOpen: boolean;
  canClose: boolean;
  blockers: {
    draftSalesInvoices: number;
    draftPurchaseInvoices: number;
    openCashierSessions: number;
    unbalancedEntries: number;
    unbalancedEntryIds: number[];
  };
  summary: {
    entriesCount: number;
    totalDebit: string;
    totalCredit: string;
  };
}

function endOfDayUtcIfMidnight(d: Date): Date {
  if (
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0
  ) {
    return new Date(
      Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        23,
        59,
        59,
        999,
      ),
    );
  }
  return d;
}

// ✅ دالة لتحويل تاريخ نصي (YYYY-MM-DD أو ISO تحتوي على ذلك) إلى Date عند منتصف الليل UTC
function parseDateOnlyToUtc(dateStr: string): Date {
  if (!dateStr) {
    throw new BadRequestException('صيغة التاريخ غير صحيحة.');
  }

  // لو جاء التاريخ بصيغة ISO نأخذ الجزء قبل الـ T
  const normalized = dateStr.trim().split('T')[0];

  const [yearStr, monthStr, dayStr] = normalized.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr); // 1..12
  const day = Number(dayStr);

  if (!year || !month || !day) {
    throw new BadRequestException('صيغة التاريخ غير صحيحة.');
  }

  // Date.UTC يستخدم الشهر من 0..11
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
}

// ✅ تطبيع أي Date إلى بداية اليوم UTC (تجاهل الوقت تماماً)
function startOfDayUtc(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0),
  );
}

@Injectable()
export class FinancialYearsService {
  constructor(private prisma: PrismaService) {}

  // قائمة السنوات المالية للمستشفى
  async listYears(hospitalId: number) {
    return this.prisma.financialYear.findMany({
      where: {
        hospitalId,
        deletedAt: null,
      },
      orderBy: { startDate: 'desc' },
    });
  }

  // إنشاء سنة مالية جديدة (التخزين على أساس تاريخ فقط في منتصف الليل UTC)
  async createYear(params: {
    hospitalId: number;
    userId: number;
    year: number;
    name?: string;
    description?: string;
    startDate: string; // متوقع: "YYYY-MM-DD" أو ISO يحتويها
    endDate: string; // متوقع: "YYYY-MM-DD" أو ISO يحتويها
  }) {
    const { hospitalId, userId, year, name, startDate, endDate } = params;

    // ✅ تحويل التواريخ إلى UTC (تاريخ فقط)
    const start = parseDateOnlyToUtc(startDate);
    const end = parseDateOnlyToUtc(endDate);

    if (end <= start) {
      throw new BadRequestException(
        'تاريخ نهاية السنة يجب أن يكون بعد تاريخ البداية.',
      );
    }

    // التحقق من عدم وجود تضارب في الفترات (بشكل مبسط)
    const overlapping = await this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        OR: [
          {
            startDate: { lte: end },
            endDate: { gte: start },
          },
        ],
      },
    });

    if (overlapping) {
      throw new BadRequestException(
        'يوجد سنة مالية أخرى تتقاطع مع هذه الفترة الزمنية.',
      );
    }

    // ملاحظة: لا نرسل year إلى Prisma لأن الموديل لا يحتوي هذا العمود
    return this.prisma.financialYear.create({
      data: {
        hospitalId,
        name: name || `السنة المالية ${year}`,
        code: `FY-${year}`, // أو أي نمط تسميات تفضله
        // removed description because it's not present in the Prisma model
        startDate: start, // ✅ تاريخ بداية السنة في منتصف الليل UTC
        endDate: end, // ✅ تاريخ نهاية السنة في منتصف الليل UTC
        status: FinancialYearStatus.OPEN,
        isCurrent: false,
        createdById: userId,
      },
    });
  }

  // تحديث حالة السنة المالية + جعلها السنة الحالية (اختياري)
  async updateYearStatus(params: {
    hospitalId: number;
    yearId: number;
    userId: number;
    status?: FinancialYearStatus;
    isCurrent?: boolean;
  }) {
    const { updated, audit } = await this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`
          SELECT id FROM "FinancialYear"
          WHERE id = ${params.yearId} AND "hospitalId" = ${params.hospitalId}
          FOR UPDATE
        `;
      }

      const fy = await tx.financialYear.findFirst({
        where: {
          id: params.yearId,
          hospitalId: params.hospitalId,
          deletedAt: null,
        },
      });

      if (!fy) throw new NotFoundException('السنة المالية غير موجودة.');

      if (
        params.status === FinancialYearStatus.CLOSED &&
        fy.status !== FinancialYearStatus.CLOSED
      ) {
        throw new BadRequestException(
          'لا يمكن إغلاق السنة المالية بتغيير الحالة مباشرة؛ استخدم مسار إقفال السنة المالية الرسمي لترحيل قيد الإقفال وحساب الأرباح المحتجزة.',
        );
      }

      if (
        fy.status === FinancialYearStatus.CLOSED &&
        ((params.status && params.status !== FinancialYearStatus.CLOSED) ||
          params.isCurrent === true)
      ) {
        throw new BadRequestException(
          'السنة المالية مقفلة نهائيًا ولا يمكن إعادة فتحها أو تعيينها كسنة حالية.',
        );
      }

      // لو طلب يجعلها الحالية، نخلي كل السنوات الأخرى isCurrent = false
      if (params.isCurrent === true) {
        await tx.financialYear.updateMany({
          where: {
            hospitalId: params.hospitalId,
          },
          data: {
            isCurrent: false,
          },
        });
      }

      const saved = await tx.financialYear.update({
        where: { id: fy.id },
        data: {
          status: params.status ?? fy.status,
          isCurrent: params.isCurrent ?? fy.isCurrent,
          updatedById: params.userId,
        },
      });

      const auditLog = await appendChainedAuditInTransaction(tx, {
        hospitalId: params.hospitalId,
        userId: params.userId,
        action: 'UPDATE_FINANCIAL_YEAR_STATUS',
        entity: 'FinancialYear',
        entityId: fy.id,
        details: {
          previousStatus: fy.status,
          nextStatus: saved.status,
          previousIsCurrent: fy.isCurrent,
          nextIsCurrent: saved.isCurrent,
        },
      });

      return { updated: saved, audit: auditLog };
    });

    publishCommittedCriticalAudit(audit);
    return updated;
  }

  // جلب الفترات (الشهور) لسنة مالية
  async listPeriods(hospitalId: number, yearId: number) {
    const fy = await this.prisma.financialYear.findFirst({
      where: { id: yearId, hospitalId, deletedAt: null },
    });
    if (!fy) throw new NotFoundException('السنة المالية غير موجودة.');

    return this.prisma.financialPeriod.findMany({
      where: {
        financialYearId: fy.id,
        deletedAt: null,
      },
      orderBy: { periodIndex: 'asc' },
    });
  }

  // توليد فترات شهرية تلقائيًا لسنة مالية (باستخدام UTC)
  async generateMonthlyPeriods(
    hospitalId: number,
    yearId: number,
    userId: number,
  ) {
    const fy = await this.prisma.financialYear.findFirst({
      where: { id: yearId, hospitalId, deletedAt: null },
    });
    if (!fy) throw new NotFoundException('السنة المالية غير موجودة.');

    const existing = await this.prisma.financialPeriod.count({
      where: { financialYearId: fy.id, deletedAt: null },
    });
    if (existing > 0) {
      throw new BadRequestException(
        'تم إنشاء فترات مسبقًا لهذه السنة المالية.',
      );
    }

    // ✅ نطبع حدود السنة إلى بداية اليوم UTC
    const start = startOfDayUtc(fy.startDate);
    const end = startOfDayUtc(fy.endDate);

    const periodsData: {
      financialYearId: number;
      periodIndex: number;
      periodCode: string;
      monthStartDate: Date;
      monthEndDate: Date;
      numberOfDays: number;
      payrollStartDate: Date;
      payrollEndDate: Date;
      createdById: number;
    }[] = [];

    let current = new Date(start); // بداية أول شهر
    let index = 1;

    const msPerDay = 1000 * 60 * 60 * 24;

    while (current <= end && index <= 24) {
      const year = current.getUTCFullYear();
      const month = current.getUTCMonth(); // 0..11

      // بداية الشهر على منتصف الليل UTC
      const monthStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));

      // نهاية الشهر (اليوم الأخير) على منتصف الليل UTC
      const monthEnd = new Date(Date.UTC(year, month + 1, 0, 0, 0, 0));

      // قصّ النهاية لو تعدّت نهاية السنة
      const effectiveEnd = monthEnd > end ? end : monthEnd;

      const periodCode = `${monthStart.getUTCFullYear()}-${String(
        monthStart.getUTCMonth() + 1,
      ).padStart(2, '0')}`;

      const numberOfDays =
        Math.round((effectiveEnd.getTime() - monthStart.getTime()) / msPerDay) +
        1;

      periodsData.push({
        financialYearId: fy.id,
        periodIndex: index,
        periodCode,
        monthStartDate: monthStart,
        monthEndDate: effectiveEnd,
        numberOfDays,
        payrollStartDate: monthStart,
        payrollEndDate: effectiveEnd,
        createdById: userId,
      });

      // الانتقال لأول يوم من الشهر التالي (UTC)
      current = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
      index++;

      if (monthEnd >= end) break;
    }

    await this.prisma.financialPeriod.createMany({
      data: periodsData,
    });

    return this.listPeriods(hospitalId, yearId);
  }

  private async evaluatePeriodReadiness(
    client: Pick<
      PrismaService,
      'invoice' | 'purchaseInvoice' | 'cashierSession' | 'accountingEntry'
    >,
    hospitalId: number,
    period: {
      id: number;
      periodCode: string;
      financialYearId: number;
      isOpen: boolean;
      monthStartDate: Date;
      monthEndDate: Date;
      financialYear: { status: FinancialYearStatus };
    },
  ): Promise<PeriodClosingReadiness> {
    const start = period.monthStartDate;
    const end = endOfDayUtcIfMidnight(period.monthEndDate);

    const [
      draftSalesInvoices,
      draftPurchaseInvoices,
      openCashierSessions,
      entries,
    ] = await Promise.all([
      client.invoice.count({
        where: {
          hospitalId,
          status: InvoiceStatus.DRAFT,
          createdAt: { gte: start, lte: end },
        },
      }),
      client.purchaseInvoice.count({
        where: {
          hospitalId,
          status: 'DRAFT',
          createdAt: { gte: start, lte: end },
        },
      }),
      client.cashierSession.count({
        where: {
          hospitalId,
          status: 'OPEN',
          openedAt: { gte: start, lte: end },
        },
      }),
      client.accountingEntry.findMany({
        where: {
          hospitalId,
          financialPeriodId: period.id,
        },
        select: {
          id: true,
          lines: {
            select: {
              debit: true,
              credit: true,
            },
          },
        },
      }),
    ]);

    let totalDebit = Money.decimal(0);
    let totalCredit = Money.decimal(0);
    let unbalancedEntries = 0;
    const unbalancedEntryIds: number[] = [];

    for (const entry of entries) {
      let entryDebit = Money.decimal(0);
      let entryCredit = Money.decimal(0);
      for (const line of entry.lines) {
        entryDebit = Money.addDecimal(entryDebit, line.debit);
        entryCredit = Money.addDecimal(entryCredit, line.credit);
      }
      totalDebit = Money.addDecimal(totalDebit, entryDebit);
      totalCredit = Money.addDecimal(totalCredit, entryCredit);
      if (!Money.eq(entryDebit, entryCredit)) {
        unbalancedEntries += 1;
        if (unbalancedEntryIds.length < 20) {
          unbalancedEntryIds.push(entry.id);
        }
      }
    }

    return {
      periodId: period.id,
      periodCode: period.periodCode,
      financialYearId: period.financialYearId,
      isOpen: period.isOpen,
      canClose:
        period.financialYear.status === FinancialYearStatus.OPEN &&
        period.isOpen &&
        draftSalesInvoices === 0 &&
        draftPurchaseInvoices === 0 &&
        openCashierSessions === 0 &&
        unbalancedEntries === 0,
      blockers: {
        draftSalesInvoices,
        draftPurchaseInvoices,
        openCashierSessions,
        unbalancedEntries,
        unbalancedEntryIds,
      },
      summary: {
        entriesCount: entries.length,
        totalDebit: Money.toDbString(totalDebit),
        totalCredit: Money.toDbString(totalCredit),
      },
    };
  }

  async getPeriodClosingReadiness(
    hospitalId: number,
    periodId: number,
  ): Promise<PeriodClosingReadiness> {
    const period = await this.prisma.financialPeriod.findFirst({
      where: { id: periodId, deletedAt: null },
      include: { financialYear: true },
    });

    if (!period || period.financialYear.hospitalId !== hospitalId) {
      throw new NotFoundException('الفترة المالية غير موجودة.');
    }

    return this.evaluatePeriodReadiness(this.prisma, hospitalId, period);
  }

  // فتح فترة مالية
  async openPeriod(hospitalId: number, periodId: number, userId: number) {
    const { updated, audit } = await this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`
          SELECT id FROM "FinancialPeriod"
          WHERE id = ${periodId}
          FOR UPDATE
        `;
      }

      const period = await tx.financialPeriod.findFirst({
        where: { id: periodId, deletedAt: null },
        include: { financialYear: true },
      });

      if (!period || period.financialYear.hospitalId !== hospitalId) {
        throw new NotFoundException('الفترة المالية غير موجودة.');
      }

      if (period.financialYear.status !== FinancialYearStatus.OPEN) {
        throw new BadRequestException('لا يمكن فتح فترة في سنة مالية مقفلة.');
      }

      if (period.isOpen) {
        throw new BadRequestException('الفترة المالية مفتوحة بالفعل.');
      }

      const saved = await tx.financialPeriod.update({
        where: { id: periodId },
        data: {
          isOpen: true,
          updatedById: userId,
        },
      });

      const auditLog = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'REOPEN_FINANCIAL_PERIOD',
        entity: 'FinancialPeriod',
        entityId: period.id,
        details: {
          periodCode: period.periodCode,
          financialYearId: period.financialYearId,
        },
      });

      return { updated: saved, audit: auditLog };
    });

    publishCommittedCriticalAudit(audit);
    return updated;
  }

  // إغلاق فترة مالية
  async closePeriod(hospitalId: number, periodId: number, userId: number) {
    const { updated, audit } = await this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`
          SELECT id FROM "FinancialPeriod"
          WHERE id = ${periodId}
          FOR UPDATE
        `;
      }

      const period = await tx.financialPeriod.findFirst({
        where: { id: periodId, deletedAt: null },
        include: { financialYear: true },
      });

      if (!period || period.financialYear.hospitalId !== hospitalId) {
        throw new NotFoundException('الفترة المالية غير موجودة.');
      }

      if (period.financialYear.status !== FinancialYearStatus.OPEN) {
        throw new BadRequestException('لا يمكن تعديل فترات سنة مالية مقفلة.');
      }

      if (!period.isOpen) {
        throw new BadRequestException('الفترة المالية مغلقة بالفعل.');
      }

      const readiness = await this.evaluatePeriodReadiness(
        tx,
        hospitalId,
        period,
      );

      if (!readiness.canClose) {
        const parts: string[] = [];
        if (readiness.blockers.draftSalesInvoices > 0) {
          parts.push(
            `فواتير مبيعات مسودة (${readiness.blockers.draftSalesInvoices})`,
          );
        }
        if (readiness.blockers.draftPurchaseInvoices > 0) {
          parts.push(
            `فواتير مشتريات مسودة (${readiness.blockers.draftPurchaseInvoices})`,
          );
        }
        if (readiness.blockers.openCashierSessions > 0) {
          parts.push(
            `ورديات كاشير مفتوحة (${readiness.blockers.openCashierSessions})`,
          );
        }
        if (readiness.blockers.unbalancedEntries > 0) {
          parts.push(
            `قيود غير متوازنة (${readiness.blockers.unbalancedEntries})`,
          );
        }
        throw new BadRequestException(
          `لا يمكن إغلاق الفترة ${period.periodCode}: توجد مستندات أو قيود معلقة (${parts.join('، ')}).`,
        );
      }

      const saved = await tx.financialPeriod.update({
        where: { id: periodId },
        data: {
          isOpen: false,
          updatedById: userId,
        },
      });

      const auditLog = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CLOSE_FINANCIAL_PERIOD',
        entity: 'FinancialPeriod',
        entityId: period.id,
        details: {
          periodCode: period.periodCode,
          financialYearId: period.financialYearId,
          entriesCount: readiness.summary.entriesCount,
          totalDebit: readiness.summary.totalDebit,
          totalCredit: readiness.summary.totalCredit,
        },
      });

      return { updated: saved, audit: auditLog };
    });

    publishCommittedCriticalAudit(audit);
    return updated;
  }

  // جلب السنة المالية الحالية (مفتوحة)
  async getCurrentYearOrThrow(hospitalId: number) {
    const fy = await this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        isCurrent: true,
        status: FinancialYearStatus.OPEN,
        deletedAt: null,
      },
    });

    if (!fy) {
      throw new BadRequestException(
        'لا توجد سنة مالية حالية مفتوحة. يرجى تعيين سنة حالية أولاً.',
      );
    }

    return fy;
  }

  async getCurrentYearNullable(hospitalId: number) {
    return this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        isCurrent: true,
        status: FinancialYearStatus.OPEN,
        deletedAt: null,
      },
    });
  }

  // 🔍 إيجاد سنة مالية حالية مفتوحة + فترة مفتوحة تشمل التاريخ (باستخدام UTC)
  async getOpenPeriodForDate(hospitalId: number, date: Date) {
    // نطبع التاريخ إلى بداية اليوم UTC (تجاهل الوقت)
    const target = startOfDayUtc(date);

    // 1) نجيب السنة المالية الحالية المفتوحة التي تغطي هذا التاريخ
    const fy = await this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        status: FinancialYearStatus.OPEN,
        isCurrent: true,
        startDate: { lte: target },
        endDate: { gte: target },
      },
    });

    if (!fy) {
      throw new BadRequestException(
        'لا توجد سنة مالية حالية مفتوحة تشمل هذا التاريخ.',
      );
    }

    // 2) نبحث عن فترة (شهر) مفتوحة تغطي هذا التاريخ
    const period = await this.prisma.financialPeriod.findFirst({
      where: {
        financialYearId: fy.id,
        deletedAt: null,
        isOpen: true,
        monthStartDate: { lte: target },
        monthEndDate: { gte: target },
      },
      orderBy: { periodIndex: 'asc' },
    });

    if (!period) {
      throw new BadRequestException(
        'لا توجد فترة (شهر) مفتوحة تشمل هذا التاريخ في هذه السنة المالية.',
      );
    }

    return { fy, period };
  }
}
