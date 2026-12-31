import {
  inventoryKey,
  mappedAccount,
} from '../purchases/purchase-return-posting';
import {
  lockFinancialInvoice,
  financialPeriod,
  invoicePostingKey,
  insuranceReceivableLinePrefix,
  postPayment,
} from './financial-posting';
import {
  ensureShadowCalendarYearAndPeriods,
  isShadowLedgerActive,
} from './shadow-ledger';
import { LicenseService } from '../licensing/license.service';
import { Money, type FinancialDecimal } from '../common/utils/money.util';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import type { Account } from '@prisma/client';
// src/accounting/accounting.service.ts

import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  AccountingSourceModule,
  PaymentMethod,
  AccountType,
  FinancialYearStatus,
  InvoiceStatus,
  ServiceType, // 👈 جديد
  SystemAccountKey, // 👈 جديد
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { LedgerResponseDto, LedgerLineDto } from './dto/ledger.dto';
import type { SaveOpeningBalancesDto } from './dto/opening-balance.dto';
import { CreateAccountDto } from './dto/create-account.dto';
import { UpdateAccountDto } from './dto/update-account.dto';
import type { CreateManualEntryDto } from './dto/manual-entry.dto';
import {
  IncomeStatementDto,
  IncomeStatementRowDto,
} from './dto/income-statement.dto';

import {
  CloseFinancialYearDto,
  CloseFinancialYearResultDto,
} from './dto/close-financial-year.dto';

import {
  JournalEntrySummaryDto,
  JournalEntryDetailDto,
  JournalEntryLineDto,
} from './dto/journal-entry.dto';

export const ACCOUNT_CODES = {
  CASH_MAIN: '100100', // صندوق الكاشير
  BANK_MAIN: '101100', // حساب بنك رئيسي
  NATIONAL_CLEARING_RECEIVABLE: '120900',
  AR_PATIENTS: '120100', // ذمم المرضى
  AR_INSURANCE: '120200', // ذمم شركات التأمين
  REVENUE_MEDICAL: '400100', // إيرادات خدمات طبية
  DISCOUNT_ALLOWED: '400200', // خصومات مسموح بها
  RETAINED_EARNINGS: '300200', // أرباح/خسائر مرحّلة
  CURRENT_YEAR_PROFIT: '300300', // صافي الربح/الخسارة للسنة الحالية
  VAT_INPUT: '140100', // ضريبة مدخلات قابلة للاسترداد (Asset)
  AP_SUPPLIERS: '200100', // دائنون موردون (حالياً نستخدم 200100)
  SALES_RETURNS: '400900', // مردودات مبيعات
  PATIENT_DEPOSITS: '200500', // إيداعات ودفعات المرضى تحت الحساب (Custodial Liability)
  INSURANCE_UNALLOCATED: '200600', // حوالات تأمين غير موزعة / فوائض شركات التأمين
  GATEWAY_CLEARING_FEE_PAYABLE: '200700', // ذمم ومستحقات رسوم المشغّل الوطني — السرايا للتقنية
  INSURANCE_CONTRACTUAL_WRITEOFF: '400800', // شطب تعاقدي وفروق تأمين (Contra Revenue)
  INSURANCE_BAD_DEBT: '510900', // مصروف ديون معدومة / مطالبات غير محصلة (Expense)
  GATEWAY_CLEARING_FEE_EXPENSE: '511000', // مصروف رسوم وعمولات مقاصة البوابة الوطنية
} as const;

type SampleAccountDef = {
  code: string;
  name: string;
  type: AccountType;
  parentCode?: string;
};

type AccountLite = {
  id: number;
  code: string;
  name: string;
};

type AutoOpeningResult = {
  fromFinancialYearId: number;
  fromFinancialYearCode: string | null;
  toFinancialYearId: number;
  toFinancialYearCode: string | null;
  openingEntryId: number;
  totalDebit: number;
  totalCredit: number;
  linesCount: number;
};

const SAMPLE_COA: SampleAccountDef[] = [
  // ===== الأصول =====
  { code: '100000', name: 'الأصول المتداولة', type: 'ASSET' },

  {
    code: ACCOUNT_CODES.CASH_MAIN,
    name: 'صندوق الخزينة الرئيسي',
    type: 'ASSET',
    parentCode: '100000',
  },
  {
    code: '100200',
    name: 'صندوق المصروفات النثرية',
    type: 'ASSET',
    parentCode: '100000',
  },

  {
    code: '101000',
    name: 'البنوك',
    type: 'ASSET',
    parentCode: '100000',
  },
  {
    code: ACCOUNT_CODES.BANK_MAIN,
    name: 'حساب البنك الرئيسي',
    type: 'ASSET',
    parentCode: '101000',
  },
  {
    code: '101200',
    name: 'حساب بنك آخر',
    type: 'ASSET',
    parentCode: '101000',
  },

  {
    code: '120000',
    name: 'الذمم المدينة',
    type: 'ASSET',
    parentCode: '100000',
  },
  {
    code: ACCOUNT_CODES.NATIONAL_CLEARING_RECEIVABLE,
    name: 'حوالات المقاصة الوطنية قيد التحصيل',
    type: 'ASSET',
    parentCode: '120000',
  },
  {
    code: ACCOUNT_CODES.AR_PATIENTS,
    name: 'ذمم المرضى',
    type: 'ASSET',
    parentCode: '120000',
  },
  {
    code: ACCOUNT_CODES.AR_INSURANCE,
    name: 'ذمم شركات التأمين',
    type: 'ASSET',
    parentCode: '120000',
  },

  {
    code: '130000',
    name: 'المخزون',
    type: 'ASSET',
    parentCode: '100000',
  },
  {
    code: '130100',
    name: 'مخزون أدوية',
    type: 'ASSET',
    parentCode: '130000',
  },
  {
    code: '130200',
    name: 'مخزون مستلزمات طبية',
    type: 'ASSET',
    parentCode: '130000',
  },

  { code: '140000', name: 'أصول متداولة أخرى', type: 'ASSET' },
  {
    code: ACCOUNT_CODES.VAT_INPUT,
    name: 'ضريبة قيمة مضافة - مدخلات (قابلة للاسترداد)',
    type: 'ASSET',
    parentCode: '140000',
  },

  { code: '150000', name: 'الأصول الثابتة', type: 'ASSET' },
  {
    code: '150100',
    name: 'أجهزة ومعدات طبية',
    type: 'ASSET',
    parentCode: '150000',
  },
  {
    code: '150200',
    name: 'أثاث وتجهيزات طبية',
    type: 'ASSET',
    parentCode: '150000',
  },
  {
    code: '150300',
    name: 'أثاث ومعدات مكتبية',
    type: 'ASSET',
    parentCode: '150000',
  },

  { code: '160000', name: 'مجمع الإهلاك', type: 'CONTRA_ASSET' },
  {
    code: '160100',
    name: 'مجمع إهلاك أجهزة ومعدات طبية',
    type: 'CONTRA_ASSET',
    parentCode: '160000',
  },
  {
    code: '160200',
    name: 'مجمع إهلاك الأثاث والتجهيزات',
    type: 'CONTRA_ASSET',
    parentCode: '160000',
  },

  // ===== الالتزامات =====
  { code: '200000', name: 'الالتزامات المتداولة', type: 'LIABILITY' },
  {
    code: '200100',
    name: 'دائنون - موردو الأدوية',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200200',
    name: 'دائنون - موردو المستلزمات',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200300',
    name: 'رواتب وأجور مستحقة',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200360',
    name: 'التزامات صندوق الضمان الاجتماعي',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200370',
    name: 'ضريبة المرتبات والأجور المستحقة',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200380',
    name: 'اشتراك صندوق التضامن الاجتماعي المستحق',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: '200400',
    name: 'ضرائب ورسوم مستحقة',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: ACCOUNT_CODES.PATIENT_DEPOSITS,
    name: 'إيداعات ودفعات المرضى تحت الحساب',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: ACCOUNT_CODES.INSURANCE_UNALLOCATED,
    name: 'حوالات تأمين غير موزعة / فوائض شركات التأمين',
    type: 'LIABILITY',
    parentCode: '200000',
  },
  {
    code: ACCOUNT_CODES.GATEWAY_CLEARING_FEE_PAYABLE,
    name: 'ذمم ومستحقات رسوم المشغّل الوطني — شركة السرايا للتقنية',
    type: 'LIABILITY',
    parentCode: '200000',
  },

  // ===== حقوق الملكية =====
  { code: '300000', name: 'حقوق الملكية', type: 'EQUITY' },
  {
    code: '300100',
    name: 'رأس المال',
    type: 'EQUITY',
    parentCode: '300000',
  },
  {
    code: '300200',
    name: 'أرباح/خسائر مرحّلة',
    type: 'EQUITY',
    parentCode: '300000',
  },
  {
    code: '300300',
    name: 'صافي الربح/الخسارة للسنة الحالية',
    type: 'EQUITY',
    parentCode: '300000',
  },

  // ===== الإيرادات =====
  { code: '400000', name: 'إيرادات التشغيل', type: 'REVENUE' },
  {
    code: ACCOUNT_CODES.REVENUE_MEDICAL,
    name: 'إيرادات خدمات طبية',
    type: 'REVENUE',
    parentCode: '400000',
  },
  {
    code: '400300',
    name: 'إيرادات المختبر',
    type: 'REVENUE',
    parentCode: '400000',
  },
  {
    code: '400400',
    name: 'إيرادات الأشعة',
    type: 'REVENUE',
    parentCode: '400000',
  },
  {
    code: '400500',
    name: 'إيرادات الصيدلية',
    type: 'REVENUE',
    parentCode: '400000',
  },

  {
    code: '402000',
    name: 'خصومات على الإيرادات',
    type: 'CONTRA_REVENUE',
  },
  {
    code: ACCOUNT_CODES.DISCOUNT_ALLOWED,
    name: 'خصومات مسموح بها',
    type: 'CONTRA_REVENUE',
    parentCode: '402000',
  },
  {
    code: ACCOUNT_CODES.SALES_RETURNS,
    name: 'مردودات المبيعات (مرتجعات)',
    type: 'CONTRA_REVENUE',
    parentCode: '402000',
  },
  {
    code: ACCOUNT_CODES.INSURANCE_CONTRACTUAL_WRITEOFF,
    name: 'خصم / شطب تعاقدي لمطالبات التأمين',
    type: 'CONTRA_REVENUE',
    parentCode: '402000',
  },

  // ===== المصروفات =====
  { code: '500000', name: 'مصروفات تشغيلية', type: 'EXPENSE' },
  {
    code: '500100',
    name: 'رواتب وأجور',
    type: 'EXPENSE',
    parentCode: '500000',
  },
  {
    code: '500160',
    name: 'مصروف الضمان الاجتماعي — حصة جهة العمل',
    type: 'EXPENSE',
    parentCode: '500000',
  },
  {
    code: '500200',
    name: 'مصروف أدوية',
    type: 'EXPENSE',
    parentCode: '500000',
  },
  {
    code: '500300',
    name: 'مصروف مستلزمات طبية',
    type: 'EXPENSE',
    parentCode: '500000',
  },
  {
    code: '500400',
    name: 'مصروف مواد مختبرية',
    type: 'EXPENSE',
    parentCode: '500000',
  },
  {
    code: '500500',
    name: 'مصروف مواد أشعة',
    type: 'EXPENSE',
    parentCode: '500000',
  },

  { code: '510000', name: 'مصروفات إدارية وعمومية', type: 'EXPENSE' },
  {
    code: ACCOUNT_CODES.INSURANCE_BAD_DEBT,
    name: 'مصروف ديون معدومة ومطالبات مرفوضة نهائياً',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: ACCOUNT_CODES.GATEWAY_CLEARING_FEE_EXPENSE,
    name: 'مصروف رسوم وعمولات مقاصة البوابة الوطنية — السرايا للتقنية',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: '510100',
    name: 'إيجار',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: '510200',
    name: 'كهرباء ومياه',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: '510300',
    name: 'اتصالات وإنترنت',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: '510400',
    name: 'قرطاسية ولوازم مكتبية',
    type: 'EXPENSE',
    parentCode: '510000',
  },
  {
    code: '510500',
    name: 'صيانة وتجهيزات',
    type: 'EXPENSE',
    parentCode: '510000',
  },
];

// نوع الحساب في الميزانية
export type BalanceSheetAccountDto = {
  accountId: number;
  code: string;
  name: string;
  type: AccountType;
  balance: number; // مدين - دائن
};

export type BalanceSheetResponseDto = {
  asOfDate: string;
  assets: {
    total: number;
    accounts: BalanceSheetAccountDto[];
  };
  liabilities: {
    total: number;
    accounts: BalanceSheetAccountDto[];
  };
  equity: {
    total: number;
    accounts: BalanceSheetAccountDto[];
  };
  totals: {
    assets: number;
    liabilitiesAndEquity: number;
    difference: number; // لو صفر → الميزانية متوازنة
  };
};

// ✅ تطبيع أي Date إلى بداية اليوم UTC (تجاهل الوقت تماماً)
function startOfDayUtc(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0),
  );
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

function addDaysUtc(d: Date, days: number): Date {
  const copy = new Date(d.getTime());
  copy.setUTCDate(copy.getUTCDate() + days);
  return copy;
}

@Injectable()
export class AccountingService {
  private readonly logger = new Logger(AccountingService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly licenseService?: LicenseService,
  ) {}

  private isShadowLedgerEnabled(): boolean {
    return this.licenseService
      ? this.licenseService.isShadowLedgerEnabled()
      : isShadowLedgerActive();
  }

