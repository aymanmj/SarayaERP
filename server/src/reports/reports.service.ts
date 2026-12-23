// src/reports/reports.service.ts

import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CommissionService } from '../commission/commission.service';
import { ServiceType } from '@prisma/client';
import { Money, type FinancialDecimal } from '../common/utils/money.util';

const SERVICE_TYPE_LABELS: Record<string, string> = {
  CONSULTATION: 'الاستشارات',
  LAB: 'المختبر',
  RADIOLOGY: 'الأشعة',
  PROCEDURE: 'الإجراءات',
  SURGERY: 'العمليات الجراحية',
  BED: 'التنويم',
  PHARMACY: 'الصيدلية',
  EMERGENCY: 'الطوارئ',
  ICU: 'العناية المركزة',
  OTHER: 'أخرى',
};

const ENCOUNTER_TYPE_SERVICE_MAP: Record<
  string,
  { type: string; label: string }
> = {
  OPD: { type: 'CONSULTATION', label: 'الاستشارات' },
  ER: { type: 'EMERGENCY', label: 'الطوارئ' },
  IPD: { type: 'BED', label: 'التنويم' },
  ICU: { type: 'ICU', label: 'العناية المركزة' },
  NICU: { type: 'ICU', label: 'العناية المركزة' },
  PICU: { type: 'ICU', label: 'العناية المركزة' },
};

type SpecialtySource = {
  performer?: {
    specialty?: { name?: string | null } | null;
    doctorSchedule?: { specialty?: string | null } | null;
    department?: { name?: string | null } | null;
  } | null;
  encounter?: {
    type?: string | null;
    department?: { name?: string | null } | null;
    doctor?: {
      specialty?: { name?: string | null } | null;
      doctorSchedule?: { specialty?: string | null } | null;
      department?: { name?: string | null } | null;
    } | null;
  } | null;
  serviceItem?: {
    type?: string | null;
    category?: { name?: string | null } | null;
  } | null;
};

function resolveSpecialtyLabel(source: SpecialtySource): string {
  const candidates = [
    source.performer?.specialty?.name,
    source.performer?.doctorSchedule?.specialty,
    source.encounter?.doctor?.specialty?.name,
    source.encounter?.doctor?.doctorSchedule?.specialty,
    source.encounter?.department?.name,
    source.performer?.department?.name,
    source.serviceItem?.category?.name,
    source.serviceItem?.type
      ? SERVICE_TYPE_LABELS[source.serviceItem.type]
      : null,
  ];
  for (const c of candidates) {
    const trimmed = c?.trim();
    if (trimmed) return trimmed;
  }
  return 'غير محدد';
}

function netInvoiceAmount(
  totalAmount?: unknown,
  discountAmount?: unknown,
): FinancialDecimal {
  return Money.decimalMax(
    0,
    Money.subtractDecimal(
      (totalAmount as FinancialDecimal | number | string | null) ?? 0,
      (discountAmount as FinancialDecimal | number | string | null) ?? 0,
    ),
  );
}

@Injectable()
export class ReportsService {
  constructor(
    private prisma: PrismaService,
    private commissionService: CommissionService,
  ) {}

