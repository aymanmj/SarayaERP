// src/commission/doctor-settlement.service.ts
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountingSourceModule,
  CommissionBasisMode,
  DoctorSettlementStatus,
  InvoiceStatus,
  Prisma,
  ServiceType,
  SurgeryStatus,
  SystemAccountKey,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AccountingService } from '../accounting/accounting.service';
import { CommissionService } from './commission.service';
import {
  computeDoctorCommissionBreakdown,
  type DoctorCommissionBreakdownResult,
} from './doctor-commission.util';
import { Money } from '../common/utils/money.util';
import { financialPeriod } from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';

export interface PreviewDoctorSettlementInput {
  doctorId: number;
  from: string;
  to: string;
  basisMode?: CommissionBasisMode;
  withholdingTaxRate?: number | string;
}

export interface CreateDoctorSettlementInput
  extends PreviewDoctorSettlementInput {
  notes?: string;
}

export interface DisburseDoctorSettlementInput {
  paymentMethod: 'BANK' | 'CASH';
  paymentReference?: string;
}

function parseUtcRange(fromStr: string, toStr: string) {
  const startRaw = fromStr?.trim();
  const endRaw = toStr?.trim();
  if (!startRaw || !endRaw) {
    throw new BadRequestException('يرجى تحديد تاريخ البداية والنهاية للفترة.');
  }
  const periodStart = /^\d{4}-\d{2}-\d{2}$/.test(startRaw)
    ? new Date(`${startRaw}T00:00:00.000Z`)
    : new Date(startRaw);
  const periodEnd = /^\d{4}-\d{2}-\d{2}$/.test(endRaw)
    ? new Date(`${endRaw}T23:59:59.999Z`)
    : new Date(endRaw);
  if (
    Number.isNaN(periodStart.getTime()) ||
    Number.isNaN(periodEnd.getTime()) ||
    periodEnd < periodStart
  ) {
    throw new BadRequestException('نطاق التواريخ غير صالح.');
  }
  return { periodStart, periodEnd };
}