  async getSystemAccountOrThrow(
    hospitalId: number,
    key: SystemAccountKey,
    tx?: Prisma.TransactionClient,
  ): Promise<Account> {
    const db = this.db(tx);

    const mapping = await db.systemAccountMapping.findFirst({
      where: { hospitalId, key, isActive: true },
      include: { account: true },
    });

    if (
      !mapping ||
      !mapping.account ||
      !mapping.account.isActive ||
      mapping.account.hospitalId !== hospitalId
    ) {
      if (
        key.startsWith('REVENUE_') &&
        key !== SystemAccountKey.REVENUE_OUTPATIENT
      ) {
        return this.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.REVENUE_OUTPATIENT,
          tx,
        );
      }
      throw new BadRequestException(
        `لم يتم إعداد الحساب النظامي للمفتاح ${key} لهذه المؤسسة.`,
      );
    }
    return mapping.account;
  }

  private mapServiceTypeToRevenueKey(
    type: ServiceType | null,
  ): SystemAccountKey {
    if (!type) {
      return SystemAccountKey.REVENUE_OUTPATIENT; // افتراضي حاليًا
    }

    switch (type) {
      case ServiceType.PHARMACY:
        return SystemAccountKey.REVENUE_PHARMACY;
      case ServiceType.BED:
        return SystemAccountKey.REVENUE_INPATIENT;
      case ServiceType.LAB:
        return SystemAccountKey.REVENUE_LAB;
      case ServiceType.RADIOLOGY:
        return SystemAccountKey.REVENUE_RADIOLOGY;

      // لاحقًا نوسع:
      // case ServiceType.LAB:
      //   return SystemAccountKey.REVENUE_LAB;
      // case ServiceType.RADIOLOGY:
      //   return SystemAccountKey.REVENUE_RADIOLOGY;
      // ... إلخ

      default:
        return SystemAccountKey.REVENUE_OUTPATIENT;
    }
  }

  /** تأكد أن للمستشفى دليل حسابات نموذجي (يُحدّث أو ينشئ حسب الكود) */
  private async ensureDefaultAccounts(hospitalId: number) {
    await this.prisma.$transaction(async (tx) => {
      // نجيب كل الحسابات الحالية للمستشفى
      const existing = await tx.account.findMany({
        where: { hospitalId },
        select: { id: true, code: true },
      });

      const codeToId = new Map<string, number>();
      for (const acc of existing) {
        codeToId.set(acc.code, acc.id);
      }

      for (const def of SAMPLE_COA) {
        const parentId =
          def.parentCode && codeToId.has(def.parentCode)
            ? codeToId.get(def.parentCode)!
            : null;

        const existingAcc = existing.find((a) => a.code === def.code);

        if (existingAcc) {
          const updated = await tx.account.update({
            where: { id: existingAcc.id },
            data: {
              name: def.name,
              type: def.type,
              parentId,
              isActive: true,
            },
          });
          codeToId.set(def.code, updated.id);
        } else {
          const created = await tx.account.create({
            data: {
              hospitalId,
              code: def.code,
              name: def.name,
              type: def.type,
              parentId,
              isActive: true,
            },
          });
          codeToId.set(def.code, created.id);
        }
      }

      // 🔹 بعد ما تأكدنا من دليل الحسابات، نضبط المابات النظامية الأساسية
      const systemMappings: { key: SystemAccountKey; code: string }[] = [
        { key: SystemAccountKey.CASH_MAIN, code: ACCOUNT_CODES.CASH_MAIN },
        {
          key: SystemAccountKey.NATIONAL_CLEARING_RECEIVABLE,
          code: ACCOUNT_CODES.NATIONAL_CLEARING_RECEIVABLE,
        },
        { key: SystemAccountKey.BANK_MAIN, code: ACCOUNT_CODES.BANK_MAIN },
        {
          key: SystemAccountKey.RECEIVABLE_INSURANCE,
          code: ACCOUNT_CODES.AR_INSURANCE,
        },
        {
          key: SystemAccountKey.RECEIVABLE_PATIENTS,
          code: ACCOUNT_CODES.AR_PATIENTS,
        },
        {
          key: SystemAccountKey.REVENUE_OUTPATIENT,
          code: ACCOUNT_CODES.REVENUE_MEDICAL,
        },
        {
          key: SystemAccountKey.REVENUE_PHARMACY,
          code: '400500', // إيرادات الصيدلية من SAMPLE_COA
        },
        {
          key: SystemAccountKey.REVENUE_LAB,
          code: '400300',
        },
        {
          key: SystemAccountKey.REVENUE_RADIOLOGY,
          code: '400400',
        },
        {
          key: SystemAccountKey.REVENUE_INPATIENT,
          code: ACCOUNT_CODES.REVENUE_MEDICAL,
        },
        {
          key: SystemAccountKey.REVENUE_SURGERY,
          code: ACCOUNT_CODES.REVENUE_MEDICAL,
        },
        {
          key: SystemAccountKey.DISCOUNT_ALLOWED,
          code: ACCOUNT_CODES.DISCOUNT_ALLOWED,
        },
        {
          key: SystemAccountKey.SALES_RETURNS,
          code: ACCOUNT_CODES.SALES_RETURNS,
        },
        {
          key: SystemAccountKey.INSURANCE_UNALLOCATED_RECEIPTS,
          code: ACCOUNT_CODES.INSURANCE_UNALLOCATED,
        },
        {
          key: SystemAccountKey.REVENUE_WRITE_OFF,
          code: ACCOUNT_CODES.INSURANCE_CONTRACTUAL_WRITEOFF,
        },
        {
          key: SystemAccountKey.INSURANCE_BAD_DEBT_EXPENSE,
          code: ACCOUNT_CODES.INSURANCE_BAD_DEBT,
        },
        {
          key: SystemAccountKey.GATEWAY_CLEARING_FEE_PAYABLE,
          code: ACCOUNT_CODES.GATEWAY_CLEARING_FEE_PAYABLE,
        },
        {
          key: SystemAccountKey.GATEWAY_CLEARING_FEE_EXPENSE,
          code: ACCOUNT_CODES.GATEWAY_CLEARING_FEE_EXPENSE,
        },
      ];

      for (const m of systemMappings) {
        const accountId = codeToId.get(m.code);
        if (!accountId) continue; // لو الحساب مش موجود لأي سبب

        const existingMap = await tx.systemAccountMapping.findFirst({
          where: {
            hospitalId,
            key: m.key,
          },
        });

        if (!existingMap) {
          // إنشاء مابات جديدة
          await tx.systemAccountMapping.create({
            data: {
              hospitalId,
              key: m.key,
              accountId,
              isActive: true,
            },
          });
        } else if (
          existingMap.accountId !== accountId ||
          existingMap.isActive === false
        ) {
          // تحديث المابات لو كان مربوط بحساب آخر أو غير مفعّل
          await tx.systemAccountMapping.update({
            where: { id: existingMap.id },
            data: {
              accountId,
              isActive: true,
            },
          });
        }
      }
    });

    this.logger.log(
      `Ensured sample chart of accounts for hospital ${hospitalId}`,
    );
  }

  // ✅ Public wrapper: يُستخدم من الخدمات الأخرى
  async ensureDefaultAccountsForHospital(hospitalId: number) {
    await this.ensureDefaultAccounts(hospitalId);
  }

  private db(tx?: Prisma.TransactionClient) {
    return (tx ?? this.prisma) as typeof this.prisma;
  }

  // helper صغير لتوليد رقم القيد لو ما عندك حقل جاهز
  private formatEntryNumber(entry: {
    id: number;
    entryNumber?: string | null;
  }): string {
    if (entry.entryNumber) return entry.entryNumber;
    return entry.id.toString().padStart(6, '0');
  }

  private getNormalSide(type: AccountType): 'DEBIT' | 'CREDIT' {
    switch (type) {
      // رصيدها الطبيعي مدين
      case AccountType.ASSET:
      case AccountType.EXPENSE:
      case AccountType.CONTRA_REVENUE: // خصم الإيرادات يكون مدين
        return 'DEBIT';

      // رصيدها الطبيعي دائن
      case AccountType.LIABILITY:
      case AccountType.EQUITY:
      case AccountType.REVENUE:
      case AccountType.CONTRA_ASSET: // مثل مجمع الإهلاك
        return 'CREDIT';

      default:
        return 'DEBIT';
    }
  }

  // ✅ طبيعة الحساب: مدين أو دائن
  private getAccountNature(type: AccountType): 'DEBIT' | 'CREDIT' {
    switch (type) {
      case AccountType.ASSET: // أصول
      case AccountType.EXPENSE: // مصروفات
      case AccountType.CONTRA_REVENUE: // خصومات المبيعات
        // طبيعتها مدينة
        return 'DEBIT';

      case AccountType.LIABILITY: // التزامات
      case AccountType.EQUITY: // حقوق ملكية
      case AccountType.REVENUE: // إيرادات
      case AccountType.CONTRA_ASSET: // مجمع اهلاك... إلخ
        // طبيعتها دائنة
        return 'CREDIT';

      default:
        // احتياطاً لو ظهر نوع جديد مستقبلاً
        return 'DEBIT';
    }
  }

  // ✅ حساب رصيد موقَّع حسب طبيعة الحساب
  private calcSignedBalance(
    nature: 'DEBIT' | 'CREDIT',
    debit: Prisma.Decimal | null | undefined,
    credit: Prisma.Decimal | null | undefined,
  ): Prisma.Decimal {
    const d = debit ?? new Prisma.Decimal(0);
    const c = credit ?? new Prisma.Decimal(0);

    // حسابات طبيعتها مدينة: الرصيد = مدين - دائن
    // حسابات طبيعتها دائنة: الرصيد = دائن - مدين
    return nature === 'DEBIT' ? d.minus(c) : c.minus(d);
  }

  async getLedger(
    hospitalId: number,
    accountId: number,
    params: { from: Date; to: Date; costCenterId?: number },
  ): Promise<LedgerResponseDto> {
    const { from, to, costCenterId } = params;

    if (
      !(from instanceof Date) ||
      Number.isNaN(from.getTime()) ||
      !(to instanceof Date) ||
      Number.isNaN(to.getTime())
    ) {
      throw new BadRequestException('صيغة التاريخ غير صحيحة.');
    }

    if (to < from) {
      throw new BadRequestException(
        'تاريخ النهاية يجب أن يكون بعد تاريخ البداية.',
      );
    }

    // 1) جلب معلومات الحساب
    const account = await this.prisma.account.findFirst({
      where: {
        id: accountId,
        hospitalId,
      },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
      },
    });

    if (!account) {
      throw new NotFoundException('الحساب غير موجود أو لا ينتمي لهذه المؤسسة.');
    }

    const normalSide = this.getNormalSide(account.type);

    // 2) رصيد افتتاحي = مجموع الحركات قبل بداية الفترة
    const prevAgg = await this.prisma.accountingEntryLine.aggregate({
      where: {
        accountId,
        ...(costCenterId ? { costCenterId } : {}),
        entry: {
          hospitalId,
          entryDate: {
            lt: from,
          },
        },
      },
      _sum: {
        debit: true,
        credit: true,
      },
    });

    const prevDebitDec = Money.decimal(prevAgg._sum?.debit ?? 0);
    const prevCreditDec = Money.decimal(prevAgg._sum?.credit ?? 0);

    // رصيد موجه حسب الطبيعة (مدين/دائن) عبر Money
    const openingBalanceDec =
      normalSide === 'DEBIT'
        ? Money.subtractDecimal(prevDebitDec, prevCreditDec)
        : Money.subtractDecimal(prevCreditDec, prevDebitDec);
    const openingBalance = Money.toDb(openingBalanceDec);

    // 3) جلب القيود داخل الفترة
    const linesDb = await this.prisma.accountingEntryLine.findMany({
      where: {
        accountId,
        ...(costCenterId ? { costCenterId } : {}),
        entry: {
          hospitalId,
          entryDate: {
            gte: from,
            lte: to,
          },
        },
      },
      include: {
        entry: true,
      },
      orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
    });

    const lines: LedgerLineDto[] = [];

    // 🧮 نبدأ الرصيد التراكمي من الرصيد الافتتاحي بدقة Money
    let runningDec = openingBalanceDec;

    // 4) إضافة سطر "رصيد سابق" في بداية الكشف (لو في رصيد فعلاً)
    if (!openingBalanceDec.isZero()) {
      lines.push({
        id: 0, // رقم وهمي للسطر الافتتاحي
        entryDate: from,
        description: `رصيد سابق حتى ${from.toISOString().substring(0, 10)}`,
        reference: null,
        sourceModule: null,
        sourceId: null,
        debit: 0,
        credit: 0,
        balance: openingBalance,
        isOpening: true,
      });
    }

    // 5) بناء سطور القيود الحقيقية + تجميع إجمالي مدين/دائن عبر Money
    let totalDebitDec = Money.decimal(0);
    let totalCreditDec = Money.decimal(0);

    for (const line of linesDb) {
      const debitDec = Money.decimal(line.debit ?? 0);
      const creditDec = Money.decimal(line.credit ?? 0);
      const entry = line.entry;

      if (normalSide === 'DEBIT') {
        runningDec = Money.addDecimal(
          runningDec,
          Money.subtractDecimal(debitDec, creditDec),
        );
      } else {
        runningDec = Money.addDecimal(
          runningDec,
          Money.subtractDecimal(creditDec, debitDec),
        );
      }

      totalDebitDec = Money.addDecimal(totalDebitDec, debitDec);
      totalCreditDec = Money.addDecimal(totalCreditDec, creditDec);

      lines.push({
        id: line.id,
        entryDate: entry.entryDate,
        description: entry.description ?? null,
        reference: (entry as { reference?: string | null }).reference ?? null,
        sourceModule: entry.sourceModule ?? null,
        sourceId: entry.sourceId ?? null,
        debit: Money.toDb(debitDec),
        credit: Money.toDb(creditDec),
        balance: Money.toDb(runningDec),
      });
    }

    // 6) رصيد إغلاق الفترة
    const closingBalanceDec =
      normalSide === 'DEBIT'
        ? Money.subtractDecimal(
            Money.addDecimal(openingBalanceDec, totalDebitDec),
            totalCreditDec,
          )
        : Money.subtractDecimal(
            Money.addDecimal(openingBalanceDec, totalCreditDec),
            totalDebitDec,
          );

    return {
      accountId: account.id,
      accountCode: account.code,
      accountName: account.name,
      accountType: account.type,
      from,
      to,
      openingBalance,
      totalDebit: Money.toDb(totalDebitDec),
      totalCredit: Money.toDb(totalCreditDec),
      closingBalance: Money.toDb(closingBalanceDec),
      lines,
    };
  }

  async getAccountByCode(
    hospitalId: number,
    code: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = this.db(tx);
    let acc = await db.account.findFirst({
      where: { hospitalId, code },
    });
    if (!acc) {
      await this.ensureDefaultAccounts(hospitalId);
      acc = await db.account.findFirst({
        where: { hospitalId, code },
      });
    }
    if (!acc) {
      throw new Error(
        `Account with code ${code} not found for hospital ${hospitalId}. تأكد من وجود دليل الحسابات الافتراضي.`,
      );
    }
    return acc;
  }

  /**
   * قيد تسوية/تطبيق دفعات المريض تحت الحساب على فاتورة:
   * Debit  إيداعات ودفعات المرضى تحت الحساب (PATIENT_DEPOSITS: 200500)
   * Credit ذمم المرضى (AR_PATIENTS: 120100)
   */
  async recordDepositApplicationEntry(params: {
    hospitalId: number;
    paymentId: number;
    invoiceId: number;
    amount: number | Prisma.Decimal;
    voucherId?: number;
    userId: number;
    prisma?: Prisma.TransactionClient;
  }): Promise<void> {
    const db = params.prisma || this.prisma;
    const { hospitalId, paymentId, invoiceId, amount, userId } = params;
    const decimalAmount = Money.decimal(amount);

    if (decimalAmount.lte(0)) {
      throw new BadRequestException(
        'مبلغ تطبيق الدفعة تحت الحساب يجب أن يكون أكبر من صفر',
      );
    }

    const postingKey = `deposit:apply:${hospitalId}:${paymentId}`;
    const existing = await db.accountingEntry.findUnique({
      where: { postingKey },
    });
    if (existing) return;

    const { financialYear, period } = await financialPeriod(
      db,
      hospitalId,
      new Date(),
    );

    const depositAccount = await this.getAccountByCode(
      hospitalId,
      ACCOUNT_CODES.PATIENT_DEPOSITS,
      params.prisma,
    );
    const arPatientsAccount = await this.getAccountByCode(
      hospitalId,
      ACCOUNT_CODES.AR_PATIENTS,
      params.prisma,
    );

    await db.accountingEntry.create({
      data: {
        hospitalId,
        postingKey,
        sourceModule: 'BILLING',
        sourceId: paymentId,
        entryDate: new Date(),
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        createdById: userId,
        description: `تطبيق دفعة تحت الحساب على فاتورة #${invoiceId} عبر دفعة #${paymentId}`,
        lines: {
          create: [
            {
              accountId: depositAccount.id,
              debit: decimalAmount,
              credit: 0,
              description: `تسوية دفعة تحت الحساب - خصم من حساب إيداعات المرضى لفاتورة #${invoiceId}`,
            },
            {
              accountId: arPatientsAccount.id,
              debit: 0,
              credit: decimalAmount,
              description: `سداد ذمم مريض من الإيداعات تحت الحساب لفاتورة #${invoiceId}`,
            },
          ],
        },
      },
    });
  }

  private async _oldGetAccountByCode(hospitalId: number, code: string) {
    const acc = await this.prisma.account.findFirst({
      where: { hospitalId, code },
    });
    if (!acc) {
      throw new Error(
        `Account with code ${code} not found for hospital ${hospitalId}. تأكد من وجود دليل الحسابات الافتراضي.`,
      );
    }
    return acc;
  }

  /**
   * قيد فاتورة مريض:
   *
   * Debit  ذمم المرضى (Receivable Patients)        = netReceivable
   * Debit  خصومات مسموح بها (Discount Allowed)    = discountAmount (لو > 0)
   * Credit إيرادات (حسب نوع الخدمة)               = totalAmount (مجمعة من Charges)
   *
   * netReceivable = totalAmount - discountAmount
   */
  async recordInvoiceEntry(params: {
    prisma?: Prisma.TransactionClient;
    invoiceId: number;
    hospitalId: number;
    userId?: number;
    // ✅ باراميترات جديدة لدعم التقسيم
    patientShare?: number;
    insuranceShare?: number;
    insuranceProviderId?: number;
  }): Promise<void> {
    if (!params.prisma) {
      await this.prisma.$transaction(
        async (tx) => {
          await lockFinancialInvoice(tx, params.hospitalId, params.invoiceId);
          await this.recordInvoiceEntry({ ...params, prisma: tx });
        },
        { maxWait: 10000, timeout: 20000 },
      );
      return;
    }
    const db = params.prisma;
    const postingKey = invoicePostingKey(params.hospitalId, params.invoiceId);
    if (await db.accountingEntry.findUnique({ where: { postingKey } })) return;
    if (
      await db.accountingEntry.count({
        where: {
          hospitalId: params.hospitalId,
          sourceModule: 'BILLING',
          sourceId: params.invoiceId,
          postingKey: null,
        },
      })
    )
      throw new BadRequestException(
        'القيد القديم يحتاج مطابقة قبل إعادة ترحيله؛ لن يتم حذف سطوره أو إعادة كتابتها',
      );
    const { invoiceId, hospitalId, userId } = params;

    const invoice = await db.invoice.findFirst({
      where: {
        id: invoiceId,
        hospitalId,
      },
      include: {
        charges: { include: { serviceItem: true } },
        insuranceProvider: { include: { account: true } }, // ✅ جلب حساب شركة التأمين
      },
    });

    if (!invoice) {
      throw new NotFoundException('الفاتورة غير موجودة.');
    }

    if (invoice.status === InvoiceStatus.CANCELLED) {
      throw new BadRequestException('لا يمكن تسجيل قيد لفتورة ملغاة.');
    }

    if (invoice.status === InvoiceStatus.DRAFT) {
      this.logger.log(
        `Skipping accounting entry for draft invoice #${invoice.id}`,
      );
      return;
    }

    const totalAmount = Money.decimal(invoice.totalAmount);

    // ✅ تحديد القيم (إما من الباراميترز أو من الفاتورة المخزنة)
    const pShare = Money.decimal(invoice.patientShare);
    const iShare = Money.decimal(invoice.insuranceShare);

    if (totalAmount.lte(0)) {
      throw new BadRequestException(
        'قيمة الفاتورة المحاسبية يجب أن تكون أكبر من صفر.',
      );
    }

    const invoiceWithLegacyDates = invoice as typeof invoice & {
      issueDate?: Date | null;
      invoiceDate?: Date | null;
    };
    const entryDate: Date =
      invoiceWithLegacyDates.issueDate ??
      invoiceWithLegacyDates.invoiceDate ??
      invoice.createdAt;

    const { financialYear, period } = await financialPeriod(
      db,
      hospitalId,
      entryDate,
    );
    const fyId = financialYear.id;
    const fpId = period.id;

    // 1) تجميع الإيرادات (الجانب الدائن)
    const revenueMap = new Map<
      SystemAccountKey,
      ReturnType<typeof Money.decimal>
    >();

    if (invoice.charges && invoice.charges.length > 0) {
      for (const ch of invoice.charges) {
        const lineAmount = Money.decimal(ch.totalAmount);
        if (lineAmount.isZero()) continue;

        let key: SystemAccountKey = SystemAccountKey.REVENUE_OUTPATIENT;

        if (ch.serviceItem) {
          key = this.mapServiceTypeToRevenueKey(ch.serviceItem.type ?? null);
        }
        revenueMap.set(
          key,
          Money.sumDecimal(revenueMap.get(key) ?? 0, lineAmount),
        );
      }
    } else {
      revenueMap.set(SystemAccountKey.REVENUE_OUTPATIENT, totalAmount);
    }

    // معالجة الفروق البسيطة
    const revSum = Money.sumDecimal(...revenueMap.values());
    const diff = totalAmount.minus(revSum);
    if (!diff.isZero()) {
      revenueMap.set(
        SystemAccountKey.REVENUE_OUTPATIENT,
        Money.sumDecimal(
          revenueMap.get(SystemAccountKey.REVENUE_OUTPATIENT) ?? 0,
          diff,
        ),
      );
    }

    // 2) إعداد الجانب المدين (Debit Side)
    const debitLines: Prisma.AccountingEntryLineCreateManyInput[] = [];

    // أ) ذمم المرضى
    if (pShare.gt(0)) {
      const arPatientAcc = await this.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.RECEIVABLE_PATIENTS,
        db,
      );
      debitLines.push({
        // سيتم ملء entryId لاحقاً
        entryId: 0,
        accountId: arPatientAcc.id,
        debit: new Prisma.Decimal(pShare.toString()),
        credit: new Prisma.Decimal(0),
        description: 'استحقاق على المريض - فاتورة',
      });
    }

    // ب) ذمم التأمين
    if (iShare.gt(0)) {
      let insuranceAccId: number;

      // نحاول استخدام الحساب الخاص بالشركة إذا وجد
      if (invoice.insuranceProvider?.accountId) {
        const insuranceAccount = await db.account.findFirst({
          where: {
            id: invoice.insuranceProvider.accountId,
            hospitalId,
            isActive: true,
          },
        });
        if (!insuranceAccount)
          throw new BadRequestException(
            'حساب ذمة التأمين لا ينتمي إلى المؤسسة أو غير نشط',
          );
        insuranceAccId = insuranceAccount.id;
      } else {
        // وإلا نستخدم حساب ذمم التأمين العام
        const generalInsAcc = await this.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.RECEIVABLE_INSURANCE,
          db,
        );
        insuranceAccId = generalInsAcc.id;
      }

      debitLines.push({
        entryId: 0,
        accountId: insuranceAccId,
        debit: new Prisma.Decimal(iShare.toString()),
        credit: new Prisma.Decimal(0),
        description: `${insuranceReceivableLinePrefix}${invoice.insuranceProvider?.name})`,
      });
    }

    // 3) إعداد الجانب الدائن (Credit Side - Revenues)
    const creditLines: Prisma.AccountingEntryLineCreateManyInput[] = [];
    for (const [key, amount] of revenueMap.entries()) {
      const acc = await this.getSystemAccountOrThrow(hospitalId, key, db);
      creditLines.push({
        entryId: 0,
        accountId: acc.id,
        debit: new Prisma.Decimal(0),
        credit: new Prisma.Decimal(amount.toString()),
        description: 'إيرادات خدمات طبية',
      });
    }

    const lines = [...debitLines, ...creditLines].map(
      ({ accountId, debit, credit, description }) => ({
        accountId,
        debit: Money.toDbString(debit),
        credit: Money.toDbString(credit),
        description,
      }),
    );
    if (
      !Money.eq(
        Money.sumDecimal(...lines.map((line) => line.debit)),
        Money.sumDecimal(...lines.map((line) => line.credit)),
      )
    )
      throw new BadRequestException('القيد المحاسبي للفاتورة غير متوازن');
    await db.accountingEntry.create({
      data: {
        hospitalId,
        postingKey,
        sourceModule: AccountingSourceModule.BILLING,
        sourceId: invoiceId,
        financialYearId: fyId,
        financialPeriodId: fpId,
        entryDate,
        createdById: userId ?? null,
        description: 'قيد فاتورة #' + invoiceId,
        lines: { create: lines },
      },
    });
  }

  async recordPaymentEntry(params: {
    paymentId: number;
    hospitalId: number;
    userId: number | null;
    overrideDebitAccountId?: number | null;
    prisma?: Prisma.TransactionClient;
  }): Promise<void> {
    if (params.prisma) {
      await postPayment(
        params.prisma,
        params.hospitalId,
        params.paymentId,
        params.userId,
        params.overrideDebitAccountId,
      );
      return;
    }
    await this.prisma.$transaction(
      async (tx) => {
        await postPayment(
          tx,
          params.hospitalId,
          params.paymentId,
          params.userId,
          params.overrideDebitAccountId,
        );
      },
      { maxWait: 10000, timeout: 20000 },
    );
  }

  // ==============================
  //  عرض القيود المحاسبية (دفتر اليومية)
  // ==============================
  async listEntries(params: {
    hospitalId: number;
    fromDate?: string;
    toDate?: string;
    sourceModule?: AccountingSourceModule;
    page?: number; // 👈 نستخدم page بدلاً من offset
    limit?: number;
  }) {
    const {
      hospitalId,
      fromDate,
      toDate,
      sourceModule,
      page = 1,
      limit = 30,
    } = params;

    const skip = (page - 1) * limit; // حساب السجلات المطلوب تخطيها

    const where: Prisma.AccountingEntryWhereInput = {
      hospitalId,
    };

    // فلتر التاريخ الاحترافي
    const dateFilter: Prisma.DateTimeFilter = {};
    if (fromDate) {
      const d = new Date(fromDate);
      if (!Number.isNaN(d.getTime())) {
        dateFilter.gte = startOfDayUtc(d);
      }
    }
    if (toDate) {
      const d = new Date(toDate);
      if (!Number.isNaN(d.getTime())) {
        const next = addDaysUtc(d, 1);
        dateFilter.lt = startOfDayUtc(next);
      }
    }

    if (dateFilter.gte || dateFilter.lt) {
      where.entryDate = dateFilter;
    }

    if (sourceModule) {
      where.sourceModule = sourceModule;
    }

    const [items, totalCount] = await this.prisma.$transaction([
      this.prisma.accountingEntry.findMany({
        where,
        orderBy: [{ entryDate: 'desc' }, { id: 'desc' }],
        skip, // 👈 استخدام skip المحسوب
        take: limit,
        include: {
          lines: {
            include: {
              account: {
                select: { id: true, code: true, name: true },
              },
            },
            orderBy: { id: 'asc' },
          },
        },
      }),
      this.prisma.accountingEntry.count({ where }),
    ]);

    // إرجاع الهيكلية الموحدة للنظام
    return {
      items,
      meta: {
        totalCount,
        page,
        limit,
        totalPages: Math.ceil(totalCount / limit),
      },
    };
  }

  // ==============================
  //  ميزان المراجعة (Trial Balance)
  // ==============================
  async getTrialBalance(params: {
    hospitalId: number;
    fromDate?: Date;
    toDate?: Date;
    costCenterId?: number;
  }) {
    const { hospitalId, costCenterId } = params;
    const { fromDate, toDate } = params;

    await this.ensureDefaultAccounts(hospitalId);

    const entryWhere: Prisma.AccountingEntryWhereInput = {
      hospitalId,
    };

    if (fromDate || toDate) {
      const df: Prisma.DateTimeFilter = {};
      if (fromDate) {
        df.gte = startOfDayUtc(fromDate);
      }
      if (toDate) {
        const next = addDaysUtc(toDate, 1);
        df.lt = startOfDayUtc(next); // ⬅️ حتى نهاية اليوم
      }
      entryWhere.entryDate = df;
    }

    // Filter by CostCenter on the LINE level if provided
    const lineWhere: Prisma.AccountingEntryLineWhereInput = {
      entry: entryWhere,
    };

    if (costCenterId) {
      lineWhere.costCenterId = costCenterId;
    }

    const grouped = await this.prisma.accountingEntryLine.groupBy({
      by: ['accountId'],
      where: lineWhere,
      _sum: {
        debit: true,
        credit: true,
      },
    });

    if (grouped.length === 0) {
      return {
        rows: [],
        totals: {
          totalDebit: 0,
          totalCredit: 0,
        },
      };
    }

    const accountIds = grouped.map((g) => g.accountId);

    const accounts = await this.prisma.account.findMany({
      where: {
        hospitalId,
        id: { in: accountIds },
      },
    });

    const rows = grouped.map((g) => {
      const acc = accounts.find((a) => a.id === g.accountId);
      const debitDec = Money.decimal(g._sum.debit ?? 0);
      const creditDec = Money.decimal(g._sum.credit ?? 0);
      const balanceDec = Money.subtractDecimal(debitDec, creditDec);

      return {
        accountId: g.accountId,
        code: acc?.code ?? '',
        name: acc?.name ?? '',
        type: acc?.type ?? '',
        debit: Money.toDb(debitDec),
        credit: Money.toDb(creditDec),
        balance: Money.toDb(balanceDec),
      };
    });

    const totalDebit = Money.toDb(
      Money.sumDecimal(...rows.map((r) => r.debit)),
    );
    const totalCredit = Money.toDb(
      Money.sumDecimal(...rows.map((r) => r.credit)),
    );

    return {
      rows,
      totals: {
        totalDebit,
        totalCredit,
      },
    };
  }

  // async getAccountLedger(params: {
  //   hospitalId: number;
  //   accountId: number;
  //   fromDate?: Date;
  //   toDate?: Date;
  // }): Promise<LedgerResponseDto> {
  //   const { hospitalId, accountId } = params;
  //   let { fromDate, toDate } = params;

  //   const account = await this.prisma.account.findFirst({
  //     where: { id: accountId, hospitalId },
  //     select: { id: true, code: true, name: true, type: true },
  //   });

  //   if (!account) {
  //     throw new NotFoundException('الحساب غير موجود في هذه المؤسسة.');
  //   }

  //   if (!toDate) {
  //     toDate = new Date();
  //   }

  //   const lines = await this.prisma.accountingEntryLine.findMany({
  //     where: {
  //       accountId,
  //       entry: {
  //         hospitalId,
  //         entryDate: { lte: toDate },
  //       },
  //     },
  //     include: {
  //       entry: true,
  //     },
  //     orderBy: [{ entry: { entryDate: 'asc' } }, { id: 'asc' }],
  //   });

  //   if (!fromDate) {
  //     fromDate =
  //       lines[0]?.entry.entryDate ?? new Date(toDate.getFullYear(), 0, 1);
  //   }

  //   const before: {
  //     date: Date;
  //     debit: Prisma.Decimal;
  //     credit: Prisma.Decimal;
  //   }[] = [];

  //   const insideRaw: {
  //     date: Date;
  //     entryId: number;
  //     description?: string | null;
  //     debit: Prisma.Decimal;
  //     credit: Prisma.Decimal;
  //   }[] = [];

  //   for (const l of lines) {
  //     const row = {
  //       date: l.entry.entryDate,
  //       entryId: l.entryId,
  //       description: l.description ?? l.entry.description,
  //       debit: l.debit,
  //       credit: l.credit,
  //     };

  //     if (row.date < fromDate) {
  //       before.push({
  //         date: row.date,
  //         debit: row.debit,
  //         credit: row.credit,
  //       });
  //     } else {
  //       insideRaw.push(row);
  //     }
  //   }

  //   let openingBalance = before.reduce(
  //     (acc, r) => acc.plus(r.debit).minus(r.credit),
  //     new Prisma.Decimal(0),
  //   );

  //   let runningBalance = openingBalance;
  //   let totalDebit = new Prisma.Decimal(0);
  //   let totalCredit = new Prisma.Decimal(0);

  //   const linesDto: LedgerLineDto[] = insideRaw.map((r) => {
  //     runningBalance = runningBalance.plus(r.debit).minus(r.credit);
  //     totalDebit = totalDebit.plus(r.debit);
  //     totalCredit = totalCredit.plus(r.credit);

  //     return {
  //       date: r.date.toISOString(),
  //       entryId: r.entryId,
  //       description: r.description ?? undefined,
  //       debit: Number(r.debit),
  //       credit: Number(r.credit),
  //       balance: Number(runningBalance),
  //     };
  //   });

  //   const result: LedgerResponseDto = {
  //     account: {
  //       id: account.id,
  //       code: account.code,
  //       name: account.name,
  //       type: account.type,
  //     },
  //     fromDate: fromDate.toISOString(),
  //     toDate: toDate.toISOString(),
  //     openingBalance: Number(openingBalance),
  //     closingBalance: Number(runningBalance),
  //     totalDebit: Number(totalDebit),
  //     totalCredit: Number(totalCredit),
  //     lines: linesDto,
  //   };

  //   return result;
  // }

  async saveOpeningBalances(params: {
    hospitalId: number;
    userId?: number;
    dto: SaveOpeningBalancesDto;
  }) {
    const { hospitalId, userId, dto } = params;
    const { financialYearId, entryDate, lines } = dto;

    if (!lines || lines.length === 0) {
      throw new BadRequestException(
        'يجب إدخال سطر واحد على الأقل للأرصدة الافتتاحية.',
      );
    }

    // 1) التأكد من أن السنة المالية موجودة وتتبع نفس المستشفى
    const year = await this.prisma.financialYear.findFirst({
      where: { id: financialYearId, hospitalId },
    });

    if (!year) {
      throw new NotFoundException('السنة المالية غير موجودة لهذه المؤسسة.');
    }

    // ✅ لا نسمح بأرصدة افتتاحية لسنة غير مفتوحة
    if (year.status !== FinancialYearStatus.OPEN) {
      throw new BadRequestException(
        'لا يمكن إدخال أرصدة افتتاحية لسنة غير مفتوحة.',
      );
    }

    // ✅ نضمن أن التاريخ داخل حدود السنة ونستعمل startOfDayUtc
    const rawEntryDate = entryDate ? new Date(entryDate) : year.startDate;
    if (Number.isNaN(rawEntryDate.getTime())) {
      throw new BadRequestException('تاريخ القيد الافتتاحي غير صالح.');
    }
    const entryDateObj = startOfDayUtc(rawEntryDate);
    if (
      entryDateObj < startOfDayUtc(year.startDate) ||
      entryDateObj > startOfDayUtc(year.endDate)
    ) {
      throw new BadRequestException(
        'تاريخ الأرصدة الافتتاحية يجب أن يكون داخل حدود السنة المالية.',
      );
    }

    // 3) التحقق من الحسابات
    const accountIds = [...new Set(lines.map((l) => l.accountId))];

    const accounts = await this.prisma.account.findMany({
      where: {
        hospitalId,
        id: { in: accountIds },
        isActive: true,
      },
    });

    if (accounts.length !== accountIds.length) {
      throw new BadRequestException(
        'بعض الحسابات غير موجودة أو غير فعالة في هذه المؤسسة.',
      );
    }

    // (اختياري) السماح فقط بحسابات الميزانية: أصول / التزامات / حقوق ملكية
    const allowedTypes: AccountType[] = [
      AccountType.ASSET,
      AccountType.LIABILITY,
      AccountType.EQUITY,
      AccountType.CONTRA_ASSET,
    ];

    const invalidAccounts = accounts.filter(
      (a) => !allowedTypes.includes(a.type),
    );
    if (invalidAccounts.length > 0) {
      throw new BadRequestException(
        'يُفضّل استخدام الأصول والالتزامات وحقوق الملكية فقط في الأرصدة الافتتاحية.',
      );
    }

    // 4) التحقق من توازن القيد (مجموع المدين = مجموع الدائن) عبر Money
    const totalDebitDec = Money.sumDecimal(...lines.map((l) => l.debit || 0));
    const totalCreditDec = Money.sumDecimal(...lines.map((l) => l.credit || 0));

    if (!Money.eq(totalDebitDec, totalCreditDec)) {
      throw new BadRequestException(
        'إجمالي المدين يجب أن يساوي إجمالي الدائن في الأرصدة الافتتاحية.',
      );
    }

    // 5) داخل Transaction:
    //    - حذف أي قيد افتتاحي سابق لهذه السنة
    //    - إنشاء قيد جديد مع السطور
    const result = await this.prisma.$transaction(async (tx) => {
      // حذف قيد افتتاحي قديم
      const existing = await tx.accountingEntry.findFirst({
        where: {
          hospitalId,
          financialYearId,
          sourceModule: AccountingSourceModule.OPENING,
        },
      });

      if (existing) {
        await tx.accountingEntryLine.deleteMany({
          where: { entryId: existing.id },
        });
        await tx.accountingEntry.delete({ where: { id: existing.id } });
      }

      // إنشاء القيد الجديد
      const entry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: entryDateObj,
          description: `أرصدة افتتاحية للسنة المالية ${year.code}`,
          sourceModule: AccountingSourceModule.OPENING,
          sourceId: null,
          financialYearId: year.id,
          financialPeriodId: null,
          createdById: userId,
          lines: {
            create: lines.map((l) => ({
              accountId: l.accountId,
              costCenterId: l.costCenterId ?? null,
              debit: Money.toDbString(l.debit || 0),
              credit: Money.toDbString(l.credit || 0),
              description: l.description || 'رصيد افتتاحي',
            })),
          },
        },
        include: {
          lines: true,
        },
      });

      return entry;
    });

    return {
      success: true,
      entryId: result.id,
      totalDebit: Money.toDb(totalDebitDec),
      totalCredit: Money.toDb(totalCreditDec),
      linesCount: result.lines.length,
    };
  }

  /**
   * توليد أرصدة افتتاحية تلقائياً لسنة جديدة من آخر سنة مغلقة قبلها.
   *
   * الفكرة:
   *  - نحدد السنة الهدف (الجديدة) ويجب أن تكون OPEN.
   *  - نبحث عن آخر سنة مغلقة (CLOSED) لنفس المستشفى تنتهي قبل بداية السنة الجديدة.
   *  - نجمع أرصدة حسابات الميزانية (أصول / التزامات / حقوق ملكية / Contra Asset)
   *    من قيود السنة المغلقة.
   *  - نولّد قيد افتتاحي واحد في السنة الجديدة بنفس الرصيد لكل حساب.
   *  - نستخدم saveOpeningBalances داخلياً حتى لا نكرر منطق التحقق.
   */
  async generateOpeningBalancesFromLastClosedYear(params: {
    hospitalId: number;
    userId?: number;
    targetFinancialYearId: number;
    entryDate?: string; // اختياري، لو لم يُرسل نستخدم startDate للسنة الجديدة
  }): Promise<AutoOpeningResult> {
    const { hospitalId, userId, targetFinancialYearId, entryDate } = params;

    // 1) جلب السنة الهدف (الجديدة)
    const targetYear = await this.prisma.financialYear.findFirst({
      where: {
        id: targetFinancialYearId,
        hospitalId,
        deletedAt: null,
      },
    });

    if (!targetYear) {
      throw new NotFoundException(
        'السنة المالية الهدف غير موجودة لهذه المؤسسة.',
      );
    }

    if (targetYear.status !== FinancialYearStatus.OPEN) {
      throw new BadRequestException(
        'يجب أن تكون السنة المالية الهدف في حالة OPEN لإدخال الأرصدة الافتتاحية.',
      );
    }

    // 2) إيجاد آخر سنة مغلقة قبل بداية السنة الهدف
    const sourceYear = await this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        status: FinancialYearStatus.CLOSED,
        endDate: {
          lt: targetYear.startDate,
        },
      },
      orderBy: {
        endDate: 'desc',
      },
    });

    if (!sourceYear) {
      throw new BadRequestException(
        'لا توجد سنة مالية مغلقة سابقة قبل السنة الهدف لترحيل الأرصدة منها.',
      );
    }

    // 3) تجميع أرصدة حسابات الميزانية في السنة المغلقة
    const balanceSheetTypes: AccountType[] = [
      AccountType.ASSET,
      AccountType.LIABILITY,
      AccountType.EQUITY,
      AccountType.CONTRA_ASSET,
    ];

    const grouped = await this.prisma.accountingEntryLine.groupBy({
      by: ['accountId', 'costCenterId'],
      where: {
        entry: {
          hospitalId,
          financialYearId: sourceYear.id,
        },
        account: {
          type: {
            in: balanceSheetTypes,
          },
        },
      },
      _sum: {
        debit: true,
        credit: true,
      },
    });

    if (!grouped.length) {
      throw new BadRequestException(
        'لا توجد أرصدة لحسابات الميزانية في السنة المغلقة لترحيلها.',
      );
    }

    const accountIds = Array.from(new Set(grouped.map((g) => g.accountId)));

    const accounts = await this.prisma.account.findMany({
      where: {
        hospitalId,
        id: { in: accountIds },
      },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
      },
    });

    const accMap = new Map<number, (typeof accounts)[number]>();
    for (const a of accounts) {
      accMap.set(a.id, a);
    }

    // 4) بناء سطور الأرصدة الافتتاحية (debit/credit) لكل حساب بدقة Money
    const openingLines: {
      accountId: number;
      costCenterId?: number | null;
      debit: number;
      credit: number;
      description: string;
    }[] = [];

    let totalDebitDec = Money.decimal(0);
    let totalCreditDec = Money.decimal(0);

    for (const g of grouped) {
      const acc = accMap.get(g.accountId);
      if (!acc) continue;

      const debitDec = Money.decimal(g._sum.debit ?? 0);
      const creditDec = Money.decimal(g._sum.credit ?? 0);
      const costCenterId = g.costCenterId;

      // الرصيد = مدين - دائن
      const netDec = Money.subtractDecimal(debitDec, creditDec);

      // نتجاهل الحسابات التي أصبحت صفر
      if (netDec.isZero()) continue;

      const openDebitDec = netDec.gt(0) ? netDec : Money.decimal(0);
      const openCreditDec = netDec.lt(0) ? netDec.abs() : Money.decimal(0);

      openingLines.push({
        accountId: acc.id,
        costCenterId,
        debit: Money.toDb(openDebitDec),
        credit: Money.toDb(openCreditDec),
        description: `رصيد افتتاحي مرحّل من السنة ${sourceYear.code ?? sourceYear.name ?? ''}`,
      });

      totalDebitDec = Money.addDecimal(totalDebitDec, openDebitDec);
      totalCreditDec = Money.addDecimal(totalCreditDec, openCreditDec);
    }

    if (!openingLines.length) {
      throw new BadRequestException(
        'لا توجد أرصدة غير صفرية لحسابات الميزانية لترحيلها.',
      );
    }

    if (!Money.eq(totalDebitDec, totalCreditDec)) {
      this.logger.error(
        `عدم توازن في قيد الأرصدة الافتتاحية: Debit=${Money.toDbString(totalDebitDec)}, Credit=${Money.toDbString(totalCreditDec)}`,
      );
      throw new BadRequestException(
        'قيد الأرصدة الافتتاحية الناتج غير متوازن. تحقق من البيانات.',
      );
    }

    // 5) تجهيز DTO واستخدام saveOpeningBalances مع حفظ costCenterId
    const openingDto: SaveOpeningBalancesDto = {
      financialYearId: targetYear.id,
      entryDate: entryDate ?? targetYear.startDate.toISOString(),
      lines: openingLines.map((l) => ({
        accountId: l.accountId,
        costCenterId: l.costCenterId ?? null,
        debit: l.debit,
        credit: l.credit,
        description: l.description,
      })),
    };

    const result = await this.saveOpeningBalances({
      hospitalId,
      userId,
      dto: openingDto,
    });

    // 6) نُرجع معلومات مفيدة عن العملية
    return {
      fromFinancialYearId: sourceYear.id,
      fromFinancialYearCode: sourceYear.code ?? sourceYear.name ?? null,
      toFinancialYearId: targetYear.id,
      toFinancialYearCode: targetYear.code ?? targetYear.name ?? null,
      openingEntryId: result.entryId,
      totalDebit: result.totalDebit,
      totalCredit: result.totalCredit,
      linesCount: result.linesCount,
    };
  }

  /**
   * جلب السنة المالية الحالية المفتوحة + الفترة (الشهر) المفتوح لهذا التاريخ
   * نفس منطق FinancialYearsService.getOpenPeriodForDate لكن داخل AccountingService
   */
  async getOpenPeriodForDate(
    hospitalId: number,
    date: Date,
    tx?: Prisma.TransactionClient,
  ) {
    const { financialYear, period } = await this.ensureOpenFinancialPeriod(
      hospitalId,
      date,
      tx,
    );
    return { fy: financialYear, period };
  }

  // ✅ الدالة الجديدة: تسجيل قيد تكلفة البضاعة المباعة (COGS)
  async recordCogsEntry(params: {
    sourceId: number; // DispenseRecordId or InvoiceId
    hospitalId: number;
    userId: number;
    totalCost: number | Prisma.Decimal;
    module: 'PHARMACY' | 'INVENTORY';
    tx?: Prisma.TransactionClient;
    inventoryAccountId?: number | null;
    expenseAccountId?: number | null;
  }) {
    const {
      sourceId,
      hospitalId,
      userId,
      totalCost,
      module,
      tx,
      inventoryAccountId,
      expenseAccountId,
    } = params;

    // تحقق من المدخل، ثم طبّق سياسة Money عند حد الحفظ.
    const rawCost = new Prisma.Decimal(totalCost);
    if (!rawCost.isFinite() || rawCost.lt(0))
      throw new BadRequestException('تكلفة استهلاك غير صالحة');
    const cost = new Prisma.Decimal(Money.toDbString(rawCost));
    if (cost.isZero()) return;

    const db = this.db(tx);

    // 1. تحديد الحسابات (Debit: COGS, Credit: Inventory)
    let inventoryAccount: Account | null = null;
    let cogsAccount: Account | null = null;

    if (inventoryAccountId) {
      inventoryAccount = await db.account.findFirst({
        where: { id: inventoryAccountId },
      });
    }

    if (expenseAccountId) {
      cogsAccount = await db.account.findFirst({
        where: { id: expenseAccountId },
      });
    }

    if (!inventoryAccount) {
      let inventoryKey: SystemAccountKey;
      if (module === 'PHARMACY') {
        inventoryKey = SystemAccountKey.INVENTORY_DRUGS; // دائن (نقص أصل)
      } else {
        // افتراضياً للمستلزمات
        inventoryKey = SystemAccountKey.INVENTORY_SUPPLIES;
      }
      inventoryAccount = await this.getSystemAccountOrThrow(
        hospitalId,
        inventoryKey,
        tx,
      );
    }

    if (!cogsAccount) {
      let cogsKey: SystemAccountKey;
      if (module === 'PHARMACY') {
        cogsKey = SystemAccountKey.COGS_DRUGS; // مدين (مصروف)
      } else {
        cogsKey = SystemAccountKey.COGS_SUPPLIES;
      }
      cogsAccount = await this.getSystemAccountOrThrow(hospitalId, cogsKey, tx);
    }
    if (
      !inventoryAccount ||
      !cogsAccount ||
      inventoryAccount.hospitalId !== hospitalId ||
      !inventoryAccount.isActive ||
      inventoryAccount.type !== 'ASSET' ||
      cogsAccount.hospitalId !== hospitalId ||
      !cogsAccount.isActive ||
      cogsAccount.type !== 'EXPENSE'
    )
      throw new BadRequestException('حسابات تكلفة المخزون غير صالحة');

    // 2. تحديد الفترة المالية
    const entryDate = new Date();
    const { fy, period } = await this.getOpenPeriodForDate(
      hospitalId,
      entryDate,
      tx,
    );

    // 3. إنشاء القيد
    await db.accountingEntry.create({
      data: {
        hospitalId,
        entryDate,
        description: `إثبات تكلفة البضاعة المباعة (COGS) - ${
          module === 'PHARMACY' ? 'صرف دواء' : 'صرف مخزني'
        } رقم ${sourceId}`,
        sourceModule: AccountingSourceModule.INVENTORY, // نعتبرها حركة مخزنية
        sourceId,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        createdById: userId,
        lines: {
          create: [
            {
              accountId: cogsAccount.id,
              debit: cost,
              credit: new Prisma.Decimal(0),
              description: 'ت. بضاعة مباعة (COGS)',
            },
            {
              accountId: inventoryAccount.id,
              debit: new Prisma.Decimal(0),
              credit: cost,
              description: 'نقص مخزون (Inventory)',
            },
          ],
        },
      },
    });

    this.logger.log(
      `COGS Entry created for ${module} #${sourceId}, Cost: ${cost.toString()} (Tx-aware)`,
    );
  }

  // ==============================
  //  إنشاء قيد يدوي (Manual Journal Entry)
  // ==============================
  async createManualEntry(params: {
    hospitalId: number;
    userId?: number;
    dto: CreateManualEntryDto;
  }) {
    const { hospitalId, userId, dto } = params;
    const { entryDate, description, lines } = dto;

    if (!lines || lines.length === 0) {
      throw new BadRequestException('يجب إدخال سطر واحد على الأقل في القيد.');
    }

    if (!entryDate) {
      throw new BadRequestException('يجب تحديد تاريخ القيد.');
    }

    const dateObj = new Date(entryDate);
    if (isNaN(dateObj.getTime())) {
      throw new BadRequestException('تاريخ القيد غير صالح.');
    }

    // ✅ الحماية الجديدة: التحقق من أن الفترة مفتوحة
    // لاحظ: هذه الدالة ترجع الـ Period و Year، نستخدمهم لربط القيد
    const { financialYear, period } = await this.validateDateInOpenPeriod(
      hospitalId,
      dateObj,
    );

    // ✅ نطبّع التاريخ ونتأكد من سنة/فترة مفتوحة
    const normalizedDate = startOfDayUtc(dateObj);
    // const { financialYear, period } = await this.ensureOpenFinancialPeriod(
    //   hospitalId,
    //   normalizedDate,
    // );

    const accountIds = [...new Set(lines.map((l) => l.accountId))];

    const accounts = await this.prisma.account.findMany({
      where: {
        hospitalId,
        id: { in: accountIds },
        isActive: true,
      },
    });

    if (accounts.length !== accountIds.length) {
      throw new BadRequestException(
        'بعض الحسابات غير موجودة أو غير فعالة في هذه المؤسسة.',
      );
    }

    const totalDebitDec = Money.sumDecimal(
      ...lines.map((l) => Money.decimal(l.debit ?? 0)),
    );
    const totalCreditDec = Money.sumDecimal(
      ...lines.map((l) => Money.decimal(l.credit ?? 0)),
    );

    if (!Money.eq(totalDebitDec, totalCreditDec)) {
      throw new BadRequestException(
        'إجمالي المدين يجب أن يساوي إجمالي الدائن في القيد.',
      );
    }

    const totalDebit = Money.toDb(totalDebitDec);
    const totalCredit = Money.toDb(totalCreditDec);

    const entry = await this.prisma.accountingEntry.create({
      data: {
        hospitalId,
        entryDate: normalizedDate,
        description: description || 'قيد يدوي',
        sourceModule: AccountingSourceModule.MANUAL,
        sourceId: null,
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        createdById: userId ?? null,
        lines: {
          create: lines.map((l) => ({
            accountId: l.accountId,
            debit: Money.toDbString(l.debit ?? 0),
            credit: Money.toDbString(l.credit ?? 0),
            description: l.description || null,
            costCenterId: l.costCenterId ?? null,
          })),
        },
      },
      include: {
        lines: true,
      },
    });

    this.logger.log(
      `Created manual accounting entry #${entry.id} for hospital ${hospitalId}`,
    );

    return {
      success: true,
      entryId: entry.id,
      totalDebit,
      totalCredit,
      linesCount: entry.lines.length,
    };
  }

  // ==============================
  //  قائمة مبسّطة بالحسابات (id + code + name)
  //  لاستخدامها في الأرصدة الافتتاحية وغيرها
  // ==============================
  async listAccountsLite(hospitalId: number) {
    return this.prisma.account.findMany({
      where: {
        hospitalId,
        isActive: true,
      },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
      },
    });
  }

  // ==============================
  //  دليل الحسابات
  // ==============================

  async listAccounts(hospitalId: number) {
    return this.prisma.account.findMany({
      where: { hospitalId },
      orderBy: [{ code: 'asc' }],
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        parentId: true,
        isActive: true,
        createdAt: true,
      },
    });
  }

  async createAccount(hospitalId: number, dto: CreateAccountDto) {
    // التأكد من عدم تكرار الكود في نفس المستشفى
    const existingCode = await this.prisma.account.findFirst({
      where: { hospitalId, code: dto.code },
    });
    if (existingCode) {
      throw new BadRequestException('يوجد حساب آخر بنفس الكود في هذه المؤسسة.');
    }

    if (dto.parentId) {
      const parent = await this.prisma.account.findFirst({
        where: { id: dto.parentId, hospitalId },
      });
      if (!parent) {
        throw new BadRequestException('الحساب الأب غير موجود في هذه المؤسسة.');
      }
    }

    return this.prisma.account.create({
      data: {
        hospitalId,
        code: dto.code,
        name: dto.name,
        type: dto.type,
        parentId: dto.parentId ?? null,
        isActive: true,
      },
    });
  }

  async updateAccount(
    hospitalId: number,
    accountId: number,
    dto: UpdateAccountDto,
  ) {
    const acc = await this.prisma.account.findFirst({
      where: { id: accountId, hospitalId },
    });

    if (!acc) {
      throw new NotFoundException('الحساب غير موجود في هذه المؤسسة.');
    }

    // لو فيه تغيير للكود، تأكد من عدم التكرار
    if (dto.code && dto.code !== acc.code) {
      const dup = await this.prisma.account.findFirst({
        where: { hospitalId, code: dto.code },
      });
      if (dup) {
        throw new BadRequestException(
          'يوجد حساب آخر بنفس الكود في هذه المؤسسة.',
        );
      }
    }

    // التحقق من الأب
    if (dto.parentId) {
      if (dto.parentId === acc.id) {
        throw new BadRequestException('لا يمكن أن يكون الحساب أبًا لنفسه.');
      }
      const parent = await this.prisma.account.findFirst({
        where: { id: dto.parentId, hospitalId },
      });
      if (!parent) {
        throw new BadRequestException('الحساب الأب غير موجود في هذه المؤسسة.');
      }
    }

    // (اختياري) منع تغيير نوع الحساب لو عليه قيود
    if (dto.type && dto.type !== acc.type) {
      const linesCount = await this.prisma.accountingEntryLine.count({
        where: { accountId: acc.id },
      });
      if (linesCount > 0) {
        throw new BadRequestException(
          'لا يمكن تغيير نوع الحساب لأنه مستخدم في قيود محاسبية.',
        );
      }
    }

    return this.prisma.account.update({
      where: { id: acc.id },
      data: {
        code: dto.code ?? acc.code,
        name: dto.name ?? acc.name,
        type: dto.type ?? acc.type,
        parentId: dto.parentId ?? acc.parentId,
      },
    });
  }

  async toggleAccountActive(hospitalId: number, accountId: number) {
    const acc = await this.prisma.account.findFirst({
      where: { id: accountId, hospitalId },
    });

    if (!acc) {
      throw new NotFoundException('الحساب غير موجود في هذه المؤسسة.');
    }

    // لو نحاول تعطيل حساب عليه قيود، هذا مقبول غالبًا (نمنع فقط الحذف)
    return this.prisma.account.update({
      where: { id: acc.id },
      data: {
        isActive: !acc.isActive,
      },
    });
  }

  // /**
  //  * إقفال سنة مالية:
  //  * - يجمع حركات الإيرادات والمصروفات لتلك السنة
  //  * - ينشئ قيد إقفال إلى حساب صافي الربح/الخسارة
  //  * - ينشئ قيد ترحيل صافي الربح/الخسارة إلى الأرباح المرحلة
  //  * - يحدّث حالة السنة إلى CLOSED
  //  */
  // async closeFinancialYear(params: {
  //   hospitalId: number;
  //   financialYearId: number;
  //   userId?: number;
  // }) {
  //   const { hospitalId, financialYearId, userId } = params;

  //   // 1) التحقق من وجود السنة وأنها OPEN وتتبع نفس المستشفى
  //   const year = await this.prisma.financialYear.findFirst({
  //     where: {
  //       id: financialYearId,
  //       hospitalId,
  //       deletedAt: null,
  //     },
  //   });

  //   if (!year) {
  //     throw new NotFoundException('السنة المالية غير موجودة لهذه المؤسسة.');
  //   }

  //   if (year.status !== FinancialYearStatus.OPEN) {
  //     throw new BadRequestException('لا يمكن إقفال سنة غير مفتوحة.');
  //   }

  //   // 2) التحقق من أن كل الفترات (الأشهر) مقفلة
  //   const openPeriods = await this.prisma.financialPeriod.count({
  //     where: {
  //       financialYearId,
  //       deletedAt: null,
  //       isOpen: true,
  //     },
  //   });

  //   if (openPeriods > 0) {
  //     throw new BadRequestException(
  //       'يوجد فترات مالية (أشهر) مفتوحة. يجب إقفالها قبل إقفال السنة.',
  //     );
  //   }

  //   // 3) التأكد من عدم وجود قيد إقفال سابق لهذه السنة
  //   const existingClosing = await this.prisma.accountingEntry.findFirst({
  //     where: {
  //       hospitalId,
  //       financialYearId,
  //       sourceModule: AccountingSourceModule.CLOSING,
  //     },
  //   });

  //   if (existingClosing) {
  //     throw new BadRequestException(
  //       'تم تنفيذ قيد إقفال لهذه السنة المالية مسبقاً.',
  //     );
  //   }

  //   // 4) حساب أرصدة حسابات الإيرادات والمصروفات لهذه السنة
  //   const incomeTypes: AccountType[] = [
  //     AccountType.REVENUE,
  //     AccountType.EXPENSE,
  //     AccountType.CONTRA_REVENUE,
  //   ];

  //   const grouped = await this.prisma.accountingEntryLine.groupBy({
  //     by: ['accountId'],
  //     where: {
  //       account: {
  //         hospitalId,
  //         type: { in: incomeTypes },
  //       },
  //       entry: {
  //         hospitalId,
  //         financialYearId,
  //       },
  //     },
  //     _sum: {
  //       debit: true,
  //       credit: true,
  //     },
  //   });

  //   if (grouped.length === 0) {
  //     throw new BadRequestException(
  //       'لا توجد حركات إيرادات أو مصروفات لهذه السنة لإقفالها.',
  //     );
  //   }

  //   const accountIds = grouped.map((g) => g.accountId);

  //   const accounts = await this.prisma.account.findMany({
  //     where: {
  //       hospitalId,
  //       id: { in: accountIds },
  //     },
  //     select: { id: true, code: true, name: true, type: true },
  //   });

  //   // حساب صافي الربح/الخسارة في حساب 300300
  //   const profitAccount = await this.getAccountByCode(
  //     hospitalId,
  //     ACCOUNT_CODES.CURRENT_YEAR_PROFIT,
  //   );
  //   const retainedEarningsAccount = await this.getAccountByCode(
  //     hospitalId,
  //     ACCOUNT_CODES.RETAINED_EARNINGS,
  //   );

  //   const linesData: {
  //     accountId: number;
  //     debit: Prisma.Decimal;
  //     credit: Prisma.Decimal;
  //     description: string;
  //   }[] = [];
  //   let totalProfitDebit = 0;
  //   let totalProfitCredit = 0;

  //   for (const g of grouped) {
  //     const acc = accounts.find((a) => a.id === g.accountId);
  //     if (!acc) continue;

  //     const debit = Number(g._sum.debit ?? 0);
  //     const credit = Number(g._sum.credit ?? 0);
  //     const balance = debit - credit; // مدين - دائن

  //     if (balance === 0) continue;

  //     const absAmount = Math.abs(balance);

  //     if (balance > 0) {
  //       // رصيد مدين (مصروف غالباً) -> نقفله بدائن
  //       linesData.push({
  //         accountId: acc.id,
  //         debit: new Prisma.Decimal(0),
  //         credit: new Prisma.Decimal(absAmount),
  //         description: `إقفال حساب ${acc.name}`,
  //       });
  //       totalProfitDebit += absAmount;
  //     } else {
  //       // رصيد دائن (إيراد غالباً) -> نقفله بمدين
  //       linesData.push({
  //         accountId: acc.id,
  //         debit: new Prisma.Decimal(absAmount),
  //         credit: new Prisma.Decimal(0),
  //         description: `إقفال حساب ${acc.name}`,
  //       });
  //       totalProfitCredit += absAmount;
  //     }
  //   }

  //   if (linesData.length === 0) {
  //     throw new BadRequestException(
  //       'كل حسابات الإيرادات والمصروفات مغلقة بالفعل لهذه السنة.',
  //     );
  //   }

  //   // سطر تجميعي لحساب صافي الربح/الخسارة
  //   if (totalProfitDebit > 0 || totalProfitCredit > 0) {
  //     linesData.push({
  //       accountId: profitAccount.id,
  //       debit: new Prisma.Decimal(totalProfitDebit),
  //       credit: new Prisma.Decimal(totalProfitCredit),
  //       description: 'إقفال حسابات الإيرادات والمصروفات في صافي الربح/الخسارة',
  //     });
  //   }

  //   const netProfit = totalProfitCredit - totalProfitDebit; // >0 ربح، <0 خسارة
  //   const closingDate = year.endDate;

  //   const result = await this.prisma.$transaction(async (tx) => {
  //     // 5) إنشاء قيد الإقفال
  //     const closingEntry = await tx.accountingEntry.create({
  //       data: {
  //         hospitalId,
  //         entryDate: closingDate,
  //         description: `قيد إقفال السنة المالية ${year.code}`,
  //         sourceModule: AccountingSourceModule.CLOSING,
  //         sourceId: null,
  //         financialYearId: year.id,
  //         financialPeriodId: null,
  //         createdById: userId ?? null,
  //         lines: {
  //           create: linesData,
  //         },
  //       },
  //     });

  //     // 6) ترحيل صافي الربح/الخسارة إلى الأرباح المرحلة
  //     let transferEntry: { id: number } | null = null;

  //     if (netProfit !== 0) {
  //       const amount = Math.abs(netProfit);

  //       if (netProfit > 0) {
  //         // ربح -> مدين صافي الربح، دائن أرباح مرحلة
  //         transferEntry = await tx.accountingEntry.create({
  //           data: {
  //             hospitalId,
  //             entryDate: closingDate,
  //             description: `ترحيل صافي الربح للسنة ${year.code} إلى الأرباح المرحلة`,
  //             sourceModule: AccountingSourceModule.CLOSING,
  //             sourceId: closingEntry.id,
  //             financialYearId: year.id,
  //             financialPeriodId: null,
  //             createdById: userId ?? null,
  //             lines: {
  //               create: [
  //                 {
  //                   accountId: profitAccount.id,
  //                   debit: new Prisma.Decimal(amount),
  //                   credit: new Prisma.Decimal(0),
  //                   description: 'إقفال حساب صافي الربح/الخسارة',
  //                 },
  //                 {
  //                   accountId: retainedEarningsAccount.id,
  //                   debit: new Prisma.Decimal(0),
  //                   credit: new Prisma.Decimal(amount),
  //                   description: 'ترحيل صافي الربح إلى الأرباح المرحلة',
  //                 },
  //               ],
  //             },
  //           },
  //         });
  //       } else {
  //         // خسارة -> مدين أرباح مرحلة، دائن صافي الربح
  //         transferEntry = await tx.accountingEntry.create({
  //           data: {
  //             hospitalId,
  //             entryDate: closingDate,
  //             description: `ترحيل صافي الخسارة للسنة ${year.code} إلى الأرباح المرحلة`,
  //             sourceModule: AccountingSourceModule.CLOSING,
  //             sourceId: closingEntry.id,
  //             financialYearId: year.id,
  //             financialPeriodId: null,
  //             createdById: userId ?? null,
  //             lines: {
  //               create: [
  //                 {
  //                   accountId: retainedEarningsAccount.id,
  //                   debit: new Prisma.Decimal(amount),
  //                   credit: new Prisma.Decimal(0),
  //                   description: 'ترحيل صافي الخسارة إلى الأرباح المرحلة',
  //                 },
  //                 {
  //                   accountId: profitAccount.id,
  //                   debit: new Prisma.Decimal(0),
  //                   credit: new Prisma.Decimal(amount),
  //                   description: 'إقفال حساب صافي الربح/الخسارة',
  //                 },
  //               ],
  //             },
  //           },
  //         });
  //       }
  //     }

  //     // 7) تحديث حالة السنة إلى CLOSED وعدم اعتبارها حالية
  //     const updatedYear = await tx.financialYear.update({
  //       where: { id: year.id },
  //       data: {
  //         status: FinancialYearStatus.CLOSED,
  //         isCurrent: false,
  //         updatedById: userId ?? null,
  //       },
  //     });

  //     return { closingEntry, transferEntry, updatedYear };
  //   });

  //   return {
  //     success: true,
  //     yearId: year.id,
  //     yearCode: year.code,
  //     netProfit,
  //     closingEntryId: result.closingEntry.id,
  //     transferEntryId: result.transferEntry?.id ?? null,
  //   };
  // }

  /**
   * إقفال سنة مالية:
   * - حساب إجمالي الإيرادات والمصروفات من قيود السنة.
   * - إنشاء قيد إقفال يُصفِّر حسابات الإيرادات والمصروفات
   *   ويحوّل صافي الربح/الخسارة إلى حساب الأرباح المحتجزة (P&L).
   * - تغيير حالة السنة إلى CLOSED.
   */
  async validateYearClosingPrerequisites(
    hospitalId: number,
    financialYearId: number,
  ) {
    const year = await this.prisma.financialYear.findFirst({
      where: { id: financialYearId, hospitalId },
    });
    if (!year) throw new NotFoundException('السنة المالية غير موجودة.');
    const yearEnd = endOfDayUtcIfMidnight(year.endDate);

    // البحث عن فواتير مسودة في الفترة
    const draftInvoices = await this.prisma.invoice.count({
      where: {
        hospitalId,
        status: InvoiceStatus.DRAFT,
        createdAt: {
          gte: year.startDate,
          lte: yearEnd,
        },
      },
    });

    // البحث عن فواتير شراء مسودة
    const draftPurchaseInvoices = await this.prisma.purchaseInvoice.count({
      where: {
        hospitalId,
        status: 'DRAFT', // Assuming InvoiceStatus enum or string matches
        createdAt: {
          gte: year.startDate,
          lte: yearEnd,
        },
      },
    });

    // البحث عن مدفوعات لم ترحل (بافتراض أن الدفعات تؤثر في النقدية فوراً ولكن قد يكون هناك سيناريو Draft)
    // حالياً نكتفي بالفواتير

    const openCashierSessions = this.prisma.cashierSession?.count
      ? await this.prisma.cashierSession.count({
          where: {
            hospitalId,
            status: 'OPEN',
            openedAt: {
              gte: year.startDate,
              lte: yearEnd,
            },
          },
        })
      : 0;

    if (
      draftInvoices > 0 ||
      draftPurchaseInvoices > 0 ||
      openCashierSessions > 0
    ) {
      throw new BadRequestException(
        `لا يمكن إقفال السنة المالية لوجود مستندات أو ورديات معلقة: ` +
          `فواتير مبيعات (${draftInvoices})، فواتير مشتريات (${draftPurchaseInvoices})، ` +
          `ورديات كاشير مفتوحة (${openCashierSessions}). ` +
          `يرجى ترحيلها أو إغلاقها أولاً.`,
      );
    }
  }

  /**
   * جلب المستندات المعلقة التي تمنع إقفال السنة
   */
  async getPendingDocumentsForClosing(
    hospitalId: number,
    financialYearId: number,
  ) {
    const year = await this.prisma.financialYear.findFirst({
      where: { id: financialYearId, hospitalId },
    });
    if (!year) throw new NotFoundException('السنة المالية غير موجودة.');
    const yearEnd = endOfDayUtcIfMidnight(year.endDate);

    // 1) فواتير مبيعات مسودة
    const draftInvoices = await this.prisma.invoice.findMany({
      where: {
        hospitalId,
        status: InvoiceStatus.DRAFT,
        createdAt: {
          gte: year.startDate,
          lte: yearEnd,
        },
      },
      select: {
        id: true,
        // invoiceNumber might be null for drafts, so we use id or placeholder
        totalAmount: true,
        createdAt: true,
        patient: { select: { fullName: true } },
      },
    });

    // 2) فواتير مشتريات مسودة
    const draftPurchases = await this.prisma.purchaseInvoice.findMany({
      where: {
        hospitalId,
        status: 'DRAFT', // or relevant enum
        createdAt: {
          gte: year.startDate,
          lte: yearEnd,
        },
      },
      select: {
        id: true,
        invoiceNumber: true, // Supplier Invoice Number
        totalAmount: true,
        createdAt: true,
        supplier: { select: { name: true } },
      },
    });

    const openCashierSessions = this.prisma.cashierSession?.findMany
      ? await this.prisma.cashierSession.findMany({
          where: {
            hospitalId,
            status: 'OPEN',
            openedAt: {
              gte: year.startDate,
              lte: yearEnd,
            },
          },
          select: {
            id: true,
            openingAmount: true,
            openedAt: true,
            createdAt: true,
            cashier: { select: { fullName: true } },
          },
        })
      : [];

    const results = [
      ...draftInvoices.map((inv) => ({
        type: 'فاتورة مبيعات',
        id: inv.id,
        reference: `مسودة #${inv.id} - مريض: ${inv.patient?.fullName ?? 'غير محدد'}`,
        date: inv.createdAt,
        amount: Money.toDb(inv.totalAmount),
      })),
      ...draftPurchases.map((pi) => ({
        type: 'فاتورة مشتريات',
        id: pi.id,
        reference: `رقم المورد: ${pi.invoiceNumber ?? '---'} - مورد: ${pi.supplier?.name ?? 'غير محدد'}`,
        date: pi.createdAt,
        amount: Money.toDb(pi.totalAmount),
      })),
      ...openCashierSessions.map((session) => ({
        type: 'وردية كاشير مفتوحة',
        id: session.id,
        reference: `وردية #${session.id} - أمين الصندوق: ${session.cashier?.fullName ?? 'غير محدد'}`,
        date: session.openedAt ?? session.createdAt,
        amount: Money.toDb(session.openingAmount),
      })),
    ];

    results.sort((a, b) => a.date.getTime() - b.date.getTime());

    return results;
  }

  /*
   * إقفال السنة المالية مع دعم مراكز التكلفة
   * - تجميع الإيرادات والمصروفات حسب الحساب + مركز التكلفة
   * - إنشاء قيد عكسي لكل (AccountId + CostCenterId)
   * - ترحيل الفرق (الربح/الخسارة) إلى حساب الأرباح المحتجزة (بنفس مركز التكلفة أو بدونه)
   * - تغيير حالة السنة إلى CLOSED.
   */
  async closeFinancialYear(
    hospitalId: number,
    userId: number,
    financialYearId: number,
    dto: CloseFinancialYearDto,
  ): Promise<CloseFinancialYearResultDto> {
    // 0) التحقق المسبق من المستندات المعلقة
    await this.validateYearClosingPrerequisites(hospitalId, financialYearId);

    const { result, audit } = await this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`
          SELECT id FROM "FinancialYear"
          WHERE id = ${financialYearId} AND "hospitalId" = ${hospitalId}
          FOR UPDATE
        `;
      }

      // 1) التحقق من السنة المالية
      const year = await tx.financialYear.findFirst({
        where: { id: financialYearId, hospitalId },
      });

      if (!year) {
        throw new NotFoundException('السنة المالية غير موجودة.');
      }

      if (year.status !== FinancialYearStatus.OPEN) {
        throw new BadRequestException(
          'لا يمكن إقفال سنة غير مفتوحة أو تم إقفالها مسبقاً.',
        );
      }

      // 2) منع إقفال سنة فيها فترات (أشهر) مفتوحة
      const openPeriodsCount = await tx.financialPeriod.count({
        where: {
          financialYearId: year.id,
          deletedAt: null,
          isOpen: true,
        },
      });

      if (openPeriodsCount > 0) {
        throw new BadRequestException(
          'لا يمكن إقفال السنة المالية مع وجود فترات (أشهر) مفتوحة. يرجى إقفال جميع الفترات أولاً.',
        );
      }

      // 3) التحقق من حساب الأرباح المحتجزة (P&L / Retained Earnings)
      const reAccount = await tx.account.findFirst({
        where: {
          id: dto.retainedEarningsAccountId,
          hospitalId,
        },
      });

      if (!reAccount) {
        throw new NotFoundException('حساب الأرباح المحتجزة غير موجود.');
      }

      if (reAccount.type !== AccountType.EQUITY) {
        throw new BadRequestException(
          'يجب أن يكون حساب الأرباح المحتجزة من نوع "حقوق ملكية".',
        );
      }

      // 5) تجميع حركات السنة لحسابات الإيراد والمصروف مع مركز التكلفة
      const yearEnd = endOfDayUtcIfMidnight(year.endDate);
      const lineAgg = await tx.accountingEntryLine.groupBy({
        by: ['accountId', 'costCenterId'],
        where: {
          entry: {
            hospitalId,
            financialYearId: year.id,
            sourceModule: { not: AccountingSourceModule.CLOSING },
            entryDate: {
              gte: year.startDate,
              lte: yearEnd,
            },
          },
        },
        _sum: {
          debit: true,
          credit: true,
        },
      });

      if (lineAgg.length === 0) {
        throw new BadRequestException(
          'لا توجد حركات في هذه السنة المالية، لا يمكن إنشاء قيد إقفال.',
        );
      }

      // التحقق من توازن ميزان المراجعة للسنة كاملة قبل توليد قيد الإقفال
      let yearTotalDebit = Money.decimal(0);
      let yearTotalCredit = Money.decimal(0);
      for (const row of lineAgg) {
        yearTotalDebit = Money.addDecimal(yearTotalDebit, row._sum.debit ?? 0);
        yearTotalCredit = Money.addDecimal(
          yearTotalCredit,
          row._sum.credit ?? 0,
        );
      }
      if (!Money.eq(yearTotalDebit, yearTotalCredit)) {
        throw new BadRequestException(
          `لا يمكن إقفال السنة المالية: ميزان المراجعة غير متوازن (مدين ${Money.toDbString(yearTotalDebit)} ≠ دائن ${Money.toDbString(yearTotalCredit)}).`,
        );
      }

      const accountIds = Array.from(new Set(lineAgg.map((l) => l.accountId)));

      const accounts = await tx.account.findMany({
        where: {
          hospitalId,
          id: { in: accountIds },
          type: {
            in: [
              AccountType.REVENUE,
              AccountType.EXPENSE,
              AccountType.CONTRA_REVENUE,
            ],
          },
        },
      });

      if (accounts.length === 0) {
        throw new BadRequestException(
          'لا توجد حسابات إيرادات أو مصروفات في السنة الحالية.',
        );
      }

      // خريطة سريعة من accountId → account
      const accMap = new Map<number, (typeof accounts)[number]>();
      for (const a of accounts) accMap.set(a.id, a);

      type LineInput = {
        accountId: number;
        costCenterId?: number | null;
        debit: string;
        credit: string;
        description: string;
      };

      const closingLines: LineInput[] = [];

      // التجميع لحساب الأرباح المحتجزة حسب مركز التكلفة
      // المفتاح: costCenterId (أو 'null') -> القيمة: صافي الربح (موجب) أو الخسارة (سالب)
      const reByCostCenter = new Map<number | 'null', FinancialDecimal>();

      let totalRevenueDec = Money.decimal(0); // صافي الإيرادات (شامل خصم حسابات الإيراد العكسية CONTRA_REVENUE)
      let totalExpenseDec = Money.decimal(0); // مجموع أرصدة المصروفات

      for (const agg of lineAgg) {
        const acc = accMap.get(agg.accountId);
        if (!acc) continue; // ليس من حسابات قائمة الدخل

        const debitDec = Money.decimal(agg._sum.debit ?? 0);
        const creditDec = Money.decimal(agg._sum.credit ?? 0);
        const costCenterId = agg.costCenterId;
        const ccKey = costCenterId ?? 'null';

        if (
          acc.type === AccountType.REVENUE ||
          acc.type === AccountType.CONTRA_REVENUE
        ) {
          // صافي الإيراد = دائن - مدين (في CONTRA_REVENUE يكون سالباً فيُخصم من صافي الإيرادات بدلاً من تضخيم المصروفات)
          const netRevDec = Money.subtractDecimal(creditDec, debitDec);
          if (Money.isZero(netRevDec)) continue;

          const currentNet = reByCostCenter.get(ccKey) ?? Money.decimal(0);
          reByCostCenter.set(ccKey, Money.addDecimal(currentNet, netRevDec));
          totalRevenueDec = Money.addDecimal(totalRevenueDec, netRevDec);

          if (netRevDec.gt(0)) {
            // قيد إغلاق حساب إيراد دائن: مدين حساب الإيراد لقفل رصيده
            closingLines.push({
              accountId: acc.id,
              costCenterId,
              debit: Money.toDbString(netRevDec),
              credit: '0.000',
              description: `إقفال حساب ${acc.name}`,
            });
          } else {
            // قيد إغلاق حساب CONTRA_REVENUE (أو إيراد رصيده مدين): دائن لقفل رصيده
            closingLines.push({
              accountId: acc.id,
              costCenterId,
              debit: '0.000',
              credit: Money.toDbString(netRevDec.abs()),
              description: `إقفال حساب ${acc.name}`,
            });
          }
        } else if (acc.type === AccountType.EXPENSE) {
          // المصروفات (الرصيد الطبيعي مدين: مدين - دائن)
          const netExpDec = Money.subtractDecimal(debitDec, creditDec);
          if (Money.isZero(netExpDec)) continue;

          // المصروف يقلل الربح
          const currentNet = reByCostCenter.get(ccKey) ?? Money.decimal(0);
          reByCostCenter.set(
            ccKey,
            Money.subtractDecimal(currentNet, netExpDec),
          );
          totalExpenseDec = Money.addDecimal(totalExpenseDec, netExpDec);

          if (netExpDec.gt(0)) {
            // قيد إغلاق: دائن حساب المصروف لقفل رصيده
            closingLines.push({
              accountId: acc.id,
              costCenterId,
              debit: '0.000',
              credit: Money.toDbString(netExpDec),
              description: `إقفال حساب ${acc.name}`,
            });
          } else {
            // حالة نادرة لو الرصيد دائن في حساب مصروف
            closingLines.push({
              accountId: acc.id,
              costCenterId,
              debit: Money.toDbString(netExpDec.abs()),
              credit: '0.000',
              description: `إقفال حساب ${acc.name}`,
            });
          }
        }
      }

      if (closingLines.length === 0) {
        throw new BadRequestException(
          'لا توجد أرصدة قائمة دخل لإقفالها في هذه السنة.',
        );
      }

      // 6) إضافة سطور الأرباح المحتجزة لكل مركز تكلفة
      for (const [key, netProfitCcDec] of reByCostCenter.entries()) {
        const costCenterId = key === 'null' ? null : key;

        if (!Money.isZero(netProfitCcDec)) {
          if (netProfitCcDec.gt(0)) {
            // ربح -> دائن في حقوق الملكية
            closingLines.push({
              accountId: reAccount.id,
              costCenterId,
              debit: '0.000',
              credit: Money.toDbString(netProfitCcDec),
              description: 'ترحيل صافي الربح',
            });
          } else {
            // خسارة -> مدين في حقوق الملكية
            closingLines.push({
              accountId: reAccount.id,
              costCenterId,
              debit: Money.toDbString(netProfitCcDec.abs()),
              credit: '0.000',
              description: 'ترحيل صافي الخسارة',
            });
          }
        }
      }

      const netProfitDec = Money.subtractDecimal(
        totalRevenueDec,
        totalExpenseDec,
      );

      // 7) إنشاء قيد الإقفال مع مفتاح عدم تكرار
      const closingEntry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          financialYearId: year.id,
          financialPeriodId: null,
          entryDate: year.endDate,
          description:
            dto.description ??
            `قيد إقفال السنة المالية ${year.code ?? ''}`.trim(),
          sourceModule: AccountingSourceModule.CLOSING,
          sourceId: year.id,
          postingKey: `year-close:${hospitalId}:${year.id}`,
          createdById: userId,
          lines: {
            create: closingLines,
          },
        },
      });

      // 8) تحديث حالة السنة إلى CLOSED وإلغاء كونها السنة الحالية
      await tx.financialYear.update({
        where: { id: year.id },
        data: {
          status: FinancialYearStatus.CLOSED,
          isCurrent: false,
        },
      });

      const auditLog = tx.auditLog
        ? await appendChainedAuditInTransaction(tx, {
            hospitalId,
            userId,
            action: 'CLOSE_FINANCIAL_YEAR',
            entity: 'FinancialYear',
            entityId: year.id,
            details: {
              closingEntryId: closingEntry.id,
              totalRevenue: Money.toDbString(totalRevenueDec),
              totalExpense: Money.toDbString(totalExpenseDec),
              netProfit: Money.toDbString(netProfitDec),
            },
          })
        : null;

      return {
        result: {
          financialYearId: year.id,
          financialYearName: year.name,
          closingEntryId: closingEntry.id,
          totalRevenue: Money.toDb(totalRevenueDec),
          totalExpense: Money.toDb(totalExpenseDec),
          netProfit: Money.toDb(netProfitDec),
        },
        audit: auditLog,
      };
    });

    if (audit) {
      publishCommittedCriticalAudit(audit);
    }
    return result;
  }

  // ==============================
  //  قائمة الدخل (Income Statement)
  // ==============================
  // async getIncomeStatement(params: {
  //   hospitalId: number;
  //   financialYearId?: number;
  //   fromDate?: Date;
  //   toDate?: Date;
  // }): Promise<IncomeStatementDto> {
  //   const { hospitalId } = params;
  //   let { financialYearId, fromDate, toDate } = params;

  //   // نتأكد إن دليل الحسابات والمابات النظامية جاهزة
  //   await this.ensureDefaultAccounts(hospitalId);

  //   // لو عندنا سنة مالية ولم تُرسل تواريخ -> نستخدم حدود السنة
  //   if (financialYearId && (!fromDate || !toDate)) {
  //     const fy = await this.prisma.financialYear.findFirst({
  //       where: {
  //         id: financialYearId,
  //         hospitalId,
  //         deletedAt: null,
  //       },
  //     });

  //     if (fy) {
  //       if (!fromDate) fromDate = fy.startDate;
  //       if (!toDate) toDate = fy.endDate;
  //     }
  //   }

  //   // لو ما زال ما فيش تواريخ -> نستخدم سنة التقويم الحالية
  //   const now = new Date();
  //   if (!fromDate) {
  //     fromDate = new Date(now.getFullYear(), 0, 1);
  //   }
  //   if (!toDate) {
  //     toDate = new Date(now.getFullYear(), 11, 31);
  //   }

  //   // 👈 نطبع التواريخ (يوم فقط) + نستخدم [from, to+1) للفلترة
  //   const displayFrom = startOfDayUtc(fromDate);
  //   const displayTo = startOfDayUtc(toDate);
  //   const fromInclusive = displayFrom;
  //   const toExclusive = addDaysUtc(displayTo, 1); // بداية اليوم التالي

  //   // 👈 نجيب كل سطور القيود لحسابات قائمة الدخل في الفترة
  //   const lines = await this.prisma.accountingEntryLine.findMany({
  //     where: {
  //       entry: {
  //         hospitalId,
  //         entryDate: {
  //           gte: fromInclusive,
  //           lt: toExclusive,
  //         },
  //       },
  //       account: {
  //         type: {
  //           in: [
  //             AccountType.REVENUE,
  //             AccountType.EXPENSE,
  //             AccountType.CONTRA_REVENUE,
  //           ],
  //         },
  //       },
  //     },
  //     select: {
  //       accountId: true,
  //       debit: true,
  //       credit: true,
  //       account: {
  //         select: {
  //           id: true,
  //           code: true,
  //           name: true,
  //           type: true,
  //         },
  //       },
  //     },
  //   });

  //   if (!lines.length) {
  //     return {
  //       financialYearId: financialYearId ?? null,
  //       fromDate: displayFrom.toISOString(),
  //       toDate: displayTo.toISOString(),
  //       revenues: [],
  //       expenses: [],
  //       totalRevenue: 0,
  //       totalExpense: 0,
  //       netProfit: 0,
  //     };
  //   }

  //   type Agg = {
  //     accountId: number;
  //     code: string;
  //     name: string;
  //     type: AccountType;
  //     debitTotal: number;
  //     creditTotal: number;
  //   };

  //   const aggMap = new Map<number, Agg>();

  //   // نجمع المدين/الدائن لكل حساب
  //   for (const line of lines) {
  //     const acc = line.account;
  //     if (!acc) continue;

  //     const debit = Number(line.debit ?? 0);
  //     const credit = Number(line.credit ?? 0);

  //     let agg = aggMap.get(acc.id);
  //     if (!agg) {
  //       agg = {
  //         accountId: acc.id,
  //         code: acc.code,
  //         name: acc.name,
  //         type: acc.type,
  //         debitTotal: 0,
  //         creditTotal: 0,
  //       };
  //       aggMap.set(acc.id, agg);
  //     }

  //     agg.debitTotal += debit;
  //     agg.creditTotal += credit;
  //   }

  //   const revenues: IncomeStatementRowDto[] = [];
  //   const expenses: IncomeStatementRowDto[] = [];

  //   for (const agg of aggMap.values()) {
  //     const { accountId, code, name, type } = agg;
  //     const debit = agg.debitTotal;
  //     const credit = agg.creditTotal;

  //     // 👈 منطق التصنيف
  //     const isRevenue =
  //       type === AccountType.REVENUE || type === AccountType.CONTRA_REVENUE;

  //     const isExpense =
  //       type === AccountType.EXPENSE ||
  //       type === AccountType.CONTRA_REVENUE ||
  //       (code && code.startsWith('5'));

  //     // لو لأي سبب الحساب مش إيراد ولا مصروف نتجاهله
  //     if (!isRevenue && !isExpense) {
  //       continue;
  //     }

  //     let net = 0;
  //     if (isRevenue) {
  //       // الإيرادات: دائن - مدين
  //       net = credit - debit;
  //     } else {
  //       // المصروفات وخصومات الإيرادات: مدين - دائن
  //       net = debit - credit;
  //     }

  //     // تجاهل الحسابات اللي رصيدها صفر فعليًا
  //     if (Math.abs(net) < 0.000001) continue;

  //     const row: IncomeStatementRowDto = {
  //       accountId,
  //       code,
  //       name,
  //       type,
  //       debit,
  //       credit,
  //       net,
  //     };

  //     if (isRevenue) {
  //       revenues.push(row);
  //     } else {
  //       expenses.push(row);
  //     }
  //   }

  //   // إجماليات وصافي الربح
  //   const totalRevenue = revenues.reduce((s, r) => s + r.net, 0);
  //   const totalExpense = expenses.reduce((s, r) => s + r.net, 0);
  //   const netProfit = totalRevenue - totalExpense;

  //   // ترتيب حسب رقم الحساب لراحة العرض
  //   revenues.sort((a, b) => a.code.localeCompare(b.code, 'en'));
  //   expenses.sort((a, b) => a.code.localeCompare(b.code, 'en'));

  //   return {
  //     financialYearId: financialYearId ?? null,
  //     fromDate: displayFrom.toISOString(),
  //     toDate: displayTo.toISOString(), // 👈 الآن سيظهر في الواجهة 31/12/2025 مثلاً
  //     revenues,
  //     expenses,
  //     totalRevenue,
  //     totalExpense,
  //     netProfit,
  //   };
  // }

  //---------------------------------------------//

  async getIncomeStatement(params: {
    hospitalId: number;
    financialYearId?: number;
    fromDate?: Date;
    toDate?: Date;
    costCenterId?: number;
  }): Promise<IncomeStatementDto> {
    const { hospitalId, costCenterId, financialYearId } = params;
    let { fromDate, toDate } = params;

    // نتأكد إن دليل الحسابات والمابات النظامية جاهزة
    await this.ensureDefaultAccounts(hospitalId);

    // لو عندنا سنة مالية ولم تُرسل تواريخ -> نستخدم حدود السنة
    if (financialYearId && (!fromDate || !toDate)) {
      const fy = await this.prisma.financialYear.findFirst({
        where: {
          id: financialYearId,
          hospitalId,
          deletedAt: null,
        },
      });

      if (fy) {
        if (!fromDate) fromDate = fy.startDate;
        if (!toDate) toDate = fy.endDate;
      }
    }

    // لو ما زال ما فيش تواريخ -> نستخدم سنة التقويم الحالية
    const now = new Date();
    if (!fromDate) {
      fromDate = new Date(now.getFullYear(), 0, 1);
    }
    if (!toDate) {
      toDate = new Date(now.getFullYear(), 11, 31);
    }

    // 👈 نطبع التواريخ (يوم فقط) + نستخدم [from, to+1) للفلترة
    const displayFrom = startOfDayUtc(fromDate);
    const displayTo = startOfDayUtc(toDate);
    const fromInclusive = displayFrom;
    const toExclusive = addDaysUtc(displayTo, 1); // بداية اليوم التالي

    const whereLines: Prisma.AccountingEntryLineWhereInput = {
      entry: {
        hospitalId,
        sourceModule: { not: AccountingSourceModule.CLOSING },
        entryDate: {
          gte: fromInclusive,
          lt: toExclusive,
        },
      },
      account: {
        type: {
          in: [
            AccountType.REVENUE,
            AccountType.EXPENSE,
            AccountType.CONTRA_REVENUE,
          ],
        },
      },
    };

    // فلتر بمركز التكلفة إذا تم تحديده
    if (costCenterId) {
      whereLines.costCenterId = costCenterId;
    }

    // 👈 نجيب كل سطور القيود لحسابات قائمة الدخل في الفترة
    const lines = await this.prisma.accountingEntryLine.findMany({
      where: whereLines,
      select: {
        accountId: true,
        debit: true,
        credit: true,
        account: {
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
          },
        },
      },
    });

    if (!lines.length) {
      return {
        financialYearId: financialYearId ?? null,
        fromDate: displayFrom.toISOString(),
        toDate: displayTo.toISOString(),
        revenues: [],
        expenses: [],
        totalRevenue: 0,
        totalExpense: 0,
        netProfit: 0,
      };
    }

    type Agg = {
      accountId: number;
      code: string;
      name: string;
      type: AccountType;
      debitTotal: FinancialDecimal;
      creditTotal: FinancialDecimal;
    };

    const aggMap = new Map<number, Agg>();

    // نجمع المدين/الدائن لكل حساب بدقة Money
    for (const line of lines) {
      const acc = line.account;
      if (!acc) continue;

      const debitDec = Money.decimal(line.debit ?? 0);
      const creditDec = Money.decimal(line.credit ?? 0);

      let agg = aggMap.get(acc.id);
      if (!agg) {
        agg = {
          accountId: acc.id,
          code: acc.code,
          name: acc.name,
          type: acc.type,
          debitTotal: Money.decimal(0),
          creditTotal: Money.decimal(0),
        };
        aggMap.set(acc.id, agg);
      }

      agg.debitTotal = Money.addDecimal(agg.debitTotal, debitDec);
      agg.creditTotal = Money.addDecimal(agg.creditTotal, creditDec);
    }

    const revenues: IncomeStatementRowDto[] = [];
    const expenses: IncomeStatementRowDto[] = [];
    let totalRevenueDec = Money.decimal(0);
    let totalExpenseDec = Money.decimal(0);

    for (const agg of aggMap.values()) {
      const { accountId, code, name, type } = agg;
      const debitDec = agg.debitTotal;
      const creditDec = agg.creditTotal;

      // 👈 منطق التصنيف: الإيرادات وحسابات الإيراد العكسية (CONTRA_REVENUE)
      const isRevenue =
        type === AccountType.REVENUE ||
        type === AccountType.CONTRA_REVENUE ||
        (type !== AccountType.EXPENSE && Boolean(code && code.startsWith('4')));

      const isExpense = type === AccountType.EXPENSE;

      // لو لأي سبب الحساب مش إيراد ولا مصروف نتجاهله
      if (!isRevenue && !isExpense) {
        continue;
      }

      const netDec = isRevenue
        ? Money.subtractDecimal(creditDec, debitDec)
        : Money.subtractDecimal(debitDec, creditDec);

      // تجاهل الحسابات اللي رصيدها صفر فعليًا
      if (Money.isZero(netDec)) continue;

      const row: IncomeStatementRowDto = {
        accountId,
        code,
        name,
        type,
        debit: Money.toDb(debitDec),
        credit: Money.toDb(creditDec),
        net: Money.toDb(netDec),
      };

      if (isRevenue) {
        revenues.push(row);
        totalRevenueDec = Money.addDecimal(totalRevenueDec, netDec);
      } else {
        expenses.push(row);
        totalExpenseDec = Money.addDecimal(totalExpenseDec, netDec);
      }
    }

    // إجماليات وصافي الربح بدقة Money
    const totalRevenue = Money.toDb(totalRevenueDec);
    const totalExpense = Money.toDb(totalExpenseDec);
    const netProfit = Money.toDb(
      Money.subtractDecimal(totalRevenueDec, totalExpenseDec),
    );

    // ترتيب حسب رقم الحساب لراحة العرض
    revenues.sort((a, b) => a.code.localeCompare(b.code, 'en'));
    expenses.sort((a, b) => a.code.localeCompare(b.code, 'en'));

    return {
      financialYearId: financialYearId ?? null,
      fromDate: displayFrom.toISOString(),
      toDate: displayTo.toISOString(), // 👈 الآن سيظهر في الواجهة 31/12/2025 مثلاً
      revenues,
      expenses,
      totalRevenue,
      totalExpense,
      netProfit,
    };
  }

  // 🔹 حساب صافي الربح / الخسارة حتى تاريخ معيّن (مع عزل السنة المالية عند تمريرها)
  private async calculateNetIncome(
    hospitalId: number,
    asOfDate: Date,
    financialYearId?: number,
  ): Promise<number> {
    const asOfStart = startOfDayUtc(asOfDate);
    const asOfExclusive = addDaysUtc(asOfStart, 1);

    const lines = await this.prisma.accountingEntryLine.findMany({
      where: {
        entry: {
          hospitalId,
          ...(financialYearId ? { financialYearId } : {}),
          entryDate: { lt: asOfExclusive },
        },
        account: {
          type: {
            in: [
              AccountType.REVENUE,
              AccountType.EXPENSE,
              AccountType.CONTRA_REVENUE,
            ],
          },
        },
      },
      select: {
        debit: true,
        credit: true,
        account: {
          select: { type: true },
        },
      },
    });

    let totalRevenueDec = Money.decimal(0);
    let totalExpensesDec = Money.decimal(0);

    for (const line of lines) {
      const debitDec = Money.decimal(line.debit ?? 0);
      const creditDec = Money.decimal(line.credit ?? 0);

      // الإيرادات وحسابات الإيراد العكسية (صافي الإيراد = دائن - مدين)
      if (
        line.account.type === AccountType.REVENUE ||
        line.account.type === AccountType.CONTRA_REVENUE
      ) {
        const balanceDec = Money.subtractDecimal(creditDec, debitDec);
        totalRevenueDec = Money.addDecimal(totalRevenueDec, balanceDec);
      }

      // المصروفات (رصيدها الطبيعي مدين = مدين - دائن)
      if (line.account.type === AccountType.EXPENSE) {
        const balanceDec = Money.subtractDecimal(debitDec, creditDec);
        totalExpensesDec = Money.addDecimal(totalExpensesDec, balanceDec);
      }
    }

    // صافي الربح = إجمالي الإيرادات - إجمالي المصروفات
    return Money.toDb(Money.subtractDecimal(totalRevenueDec, totalExpensesDec));
  }

  /**
   * إحضار الميزانية العمومية حتى تاريخ معيّن
   */
  async getBalanceSheet(hospitalId: number, asOfDate: Date) {
    // 👈 نعتبر asOfDate كـ يوم فقط (بدون ساعة)
    const asOfStart = startOfDayUtc(asOfDate);
    const asOfExclusive = addDaysUtc(asOfStart, 1); // بداية اليوم التالي

    // 🔹 أولاً: تحديد السنة المالية التي يغطيها هذا التاريخ
    const fy = await this.prisma.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        // نبحث عن سنة يكون تاريخ الميزانية بين بدايتها ونهايتها
        startDate: { lte: asOfStart },
        endDate: { gte: asOfStart },
      },
    });

    if (!fy) {
      throw new BadRequestException(
        'لا توجد سنة مالية تغطي التاريخ المحدد في الميزانية العمومية.',
      );
    }

    // 🔹 ثانياً: نجمع القيود فقط داخل نفس السنة المالية
    const lines = await this.prisma.accountingEntryLine.findMany({
      where: {
        entry: {
          hospitalId,
          financialYearId: fy.id, // ✅ عزل على مستوى السنة المالية
          entryDate: { lt: asOfExclusive }, // ⬅️ كل ما قبل اليوم التالي
        },
      },
      select: {
        debit: true,
        credit: true,
        account: {
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
          },
        },
      },
    });

    type Agg = {
      accountId: number;
      code: string;
      name: string;
      type: AccountType;
      debitTotal: FinancialDecimal;
      creditTotal: FinancialDecimal;
    };

    const map = new Map<number, Agg>();

    for (const line of lines) {
      const acc = line.account;
      if (!acc) continue;

      const debitDec = Money.decimal(line.debit ?? 0);
      const creditDec = Money.decimal(line.credit ?? 0);

      let agg = map.get(acc.id);
      if (!agg) {
        agg = {
          accountId: acc.id,
          code: acc.code,
          name: acc.name,
          type: acc.type,
          debitTotal: Money.decimal(0),
          creditTotal: Money.decimal(0),
        };
        map.set(acc.id, agg);
      }

      agg.debitTotal = Money.addDecimal(agg.debitTotal, debitDec);
      agg.creditTotal = Money.addDecimal(agg.creditTotal, creditDec);
    }

    const assetAccounts: any[] = [];
    const liabilityAccounts: any[] = [];
    const equityAccounts: any[] = [];

    let assetsTotalDec = Money.decimal(0);
    let liabilitiesTotalDec = Money.decimal(0);
    let equityTotalDec = Money.decimal(0);

    for (const agg of map.values()) {
      // نفس منطق ميزان المراجعة: الرصيد = مدين - دائن
      const balanceDec = Money.subtractDecimal(agg.debitTotal, agg.creditTotal);

      // نتجاهل الحسابات التي ليس لها رصيد فعلي
      if (Money.isZero(balanceDec)) continue;

      const base = {
        accountId: agg.accountId,
        code: agg.code,
        name: agg.name,
        type: agg.type,
        balance: Money.toDb(balanceDec),
      };

      // الأصول (مع الأصول السالبة إن وجدت)
      if (
        agg.type === AccountType.ASSET ||
        agg.type === AccountType.CONTRA_ASSET
      ) {
        assetAccounts.push(base);
        assetsTotalDec = Money.addDecimal(assetsTotalDec, balanceDec);
        continue;
      }

      // الالتزامات
      if (agg.type === AccountType.LIABILITY) {
        liabilityAccounts.push(base);
        liabilitiesTotalDec = Money.addDecimal(liabilitiesTotalDec, balanceDec);
        continue;
      }

      // حقوق الملكية (بدون الإيرادات/المصروفات)
      if (agg.type === AccountType.EQUITY) {
        equityAccounts.push(base);
        equityTotalDec = Money.addDecimal(equityTotalDec, balanceDec);
        continue;
      }

      // حسابات قائمة الدخل (REVENUE / EXPENSE / CONTRA_REVENUE)
      // لا نعرضها في الميزانية، تدخل في صافي الربح فقط
    }

    // 1) حساب صافي الربح / الخسارة المتراكم حتى هذا التاريخ داخل نفس السنة المالية
    const netIncome = await this.calculateNetIncome(
      hospitalId,
      asOfStart,
      fy.id,
    );
    const netIncomeDec = Money.decimal(netIncome);

    // 2) إضافة صافي الربح كحساب افتراضي ضمن حقوق الملكية
    let equityTotalWithNetIncomeDec = equityTotalDec;

    if (!Money.isZero(netIncomeDec)) {
      // في نظامنا: الرصيد الدائن يظهر بالسالب (مثل رأس المال)
      const niBalanceForEquityDec = Money.subtractDecimal(0, netIncomeDec);

      equityAccounts.push({
        accountId: 0, // حساب افتراضي للعرض فقط
        code: 'P&L',
        name:
          netIncome >= 0
            ? 'صافي الربح المتراكم حتى التاريخ'
            : 'صافي الخسارة المتراكمة حتى التاريخ',
        type: AccountType.EQUITY,
        balance: Money.toDb(niBalanceForEquityDec),
      });

      equityTotalWithNetIncomeDec = Money.addDecimal(
        equityTotalWithNetIncomeDec,
        niBalanceForEquityDec,
      );
    }

    // 3) إجمالي الالتزامات + حقوق الملكية (بالقيمة المطلقة لحقوق الملكية)
    const liabilitiesAndEquityDec = Money.subtractDecimal(
      Money.subtractDecimal(0, liabilitiesTotalDec),
      equityTotalWithNetIncomeDec,
    );

    const assetsTotal = Money.toDb(assetsTotalDec);
    const liabilitiesTotal = Money.toDb(liabilitiesTotalDec);
    const equityTotalWithNetIncome = Money.toDb(equityTotalWithNetIncomeDec);
    const liabilitiesAndEquity = Money.toDb(liabilitiesAndEquityDec);
    const difference = Money.toDb(
      Money.subtractDecimal(assetsTotalDec, liabilitiesAndEquityDec),
    );

    return {
      asOfDate: asOfStart,
      assets: {
        total: assetsTotal,
        accounts: assetAccounts,
      },
      liabilities: {
        total: liabilitiesTotal,
        accounts: liabilityAccounts,
      },
      equity: {
        total: equityTotalWithNetIncome,
        accounts: equityAccounts,
      },
      totals: {
        assets: assetsTotal,
        liabilitiesAndEquity,
        difference,
      },
    };
  }

  // ✅ دالة مساعدة: التأكد من وجود سنة مالية مفتوحة لهذا التاريخ
  private async ensureOpenFinancialYear(
    hospitalId: number,
    entryDate: Date,
    tx?: Prisma.TransactionClient,
  ) {
    const db = this.db(tx);
    const target = startOfDayUtc(entryDate);

    let year = await db.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        status: FinancialYearStatus.OPEN,
        isCurrent: true,
        startDate: { lte: target },
        endDate: { gte: target },
      },
    });

    if (!year && this.isShadowLedgerEnabled()) {
      if (tx) {
        await ensureShadowCalendarYearAndPeriods(tx, hospitalId, target);
      } else {
        await this.prisma.$transaction((trx) =>
          ensureShadowCalendarYearAndPeriods(trx, hospitalId, target),
        );
      }
      year = await db.financialYear.findFirst({
        where: {
          hospitalId,
          deletedAt: null,
          status: FinancialYearStatus.OPEN,
          isCurrent: true,
          startDate: { lte: target },
          endDate: { gte: target },
        },
      });
    }

    if (!year)
      throw new BadRequestException(
        'لا توجد سنة مالية حالية مفتوحة تشمل هذا التاريخ.',
      );
    return year;
  }

  private async ensureOpenFinancialPeriod(
    hospitalId: number,
    entryDate: Date,
    tx?: Prisma.TransactionClient,
  ) {
    const db = this.db(tx);
    const target = startOfDayUtc(entryDate);

    const financialYear = await this.ensureOpenFinancialYear(
      hospitalId,
      entryDate,
      tx,
    );

    const period = await db.financialPeriod.findFirst({
      where: {
        financialYearId: financialYear.id,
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

    return { financialYear, period };
  }

  // ✅ دالة مساعدة: جلب حساب الموردين الدائنين
  private async getSuppliersApAccount(hospitalId: number) {
    const ap = await this.prisma.account.findFirst({
      where: { hospitalId, code: '2100-SUPPLIERS' },
    });

    if (!ap) {
      throw new Error(
        'حساب الموردين الدائنين (2100-SUPPLIERS) غير موجود في دليل الحسابات.',
      );
    }

    return ap;
  }

  // ✅ دالة مساعدة: حساب ضريبة المدخلات (اختياري)
  private async getVatInputAccount(hospitalId: number) {
    const vat = await this.prisma.account.findFirst({
      where: { hospitalId, code: '1570-VAT-INPUT' },
    });
    // ممكن يكون غير موجود لو لسه ما فعّلت ضريبة، فنرجع null
    return vat;
  }

  // ✅ دالة مساعدة: حساب مشتريات افتراضي لو سطر الفاتورة بدون حساب
  private async getDefaultPurchasesExpenseAccount(hospitalId: number) {
    const acc = await this.prisma.account.findFirst({
      where: { hospitalId, code: '5000-PURCHASES' },
    });

    if (!acc) {
      throw new Error(
        'حساب مشتريات افتراضي (5000-PURCHASES) غير موجود في دليل الحسابات.',
      );
    }

    return acc;
  }

  // ✅ دالة مساعدة: تحديد حساب الكاش/البنك بناءً على طريقة الدفع
  private async resolveCashOrBankAccountForSupplierPayment(
    hospitalId: number,
    method: PaymentMethod,
  ) {
    let code: string;

    switch (method) {
      case PaymentMethod.CASH:
        code = '1100-CASH';
        break;
      case PaymentMethod.CARD:
      case PaymentMethod.TRANSFER:
        code = '1110-BANK';
        break;
      case PaymentMethod.OTHER:
      case PaymentMethod.INSURANCE:
      default:
        // تقدر تغيّر هذا لاحقًا حسب تصميمك
        code = '1110-BANK';
        break;
    }

    const acc = await this.prisma.account.findFirst({
      where: { hospitalId, code },
    });

    if (!acc) {
      throw new Error(
        `لم يتم العثور على حساب نقدية/بنك للكود (${code}) في دليل الحسابات.`,
      );
    }

    return acc;
  }

  // قيّد لفاتورة مورد:
  // Debit: مصروف / مخزون (من بنود الفاتورة)
  // Debit: VAT Input (إن وجد)
  // Credit: حساب المورد (Accounts Payable - Suppliers)
  // قيّد لفاتورة مورد:
  // Debit: مصروف / مخزون (من بنود الفاتورة) بعد الخصم
  // Debit: VAT Input (إن وجدت)
  // Credit: حساب الموردين (Accounts Payable - Suppliers)
  async recordPurchaseInvoiceEntry(params: {
    purchaseInvoiceId: number;
    hospitalId: number;
    userId: number;
    tx?: Prisma.TransactionClient;
  }) {
    const { purchaseInvoiceId, hospitalId, userId, tx } = params;
    const db = this.db(tx);

    const inv = await db.purchaseInvoice.findFirst({
      where: { id: purchaseInvoiceId, hospitalId },
      include: {
        supplier: true,
        lines: {
          orderBy: { id: 'asc' },
          include: { product: { include: { category: true } } },
        },
      },
    });
    if (!inv) return;

    if (inv.status === 'DRAFT' || inv.status === 'CANCELLED') {
      return;
    }

    const rawEntryDate = inv.invoiceDate;
    const entryDate = startOfDayUtc(rawEntryDate);

    const { financialYear, period } = await this.ensureOpenFinancialPeriod(
      hospitalId,
      entryDate,
      tx,
    );

    // ✅ حساب الموردين (AP): يدعم الربط النظامي PAYABLE_SUPPLIERS أو الكود الافتراضي
    const mappedPayable = await db.systemAccountMapping.findFirst({
      where: {
        hospitalId,
        key: SystemAccountKey.PAYABLE_SUPPLIERS,
        isActive: true,
        account: { hospitalId, isActive: true, type: 'LIABILITY' },
      },
      include: { account: true },
    });
    const apAccount =
      mappedPayable?.account ??
      (await db.account.findFirst({
        where: {
          hospitalId,
          code: ACCOUNT_CODES.AP_SUPPLIERS,
          isActive: true,
          type: 'LIABILITY',
        },
      }));
    if (!apAccount || apAccount.type !== 'LIABILITY' || !apAccount.isActive) {
      throw new BadRequestException(
        `حساب الموردين (${ACCOUNT_CODES.AP_SUPPLIERS}) غير موجود.`,
      );
    }

    // ✅ VAT Input (Asset)
    const vatAmount = Money.toDbString(inv.vatAmount ?? 0);
    const vatAccount = Money.isPositive(vatAmount)
      ? await db.account.findFirst({
          where: {
            hospitalId,
            code: ACCOUNT_CODES.VAT_INPUT,
            isActive: true,
            type: 'ASSET',
          },
        })
      : null;

    // ✅ Accounts fallback
    const defaultExpense = await db.account.findFirst({
      where: { hospitalId, code: '500200', isActive: true }, // مصروف أدوية
      select: { id: true },
    });

    // ✅ تجميع البنود حسب الحساب (مصروف/مخزون) بدقة Money
    const postingMap = new Map<number, string>();

    for (const line of inv.lines) {
      const lineTotal = Money.toDbString(line.totalAmount ?? 0);
      if (!Money.isPositive(lineTotal)) continue;
      let accountId: number | null = null;
      if (line.expenseAccountId) {
        const selected = await db.account.findFirst({
          where: {
            id: line.expenseAccountId,
            hospitalId,
            isActive: true,
            ...(line.productId ? { type: 'ASSET' as const } : {}),
          },
        });
        if (!selected)
          throw new BadRequestException(
            'حساب بند الشراء غير صالح أو لا يطابق طبيعة المخزون',
          );
        accountId = selected.id;
      } else if (line.productId) {
        if (!line.product || line.product.hospitalId !== hospitalId)
          throw new BadRequestException('المنتج خارج نطاق المؤسسة');
        const categoryAccount = line.product.category?.inventoryAccountId
          ? await db.account.findFirst({
              where: {
                id: line.product.category.inventoryAccountId,
                hospitalId,
                isActive: true,
              },
            })
          : null;
        if (
          line.product.category?.inventoryAccountId &&
          (!categoryAccount || categoryAccount.type !== 'ASSET')
        ) {
          throw new BadRequestException('حساب مخزون التصنيف غير صالح');
        }
        accountId = (
          categoryAccount ??
          (await mappedAccount(db, hospitalId, inventoryKey(line.product.type)))
        ).id;
      } else accountId = defaultExpense?.id ?? null;

      if (!accountId) {
        throw new BadRequestException(
          'يوجد بند في فاتورة الشراء بدون حساب (ولا يوجد حسابات افتراضية جاهزة).',
        );
      }

      postingMap.set(
        accountId,
        Money.toDbString(
          Money.sumPosted(postingMap.get(accountId) ?? '0.000', lineTotal),
        ),
      );
    }

    if (!postingMap.size) return;

    const entries = Array.from(postingMap.entries());
    const grossTotal = Money.toDbString(
      Money.sumPosted(...entries.map(([, amount]) => amount)),
    );
    const discount = Money.toDbString(inv.discountAmount ?? 0);

    if (!Money.isPositive(grossTotal)) return;
    if (Money.isNegative(discount) || Money.decimal(discount).gt(grossTotal)) {
      throw new BadRequestException(
        'قيمة الخصم غير منطقية مقارنة بإجمالي البنود.',
      );
    }

    // ✅ توزيع الخصم تناسبيًا بدقة Money.allocate
    const allocations = Money.isPositive(discount)
      ? Money.allocate(
          discount,
          entries.map(([, amount]) => amount),
        )
      : entries.map(() => Money.decimal(0));

    const net = Money.toDbString(
      inv.netAmount ??
        Money.sumPosted(Money.subtractDecimal(grossTotal, discount), vatAmount),
    );

    const linesCreate: {
      accountId: number;
      debit: string;
      credit: string;
      description?: string;
    }[] = [];

    // ✅ مصروف/مخزون بعد الخصم
    for (let i = 0; i < entries.length; i++) {
      const [accountId, amount] = entries[i];
      const debit = Money.toDbString(
        Money.subtractDecimal(amount, allocations[i]),
      );
      if (!Money.isPositive(debit)) continue;

      linesCreate.push({
        accountId,
        debit,
        credit: '0.000',
        description: 'إثبات مشتريات/مخزون (بعد الخصم)',
      });
    }

    // ✅ VAT Input
    if (Money.isPositive(vatAmount)) {
      if (vatAccount) {
        linesCreate.push({
          accountId: vatAccount.id,
          debit: vatAmount,
          credit: '0.000',
          description: 'ضريبة مدخلات (VAT Input)',
        });
      } else if (linesCreate.length) {
        linesCreate[0].debit = Money.toDbString(
          Money.sumPosted(linesCreate[0].debit, vatAmount),
        );
      }
    }

    // ✅ المورد (دائن)
    linesCreate.push({
      accountId: apAccount.id,
      debit: '0.000',
      credit: net,
      description: 'إثبات دائنون الموردين',
    });

    // ✅ تحقق التوازن بدقة Money
    const totalDebit = Money.toDbString(
      Money.sumPosted(...linesCreate.map((l) => l.debit)),
    );
    const totalCredit = Money.toDbString(
      Money.sumPosted(...linesCreate.map((l) => l.credit)),
    );

    if (!Money.eq(totalDebit, totalCredit)) {
      throw new BadRequestException(
        `قيد فاتورة الشراء غير متوازن (Debit=${totalDebit}, Credit=${totalCredit}).`,
      );
    }

    const sourceModule = AccountingSourceModule.INVENTORY;

    let entryId: number | null = null;

    if (inv.accountingEntryId) {
      const linked = await db.accountingEntry.findFirst({
        where: { id: inv.accountingEntryId, hospitalId },
        select: { id: true },
      });
      if (linked) entryId = linked.id;
    }

    if (!entryId) {
      const existing = await db.accountingEntry.findFirst({
        where: { hospitalId, sourceModule, sourceId: inv.id },
        select: { id: true },
      });
      if (existing) entryId = existing.id;
    }

    const desc = `فاتورة شراء رقم ${inv.invoiceNumber ?? inv.id} للمورد ${
      inv.supplier?.name ?? ''
    }`.trim();

    if (entryId) {
      if (
        await db.purchaseReturn.count({
          where: {
            hospitalId,
            purchaseInvoiceId: inv.id,
            status: { not: 'CANCELLED' },
          },
        })
      )
        throw new BadRequestException('لا يعاد ترحيل أصل مرتبط بمردودات');
      await this.validateEntryModification(entryId, hospitalId, tx);
      await db.accountingEntry.update({
        where: { id: entryId },
        data: {
          financialYearId: financialYear.id,
          financialPeriodId: period.id,
          entryDate,
          description: desc,
          sourceModule,
          sourceId: inv.id,
          createdById: userId,
        },
      });

      await db.accountingEntryLine.deleteMany({ where: { entryId } });
    } else {
      const created = await db.accountingEntry.create({
        data: {
          hospitalId,
          financialYearId: financialYear.id,
          financialPeriodId: period.id,
          entryDate,
          description: desc,
          sourceModule,
          sourceId: inv.id,
          postingKey: `purchase-invoice:${hospitalId}:${inv.id}`,
          createdById: userId,
        },
        select: { id: true },
      });
      entryId = created.id;
    }

    await db.accountingEntryLine.createMany({
      data: linesCreate.map((l) => ({
        entryId: entryId,
        accountId: l.accountId,
        debit: l.debit,
        credit: l.credit,
        description: l.description ?? null,
      })),
    });

    if (inv.accountingEntryId !== entryId) {
      await db.purchaseInvoice.update({
        where: { id: inv.id },
        data: { accountingEntryId: entryId },
      });
    }
  }

  // قيّد لدفع مورد:
  // Debit: حساب المورد
  // Credit: Cash/Bank حسب method
  // قيّد لدفع مورد:
  // Debit: حساب الموردين
  // Credit: Cash/Bank حسب method
  async recordSupplierPaymentEntry(params: {
    supplierPaymentId: number;
    hospitalId: number;
    userId: number;
    tx?: Prisma.TransactionClient;
  }) {
    const { supplierPaymentId, hospitalId, userId, tx } = params;
    const db = this.db(tx);

    const pay = await db.supplierPayment.findFirst({
      where: { id: supplierPaymentId, hospitalId },
      include: { supplier: true, purchaseInvoice: true },
    });
    if (!pay) return;

    const rawEntryDate = pay.paidAt ?? new Date();
    const entryDate = startOfDayUtc(rawEntryDate);

    const { financialYear, period } = await this.ensureOpenFinancialPeriod(
      hospitalId,
      entryDate,
      tx,
    );

    const apAccount = await db.account.findFirst({
      where: { hospitalId, code: ACCOUNT_CODES.AP_SUPPLIERS },
    });
    if (!apAccount) {
      throw new BadRequestException(
        `حساب الموردين (${ACCOUNT_CODES.AP_SUPPLIERS}) غير موجود.`,
      );
    }

    const cashOrBankKey =
      pay.method === PaymentMethod.CASH
        ? SystemAccountKey.CASH_MAIN
        : SystemAccountKey.BANK_MAIN;

    const cashOrBankAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      cashOrBankKey,
      tx,
    );

    const amountDec = Money.decimal(pay.amount ?? 0);
    if (!amountDec.gt(0)) return;
    const amountDb = Money.toDbString(amountDec);

    const sourceModule = AccountingSourceModule.SUPPLIER_PAYMENT;
    const postingKey = `supplier-payment:${hospitalId}:${pay.id}`;

    let entryId: number | null = null;

    if (pay.accountingEntryId) {
      const linked = await db.accountingEntry.findFirst({
        where: { id: pay.accountingEntryId, hospitalId },
        select: { id: true },
      });
      if (linked) entryId = linked.id;
    }

    if (!entryId) {
      const existingByKey = await db.accountingEntry.findUnique({
        where: { postingKey },
        select: { id: true, hospitalId: true },
      });
      if (existingByKey && existingByKey.hospitalId === hospitalId) {
        entryId = existingByKey.id;
      }
    }

    if (!entryId) {
      const existingNew = await db.accountingEntry.findFirst({
        where: { hospitalId, sourceModule, sourceId: pay.id },
        select: { id: true },
      });
      if (existingNew) entryId = existingNew.id;
    }

    if (entryId) {
      if (pay.accountingEntryId !== entryId) {
        await db.supplierPayment.update({
          where: { id: pay.id },
          data: { accountingEntryId: entryId },
        });
      }
      return;
    }

    const desc = `سداد لمورد ${pay.supplier?.name ?? ''}${
      pay.purchaseInvoice
        ? ` عن فاتورة رقم ${
            pay.purchaseInvoice.invoiceNumber ?? pay.purchaseInvoice.id
          }`
        : ''
    }`.trim();

    const created = await db.accountingEntry.create({
      data: {
        hospitalId,
        postingKey,
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        entryDate,
        description: desc,
        sourceModule,
        sourceId: pay.id,
        createdById: userId,
      },
      select: { id: true },
    });
    entryId = created.id;

    await db.accountingEntryLine.createMany({
      data: [
        {
          entryId,
          accountId: apAccount.id,
          debit: amountDb,
          credit: '0.000',
          description: 'تسوية دائنون الموردين',
        },
        {
          entryId,
          accountId: cashOrBankAccount.id,
          debit: '0.000',
          credit: amountDb,
          description: 'سداد نقدي/بنكي للمورد',
        },
      ],
    });

    await db.supplierPayment.update({
      where: { id: pay.id },
      data: { accountingEntryId: entryId },
    });
  }

  async listEquityAccounts(hospitalId: number): Promise<AccountLite[]> {
    const accounts = await this.prisma.account.findMany({
      where: {
        hospitalId,
        type: AccountType.EQUITY,
      },
      orderBy: { code: 'asc' },
    });

    return accounts.map((a) => ({
      id: a.id,
      code: a.code,
      name: a.name,
    }));
  }

  // تقرير أعمار ذمم المرضى
  // تقرير أعمار ذمم المرضى
  async getPatientsReceivablesAging(hospitalId: number, asOf?: Date) {
    const asOfDate = asOf ?? new Date();

    // 1) فواتير المرضى التي حالتها مازالت مستحقة
    type AgingInvoiceRow = Prisma.InvoiceGetPayload<object> & {
      netAmount?: Prisma.Decimal | number | string | null;
      vatAmount?: Prisma.Decimal | number | string | null;
      invoiceDate?: Date | null;
    };
    const invoicesRaw: AgingInvoiceRow[] = await this.prisma.invoice.findMany({
      where: {
        hospitalId,
        status: {
          in: [InvoiceStatus.ISSUED, InvoiceStatus.PARTIALLY_PAID],
        },
      },
      orderBy: {
        createdAt: 'asc', // 👈 بدلنا invoiceDate بـ createdAt
      },
    });

    if (!invoicesRaw.length) {
      return {
        asOf: asOfDate.toISOString(),
        patients: [],
        grandTotals: {
          b0_30: 0,
          b31_60: 0,
          b61_90: 0,
          b91_120: 0,
          b121_plus: 0,
          total: 0,
        },
      };
    }

    // 2) جلب بيانات المرضى بالاعتماد على patientId
    const patientIds = Array.from(
      new Set(
        invoicesRaw
          .map((inv) => inv.patientId)
          .filter((id): id is number => !!id),
      ),
    );

    const patients = await this.prisma.patient.findMany({
      where: { id: { in: patientIds } },
      select: { id: true, fullName: true, mrn: true },
    });

    const patientMap = new Map<
      number,
      { id: number; fullName: string; mrn: string | null }
    >();

    for (const p of patients) {
      patientMap.set(p.id, {
        id: p.id,
        fullName: p.fullName,
        mrn: p.mrn ?? null,
      });
    }

    // 3) البَكِتات (الفترات الزمنية)
    type Buckets = {
      b0_30: number;
      b31_60: number;
      b61_90: number;
      b91_120: number;
      b121_plus: number;
      total: number;
    };

    function makeBuckets(): Buckets {
      return {
        b0_30: 0,
        b31_60: 0,
        b61_90: 0,
        b91_120: 0,
        b121_plus: 0,
        total: 0,
      };
    }

    const byPatient = new Map<
      number,
      {
        patientId: number;
        patientName: string;
        mrn: string | null;
        buckets: Buckets;
      }
    >();

    // 4) توزيع الأرصدة على فترات الأعمار
    for (const inv of invoicesRaw) {
      if (!inv.patientId) continue;
      const patientInfo = patientMap.get(inv.patientId);
      if (!patientInfo) continue;

      // صافي الفاتورة بدقة Money:
      const netDec =
        inv.netAmount != null
          ? Money.decimal(inv.netAmount)
          : Money.addDecimal(
              Money.subtractDecimal(
                inv.totalAmount ?? 0,
                inv.discountAmount ?? 0,
              ),
              inv.vatAmount ?? 0,
            );

      const paidDec = Money.decimal(inv.paidAmount ?? 0);
      const remainingDec = Money.subtractDecimal(netDec, paidDec);

      // لو ما فيش رصيد متبقي نتجاهل الفاتورة
      if (!remainingDec.gt(0)) continue;
      const remaining = Money.toDb(remainingDec);

      let holder = byPatient.get(patientInfo.id);
      if (!holder) {
        holder = {
          patientId: patientInfo.id,
          patientName: patientInfo.fullName,
          mrn: patientInfo.mrn,
          buckets: makeBuckets(),
        };
        byPatient.set(patientInfo.id, holder);
      }

      // تاريخ الفاتورة: نحاول نستخدم invoiceDate لو موجود، وإلا createdAt
      const invoiceDate: Date =
        inv.invoiceDate instanceof Date
          ? inv.invoiceDate
          : inv.createdAt instanceof Date
            ? inv.createdAt
            : new Date(inv.createdAt);

      const ageMs = asOfDate.getTime() - invoiceDate.getTime();
      let ageDays = Math.floor(ageMs / (1000 * 60 * 60 * 24));
      if (ageDays < 0) ageDays = 0;

      const b = holder.buckets;

      if (ageDays <= 30) {
        b.b0_30 = Money.add(b.b0_30, remaining);
      } else if (ageDays <= 60) {
        b.b31_60 = Money.add(b.b31_60, remaining);
      } else if (ageDays <= 90) {
        b.b61_90 = Money.add(b.b61_90, remaining);
      } else if (ageDays <= 120) {
        b.b91_120 = Money.add(b.b91_120, remaining);
      } else {
        b.b121_plus = Money.add(b.b121_plus, remaining);
      }

      b.total = Money.add(b.total, remaining);
    }

    const patientsAging = Array.from(byPatient.values())
      .filter((p) => p.buckets.total > 0)
      .map((p) => ({
        patientId: p.patientId,
        patientName: p.patientName,
        mrn: p.mrn,
        ...p.buckets,
      }))
      .sort((a, b) => b.total - a.total);

    const grand = patientsAging.reduce(
      (acc, p) => {
        acc.b0_30 = Money.add(acc.b0_30, p.b0_30);
        acc.b31_60 = Money.add(acc.b31_60, p.b31_60);
        acc.b61_90 = Money.add(acc.b61_90, p.b61_90);
        acc.b91_120 = Money.add(acc.b91_120, p.b91_120);
        acc.b121_plus = Money.add(acc.b121_plus, p.b121_plus);
        acc.total = Money.add(acc.total, p.total);
        return acc;
      },
      {
        b0_30: 0,
        b31_60: 0,
        b61_90: 0,
        b91_120: 0,
        b121_plus: 0,
        total: 0,
      },
    );

    return {
      asOf: asOfDate.toISOString(),
      patients: patientsAging,
      grandTotals: grand,
    };
  }

  async listJournalUsers(hospitalId: number): Promise<
    {
      id: number;
      fullName: string;
      username: string;
      isActive: boolean;
    }[]
  > {
    return this.prisma.user.findMany({
      where: { hospitalId },
      select: {
        id: true,
        fullName: true,
        username: true,
        isActive: true,
      },
      orderBy: [{ isActive: 'desc' }, { fullName: 'asc' }],
    });
  }

  async listJournalEntries(
    hospitalId: number,
    params: {
      from?: Date;
      to?: Date;
      sourceModule?: AccountingSourceModule;
      userId?: number;
      page: number;
      pageSize: number;
    },
  ): Promise<{ items: JournalEntrySummaryDto[]; total: number }> {
    const { from, to, sourceModule, userId, page, pageSize } = params;

    const where: Prisma.AccountingEntryWhereInput = {
      hospitalId,
    };

    if (from || to) {
      where.entryDate = {};
      if (from) where.entryDate.gte = from;
      if (to) where.entryDate.lte = to;
    }

    if (sourceModule) where.sourceModule = sourceModule;
    if (userId) where.createdById = userId;

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.accountingEntry.findMany({
        where,
        orderBy: { entryDate: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.accountingEntry.count({ where }),
    ]);

    if (!rows.length) {
      return { items: [], total };
    }

    const entryIds = rows.map((e) => e.id);

    const totalsByEntry = await this.prisma.accountingEntryLine.groupBy({
      by: ['entryId'],
      where: { entryId: { in: entryIds } },
      _sum: {
        debit: true,
        credit: true,
      },
    });

    const totalsMap = new Map<
      number,
      { totalDebit: number; totalCredit: number }
    >();
    for (const t of totalsByEntry) {
      totalsMap.set(t.entryId, {
        totalDebit: Money.toDb(t._sum.debit ?? 0),
        totalCredit: Money.toDb(t._sum.credit ?? 0),
      });
    }

    const createdByIds = Array.from(
      new Set(
        rows
          .map((e) => e.createdById)
          .filter((id): id is number => typeof id === 'number'),
      ),
    );

    let usersMap = new Map<number, string>();
    if (createdByIds.length) {
      const users = await this.prisma.user.findMany({
        where: { id: { in: createdByIds } },
        select: { id: true, fullName: true },
      });

      usersMap = new Map(users.map((u) => [u.id, u.fullName]));
    }

    const items: JournalEntrySummaryDto[] = rows.map((e) => {
      const totals = totalsMap.get(e.id) ?? { totalDebit: 0, totalCredit: 0 };

      const reference = e.sourceId ? `${e.sourceModule}-${e.sourceId}` : null;

      return {
        id: e.id,
        entryNo: this.formatEntryNumber(e),
        date: e.entryDate.toISOString(),
        description: e.description,
        sourceModule: e.sourceModule,
        reference,
        totalDebit: totals.totalDebit,
        totalCredit: totals.totalCredit,
        createdByName: e.createdById
          ? (usersMap.get(e.createdById) ?? 'System')
          : 'System',
      };
    });

    return { items, total };
  }

  async getJournalEntry(
    hospitalId: number,
    id: number,
  ): Promise<JournalEntryDetailDto> {
    const entry = await this.prisma.accountingEntry.findFirst({
      where: { id, hospitalId },
    });

    if (!entry) {
      throw new NotFoundException('هذا القيد غير موجود');
    }

    const linesRaw = await this.prisma.accountingEntryLine.findMany({
      where: { entryId: id },
      include: {
        account: {
          select: {
            id: true,
            code: true,
            name: true,
          },
        },
      },
      orderBy: { id: 'asc' },
    });

    const totalDebit = Money.sum(...linesRaw.map((l) => l.debit ?? 0));
    const totalCredit = Money.sum(...linesRaw.map((l) => l.credit ?? 0));

    const user =
      entry.createdById != null
        ? await this.prisma.user.findUnique({
            where: { id: entry.createdById },
            select: { fullName: true },
          })
        : null;

    const lines: JournalEntryLineDto[] = linesRaw.map((l, idx) => ({
      lineNo: idx + 1,
      accountId: l.accountId,
      accountCode: l.account?.code ?? '',
      accountName: l.account?.name ?? '',
      debit: Money.toDb(l.debit ?? 0),
      credit: Money.toDb(l.credit ?? 0),
      description: l.description,
    }));

    const reference = entry.sourceId
      ? `${entry.sourceModule}-${entry.sourceId}`
      : null;

    return {
      id: entry.id,
      entryNo: this.formatEntryNumber(entry),
      date: entry.entryDate.toISOString(),
      description: entry.description,
      sourceModule: entry.sourceModule,
      reference,
      totalDebit,
      totalCredit,
      createdByName: user?.fullName ?? 'System',
      lines,
    };
  }

  /**
   * 🛡️ حماية القيود المحاسبية
   * تتحقق مما إذا كان القيد قابلاً للتعديل أو الحذف
   */
  /**
   * 🛡️ حماية القيود المحاسبية
   * تتحقق مما إذا كان القيد قابلاً للتعديل أو الحذف
   */
  private async validateEntryModification(
    entryId: number,
    hospitalId: number,
    tx?: Prisma.TransactionClient,
  ) {
    const db = this.db(tx);

    // جلب القيد
    const entry = await db.accountingEntry.findFirst({
      where: { id: entryId, hospitalId },
    });

    if (!entry) {
      throw new NotFoundException('القيد المحاسبي غير موجود.');
    }

    // 1. التحقق من حالة السنة المالية (بشكل منفصل لأن العلاقة غير موجودة في السكيما)
    if (entry.financialYearId) {
      const year = await db.financialYear.findUnique({
        where: { id: entry.financialYearId },
      });

      if (year && year.status === FinancialYearStatus.CLOSED) {
        throw new BadRequestException(
          'لا يمكن تعديل أو حذف القيود في سنة مالية مغلقة.',
        );
      }
    }

    // 2. منع حذف القيود الآلية (المحمية)
    const protectedModules: AccountingSourceModule[] = [
      AccountingSourceModule.BILLING,
      AccountingSourceModule.PAYROLL,
      AccountingSourceModule.INVENTORY,
      AccountingSourceModule.CASHIER,
      AccountingSourceModule.SUPPLIER_PAYMENT,
      AccountingSourceModule.PROCUREMENT_GRN,
      AccountingSourceModule.PROCUREMENT_INV,
      AccountingSourceModule.CLOSING,
    ];

    if (protectedModules.includes(entry.sourceModule)) {
      throw new BadRequestException(
        `هذا القيد تم توليده آلياً بواسطة نظام (${entry.sourceModule})، لا يمكن حذفه يدوياً. يجب إلغاء المستند الأصلي لإجراء تسوية.`,
      );
    }

    return entry;
  }

  /**
   * حذف قيد محاسبي يدوي (يستدعى من الـ Controller)
   */
  async deleteManualEntry(hospitalId: number, entryId: number) {
    return this.prisma.$transaction(async (tx) => {
      // التحقق من الحماية داخلياً
      await this.validateEntryModification(entryId, hospitalId, tx);

      // حذف الأسطر
      await tx.accountingEntryLine.deleteMany({
        where: { entryId },
      });

      // حذف القيد الأساسي
      await tx.accountingEntry.delete({
        where: { id: entryId },
      });

      this.logger.log(
        `Manual Entry #${entryId} deleted in hospital ${hospitalId}`,
      );
      return { success: true };
    });
  }

  /**
   * 🛡️ التحقق الصارم: هل التاريخ يقع في فترة مالية مفتوحة؟
   * يرمي خطأ BadRequestException إذا كانت الفترة مغلقة أو غير موجودة.
   */
  async validateDateInOpenPeriod(hospitalId: number, date: Date) {
    // 1. تحديد بداية اليوم (لتجنب مشاكل التوقيت)
    const targetDate = startOfDayUtc(date);

    // 2. البحث عن الفترة التي تغطي هذا التاريخ
    let period = await this.prisma.financialPeriod.findFirst({
      where: {
        financialYear: {
          hospitalId,
          // نتأكد أن السنة نفسها ليست مؤرشفة أو محذوفة
          status: { not: 'ARCHIVED' },
        },
        monthStartDate: { lte: targetDate },
        monthEndDate: { gte: targetDate },
      },
      include: { financialYear: true },
    });

    // 2b. الأستاذ المحاسبي الظلّي التلقائي عند عدم ترخيص وحدة المحاسبة ACCOUNTS
    if (!period && this.isShadowLedgerEnabled()) {
      await this.ensureDefaultAccounts(hospitalId);
      await this.prisma.$transaction((tx) =>
        ensureShadowCalendarYearAndPeriods(tx, hospitalId, targetDate),
      );
      period = await this.prisma.financialPeriod.findFirst({
        where: {
          financialYear: {
            hospitalId,
            status: { not: 'ARCHIVED' },
          },
          monthStartDate: { lte: targetDate },
          monthEndDate: { gte: targetDate },
        },
        include: { financialYear: true },
      });
    }

    // 3. التحقق من الوجود
    if (!period) {
      throw new BadRequestException(
        `التاريخ ${date.toLocaleDateString()} لا يقع ضمن أي فترة مالية معرفة في النظام.`,
      );
    }

    // 4. التحقق من حالة السنة
    if (period.financialYear.status === 'CLOSED') {
      throw new BadRequestException(
        `لا يمكن إجراء عمليات في هذا التاريخ لأن السنة المالية (${period.financialYear.name}) مغلقة.`,
      );
    }

    // 5. التحقق من حالة الفترة (الشهر)
    if (!period.isOpen) {
      throw new BadRequestException(
        `الفترة المالية (${period.periodCode}) مغلقة. لا يمكن إجراء تغييرات مالية بأثر رجعي.`,
      );
    }

    // ✅ نجح التحقق، نرجع الفترة والسنة لاستخدامهم (مثل ربط القيد بهم)
    return { period, financialYear: period.financialYear };
  }

  async recordCreditNoteEntry(params: {
    creditNoteId: number;
    originalInvoiceId: number;
    hospitalId: number;
    userId: number;
    revenueSplit?: Record<SystemAccountKey, number>;
    prisma?: Prisma.TransactionClient;
  }) {
    const { creditNoteId, originalInvoiceId, hospitalId, userId, prisma } =
      params;
    const db = prisma ?? this.prisma;

    // 1. جلب الفاتورة الأصلية والمرتجع مع عزل المؤسسة
    const original = await db.invoice.findFirst({
      where: { id: originalInvoiceId, hospitalId },
    });
    const creditNote = await db.invoice.findFirst({
      where: { id: creditNoteId, hospitalId },
    });

    if (!original || !creditNote) {
      throw new NotFoundException(
        'بيانات الفاتورة الأصلية أو المرتجع غير موجودة.',
      );
    }

    const entryDate = new Date();
    const { fy, period } = await this.getOpenPeriodForDate(
      hospitalId,
      entryDate,
      prisma,
    );

    // 2. تحديد الحسابات (نفس حسابات الفاتورة لكن بعكس الإشارات)
    const arAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      SystemAccountKey.RECEIVABLE_PATIENTS,
      prisma,
    );

    // ✅ بناء سطور مردودات المبيعات بدقة Money
    const valDec = Money.decimal(creditNote.totalAmount);
    if (!valDec.gt(0)) {
      throw new BadRequestException(
        'مبلغ إشعار المرتجع يجب أن يكون أكبر من صفر.',
      );
    }
    const valDb = Money.toDbString(valDec);
    const linesToCreate: Prisma.AccountingEntryLineCreateWithoutEntryInput[] =
      [];

    try {
      const salesReturnsAcc = await this.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.SALES_RETURNS,
        prisma,
      );
      linesToCreate.push({
        account: { connect: { id: salesReturnsAcc.id } },
        debit: valDb,
        credit: '0.000',
        description: 'مردودات مبيعات (مرتجعات عامة)',
      });
    } catch {
      // Fallback in case the user hasn't successfully initialized the SALES_RETURNS mapping yet
      const defRev = await this.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.REVENUE_OUTPATIENT,
        prisma,
      );
      linesToCreate.push({
        account: { connect: { id: defRev.id } },
        debit: valDb,
        credit: '0.000',
        description: 'مردودات مبيعات (طوارئ)',
      });
    }

    // ✅ إضافة سطر الذمم (الدائن)
    linesToCreate.push({
      account: { connect: { id: arAccount.id } },
      debit: '0.000',
      credit: valDb,
      description: 'تخفيض مستحقات مريض - مرتجع',
    });

    await db.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        entryDate,
        sourceModule: AccountingSourceModule.BILLING,
        sourceId: creditNoteId,
        description: `فاتورة مرتجع رقم ${creditNote.id} (أصل: ${original.id})`,
        createdById: userId,
        lines: {
          create: linesToCreate,
        },
      },
    });
  }

  // ✅ [NEW] قيد مرتجع مشتريات (إلى المورد)
  async recordPurchaseReturnEntry(params: {
    purchaseReturnId: number;
    hospitalId: number;
    userId: number;
  }) {
    const ret = await this.prisma.purchaseReturn.findFirst({
      where: {
        id: params.purchaseReturnId,
        hospitalId: params.hospitalId,
        status: 'COMPLETED',
      },
      include: { accountingEntry: true },
    });
    if (
      !ret?.accountingEntry ||
      ret.accountingEntry.postingKey !==
        `purchase-return:${params.hospitalId}:${ret.id}`
    )
      throw new BadRequestException(
        'المرتجع يحتاج إكمالًا ذريًا ومطابقة؛لا ينشأ قيده منفردًا بعد نجاحه',
      );
    return ret.accountingEntry;
  }

  // ✅ [NEW] قيد استرداد نقدي لمريض (Refund Payment)
  async recordPatientRefundEntry(params: {
    refundAmount: number;
    method: 'CASH' | 'BANK'; // Could use PaymentMethod enum
    patientName: string;
    hospitalId: number;
    userId: number;
    referenceId?: string; // Refund ID or Payment ID
  }) {
    const {
      refundAmount,
      method,
      patientName,
      hospitalId,
      userId,
      referenceId,
    } = params;

    const entryDate = new Date();
    const { fy, period } = await this.getOpenPeriodForDate(
      hospitalId,
      entryDate,
    );

    // Debit: AR (Receivable Patients) - because creation of CN made AR Credit (negative asset). We debit it to zero it out.
    // Credit: Cash/Bank (Asset decreases)

    const arAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      SystemAccountKey.RECEIVABLE_PATIENTS,
    );

    const cashOrBankKey =
      method === 'CASH'
        ? SystemAccountKey.CASH_MAIN
        : SystemAccountKey.BANK_MAIN;
    const paymentAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      cashOrBankKey,
    );

    await this.prisma.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        entryDate,
        sourceModule: AccountingSourceModule.PATIENT_REFUND,
        sourceId: Number(referenceId) || null, // Assuming referenceId might be int
        description: `استرداد نقدي للمريض ${patientName}`,
        createdById: userId,
        lines: {
          create: [
            {
              accountId: arAccount.id,
              debit: refundAmount,
              credit: 0,
              description: 'إقفال رصيد دائن للمريض (استرداد)',
            },
            {
              accountId: paymentAccount.id,
              debit: 0,
              credit: refundAmount,
              description: 'صرف نقدية/بنك (استرداد)',
            },
          ],
        },
      },
    });
  }

  // ✅ [NEW] قيد مرتجع أدوية (داخلي للمخزون)
  // يستخدم عندما يرجع المريض الدواء للصيدلية ويعود للمخزون
  async recordPharmacyReturnEntry(params: {
    dispenseId?: number; // Optional link to dispense
    returnId?: number; // Optional link to return transaction
    items: { productId: number; cost: number; quantity: number }[];
    storeId?: number; // Warehouse ID
    hospitalId: number;
    userId: number;
  }) {
    const { items, hospitalId, userId, returnId } = params;

    if (!items.length) return;

    const entryDate = new Date();
    const { fy, period } = await this.getOpenPeriodForDate(
      hospitalId,
      entryDate,
    );

    // Accounts
    const inventoryAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      SystemAccountKey.INVENTORY_DRUGS,
    );
    const cogsAccount = await this.getSystemAccountOrThrow(
      hospitalId,
      SystemAccountKey.COGS_DRUGS,
    );

    const totalCost = items.reduce(
      (sum, item) => sum + item.cost * item.quantity,
      0,
    );

    // Debit: Inventory (Increase Asset)
    // Credit: COGS (Decrease Expense)

    await this.prisma.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        entryDate,
        sourceModule: AccountingSourceModule.INVENTORY, // Or PHARMACY
        sourceId: returnId ?? null,
        description: `مرتجع أدوية للمخزون`,
        createdById: userId,
        lines: {
          create: [
            {
              accountId: inventoryAccount.id,
              debit: totalCost,
              credit: 0,
              description: 'إرجاع مخزني - أدوية',
            },
            {
              accountId: cogsAccount.id,
              debit: 0,
              credit: totalCost,
              description: 'عكس تكلفة بضاعة مباعة',
            },
          ],
        },
      },
    });
  }

  // ✅ [NEW] قيد تسوية الجرد (Inventory Adjustment)
  async recordPharmacyAdjustmentEntry(params: {
    tx: Prisma.TransactionClient;
    hospitalId: number;
    userId: number;
    movementId: number;
    amount: string;
    inventoryAccountId?: number;
  }) {
    const { tx, hospitalId, userId, movementId, inventoryAccountId } = params;
    const amount = Money.decimal(params.amount);
    const { financialYear, period } = await financialPeriod(
      tx,
      hospitalId,
      new Date(),
    );
    if (amount.isZero()) return;
    const inventory = inventoryAccountId
      ? await tx.account.findFirst({
          where: { id: inventoryAccountId, hospitalId, isActive: true },
        })
      : await this.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.INVENTORY_DRUGS,
          tx,
        );
    const opposite = await this.getSystemAccountOrThrow(
      hospitalId,
      amount.gt(0)
        ? SystemAccountKey.INVENTORY_GAIN
        : SystemAccountKey.INVENTORY_LOSS,
      tx,
    );
    if (
      !inventory ||
      inventory.type !== 'ASSET' ||
      opposite.type !== (amount.gt(0) ? 'REVENUE' : 'EXPENSE')
    )
      throw new BadRequestException('حسابات تسوية المخزون غير صالحة');
    const value = Money.toDbString(amount.abs());
    await tx.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        entryDate: new Date(),
        createdById: userId,
        sourceModule: 'INVENTORY_ADJUSTMENT',
        sourceId: movementId,
        postingKey: `pharmacy-adjustment:${hospitalId}:${movementId}`,
        description: `تسوية مخزون الصيدلية #${movementId}`,
        lines: {
          create: [
            {
              accountId: inventory.id,
              debit: amount.gt(0) ? value : '0.000',
              credit: amount.lt(0) ? value : '0.000',
            },
            {
              accountId: opposite.id,
              debit: amount.lt(0) ? value : '0.000',
              credit: amount.gt(0) ? value : '0.000',
            },
          ],
        },
      },
    });
  }

  async recordInventoryAdjustmentEntry(params: {
    inventoryCountId: number;
    hospitalId: number;
    userId: number;
    varianceLines: { productId: number; amount: string }[];
    tx: Prisma.TransactionClient;
  }) {
    const { tx, hospitalId, userId, inventoryCountId, varianceLines } = params;
    const { financialYear, period } = await financialPeriod(
      tx,
      hospitalId,
      new Date(),
    );
    const lines: { accountId: number; debit: string; credit: string }[] = [];
    for (const item of varianceLines) {
      const amount = Money.decimal(item.amount);
      if (amount.isZero()) continue;
      const product = await tx.product.findFirst({
        where: { id: item.productId, hospitalId },
        include: { category: true },
      });
      if (!product) throw new BadRequestException('الصنف خارج المؤسسة');
      const inventory = product.category?.inventoryAccountId
        ? await tx.account.findFirst({
            where: {
              id: product.category.inventoryAccountId,
              hospitalId,
              isActive: true,
            },
          })
        : await mappedAccount(tx, hospitalId, inventoryKey(product.type));
      const opposite = await mappedAccount(
        tx,
        hospitalId,
        amount.gt(0) ? 'INVENTORY_GAIN' : 'INVENTORY_LOSS',
      );
      if (
        !inventory ||
        inventory.type !== 'ASSET' ||
        opposite.type !== (amount.gt(0) ? 'REVENUE' : 'EXPENSE')
      )
        throw new BadRequestException('تصنيف حسابات فروق الجرد غير صالح');
      const value = Money.toDbString(amount.abs());
      lines.push(
        {
          accountId: inventory.id,
          debit: amount.gt(0) ? value : '0.000',
          credit: amount.lt(0) ? value : '0.000',
        },
        {
          accountId: opposite.id,
          debit: amount.lt(0) ? value : '0.000',
          credit: amount.gt(0) ? value : '0.000',
        },
      );
    }
    if (!lines.length) return;
    await tx.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: financialYear.id,
        financialPeriodId: period.id,
        entryDate: new Date(),
        sourceModule: 'INVENTORY_ADJUSTMENT',
        sourceId: inventoryCountId,
        postingKey: `inventory-count:${hospitalId}:${inventoryCountId}`,
        createdById: userId,
        description: `قيد فروق الجرد #${inventoryCountId}`,
        lines: { create: lines },
        inventoryCount: { connect: { id: inventoryCountId } },
      },
    });
  }

  /**
   * ✅ إنشاء قيد عكسي (Reversal Entry) لتصحيح قيد خاطئ دون حذفه
   * هذا يتوافق مع المعايير المحاسبية (GAAP/IFRS)
   */
  async reverseEntry(
    hospitalId: number,
    originalEntryId: number,
    userId: number,
    reason: string,
    prismaTx?: Prisma.TransactionClient,
  ) {
    const db = prismaTx || this.prisma;

    // 1. جلب القيد الأصلي
    const originalEntry = await db.accountingEntry.findFirst({
      where: { id: originalEntryId, hospitalId },
      include: { lines: true },
    });

    if (!originalEntry) {
      throw new NotFoundException('القيد المحاسبي غير موجود.');
    }
    if (
      originalEntry.postingKey &&
      [
        'deposit:',
        'claim-receipt:',
        'claim-refund:',
        'adjustment:',
        'refund:',
        'payment:',
        'session-close:',
        'purchase-return:',
        'payroll-run:',
        'insurance-claim-settlement:',
        'insurance-settlement-refund:',
        'gateway-clearing-fee:',
        'gateway-clearing-fee-settlement:',
      ].some((prefix) => originalEntry.postingKey!.startsWith(prefix))
    )
      throw new BadRequestException(
        'قيد التسوية المعتمدة محمي؛ يلزم طلب تصحيح مستقل بدل عكسه يدويًا',
      );
    if (originalEntry.sourceModule === 'INVENTORY') {
      const purchase = await db.purchaseInvoice.findFirst({
        where: { hospitalId, accountingEntryId: originalEntry.id },
      });
      if (purchase) {
        if (!prismaTx)
          throw new BadRequestException(
            'عكس فاتورة الشراء يتطلب مسار الإلغاء الذري الموثق',
          );
        await db.$queryRaw`SELECT id FROM "PurchaseInvoice" WHERE id=${purchase.id} AND "hospitalId"=${hospitalId} FOR UPDATE`;
        if (
          await db.purchaseReturn.count({
            where: {
              hospitalId,
              purchaseInvoiceId: purchase.id,
              status: { not: 'CANCELLED' },
            },
          })
        )
          throw new BadRequestException('لا يعكس أصل شراء مرتبط بمردودات');
      }
    }
    if (
      originalEntry.postingKey?.startsWith('invoice:') &&
      originalEntry.sourceId &&
      ((await db.insuranceSettlementAllocation.count({
        where: {
          invoiceId: originalEntry.sourceId,
          settlement: { hospitalId },
        },
      })) ||
        (await db.claimReceipt.count({
          where: {
            hospitalId,
            claim: { hospitalId, invoiceId: originalEntry.sourceId },
          },
        })))
    )
      throw new BadRequestException(
        'تم تحصيل ذمة التأمين؛ يلزم تصحيح موثق قبل عكس قيد الفاتورة',
      );
    if (
      originalEntry.postingKey?.startsWith('invoice:') &&
      originalEntry.sourceId &&
      (await db.invoiceAdjustment.count({
        where: {
          hospitalId,
          invoiceId: originalEntry.sourceId,
          status: { in: ['PENDING', 'POSTED'] },
        },
      }))
    )
      throw new BadRequestException(
        'الفاتورة لها تسويات؛ لا يمكن عكس قيدها عبر المسار اليدوي',
      );

    // 2. التحقق هل تم عكسه مسبقاً؟
    const alreadyReversed = await db.accountingEntry.findFirst({
      where: {
        sourceModule: AccountingSourceModule.JOURNAL_REVERSAL,
        sourceId: originalEntryId,
      },
    });

    if (alreadyReversed) {
      throw new BadRequestException('تم عكس هذا القيد مسبقاً.');
    }

    // سنستخدم تاريخ اليوم
    const entryDate = new Date();
    const targetDate = startOfDayUtc(entryDate);

    // محاولة جلب السنة والفترة المفتوحة
    let fy = await db.financialYear.findFirst({
      where: {
        hospitalId,
        deletedAt: null,
        status: FinancialYearStatus.OPEN,
        startDate: { lte: targetDate },
        endDate: { gte: targetDate },
      },
    });

    if (!fy && this.isShadowLedgerEnabled()) {
      if (prismaTx) {
        await ensureShadowCalendarYearAndPeriods(
          prismaTx,
          hospitalId,
          targetDate,
        );
      } else {
        await this.prisma.$transaction((trx) =>
          ensureShadowCalendarYearAndPeriods(trx, hospitalId, targetDate),
        );
      }
      fy = await db.financialYear.findFirst({
        where: {
          hospitalId,
          deletedAt: null,
          status: FinancialYearStatus.OPEN,
          startDate: { lte: targetDate },
          endDate: { gte: targetDate },
        },
      });
    }

    if (!fy)
      throw new BadRequestException('لا توجد سنة مالية مفتوحة لهذا التاريخ.');

    const period = await db.financialPeriod.findFirst({
      where: {
        financialYearId: fy.id,
        deletedAt: null,
        isOpen: true,
        monthStartDate: { lte: targetDate },
        monthEndDate: { gte: targetDate },
      },
    });

    if (!period)
      throw new BadRequestException('الفترة المالية مغلقة أو غير موجودة.');

    // 3. إنشاء قيد العكس
    // نعكس المدين والدائن: Debit -> Credit, Credit -> Debit
    const reversalLines = originalEntry.lines.map((line) => ({
      accountId: line.accountId,
      costCenterId: line.costCenterId,
      debit: line.credit, // Swap
      credit: line.debit, // Swap
      description: `عكس القيد #${originalEntry.id} - ${reason}`,
    }));

    const reversalEntry = await db.accountingEntry.create({
      data: {
        hospitalId,
        entryDate,
        description: `قيد عكسي للقيد #${originalEntry.id}: ${originalEntry.description} - سبب العكس: ${reason}`,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        sourceModule: AccountingSourceModule.JOURNAL_REVERSAL,
        sourceId: originalEntry.id, // ربط بالقيد الأصلي
        createdById: userId,
        lines: {
          create: reversalLines,
        },
      },
    });

    this.logger.log(
      `Reversed entry #${originalEntryId} with new entry #${reversalEntry.id}`,
    );
    return reversalEntry;
  }

  // ✅ [NEW] قيد أذونات الصرف والقبض
  async recordVoucherEntry(params: {
    voucherId: number;
    hospitalId: number;
    userId: number;
    prisma?: Prisma.TransactionClient;
  }) {
    const { voucherId, hospitalId, userId, prisma } = params;
    const db = prisma ?? this.prisma;

    const voucher = await db.voucher.findFirst({
      where: { id: voucherId, hospitalId },
      include: { account: true, cashAccount: true },
    });
    if (!voucher) {
      throw new NotFoundException('إذن الصرف/القبض غير موجود في هذه المؤسسة.');
    }

    const entryDate = voucher.date;
    const { fy, period } = await this.getOpenPeriodForDate(
      hospitalId,
      entryDate,
      prisma,
    );

    const valDec = Money.decimal(voucher.amount);
    if (!valDec.gt(0)) {
      throw new BadRequestException('مبلغ الإذن يجب أن يكون أكبر من صفر.');
    }
    const valDb = Money.toDbString(valDec);

    const linesToCreate: Prisma.AccountingEntryLineCreateWithoutEntryInput[] =
      [];

    if (voucher.type === 'PAYMENT') {
      // إذن صرف (مدين للمصروف/الذمة، دائن للصندوق)
      linesToCreate.push({
        account: { connect: { id: voucher.accountId } },
        debit: valDb,
        credit: '0.000',
        description: voucher.notes || `إذن صرف رقم ${voucher.code}`,
      });
      linesToCreate.push({
        account: { connect: { id: voucher.cashAccountId } },
        debit: '0.000',
        credit: valDb,
        description: voucher.notes || `إذن صرف رقم ${voucher.code}`,
      });
    } else {
      // إذن قبض (مدين للصندوق، دائن للإيراد/الذمة)
      linesToCreate.push({
        account: { connect: { id: voucher.cashAccountId } },
        debit: valDb,
        credit: '0.000',
        description: voucher.notes || `إذن قبض رقم ${voucher.code}`,
      });
      linesToCreate.push({
        account: { connect: { id: voucher.accountId } },
        debit: '0.000',
        credit: valDb,
        description: voucher.notes || `إذن قبض رقم ${voucher.code}`,
      });
    }

    await db.accountingEntry.create({
      data: {
        hospitalId,
        financialYearId: fy.id,
        financialPeriodId: period.id,
        entryDate,
        sourceModule: AccountingSourceModule.VOUCHER,
        sourceId: voucher.id,
        description:
          voucher.type === 'PAYMENT'
            ? `إذن صرف رقم ${voucher.code}`
            : `إذن قبض رقم ${voucher.code}`,
        createdById: userId,
        lines: {
          create: linesToCreate,
        },
      },
    });
  }
}