  /**
   * 📊 الملخص المالي التنفيذي (Cash Flow)
   * يحسب (صافي الإيرادات المحصلة فعلياً من المرضى وشركات التأمين بعد خصم المرتجعات المنفّذة/المعتمدة) مقابل (المصروفات المعتمدة) بدقة Money
   */
  async getFinancialSummary(hospitalId: number, year: number) {
    const months = Array.from({ length: 12 }, (_, i) => i + 1);

    return await Promise.all(
      months.map(async (month) => {
        const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
        const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

        const zeroSum = Promise.resolve({ _sum: { amount: null } });

        // 1. الإيرادات المحصلة فعلياً من المرضى + تسويات ومقبوضات التأمين - المرتجعات
        const [
          revenue,
          refunds,
          settlements,
          claimReceipts,
          settlementRefunds,
          claimReceiptRefunds,
          purchases,
          payroll,
        ] = await Promise.all([
          this.prisma.payment.aggregate({
            where: {
              hospitalId,
              paidAt: { gte: startDate, lte: endDate },
            },
            _sum: { amount: true },
          }),
          this.prisma.invoiceRefund.aggregate({
            where: {
              hospitalId,
              status: 'EXECUTED',
              executedAt: { gte: startDate, lte: endDate },
            },
            _sum: { amount: true },
          }),
          this.prisma.insuranceSettlement?.aggregate
            ? this.prisma.insuranceSettlement.aggregate({
                where: {
                  hospitalId,
                  createdAt: { gte: startDate, lte: endDate },
                },
                _sum: { amount: true },
              })
            : zeroSum,
          this.prisma.claimReceipt?.aggregate
            ? this.prisma.claimReceipt.aggregate({
                where: {
                  hospitalId,
                  createdAt: { gte: startDate, lte: endDate },
                },
                _sum: { amount: true },
              })
            : zeroSum,
          this.prisma.insuranceSettlementRefund?.aggregate
            ? this.prisma.insuranceSettlementRefund.aggregate({
                where: {
                  hospitalId,
                  status: 'APPROVED',
                  reviewedAt: { gte: startDate, lte: endDate },
                },
                _sum: { amount: true },
              })
            : zeroSum,
          this.prisma.claimReceiptRefund?.aggregate
            ? this.prisma.claimReceiptRefund.aggregate({
                where: {
                  hospitalId,
                  status: 'APPROVED',
                  reviewedAt: { gte: startDate, lte: endDate },
                },
                _sum: { amount: true },
              })
            : zeroSum,
          this.prisma.purchaseInvoice.aggregate({
            where: {
              hospitalId,
              status: 'APPROVED',
              invoiceDate: { gte: startDate, lte: endDate },
            },
            _sum: { netAmount: true },
          }),
          this.prisma.payrollRun.aggregate({
            where: {
              hospitalId,
              year,
              month,
              status: 'APPROVED',
            },
            _sum: { totalNet: true },
          }),
        ]);

        const patientRevenueDec = Money.subtractDecimal(
          revenue._sum.amount ?? 0,
          refunds._sum.amount ?? 0,
        );
        const insuranceGrossDec = Money.addDecimal(
          settlements._sum.amount ?? 0,
          claimReceipts._sum.amount ?? 0,
        );
        const insuranceRefundsDec = Money.addDecimal(
          settlementRefunds._sum.amount ?? 0,
          claimReceiptRefunds._sum.amount ?? 0,
        );
        const insuranceRevenueDec = Money.subtractDecimal(
          insuranceGrossDec,
          insuranceRefundsDec,
        );
        const totalRevenueDec = Money.addDecimal(
          patientRevenueDec,
          insuranceRevenueDec,
        );
        const totalExpenseDec = Money.addDecimal(
          purchases._sum.netAmount ?? 0,
          payroll._sum.totalNet ?? 0,
        );
        const profitDec = Money.subtractDecimal(
          totalRevenueDec,
          totalExpenseDec,
        );

        return {
          name: startDate.toLocaleString('ar-LY', {
            month: 'short',
            timeZone: 'UTC',
          }),
          revenue: Money.toDb(totalRevenueDec),
          patientRevenue: Money.toDb(patientRevenueDec),
          insuranceRevenue: Money.toDb(insuranceRevenueDec),
          expense: Money.toDb(totalExpenseDec),
          profit: Money.toDb(profitDec),
          revenueText: Money.toDbString(totalRevenueDec),
          patientRevenueText: Money.toDbString(patientRevenueDec),
          insuranceRevenueText: Money.toDbString(insuranceRevenueDec),
          expenseText: Money.toDbString(totalExpenseDec),
          profitText: Money.toDbString(profitDec),
        };
      }),
    );
  }

  /**
   * 🏥 مؤشرات الأداء التشغيلي (KPIs)
   */
  async getOperationalKPIs(hospitalId: number) {
    const [totalBeds, occupiedBeds, patientsCount, openEncounters] =
      await Promise.all([
        this.prisma.bed.count({ where: { hospitalId, isActive: true } }),
        this.prisma.bed.count({ where: { hospitalId, status: 'OCCUPIED' } }),
        this.prisma.patient.count({ where: { hospitalId, isActive: true } }),
        this.prisma.encounter.count({ where: { hospitalId, status: 'OPEN' } }),
      ]);

    return {
      occupancyRate:
        totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0,
      totalPatients: patientsCount,
      activeCases: openEncounters,
      totalBeds,
      occupiedBeds,
    };
  }

