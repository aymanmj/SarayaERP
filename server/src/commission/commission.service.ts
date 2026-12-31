// src/commission/commission.service.ts

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CommissionBasisMode, Prisma, ServiceType } from '@prisma/client';
import { Money } from '../common/utils/money.util';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import { LIBYA_2025_STATUTORY_DEFAULTS } from '../hr/libyan-payroll-statutory.util';

@Injectable()
export class CommissionService {
  constructor(private prisma: PrismaService) {}

  /**
   * جلب جميع قواعد العمولات للمستشفى
   */
  async findAll(hospitalId: number) {
    return this.prisma.commissionRule.findMany({
      where: { hospitalId },
      include: {
        doctor: { select: { id: true, fullName: true } },
      },
      orderBy: [{ serviceType: 'asc' }, { doctorId: 'asc' }],
    });
  }

  /**
   * إنشاء أو تحديث قاعدة عمولة (upsert)
   */
  async upsert(
    hospitalId: number,
    data: {
      serviceType: ServiceType;
      doctorId?: number | null;
      doctorRate: string | number;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const client = tx ?? this.prisma;
    let rateDec: ReturnType<typeof Money.decimal>;
    try {
      if (
        data.doctorRate === undefined ||
        data.doctorRate === null ||
        data.doctorRate === ''
      ) {
        throw new Error('Missing doctorRate');
      }
      rateDec = Money.decimal(data.doctorRate);
    } catch {
      throw new BadRequestException(
        'نسبة عمولة الطبيب يجب أن تكون بين 0 و 100',
      );
    }

    if (rateDec.lt(0) || rateDec.gt(100)) {
      throw new BadRequestException(
        'نسبة عمولة الطبيب يجب أن تكون بين 0 و 100',
      );
    }

    const normalizedDoctorRateDec = Money.roundDecimal(rateDec, 6);
    const doctorRate = Money.toRateDbString(normalizedDoctorRateDec);
    const hospitalRate = Money.toRateDbString(
      Money.subtractDecimal(100, normalizedDoctorRateDec),
    );
    const doctorId = data.doctorId ?? null;

    if (doctorId !== null) {
      const doctor = await client.user.findFirst({
        where: { id: doctorId, hospitalId, isActive: true, isDeleted: false },
      });
      if (!doctor) {
        throw new NotFoundException(
          'الطبيب غير موجود أو غير نشط في هذه المؤسسة.',
        );
      }
    }

    const existing = await client.commissionRule.findFirst({
      where: { hospitalId, serviceType: data.serviceType, doctorId },
    });

    if (existing) {
      return client.commissionRule.update({
        where: { id: existing.id },
        data: { doctorRate, hospitalRate },
      });
    }

    return client.commissionRule.create({
      data: {
        hospitalId,
        serviceType: data.serviceType,
        doctorId,
        doctorRate,
        hospitalRate,
      },
    });
  }

  /**
   * تحديث مجموعة قواعد دفعة واحدة (Bulk upsert) داخل معاملة ذرية
   */
  async bulkUpsert(
    hospitalId: number,
    rules: Array<{
      serviceType: ServiceType;
      doctorId?: number | null;
      doctorRate: string | number;
    }>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const results: Awaited<ReturnType<CommissionService['upsert']>>[] = [];
      for (const rule of rules) {
        const result = await this.upsert(hospitalId, rule, tx);
        results.push(result);
      }
      return results;
    });
  }

  /**
   * حذف قاعدة عمولة
   */
  async remove(hospitalId: number, id: number) {
    const rule = await this.prisma.commissionRule.findFirst({
      where: { id, hospitalId },
    });
    if (!rule) throw new NotFoundException('القاعدة غير موجودة.');
    return this.prisma.commissionRule.delete({ where: { id } });
  }

  /**
   * 🔑 جلب نسبة العمولة لطبيب معين وخدمة معينة
   * الأولوية: نسبة مخصصة للطبيب → نسبة افتراضية حسب الخدمة → 0
   */
  async getDoctorRate(
    hospitalId: number,
    doctorId: number,
    serviceType: ServiceType,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const client = tx ?? this.prisma;
    // 1. البحث عن نسبة مخصصة لهذا الطبيب
    const doctorRule = await client.commissionRule.findFirst({
      where: { hospitalId, serviceType, doctorId, isActive: true },
    });
    if (doctorRule) return Money.fromPrisma(doctorRule.doctorRate);

    // 2. البحث عن نسبة افتراضية لنوع الخدمة (doctorId = null)
    const defaultRule = await client.commissionRule.findFirst({
      where: { hospitalId, serviceType, doctorId: null, isActive: true },
    });
    if (defaultRule) return Money.fromPrisma(defaultRule.doctorRate);

    // 3. لا توجد قاعدة
    return 0;
  }

  /**
   * جلب سياسة احتساب عمولات الأطباء المعتمدة للمؤسسة (3 أوضاع)
   */
  async getCommissionBasisMode(hospitalId: number) {
    const active = await this.prisma.payrollStatutoryPolicy.findFirst({
      where: { hospitalId, isActive: true },
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
      select: { id: true, name: true, commissionBasisMode: true },
    });
    return {
      commissionBasisMode:
        active?.commissionBasisMode ?? CommissionBasisMode.BILLED_ISSUED,
      policyId: active?.id ?? null,
      policyName: active?.name ?? null,
    };
  }

  /**
   * تحديث سياسة احتساب عمولات الأطباء للمؤسسة
   */
  async setCommissionBasisMode(
    hospitalId: number,
    userId: number,
    mode: CommissionBasisMode,
  ) {
    if (!Object.values(CommissionBasisMode).includes(mode)) {
      throw new BadRequestException(
        'وضع احتساب العمولات غير صالح. القيم المدعومة: BILLED_ISSUED | COLLECTED_CASH_ONLY | COLLECTED_TOTAL.',
      );
    }

    let committedAudit: Record<string, unknown> | null = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      const existing = await tx.payrollStatutoryPolicy.findFirst({
        where: { hospitalId, isActive: true },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
      });

      const record = existing
        ? await tx.payrollStatutoryPolicy.update({
            where: { id: existing.id },
            data: { commissionBasisMode: mode, updatedById: userId },
          })
        : await tx.payrollStatutoryPolicy.create({
            data: {
              hospitalId,
              name: LIBYA_2025_STATUTORY_DEFAULTS.name,
              effectiveFrom: new Date('2025-07-01T00:00:00.000Z'),
              isActive: true,
              employeeSocialSecurityRate:
                LIBYA_2025_STATUTORY_DEFAULTS.employeeSocialSecurityRate,
              employerSocialSecurityRate:
                LIBYA_2025_STATUTORY_DEFAULTS.employerSocialSecurityRate,
              solidarityEnabled:
                LIBYA_2025_STATUTORY_DEFAULTS.solidarityEnabled,
              solidarityRate: LIBYA_2025_STATUTORY_DEFAULTS.solidarityRate,
              taxEnabled: LIBYA_2025_STATUTORY_DEFAULTS.taxEnabled,
              singleMonthlyExemption:
                LIBYA_2025_STATUTORY_DEFAULTS.singleMonthlyExemption,
              marriedMonthlyExemption:
                LIBYA_2025_STATUTORY_DEFAULTS.marriedMonthlyExemption,
              childMonthlyExemption:
                LIBYA_2025_STATUTORY_DEFAULTS.childMonthlyExemption,
              firstBracketLimit:
                LIBYA_2025_STATUTORY_DEFAULTS.firstBracketLimit,
              firstBracketRate: LIBYA_2025_STATUTORY_DEFAULTS.firstBracketRate,
              excessBracketRate:
                LIBYA_2025_STATUTORY_DEFAULTS.excessBracketRate,
              enforceFourEyesApproval: true,
              commissionBasisMode: mode,
              createdById: userId,
              updatedById: userId,
            },
          });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'UPDATE_COMMISSION_BASIS_MODE',
        entity: 'PayrollStatutoryPolicy',
        entityId: record.id,
        details: { commissionBasisMode: mode },
      });

      return record;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return {
      policyId: saved.id,
      commissionBasisMode: saved.commissionBasisMode,
    };
  }
}