@Injectable()
export class DoctorSettlementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounting: AccountingService,
    private readonly commissionService: CommissionService,
  ) {}

  private async computeForDoctor(
    tx: Prisma.TransactionClient | PrismaService,
    hospitalId: number,
    doctorId: number,
    periodStart: Date,
    periodEnd: Date,
    basisModeOverride?: CommissionBasisMode,
    withholdingTaxRate?: number | string,
  ): Promise<{
    doctor: {
      id: number;
      fullName: string;
      commissionRate: Prisma.Decimal;
      employeeId: number | null;
      costCenterId: number | null;
    };
    basisMode: CommissionBasisMode;
    breakdown: DoctorCommissionBreakdownResult;
    withholdingTaxRate: string;
    withholdingTax: string;
    netPayable: string;
  }> {
    const doctor = await tx.user.findFirst({
      where: {
        id: doctorId,
        hospitalId,
        isDeleted: false,
      },
      select: {
        id: true,
        fullName: true,
        commissionRate: true,
        department: { select: { costCenterId: true } },
        employeeProfile: {
          select: {
            id: true,
            department: { select: { costCenterId: true } },
          },
        },
      },
    });
    if (!doctor) {
      throw new NotFoundException('الطبيب غير موجود في هذه المؤسسة.');
    }

    const activePolicy = await tx.payrollStatutoryPolicy.findFirst({
      where: { hospitalId, isActive: true },
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
      select: { commissionBasisMode: true },
    });
    const basisMode =
      basisModeOverride &&
      Object.values(CommissionBasisMode).includes(basisModeOverride)
        ? basisModeOverride
        : (activePolicy?.commissionBasisMode ??
          CommissionBasisMode.BILLED_ISSUED);

    const [surgeryTeamEntries, settledLines, doctorCharges] = await Promise.all(
      [
        tx.surgeryTeam.findMany({
          where: {
            userId: doctorId,
            surgeryCase: {
              hospitalId,
              status: SurgeryStatus.COMPLETED,
              OR: [
                { actualEnd: { gte: periodStart, lte: periodEnd } },
                {
                  actualEnd: null,
                  scheduledStart: { gte: periodStart, lte: periodEnd },
                },
              ],
            },
          },
          select: {
            id: true,
            surgeryCaseId: true,
            commissionAmount: true,
            surgeryCase: { select: { surgeryName: true } },
          },
        }),
        tx.doctorSettlementLine.findMany({
          where: {
            settlement: {
              hospitalId,
              doctorId,
              status: {
                in: [
                  DoctorSettlementStatus.DRAFT,
                  DoctorSettlementStatus.PENDING_FINANCE_REVIEW,
                  DoctorSettlementStatus.APPROVED,
                  DoctorSettlementStatus.PAID,
                ],
              },
            },
          },
          select: { chargeId: true, surgeryTeamId: true },
        }),
        tx.encounterCharge.findMany({
          where: {
            hospitalId,
            performerId: doctorId,
            createdAt: { gte: periodStart, lte: periodEnd },
            invoice: { status: { not: InvoiceStatus.CANCELLED } },
          },
          select: {
            id: true,
            sourceType: true,
            sourceId: true,
            totalAmount: true,
            serviceItem: { select: { type: true, name: true } },
            invoice: {
              select: {
                id: true,
                status: true,
                totalAmount: true,
                discountAmount: true,
                paidAmount: true,
                patientShare: true,
                insuranceShare: true,
                claimStatus: true,
                charges: { select: { totalAmount: true } },
                adjustments: {
                  where: { status: 'POSTED' },
                  select: {
                    chargeId: true,
                    status: true,
                    delta: true,
                    insuranceDelta: true,
                  },
                },
                refunds: {
                  where: { status: 'EXECUTED' },
                  select: { status: true, amount: true },
                },
                insuranceSettlementAllocations: {
                  select: {
                    amount: true,
                    refunds: {
                      select: {
                        amount: true,
                        refund: { select: { status: true } },
                      },
                    },
                  },
                },
                claims: {
                  select: {
                    paidAmount: true,
                    status: true,
                    receipts: {
                      select: {
                        amount: true,
                        refunds: { select: { status: true, amount: true } },
                      },
                    },
                  },
                },
                insuranceClaimWriteOffs: {
                  where: { status: 'POSTED' },
                  select: { status: true, amount: true },
                },
              },
            },
          },
        }),
      ],
    );

    const excludedChargeIds = new Set<number>(
      settledLines
        .map((l) => l.chargeId)
        .filter((v): v is number => v !== null),
    );
    const excludedSurgeryTeamIds = new Set<number>(
      settledLines
        .map((l) => l.surgeryTeamId)
        .filter((v): v is number => v !== null),
    );

    const distinctTypes = [
      ...new Set(
        doctorCharges.map(
          (ch) => ch.serviceItem?.type ?? ServiceType.CONSULTATION,
        ),
      ),
    ];
    const fallbackConsultationRate =
      distinctTypes.length > 0
        ? await this.commissionService.getDoctorRate(
            hospitalId,
            doctorId,
            ServiceType.CONSULTATION,
            tx,
          )
        : 0;
    const rateByServiceType: Partial<Record<ServiceType, number>> = {};
    for (const sType of distinctTypes) {
      rateByServiceType[sType] =
        sType === ServiceType.CONSULTATION
          ? fallbackConsultationRate
          : await this.commissionService.getDoctorRate(
              hospitalId,
              doctorId,
              sType,
              tx,
            );
    }

    const breakdown = computeDoctorCommissionBreakdown({
      basisMode,
      charges: doctorCharges
        .filter((ch) => ch.invoice !== null)
        .map((ch) => {
          const inv = ch.invoice!;
          const chargesTotal = Money.sumDecimal(
            ...inv.charges.map((c) => c.totalAmount),
          );
          return {
            id: ch.id,
            sourceType: ch.sourceType,
            sourceId: ch.sourceId,
            totalAmount: ch.totalAmount,
            serviceType: ch.serviceItem?.type ?? ServiceType.CONSULTATION,
            serviceName: ch.serviceItem?.name ?? null,
            invoice: {
              id: inv.id,
              status: inv.status,
              totalAmount: inv.totalAmount,
              discountAmount: inv.discountAmount,
              paidAmount: inv.paidAmount,
              patientShare: inv.patientShare,
              insuranceShare: inv.insuranceShare,
              claimStatus: inv.claimStatus,
              chargesTotal,
              adjustments: inv.adjustments,
              refunds: inv.refunds,
              insuranceSettlementAllocations:
                inv.insuranceSettlementAllocations,
              claims: inv.claims,
              insuranceClaimWriteOffs: inv.insuranceClaimWriteOffs,
            },
          };
        }),
      surgeryTeamEntries: surgeryTeamEntries.map((s) => ({
        id: s.id,
        surgeryCaseId: s.surgeryCaseId,
        surgeryName: s.surgeryCase.surgeryName,
        commissionAmount: s.commissionAmount ?? 0,
      })),
      rateByServiceType,
      fallbackConsultationRate,
      userFractionRate: doctor.commissionRate ?? 0,
      excludedChargeIds,
      excludedSurgeryTeamIds,
    });

    const rawWhtRate = Money.decimal(withholdingTaxRate ?? 0);
    if (rawWhtRate.lt(0) || rawWhtRate.gt(100)) {
      throw new BadRequestException(
        'نسبة ضريبة الاستقطاع يجب أن تكون بين 0 و 100.',
      );
    }
    const whtPct = Money.roundDecimal(rawWhtRate, 6);
    const totalCommDec = Money.decimal(breakdown.totalCommission);
    const whtDec = whtPct.gt(0)
      ? Money.roundDecimal(Money.percentDecimal(totalCommDec, whtPct), 3)
      : Money.decimal(0);
    const netDec = Money.roundDecimal(
      Money.subtractDecimal(totalCommDec, whtDec),
      3,
    );

    return {
      doctor: {
        id: doctor.id,
        fullName: doctor.fullName,
        commissionRate: doctor.commissionRate,
        employeeId: doctor.employeeProfile?.id ?? null,
        costCenterId:
          doctor.employeeProfile?.department?.costCenterId ??
          doctor.department?.costCenterId ??
          null,
      },
      basisMode,
      breakdown,
      withholdingTaxRate: Money.toRateDbString(whtPct),
      withholdingTax: Money.toDbString(whtDec),
      netPayable: Money.toDbString(netDec),
    };
  }

  async preview(hospitalId: number, input: PreviewDoctorSettlementInput) {
    const { periodStart, periodEnd } = parseUtcRange(input.from, input.to);
    const computed = await this.computeForDoctor(
      this.prisma,
      hospitalId,
      input.doctorId,
      periodStart,
      periodEnd,
      input.basisMode,
      input.withholdingTaxRate,
    );
    return {
      doctorId: computed.doctor.id,
      doctorName: computed.doctor.fullName,
      periodStart: periodStart.toISOString(),
      periodEnd: periodEnd.toISOString(),
      basisMode: computed.basisMode,
      grossBilled: computed.breakdown.grossBilled,
      refundsAndAdjustments: computed.breakdown.refundsAndAdjustments,
      eligibleRevenue: computed.breakdown.eligibleRevenue,
      totalCommission: computed.breakdown.totalCommission,
      withholdingTaxRate: computed.withholdingTaxRate,
      withholdingTax: computed.withholdingTax,
      netPayable: computed.netPayable,
      lines: computed.breakdown.lines,
    };
  }

  async findAll(
    hospitalId: number,
    filters: { doctorId?: number; status?: DoctorSettlementStatus } = {},
  ) {
    return this.prisma.doctorSettlement.findMany({
      where: {
        hospitalId,
        ...(filters.doctorId ? { doctorId: filters.doctorId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      },
      include: {
        doctor: { select: { id: true, fullName: true, username: true } },
        employee: {
          select: { id: true, employeeNo: true, contractType: true },
        },
        _count: { select: { lines: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async findOne(hospitalId: number, id: number) {
    const settlement = await this.prisma.doctorSettlement.findFirst({
      where: { id, hospitalId },
      include: {
        doctor: { select: { id: true, fullName: true, username: true } },
        employee: {
          select: {
            id: true,
            employeeNo: true,
            contractType: true,
            iban: true,
            bankName: true,
          },
        },
        lines: { orderBy: { id: 'asc' } },
      },
    });
    if (!settlement) {
      throw new NotFoundException('كشف تسوية الطبيب غير موجود.');
    }
    return settlement;
  }

  async createDraft(
    hospitalId: number,
    userId: number,
    input: CreateDoctorSettlementInput,
  ) {
    const { periodStart, periodEnd } = parseUtcRange(input.from, input.to);
    let committedAudit: Record<string, unknown> | null = null;

    const created = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27008, ${hospitalId}::int)`;

      const computed = await this.computeForDoctor(
        tx,
        hospitalId,
        input.doctorId,
        periodStart,
        periodEnd,
        input.basisMode,
        input.withholdingTaxRate,
      );

      if (
        !computed.breakdown.lines.length ||
        !Money.isPositive(computed.breakdown.totalCommission)
      ) {
        throw new BadRequestException(
          'لا توجد عمولات مستحقة غير مسوّاة لهذا الطبيب في الفترة المحددة.',
        );
      }

      const year = periodEnd.getUTCFullYear();
      const seqCount = await tx.doctorSettlement.count({
        where: { hospitalId },
      });
      const settlementNo = `DOCSET-${year}-${String(seqCount + 1).padStart(4, '0')}`;

      const settlement = await tx.doctorSettlement.create({
        data: {
          hospitalId,
          settlementNo,
          doctorId: computed.doctor.id,
          employeeId: computed.doctor.employeeId,
          periodStart,
          periodEnd,
          basisMode: computed.basisMode,
          status: DoctorSettlementStatus.DRAFT,
          grossBilled: computed.breakdown.grossBilled,
          refundsAndAdjustments: computed.breakdown.refundsAndAdjustments,
          eligibleRevenue: computed.breakdown.eligibleRevenue,
          totalCommission: computed.breakdown.totalCommission,
          withholdingTax: computed.withholdingTax,
          netPayable: computed.netPayable,
          notes: input.notes?.trim() || null,
          createdById: userId,
          lines: {
            create: computed.breakdown.lines.map((l) => ({
              sourceKind: l.sourceKind,
              chargeId: l.chargeId,
              surgeryTeamId: l.surgeryTeamId,
              invoiceId: l.invoiceId,
              serviceType: l.serviceType,
              description: l.description.slice(0, 255),
              grossAmount: l.grossAmount,
              eligibleAmount: l.eligibleAmount,
              commissionRate: l.commissionRate,
              commissionAmount: l.commissionAmount,
            })),
          },
        },
        include: { lines: true },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CREATE_DOCTOR_SETTLEMENT',
        entity: 'DoctorSettlement',
        entityId: settlement.id,
        details: {
          settlementNo,
          doctorId: computed.doctor.id,
          basisMode: computed.basisMode,
          linesCount: computed.breakdown.lines.length,
          totalCommission: computed.breakdown.totalCommission,
          withholdingTax: computed.withholdingTax,
          netPayable: computed.netPayable,
        },
      });

      return settlement;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return created;
  }

  async submit(hospitalId: number, id: number, userId: number) {
    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27008, ${hospitalId}::int)`;

      const locked = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "DoctorSettlement" WHERE "id" = ${id} FOR UPDATE`;
      if (!locked.length || locked[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف تسوية الطبيب غير موجود.');
      }
      if (locked[0].status !== DoctorSettlementStatus.DRAFT) {
        throw new BadRequestException(
          'يمكن إحالة مسودة التسوية فقط إلى الإدارة المالية.',
        );
      }

      const row = await tx.doctorSettlement.update({
        where: { id },
        data: {
          status: DoctorSettlementStatus.PENDING_FINANCE_REVIEW,
          submittedById: userId,
          submittedAt: new Date(),
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'SUBMIT_DOCTOR_SETTLEMENT',
        entity: 'DoctorSettlement',
        entityId: id,
        details: {
          settlementNo: row.settlementNo,
          netPayable: Money.toDbString(row.netPayable),
        },
      });

      return row;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
  }

  async approve(hospitalId: number, id: number, userId: number) {
    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27008, ${hospitalId}::int)`;

      const locked = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "DoctorSettlement" WHERE "id" = ${id} FOR UPDATE`;
      if (!locked.length || locked[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف تسوية الطبيب غير موجود.');
      }

      const settlement = await tx.doctorSettlement.findUniqueOrThrow({
        where: { id },
        include: {
          doctor: {
            select: {
              fullName: true,
              department: { select: { costCenterId: true } },
              employeeProfile: {
                select: { department: { select: { costCenterId: true } } },
              },
            },
          },
        },
      });

      if (settlement.status !== DoctorSettlementStatus.PENDING_FINANCE_REVIEW) {
        throw new BadRequestException(
          'يجب إحالة التسوية للإدارة المالية أولاً قبل التصديق والاعتماد.',
        );
      }
      if (
        (settlement.createdById && settlement.createdById === userId) ||
        (settlement.submittedById && settlement.submittedById === userId)
      ) {
        throw new ForbiddenException(
          'رقابة 4 عيون: لا يجوز لمن أعدّ أو أحال تسوية الطبيب اعتمادها مالياً بنفسه.',
        );
      }

      const entryDate = new Date();
      const { financialYear: fy, period } = await financialPeriod(
        tx,
        hospitalId,
        entryDate,
      );
      const expenseAcc = await this.accounting.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.SALARIES_EXPENSE,
        tx,
      );
      const payableAcc = await this.accounting.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.SALARIES_PAYABLE,
        tx,
      );

      const costCenterId =
        settlement.doctor.employeeProfile?.department?.costCenterId ??
        settlement.doctor.department?.costCenterId ??
        null;

      const totalCommStr = Money.toDbString(settlement.totalCommission);
      const whtDec = Money.roundDecimal(settlement.withholdingTax, 3);
      const netStr = Money.toDbString(settlement.netPayable);

      const lines: Array<{
        accountId: number;
        costCenterId?: number | null;
        debit: string;
        credit: string;
        description: string;
      }> = [
        {
          accountId: expenseAcc.id,
          costCenterId,
          debit: totalCommStr,
          credit: '0.000',
          description: `استحقاق عمولات الطبيب ${settlement.doctor.fullName} (${settlement.settlementNo})`,
        },
        {
          accountId: payableAcc.id,
          debit: '0.000',
          credit: netStr,
          description: `صافي مستحقات الطبيب ${settlement.doctor.fullName} (${settlement.settlementNo})`,
        },
      ];

      if (whtDec.gt(0)) {
        const taxMapping = await tx.systemAccountMapping.findFirst({
          where: {
            hospitalId,
            key: SystemAccountKey.PAYROLL_TAX_PAYABLE,
            isActive: true,
          },
          select: { accountId: true },
        });
        const whtAccountId = taxMapping
          ? taxMapping.accountId
          : (
              await this.accounting.getSystemAccountOrThrow(
                hospitalId,
                SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE,
                tx,
              )
            ).id;
        lines.push({
          accountId: whtAccountId,
          debit: '0.000',
          credit: Money.toDbString(whtDec),
          description: `استقطاع ضريبي على عمولات ${settlement.doctor.fullName} (${settlement.settlementNo})`,
        });
      }

      const sumDr = Money.sumPosted(...lines.map((l) => l.debit));
      const sumCr = Money.sumPosted(...lines.map((l) => l.credit));
      if (!Money.eq(sumDr, sumCr)) {
        throw new BadRequestException(
          `القيد المحاسبي لتسوية الطبيب غير متوازن (${Money.toDbString(sumDr)} ≠ ${Money.toDbString(sumCr)}).`,
        );
      }

      const entry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate,
          financialYearId: fy.id,
          financialPeriodId: period.id,
          sourceModule: AccountingSourceModule.PAYROLL,
          sourceId: settlement.id,
          postingKey: `doctor-settlement:${hospitalId}:${settlement.id}`,
          description: `اعتماد تسوية عمولات الطبيب ${settlement.doctor.fullName} (${settlement.settlementNo})`,
          createdById: userId,
          lines: { create: lines },
        },
      });

      const row = await tx.doctorSettlement.update({
        where: { id },
        data: {
          status: DoctorSettlementStatus.APPROVED,
          approvedById: userId,
          approvedAt: entryDate,
          accountingEntryId: entry.id,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'APPROVE_DOCTOR_SETTLEMENT',
        entity: 'DoctorSettlement',
        entityId: id,
        details: {
          settlementNo: row.settlementNo,
          accountingEntryId: entry.id,
          totalCommission: totalCommStr,
          netPayable: netStr,
          costCenterId,
        },
      });

      return row;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
  }

  async disburse(
    hospitalId: number,
    id: number,
    userId: number,
    input: DisburseDoctorSettlementInput,
  ) {
    if (input.paymentMethod !== 'BANK' && input.paymentMethod !== 'CASH') {
      throw new BadRequestException('طريقة الصرف المدعومة: BANK أو CASH.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27008, ${hospitalId}::int)`;

      const locked = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "DoctorSettlement" WHERE "id" = ${id} FOR UPDATE`;
      if (!locked.length || locked[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف تسوية الطبيب غير موجود.');
      }

      const settlement = await tx.doctorSettlement.findUniqueOrThrow({
        where: { id },
        include: { doctor: { select: { fullName: true } } },
      });
      if (settlement.status !== DoctorSettlementStatus.APPROVED) {
        throw new BadRequestException(
          'الصرف متاح فقط لتسوية طبيب معتمدة (APPROVED).',
        );
      }

      const payDate = new Date();
      const { financialYear: fy, period } = await financialPeriod(
        tx,
        hospitalId,
        payDate,
      );
      const payableAcc = await this.accounting.getSystemAccountOrThrow(
        hospitalId,
        SystemAccountKey.SALARIES_PAYABLE,
        tx,
      );
      const sourceAcc = await this.accounting.getSystemAccountOrThrow(
        hospitalId,
        input.paymentMethod === 'BANK'
          ? SystemAccountKey.BANK_MAIN
          : SystemAccountKey.CASH_MAIN,
        tx,
      );

      const netStr = Money.toDbString(settlement.netPayable);
      const entry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: payDate,
          financialYearId: fy.id,
          financialPeriodId: period.id,
          sourceModule: AccountingSourceModule.PAYROLL,
          sourceId: settlement.id,
          postingKey: `doctor-settlement-disburse:${hospitalId}:${settlement.id}`,
          description: `صرف تسوية عمولات الطبيب ${settlement.doctor.fullName} (${settlement.settlementNo})`,
          createdById: userId,
          lines: {
            create: [
              {
                accountId: payableAcc.id,
                debit: netStr,
                credit: '0.000',
                description: `إقفال مستحقات ${settlement.settlementNo}`,
              },
              {
                accountId: sourceAcc.id,
                debit: '0.000',
                credit: netStr,
                description: `صرف ${input.paymentMethod} لتسوية ${settlement.settlementNo}`,
              },
            ],
          },
        },
      });

      const row = await tx.doctorSettlement.update({
        where: { id },
        data: {
          status: DoctorSettlementStatus.PAID,
          paidById: userId,
          paidAt: payDate,
          paymentMethod: input.paymentMethod,
          paymentReference: input.paymentReference?.trim() || null,
          disbursementEntryId: entry.id,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'DISBURSE_DOCTOR_SETTLEMENT',
        entity: 'DoctorSettlement',
        entityId: id,
        details: {
          settlementNo: row.settlementNo,
          paymentMethod: input.paymentMethod,
          paymentReference: row.paymentReference,
          disbursementEntryId: entry.id,
          netPayable: netStr,
        },
      });

      return row;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
  }

  async reverse(
    hospitalId: number,
    id: number,
    userId: number,
    reason: string,
  ) {
    const cleanReason = reason?.trim() || '';
    if (cleanReason.length < 5) {
      throw new BadRequestException(
        'سبب عكس تسوية الطبيب يجب ألا يقل عن 5 أحرف.',
      );
    }

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27008, ${hospitalId}::int)`;

      const locked = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "DoctorSettlement" WHERE "id" = ${id} FOR UPDATE`;
      if (!locked.length || locked[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف تسوية الطبيب غير موجود.');
      }

      const settlement = await tx.doctorSettlement.findUniqueOrThrow({
        where: { id },
        include: {
          accountingEntry: { include: { lines: true } },
        },
      });
      if (settlement.status !== DoctorSettlementStatus.APPROVED) {
        throw new BadRequestException(
          'يمكن عكس تسوية معتمدة غير مصروفة فقط (APPROVED).',
        );
      }
      if (!settlement.accountingEntry) {
        throw new BadRequestException('القيد المحاسبي المرتبط غير موجود.');
      }

      const revDate = new Date();
      const { financialYear: fy, period } = await financialPeriod(
        tx,
        hospitalId,
        revDate,
      );

      const reversalEntry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: revDate,
          financialYearId: fy.id,
          financialPeriodId: period.id,
          sourceModule: AccountingSourceModule.JOURNAL_REVERSAL,
          sourceId: settlement.accountingEntry.id,
          postingKey: `doctor-settlement-reversal:${hospitalId}:${settlement.id}`,
          description: `عكس تسوية الطبيب (${settlement.settlementNo}) — السبب: ${cleanReason}`,
          createdById: userId,
          lines: {
            create: settlement.accountingEntry.lines.map((l) => ({
              accountId: l.accountId,
              costCenterId: l.costCenterId,
              debit: Money.toDbString(l.credit),
              credit: Money.toDbString(l.debit),
              description: `عكس: ${l.description ?? ''}`,
            })),
          },
        },
      });

      const row = await tx.doctorSettlement.update({
        where: { id },
        data: {
          status: DoctorSettlementStatus.REVERSED,
          reversedById: userId,
          reversedAt: revDate,
          reversalReason: cleanReason,
          reversalEntryId: reversalEntry.id,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'REVERSE_DOCTOR_SETTLEMENT',
        entity: 'DoctorSettlement',
        entityId: id,
        details: {
          settlementNo: row.settlementNo,
          reason: cleanReason,
          reversalEntryId: reversalEntry.id,
        },
      });

      return row;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
  }
}