  /**
   * 🥧 توزيع الإيرادات حسب فئة الخدمة (المختبر، الأشعة، إلخ)
   */
  async getOperationalStats(hospitalId: number) {
    const revenueByService = await this.prisma.encounterCharge.groupBy({
      by: ['serviceItemId'],
      where: { hospitalId },
      _sum: { totalAmount: true },
    });

    const services = await this.prisma.serviceItem.findMany({
      where: { hospitalId },
      include: { category: true },
    });

    const composition = new Map<string, FinancialDecimal>();
    revenueByService.forEach((item) => {
      const srv = services.find((s) => s.id === item.serviceItemId);
      const catName =
        srv?.category?.name?.trim() ||
        (srv?.type ? SERVICE_TYPE_LABELS[srv.type] : null) ||
        'خدمات عامة';
      composition.set(
        catName,
        Money.addDecimal(
          composition.get(catName) ?? Money.decimal(0),
          item._sum.totalAmount ?? 0,
        ),
      );
    });

    const unchargedInvoices = this.prisma.invoice?.findMany
      ? await this.prisma.invoice.findMany({
          where: {
            hospitalId,
            type: 'INVOICE',
            status: { notIn: ['CANCELLED', 'DRAFT'] },
            charges: { none: {} },
          },
          select: {
            totalAmount: true,
            discountAmount: true,
            encounter: {
              select: {
                type: true,
                department: { select: { name: true } },
              },
            },
          },
        })
      : [];

    for (const inv of unchargedInvoices) {
      const netDec = netInvoiceAmount(inv.totalAmount, inv.discountAmount);
      if (netDec.lte(0)) continue;
      const encType = inv.encounter?.type || '';
      const label =
        inv.encounter?.department?.name?.trim() ||
        ENCOUNTER_TYPE_SERVICE_MAP[encType]?.label ||
        'خدمات عامة';
      composition.set(
        label,
        Money.addDecimal(composition.get(label) ?? Money.decimal(0), netDec),
      );
    }

    return {
      revenueByService: Array.from(composition.entries())
        .map(([name, value]) => ({ name, value: Money.toDb(value) }))
        .sort((a, b) => b.value - a.value),
    };
  }

  /**
   * 👨‍⚕️ الأطباء الأكثر نشاطاً (حسب عدد الحالات)
   */
  async getTopPerforming(hospitalId: number) {
    const topDoctors = await this.prisma.encounter.groupBy({
      by: ['doctorId'],
      where: { hospitalId, doctorId: { not: null } },
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 5,
    });

    const doctorIds = topDoctors.map((d) => d.doctorId!).filter(Boolean);

    const users = await this.prisma.user.findMany({
      where: { id: { in: doctorIds } },
      select: { id: true, fullName: true },
    });

    return topDoctors.map((d) => ({
      name:
        users.find((u) => u.id === d.doctorId)?.fullName || 'طبيب غير معروف',
      patientsCount: d._count.id,
    }));
  }

  /**
   * 📊 تقرير أداء الأطباء التفصيلي
   * يجمع 6 مقاييس لكل طبيب: الحالات، الإيواء، العمليات، الإيرادات، متوسط الاستشارة، الإحالات
   */
  async getDoctorPerformance(
    hospitalId: number,
    dateFrom?: Date,
    dateTo?: Date,
  ) {
    // Fix: ensure dateTo includes full end-of-day
    if (dateTo) {
      dateTo.setHours(23, 59, 59, 999);
    }
    const dateFilter = {
      ...(dateFrom && { gte: dateFrom }),
      ...(dateTo && { lte: dateTo }),
    };
    const hasDateFilter = dateFrom || dateTo;

    // 1. Get all doctors who have encounters
    const doctorEncounters = await this.prisma.encounter.groupBy({
      by: ['doctorId'],
      where: {
        hospitalId,
        doctorId: { not: null },
        ...(hasDateFilter && { admissionDate: dateFilter }),
      },
      _count: { id: true },
    });

    const doctorIds = doctorEncounters.map((d) => d.doctorId!).filter(Boolean);
    if (doctorIds.length === 0) {
      return {
        doctors: [],
        summary: {
          totalEncounters: 0,
          totalRevenue: 0,
          totalSurgeries: 0,
          activeDoctors: 0,
        },
      };
    }

    // 2. Fetch doctor info (including commissionRate, schedule specialty & department fallbacks)
    const users = await this.prisma.user.findMany({
      where: { id: { in: doctorIds } },
      select: {
        id: true,
        fullName: true,
        commissionRate: true,
        specialty: { select: { name: true } },
        doctorSchedule: { select: { specialty: true } },
        department: { select: { name: true } },
      },
    });

    // 3. Admissions per doctor (via encounter)
    const admissions = await this.prisma.admission.groupBy({
      by: ['admittingDoctorId'],
      where: {
        hospitalId,
        admittingDoctorId: { in: doctorIds },
        ...(hasDateFilter && { actualAdmissionDate: dateFilter }),
      },
      _count: { id: true },
    });

    // 4. Surgery count per doctor (from surgery team)
    const surgeryTeamRecords = await this.prisma.surgeryTeam.findMany({
      where: {
        userId: { in: doctorIds },
        role: 'SURGEON',
        surgeryCase: {
          hospitalId,
          ...(hasDateFilter && { scheduledStart: dateFilter }),
        },
      },
      select: { userId: true, surgeryCaseId: true },
    });
    const surgeryCountMap = new Map<number, number>();
    surgeryTeamRecords.forEach((t) => {
      surgeryCountMap.set(t.userId, (surgeryCountMap.get(t.userId) || 0) + 1);
    });

    // 5. Revenue per doctor — using performerId directly (same as payroll)
    const revenueByDoctor = await this.prisma.encounterCharge.groupBy({
      by: ['performerId'],
      where: {
        hospitalId,
        performerId: { in: doctorIds },
        ...(hasDateFilter && { createdAt: dateFilter }),
      },
      _sum: { totalAmount: true },
    });
    const revenueMap = new Map<number, FinancialDecimal>();
    revenueByDoctor.forEach((r) => {
      if (r.performerId) {
        revenueMap.set(r.performerId, Money.decimal(r._sum.totalAmount ?? 0));
      }
    });

    // Include uncharged non-cancelled, non-draft invoices linked via encounter.doctorId
    const unchargedDoctorInvoices = this.prisma.invoice?.findMany
      ? await this.prisma.invoice.findMany({
          where: {
            hospitalId,
            type: 'INVOICE',
            status: { notIn: ['CANCELLED', 'DRAFT'] },
            charges: { none: {} },
            encounter: { doctorId: { in: doctorIds } },
            ...(hasDateFilter && { createdAt: dateFilter }),
          },
          select: {
            totalAmount: true,
            discountAmount: true,
            encounter: { select: { doctorId: true } },
          },
        })
      : [];
    for (const inv of unchargedDoctorInvoices) {
      const docId = inv.encounter?.doctorId;
      if (!docId) continue;
      const netDec = netInvoiceAmount(inv.totalAmount, inv.discountAmount);
      if (netDec.lte(0)) continue;
      revenueMap.set(
        docId,
        Money.addDecimal(revenueMap.get(docId) ?? Money.decimal(0), netDec),
      );
    }

    // 6. Avg consultation duration (encounters with both admission and discharge dates)
    const closedEncounters = await this.prisma.encounter.findMany({
      where: {
        hospitalId,
        doctorId: { in: doctorIds },
        dischargeDate: { not: null },
        ...(hasDateFilter && { admissionDate: dateFilter }),
      },
      select: { doctorId: true, admissionDate: true, dischargeDate: true },
    });
    const durationMap = new Map<number, number[]>();
    closedEncounters.forEach((e) => {
      if (!e.doctorId || !e.dischargeDate) return;
      const mins = Math.round(
        (e.dischargeDate.getTime() - (e.admissionDate?.getTime() ?? 0)) / 60000,
      );
      if (mins > 0 && mins < 1440) {
        // فقط أقل من يوم (لاستبعاد حالات الإيواء)
        const list = durationMap.get(e.doctorId) || [];
        list.push(mins);
        durationMap.set(e.doctorId, list);
      }
    });

    // 7. Get commission rates from CommissionRule system for each doctor
    const commissionRateMap = new Map<number, number>();
    await Promise.all(
      doctorIds.map(async (docId) => {
        // getDoctorRate returns: doctor-specific rule → default rule → 0
        const rate = await this.commissionService.getDoctorRate(
          hospitalId,
          docId,
          ServiceType.CONSULTATION,
        );
        commissionRateMap.set(docId, rate);
      }),
    );

    // Build results with exact Money precision (3 decimals for LYD, ROUND_HALF_EVEN)
    let totalRevenueDec: FinancialDecimal = Money.decimal(0);
    let totalSurgeries = 0;
    let totalEncounters = 0;

    const doctors = doctorIds.map((docId) => {
      const user = users.find((u) => u.id === docId);
      const encounters =
        doctorEncounters.find((d) => d.doctorId === docId)?._count?.id || 0;
      const admissionCount =
        admissions.find((a) => a.admittingDoctorId === docId)?._count?.id || 0;
      const surgeryCount = surgeryCountMap.get(docId) || 0;
      const revenueDec = revenueMap.get(docId) ?? Money.decimal(0);

      // Commission rate: CommissionRule system first, then User.commissionRate as fallback
      const ruleRate = commissionRateMap.get(docId) || 0;
      const userRateDec = Money.decimal(user?.commissionRate ?? 0);
      // ruleRate is already 0-100 (percentage), userRate is 0-1 (fraction)
      const commissionPctDec =
        ruleRate > 0
          ? Money.decimal(ruleRate)
          : Money.multiply(userRateDec, 100);
      const doctorCommissionDec = commissionPctDec.gt(0)
        ? Money.percentDecimal(revenueDec, commissionPctDec)
        : Money.decimal(0);

      // Avg consultation
      const durations = durationMap.get(docId) || [];
      const avgConsultationMins =
        durations.length > 0
          ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
          : 0;

      totalRevenueDec = Money.addDecimal(totalRevenueDec, revenueDec);
      totalSurgeries += surgeryCount;
      totalEncounters += encounters;

      return {
        id: docId,
        fullName: user?.fullName || 'غير معروف',
        specialty:
          user?.specialty?.name?.trim() ||
          user?.doctorSchedule?.specialty?.trim() ||
          user?.department?.name?.trim() ||
          '—',
        totalEncounters: encounters,
        totalAdmissions: admissionCount,
        totalSurgeries: surgeryCount,
        totalRevenue: Money.toDb(revenueDec),
        commissionRate: Money.toDb(commissionPctDec),
        doctorCommission: Money.toDb(doctorCommissionDec),
        avgConsultationMins,
      };
    });

    // Sort by encounters desc
    doctors.sort((a, b) => b.totalEncounters - a.totalEncounters);

    return {
      doctors,
      summary: {
        totalEncounters,
        totalRevenue: Money.toDb(totalRevenueDec),
        totalSurgeries,
        activeDoctors: doctors.length,
      },
    };
  }

  /**
   * تقرير الإيرادات حسب القسم/التخصص
   */
  async getRevenueByDepartment(
    hospitalId: number,
    dateFrom?: Date,
    dateTo?: Date,
  ) {
    if (dateTo) {
      dateTo.setHours(23, 59, 59, 999);
    }

    const dateFilter = {
      ...(dateFrom && { gte: dateFrom }),
      ...(dateTo && { lte: dateTo }),
    };
    const hasDateFilter = dateFrom || dateTo;

    // 1. Revenue by ServiceType
    const byServiceType = await this.prisma.encounterCharge.groupBy({
      by: ['serviceItemId'],
      where: {
        hospitalId,
        ...(hasDateFilter && { createdAt: dateFilter }),
      },
      _sum: { totalAmount: true },
      _count: { _all: true },
    });

    // Get service items to map their types
    const serviceItemIds = byServiceType.map((r) => r.serviceItemId);
    const serviceItems = await this.prisma.serviceItem.findMany({
      where: { id: { in: serviceItemIds } },
      select: { id: true, type: true, name: true },
    });
    const serviceItemMap = new Map(serviceItems.map((s) => [s.id, s]));

    // Aggregate by service type with Money
    const typeAgg = new Map<
      string,
      { revenue: FinancialDecimal; count: number }
    >();
    for (const row of byServiceType) {
      const si = serviceItemMap.get(row.serviceItemId);
      const type = si?.type || 'OTHER';
      const existing = typeAgg.get(type) ?? {
        revenue: Money.decimal(0),
        count: 0,
      };
      existing.revenue = Money.addDecimal(
        existing.revenue,
        row._sum.totalAmount ?? 0,
      );
      existing.count += row._count._all;
      typeAgg.set(type, existing);
    }

    const unchargedInvoicesForDept = this.prisma.invoice?.findMany
      ? await this.prisma.invoice.findMany({
          where: {
            hospitalId,
            type: 'INVOICE',
            status: { notIn: ['CANCELLED', 'DRAFT'] },
            charges: { none: {} },
            ...(hasDateFilter && { createdAt: dateFilter }),
          },
          select: {
            totalAmount: true,
            discountAmount: true,
            encounter: {
              select: {
                type: true,
                department: { select: { name: true } },
                doctor: {
                  select: {
                    specialty: { select: { name: true } },
                    doctorSchedule: { select: { specialty: true } },
                    department: { select: { name: true } },
                  },
                },
              },
            },
          },
        })
      : [];

    // 2. Revenue by Specialty (with robust fallback chain, without dropping performerId: null)
    const chargesWithPerformer = await this.prisma.encounterCharge.findMany({
      where: {
        hospitalId,
        ...(hasDateFilter && { createdAt: dateFilter }),
      },
      select: {
        totalAmount: true,
        serviceItem: {
          select: {
            type: true,
            category: { select: { name: true } },
          },
        },
        performer: {
          select: {
            specialty: { select: { name: true } },
            doctorSchedule: { select: { specialty: true } },
            department: { select: { name: true } },
          },
        },
        encounter: {
          select: {
            type: true,
            department: { select: { name: true } },
            doctor: {
              select: {
                specialty: { select: { name: true } },
                doctorSchedule: { select: { specialty: true } },
                department: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const specialtyAgg = new Map<
      string,
      { revenue: FinancialDecimal; count: number }
    >();
    for (const charge of chargesWithPerformer) {
      const specialtyName = resolveSpecialtyLabel(charge);
      const existing = specialtyAgg.get(specialtyName) ?? {
        revenue: Money.decimal(0),
        count: 0,
      };
      existing.revenue = Money.addDecimal(
        existing.revenue,
        charge.totalAmount ?? 0,
      );
      existing.count += 1;
      specialtyAgg.set(specialtyName, existing);
    }

    for (const inv of unchargedInvoicesForDept) {
      const netDec = netInvoiceAmount(inv.totalAmount, inv.discountAmount);
      if (netDec.lte(0)) continue;
      const encType = inv.encounter?.type || '';
      const mapped = ENCOUNTER_TYPE_SERVICE_MAP[encType] ?? {
        type: 'OTHER',
        label: SERVICE_TYPE_LABELS.OTHER,
      };
      const existingType = typeAgg.get(mapped.type) ?? {
        revenue: Money.decimal(0),
        count: 0,
      };
      existingType.revenue = Money.addDecimal(existingType.revenue, netDec);
      existingType.count += 1;
      typeAgg.set(mapped.type, existingType);

      const specialtyName = resolveSpecialtyLabel({
        encounter: inv.encounter,
        serviceItem: { type: mapped.type },
      });
      const existingSpec = specialtyAgg.get(specialtyName) ?? {
        revenue: Money.decimal(0),
        count: 0,
      };
      existingSpec.revenue = Money.addDecimal(existingSpec.revenue, netDec);
      existingSpec.count += 1;
      specialtyAgg.set(specialtyName, existingSpec);
    }

    const byType = Array.from(typeAgg.entries())
      .map(([type, data]) => ({
        type,
        label: SERVICE_TYPE_LABELS[type] || type,
        revenue: Money.toDb(data.revenue),
        count: data.count,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    const bySpecialty = Array.from(specialtyAgg.entries())
      .map(([specialty, data]) => ({
        specialty,
        revenue: Money.toDb(data.revenue),
        count: data.count,
      }))
      .sort((a, b) => b.revenue - a.revenue);

    // 3. Total (exact Money sumPosted)
    const totalRevenue = Money.toDb(
      Money.sumPosted(...Array.from(typeAgg.values()).map((r) => r.revenue)),
    );
    const totalCount = byType.reduce((s, r) => s + r.count, 0);

    return {
      byServiceType: byType,
      bySpecialty,
      total: {
        revenue: totalRevenue,
        count: totalCount,
      },
    };
  }
}
