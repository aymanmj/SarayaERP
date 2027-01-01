// src/payroll/payroll.service.ts

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AccountingService } from '../accounting/accounting.service';
import { AttendanceService } from '../attendance/attendance.service';
import { CommissionService } from '../commission/commission.service';
import { computeDoctorCommissionBreakdown } from '../commission/doctor-commission.util';
import {
  CommissionBasisMode,
  DoctorSettlementStatus,
  PayrollStatus,
  SystemAccountKey,
  AccountingSourceModule,
  InvoiceStatus,
  ServiceType,
  SurgeryStatus,
  LeaveStatus,
  LeaveType,
  MaritalStatus,
  Prisma,
} from '@prisma/client';
import { Money } from '../common/utils/money.util';
import { financialPeriod } from '../accounting/financial-posting';
import { appendChainedAuditInTransaction } from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import {
  calculateProgressiveTax,
  computeShiftDurationHours,
  resolveFixedShiftRate,
} from '../hr/hr-financial.util';
import {
  calculateLibyanStatutoryPayroll,
  calculateMonthlyProration,
  LIBYA_2025_STATUTORY_DEFAULTS,
} from '../hr/libyan-payroll-statutory.util';
import { evaluateMedicalRegulatoryHold } from './payroll-regulatory.util';

export interface StatutoryPolicyUpsertInput {
  name?: string;
  effectiveFrom?: string;
  isActive?: boolean;
  employeeSocialSecurityRate?: number | string;
  employerSocialSecurityRate?: number | string;
  solidarityEnabled?: boolean;
  solidarityRate?: number | string;
  taxEnabled?: boolean;
  singleMonthlyExemption?: number | string;
  marriedMonthlyExemption?: number | string;
  childMonthlyExemption?: number | string;
  firstBracketLimit?: number | string;
  firstBracketRate?: number | string;
  excessBracketRate?: number | string;
  enforceFourEyesApproval?: boolean;
  enforceRegulatoryHolds?: boolean;
  enforceUnresolvedAbsenceGate?: boolean;
  commissionBasisMode?: CommissionBasisMode;
}

export interface DisbursePayrollInput {
  paymentMethod: 'BANK' | 'CASH' | 'SPLIT';
  bankAmount?: number | string;
  cashAmount?: number | string;
  paymentReference?: string;
}

type UnifiedStaffMember = {
  employeeId: number | null;
  userId: number | null;
  fullName: string;
  staffCategory: string | null;
  isDoctor: boolean;
  commissionRate: Prisma.Decimal | string | number | null;
  payBasis: string;
  basicSalary: Prisma.Decimal;
  housingAllowance: Prisma.Decimal;
  transportAllowance: Prisma.Decimal;
  otherAllowance: Prisma.Decimal;
  hourlyRate: Prisma.Decimal;
  fixedShift6hRate: Prisma.Decimal;
  fixedShift12hRate: Prisma.Decimal;
  fixedShift24hRate: Prisma.Decimal;
  onCallDailyRate: Prisma.Decimal;
  hireDate: Date | null;
  terminationDate: Date | null;
  status: string;
  maritalStatus: MaritalStatus | null;
  dependentsCount: number;
  isTaxExempt: boolean;
  isSocialInsuranceExempt: boolean;
  socialInsuranceRate: Prisma.Decimal | null;
  costCenterId: number | null;
};

function csvEscape(val: string | number | null | undefined): string {
  let raw = val === null || val === undefined ? '' : String(val);
  // Protect Excel/Sheets from formula injection
  if (/^[=+\-@\t\r]/.test(raw)) {
    raw = `'${raw}`;
  }
  return `"${raw.replace(/"/g, '""')}"`;
}

@Injectable()
export class PayrollService {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    private prisma: PrismaService,
    private accounting: AccountingService,
    private attendanceService: AttendanceService,
    private commissionService: CommissionService,
  ) {}

  // =========================================================================
  // 0. LIBYAN POST-2025 STATUTORY PAYROLL POLICY (0% JIHAD TAX)
  // =========================================================================

  async getStatutoryPolicy(hospitalId: number) {
    const active = await this.prisma.payrollStatutoryPolicy.findFirst({
      where: { hospitalId, isActive: true },
      orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
    });
    return {
      policy: active,
      defaults: LIBYA_2025_STATUTORY_DEFAULTS,
      jihadTaxStatus: LIBYA_2025_STATUTORY_DEFAULTS.jihadTaxStatus,
    };
  }

  async upsertStatutoryPolicy(
    hospitalId: number,
    userId: number,
    input: StatutoryPolicyUpsertInput,
  ) {
    const effDate = input.effectiveFrom
      ? new Date(input.effectiveFrom)
      : new Date('2025-07-01T00:00:00.000Z');
    if (Number.isNaN(effDate.getTime())) {
      throw new BadRequestException('تاريخ سريان السياسة غير صالح.');
    }

    const empSsRate = Money.toRateDbString(
      input.employeeSocialSecurityRate ??
        LIBYA_2025_STATUTORY_DEFAULTS.employeeSocialSecurityRate,
    );
    const employerSsRate = Money.toRateDbString(
      input.employerSocialSecurityRate ??
        LIBYA_2025_STATUTORY_DEFAULTS.employerSocialSecurityRate,
    );
    const solRate = Money.toRateDbString(
      input.solidarityRate ?? LIBYA_2025_STATUTORY_DEFAULTS.solidarityRate,
    );
    const firstRate = Money.toRateDbString(
      input.firstBracketRate ?? LIBYA_2025_STATUTORY_DEFAULTS.firstBracketRate,
    );
    const excessRate = Money.toRateDbString(
      input.excessBracketRate ??
        LIBYA_2025_STATUTORY_DEFAULTS.excessBracketRate,
    );

    if (
      Money.decimal(empSsRate).lt(0) ||
      Money.decimal(empSsRate).gt(1) ||
      Money.decimal(employerSsRate).lt(0) ||
      Money.decimal(employerSsRate).gt(1) ||
      Money.decimal(solRate).lt(0) ||
      Money.decimal(solRate).gt(1) ||
      Money.decimal(firstRate).lt(0) ||
      Money.decimal(firstRate).gt(1) ||
      Money.decimal(excessRate).lt(0) ||
      Money.decimal(excessRate).gt(1)
    ) {
      throw new BadRequestException('النسب القانونية يجب أن تكون بين 0 و 1.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      const existing = await tx.payrollStatutoryPolicy.findFirst({
        where: { hospitalId, isActive: true },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
      });

      const data = {
        name: input.name?.trim() || LIBYA_2025_STATUTORY_DEFAULTS.name,
        effectiveFrom: effDate,
        isActive: input.isActive ?? true,
        employeeSocialSecurityRate: empSsRate,
        employerSocialSecurityRate: employerSsRate,
        solidarityEnabled:
          input.solidarityEnabled ??
          LIBYA_2025_STATUTORY_DEFAULTS.solidarityEnabled,
        solidarityRate: solRate,
        taxEnabled:
          input.taxEnabled ?? LIBYA_2025_STATUTORY_DEFAULTS.taxEnabled,
        singleMonthlyExemption: Money.toDbString(
          input.singleMonthlyExemption ??
            LIBYA_2025_STATUTORY_DEFAULTS.singleMonthlyExemption,
        ),
        marriedMonthlyExemption: Money.toDbString(
          input.marriedMonthlyExemption ??
            LIBYA_2025_STATUTORY_DEFAULTS.marriedMonthlyExemption,
        ),
        childMonthlyExemption: Money.toDbString(
          input.childMonthlyExemption ??
            LIBYA_2025_STATUTORY_DEFAULTS.childMonthlyExemption,
        ),
        firstBracketLimit: Money.toDbString(
          input.firstBracketLimit ??
            LIBYA_2025_STATUTORY_DEFAULTS.firstBracketLimit,
        ),
        firstBracketRate: firstRate,
        excessBracketRate: excessRate,
        enforceFourEyesApproval: input.enforceFourEyesApproval ?? true,
        enforceRegulatoryHolds:
          input.enforceRegulatoryHolds ??
          existing?.enforceRegulatoryHolds ??
          false,
        enforceUnresolvedAbsenceGate:
          input.enforceUnresolvedAbsenceGate ??
          existing?.enforceUnresolvedAbsenceGate ??
          false,
        commissionBasisMode:
          input.commissionBasisMode ??
          existing?.commissionBasisMode ??
          CommissionBasisMode.BILLED_ISSUED,
        updatedById: userId,
      };

      const record = existing
        ? await tx.payrollStatutoryPolicy.update({
            where: { id: existing.id },
            data,
          })
        : await tx.payrollStatutoryPolicy.create({
            data: {
              hospitalId,
              createdById: userId,
              ...data,
            },
          });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'UPSERT_PAYROLL_STATUTORY_POLICY',
        entity: 'PayrollStatutoryPolicy',
        entityId: record.id,
        details: {
          name: record.name,
          effectiveFrom: effDate.toISOString().slice(0, 10),
          employeeSocialSecurityRate: empSsRate,
          employerSocialSecurityRate: employerSsRate,
          solidarityEnabled: record.solidarityEnabled,
          taxEnabled: record.taxEnabled,
          jihadTax: '0.000',
        },
      });

      return record;
    });

    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return {
      policy: saved,
      jihadTaxStatus: LIBYA_2025_STATUTORY_DEFAULTS.jihadTaxStatus,
    };
  }

  async seedLibya2025StatutoryPolicy(hospitalId: number, userId: number) {
    return this.upsertStatutoryPolicy(hospitalId, userId, {
      name: LIBYA_2025_STATUTORY_DEFAULTS.name,
      effectiveFrom: '2025-07-01',
      isActive: true,
      employeeSocialSecurityRate:
        LIBYA_2025_STATUTORY_DEFAULTS.employeeSocialSecurityRate,
      employerSocialSecurityRate:
        LIBYA_2025_STATUTORY_DEFAULTS.employerSocialSecurityRate,
      solidarityEnabled: LIBYA_2025_STATUTORY_DEFAULTS.solidarityEnabled,
      solidarityRate: LIBYA_2025_STATUTORY_DEFAULTS.solidarityRate,
      taxEnabled: LIBYA_2025_STATUTORY_DEFAULTS.taxEnabled,
      singleMonthlyExemption:
        LIBYA_2025_STATUTORY_DEFAULTS.singleMonthlyExemption,
      marriedMonthlyExemption:
        LIBYA_2025_STATUTORY_DEFAULTS.marriedMonthlyExemption,
      childMonthlyExemption:
        LIBYA_2025_STATUTORY_DEFAULTS.childMonthlyExemption,
      firstBracketLimit: LIBYA_2025_STATUTORY_DEFAULTS.firstBracketLimit,
      firstBracketRate: LIBYA_2025_STATUTORY_DEFAULTS.firstBracketRate,
      excessBracketRate: LIBYA_2025_STATUTORY_DEFAULTS.excessBracketRate,
      enforceFourEyesApproval: true,
      commissionBasisMode: CommissionBasisMode.BILLED_ISSUED,
    });
  }

  // =========================================================================
  // 1. UNIFIED EMPLOYEE-CENTRIC PAYROLL GENERATION
  // =========================================================================

  async generatePayroll(
    hospitalId: number,
    userId: number,
    month: number,
    year: number,
    runType: 'REGULAR' | 'OFF_CYCLE' | 'SUPPLEMENTAL' = 'REGULAR',
  ) {
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException(
        'الشهر يجب أن يكون رقماً صحيحاً بين 1 و 12.',
      );
    }
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new BadRequestException('السنة يجب أن تكون رقماً صحيحاً صالحاً.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(
      async (tx) => {
        committedAudit = null;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

        if (runType === 'REGULAR') {
          const existing = await tx.payrollRun.findFirst({
            where: {
              hospitalId,
              month,
              year,
              runType: 'REGULAR',
              status: {
                notIn: [PayrollStatus.CANCELLED, PayrollStatus.REVERSED],
              },
            },
          });

          if (existing) {
            if (
              existing.status === PayrollStatus.DRAFT ||
              existing.status === PayrollStatus.RETURNED_TO_HR
            ) {
              await tx.payrollSlip.deleteMany({
                where: { payrollRunId: existing.id },
              });
              await tx.payrollRun.delete({ where: { id: existing.id } });
            } else if (
              existing.status === PayrollStatus.PENDING_FINANCE_REVIEW
            ) {
              throw new BadRequestException(
                `كشف رواتب شهر ${month}/${year} محال حاليًا للمراجعة المالية ولا يمكن إعادة توليده قبل إرجاعه من الإدارة المالية.`,
              );
            } else {
              throw new BadRequestException(
                `يوجد كشف رواتب معتمد لشهر ${month}/${year}.`,
              );
            }
          }
        }

        const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
        const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

        const [employeeRows, legacyUsers, activePolicy, activeTaxBrackets] =
          await Promise.all([
            tx.employee.findMany({
              where: {
                hospitalId,
                deletedAt: null,
                isActive: true,
                status: { notIn: ['SUSPENDED'] },
              },
              include: {
                department: { select: { costCenterId: true } },
                user: {
                  select: {
                    id: true,
                    fullName: true,
                    isDoctor: true,
                    commissionRate: true,
                    isDeleted: true,
                    isActive: true,
                    department: { select: { costCenterId: true } },
                  },
                },
              },
              orderBy: { id: 'asc' },
            }),
            tx.user.findMany({
              where: {
                hospitalId,
                isActive: true,
                isDeleted: false,
                employeeProfile: { is: null },
              },
              include: {
                department: { select: { costCenterId: true } },
              },
              orderBy: { id: 'asc' },
            }),
            tx.payrollStatutoryPolicy.findFirst({
              where: {
                hospitalId,
                isActive: true,
                effectiveFrom: { lte: endDate },
              },
              orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
            }),
            tx.taxBracket.findMany({
              where: { hospitalId, isActive: true },
              orderBy: [{ sortOrder: 'asc' }, { fromAmount: 'asc' }],
            }),
          ]);

        // Unify all staff into a single canonical list (zero duplicate processing)
        const staffList: UnifiedStaffMember[] = [
          ...employeeRows.map((e) => ({
            employeeId: e.id,
            userId: e.user && !e.user.isDeleted ? e.user.id : null,
            fullName: e.fullName,
            staffCategory: e.staffCategory ?? null,
            isDoctor: Boolean(e.user?.isDoctor),
            commissionRate: e.user?.commissionRate ?? null,
            payBasis: e.payBasis || 'MONTHLY',
            basicSalary: e.basicSalary,
            housingAllowance: e.housingAllowance,
            transportAllowance: e.transportAllowance,
            otherAllowance: e.otherAllowance,
            hourlyRate: e.hourlyRate,
            fixedShift6hRate: e.fixedShift6hRate,
            fixedShift12hRate: e.fixedShift12hRate,
            fixedShift24hRate: e.fixedShift24hRate,
            onCallDailyRate: e.onCallDailyRate,
            hireDate: e.hireDate,
            terminationDate: e.terminationDate,
            status: e.status,
            maritalStatus: e.maritalStatus,
            dependentsCount: e.dependentsCount ?? 0,
            isTaxExempt: e.isTaxExempt,
            isSocialInsuranceExempt: e.isSocialInsuranceExempt,
            socialInsuranceRate: e.socialInsuranceRate,
            costCenterId:
              e.department?.costCenterId ??
              e.user?.department?.costCenterId ??
              null,
          })),
          ...legacyUsers.map((u) => ({
            employeeId: null,
            userId: u.id,
            fullName: u.fullName,
            staffCategory: null,
            isDoctor: Boolean(u.isDoctor),
            commissionRate: u.commissionRate ?? null,
            payBasis: u.payBasis || 'MONTHLY',
            basicSalary: u.basicSalary,
            housingAllowance: u.housingAllowance,
            transportAllowance: u.transportAllowance,
            otherAllowance: u.otherAllowance,
            hourlyRate: u.hourlyRate,
            fixedShift6hRate: u.fixedShift6hRate,
            fixedShift12hRate: u.fixedShift12hRate,
            fixedShift24hRate: u.fixedShift24hRate,
            onCallDailyRate: Money.decimal(0),
            hireDate: u.hireDate,
            terminationDate: u.terminationDate,
            status: u.employmentStatus,
            maritalStatus: null,
            dependentsCount: 0,
            isTaxExempt: u.isTaxExempt,
            isSocialInsuranceExempt: u.isSocialInsuranceExempt,
            socialInsuranceRate: null,
            costCenterId: u.department?.costCenterId ?? null,
          })),
        ];

        // HR-Wave 3: Unresolved Absence Gate (when enabled on active statutory policy)
        if (activePolicy?.enforceUnresolvedAbsenceGate) {
          const unresolvedAbsences = await tx.attendanceRecord.findMany({
            where: {
              hospitalId,
              date: { gte: startDate, lte: endDate },
              status: 'ABSENT',
              OR: [
                { absenceAuthorization: null },
                { absenceAuthorization: 'PENDING' },
              ],
            },
            include: {
              employee: { select: { employeeNo: true, fullName: true } },
              user: { select: { username: true, fullName: true } },
            },
            take: 100,
          });
          if (unresolvedAbsences.length > 0) {
            const sample = [
              ...new Set(
                unresolvedAbsences.map(
                  (a) =>
                    a.employee?.employeeNo ??
                    a.employee?.fullName ??
                    a.user?.username ??
                    a.user?.fullName ??
                    `#${a.id}`,
                ),
              ),
            ].slice(0, 5);
            throw new BadRequestException(
              `لا يمكن توليد كشف المرتبات: يوجد ${unresolvedAbsences.length} سجل غياب غير مصنّف يحتاج قرار الموارد البشرية (${sample.join('، ')}).`,
            );
          }
        }

        const policySnapshotJson: Prisma.InputJsonValue | undefined =
          activePolicy
            ? ({
                policyId: activePolicy.id,
                name: activePolicy.name,
                effectiveFrom: activePolicy.effectiveFrom
                  .toISOString()
                  .slice(0, 10),
                employeeSocialSecurityRate: Money.toRateDbString(
                  activePolicy.employeeSocialSecurityRate,
                ),
                employerSocialSecurityRate: Money.toRateDbString(
                  activePolicy.employerSocialSecurityRate,
                ),
                solidarityEnabled: activePolicy.solidarityEnabled,
                solidarityRate: Money.toRateDbString(
                  activePolicy.solidarityRate,
                ),
                taxEnabled: activePolicy.taxEnabled,
                singleMonthlyExemption: Money.toDbString(
                  activePolicy.singleMonthlyExemption,
                ),
                marriedMonthlyExemption: Money.toDbString(
                  activePolicy.marriedMonthlyExemption,
                ),
                childMonthlyExemption: Money.toDbString(
                  activePolicy.childMonthlyExemption,
                ),
                firstBracketLimit: Money.toDbString(
                  activePolicy.firstBracketLimit,
                ),
                firstBracketRate: Money.toRateDbString(
                  activePolicy.firstBracketRate,
                ),
                excessBracketRate: Money.toRateDbString(
                  activePolicy.excessBracketRate,
                ),
                commissionBasisMode: activePolicy.commissionBasisMode,
                enforceFourEyesApproval: activePolicy.enforceFourEyesApproval,
                enforceRegulatoryHolds: activePolicy.enforceRegulatoryHolds,
                enforceUnresolvedAbsenceGate:
                  activePolicy.enforceUnresolvedAbsenceGate,
                jihadTax: '0.000',
              } as Prisma.InputJsonValue)
            : undefined;

        const run = await tx.payrollRun.create({
          data: {
            hospitalId,
            month,
            year,
            runType,
            status: PayrollStatus.DRAFT,
            createdById: userId,
            policySnapshotJson: policySnapshotJson ?? Prisma.JsonNull,
          },
        });

        let totalBasicDec = Money.decimal(0);
        let totalAllowancesDec = Money.decimal(0);
        let totalDeductionsDec = Money.decimal(0);
        let totalNetDec = Money.decimal(0);
        let totalEmployerSsDec = Money.decimal(0);
        let totalEmployeeSsDec = Money.decimal(0);
        let totalSolidarityDec = Money.decimal(0);
        let totalTaxDec = Money.decimal(0);
        let processedCount = 0;

        for (const emp of staffList) {
          const ownerFilters: Array<
            { employeeId: number } | { userId: number }
          > = [
            ...(emp.employeeId ? [{ employeeId: emp.employeeId }] : []),
            ...(emp.userId ? [{ userId: emp.userId }] : []),
          ];

          // Mid-month hire/termination proration for MONTHLY employees
          const proration =
            emp.payBasis === 'MONTHLY'
              ? calculateMonthlyProration(
                  emp.hireDate,
                  emp.terminationDate,
                  startDate,
                  endDate,
                )
              : {
                  activeDays: 1,
                  monthDays: 1,
                  prorationFactor: '1.000000',
                  isEligible: true,
                };

          if (emp.hireDate && !proration.isEligible) {
            continue;
          }

          processedCount += 1;

          // Unified attendance, night shift allowance & on-call stats for EVERY staff member
          const stats = await this.attendanceService.getUnifiedMonthlyStats({
            hospitalId,
            employeeId: emp.employeeId,
            userId: emp.userId,
            startDate,
            endDate,
            tx,
          });

          const prorationDec = Money.decimal(proration.prorationFactor);
          const payBasis = emp.payBasis || 'MONTHLY';
          let basicDec = Money.roundDecimal(emp.basicSalary ?? 0);
          let housingDec = Money.roundDecimal(emp.housingAllowance ?? 0);
          let transportDec = Money.roundDecimal(emp.transportAllowance ?? 0);
          let otherBaseDec = Money.roundDecimal(emp.otherAllowance ?? 0);

          if (payBasis === 'MONTHLY' && prorationDec.lt(1)) {
            basicDec = Money.roundDecimal(
              Money.rateDecimal(basicDec, prorationDec),
              3,
            );
            housingDec = Money.roundDecimal(
              Money.rateDecimal(housingDec, prorationDec),
              3,
            );
            transportDec = Money.roundDecimal(
              Money.rateDecimal(transportDec, prorationDec),
              3,
            );
            otherBaseDec = Money.roundDecimal(
              Money.rateDecimal(otherBaseDec, prorationDec),
              3,
            );
          }

          let workedHoursDec = Money.decimal(0);
          let workedShiftsCount = 0;
          let dailyRateDec = Money.divide(emp.basicSalary ?? 0, 30);
          let hourlyRateDec = Money.divide(dailyRateDec, 8);
          let minuteRateDec = Money.divide(hourlyRateDec, 60);

          if (payBasis === 'HOURLY' || payBasis === 'FIXED_SHIFT') {
            const monthAttendance = await tx.attendanceRecord.findMany({
              where: {
                OR: ownerFilters,
                date: { gte: startDate, lte: endDate },
                checkIn: { not: null },
              },
              orderBy: { date: 'asc' },
            });
            const [shiftDays, legacyRosters] = await Promise.all([
              emp.employeeId
                ? tx.employeeShiftDay.findMany({
                    where: {
                      hospitalId,
                      employeeId: emp.employeeId,
                      rosterDate: { gte: startDate, lte: endDate },
                    },
                    include: { shift: true },
                  })
                : Promise.resolve([]),
              tx.employeeRoster.findMany({
                where: {
                  hospitalId,
                  OR: ownerFilters,
                  date: { gte: startDate, lte: endDate },
                },
                include: { shift: true },
              }),
            ]);
            const shiftByDay = new Map<
              string,
              { startTime: string; endTime: string }
            >();
            for (const r of legacyRosters) {
              shiftByDay.set(r.date.toISOString().slice(0, 10), r.shift);
            }
            for (const sd of shiftDays) {
              if (sd.shift) {
                shiftByDay.set(
                  sd.rosterDate.toISOString().slice(0, 10),
                  sd.shift,
                );
              }
            }

            let shiftEarningsDec = Money.decimal(0);
            for (const att of monthAttendance) {
              workedShiftsCount += 1;
              let hoursNum = 0;
              if (att.checkIn && att.checkOut && att.checkOut > att.checkIn) {
                hoursNum =
                  (att.checkOut.getTime() - att.checkIn.getTime()) / 3600000;
              } else {
                const shift = shiftByDay.get(
                  att.date.toISOString().slice(0, 10),
                );
                if (shift) {
                  hoursNum = computeShiftDurationHours(
                    shift.startTime,
                    shift.endTime,
                  );
                }
              }
              if (hoursNum > 0) {
                workedHoursDec = workedHoursDec.plus(
                  Money.roundDecimal(hoursNum, 3),
                );
              }
              if (payBasis === 'FIXED_SHIFT') {
                const shift = shiftByDay.get(
                  att.date.toISOString().slice(0, 10),
                );
                const shiftHours = shift
                  ? computeShiftDurationHours(shift.startTime, shift.endTime)
                  : hoursNum || 8;
                const shiftRateStr = resolveFixedShiftRate(shiftHours, {
                  fixedShift6hRate: emp.fixedShift6hRate,
                  fixedShift12hRate: emp.fixedShift12hRate,
                  fixedShift24hRate: emp.fixedShift24hRate,
                });
                shiftEarningsDec = Money.sumPosted(
                  shiftEarningsDec,
                  shiftRateStr,
                );
              }
            }

            if (payBasis === 'HOURLY') {
              hourlyRateDec = Money.decimal(emp.hourlyRate ?? 0);
              basicDec = Money.roundDecimal(
                Money.multiply(workedHoursDec, hourlyRateDec),
              );
            } else {
              basicDec = shiftEarningsDec;
              hourlyRateDec = Money.decimal(emp.hourlyRate ?? 0).gt(0)
                ? Money.decimal(emp.hourlyRate)
                : workedHoursDec.gt(0)
                  ? Money.divide(basicDec, workedHoursDec)
                  : Money.decimal(0);
            }
            dailyRateDec = Money.decimal(0);
            minuteRateDec = Money.divide(hourlyRateDec, 60);
          }

          // 1. Attendance & Unpaid Leave deductions (applied equally to ALL employees!)
          const absentDeductionDec =
            payBasis === 'MONTHLY'
              ? Money.multiply(stats.absentDays, dailyRateDec)
              : Money.decimal(0);
          const lateDeductionDec = Money.multiply(
            stats.totalLateMinutes,
            minuteRateDec,
          );

          const unpaidLeaves = await tx.leaveRequest.findMany({
            where: {
              hospitalId,
              OR: ownerFilters,
              type: LeaveType.UNPAID,
              status: LeaveStatus.APPROVED,
              startDate: { lte: endDate },
              endDate: { gte: startDate },
            },
            select: { startDate: true, endDate: true },
          });
          let unpaidDays = 0;
          for (const ul of unpaidLeaves) {
            const overlapStart =
              ul.startDate > startDate ? ul.startDate : startDate;
            const overlapEnd = ul.endDate < endDate ? ul.endDate : endDate;
            const sUtc = Date.UTC(
              overlapStart.getUTCFullYear(),
              overlapStart.getUTCMonth(),
              overlapStart.getUTCDate(),
            );
            const eUtc = Date.UTC(
              overlapEnd.getUTCFullYear(),
              overlapEnd.getUTCMonth(),
              overlapEnd.getUTCDate(),
            );
            if (eUtc >= sUtc) {
              unpaidDays += Math.floor((eUtc - sUtc) / 86400000) + 1;
            }
          }
          const unpaidLeaveDeductionDec =
            payBasis === 'MONTHLY'
              ? Money.roundDecimal(Money.multiply(unpaidDays, dailyRateDec))
              : Money.decimal(0);

          // 1.b Recurring & one-time allowances/deductions
          const compItems = await tx.employeeDeduction.findMany({
            where: {
              hospitalId,
              OR: ownerFilters,
              isActive: true,
              effectiveFrom: { lte: endDate },
              AND: [
                {
                  OR: [
                    { effectiveTo: null },
                    { effectiveTo: { gte: startDate } },
                  ],
                },
              ],
            },
            select: {
              id: true,
              kind: true,
              category: true,
              amount: true,
              isRecurring: true,
              appliedInPayrollRunId: true,
            },
          });

          const applicableComp = compItems.filter(
            (c) =>
              (c.isRecurring || c.appliedInPayrollRunId === null) &&
              !(
                emp.isSocialInsuranceExempt && c.category === 'SOCIAL_SECURITY'
              ) &&
              // Avoid double-charging manual SOCIAL_SECURITY item when statutory policy is active
              !(activePolicy && c.category === 'SOCIAL_SECURITY'),
          );
          const recurringAllowanceDec = applicableComp
            .filter((c) => c.kind === 'ALLOWANCE')
            .reduce(
              (acc, item) => Money.sumPosted(acc, item.amount),
              Money.decimal(0),
            );
          const recurringDeductionDec = applicableComp
            .filter((c) => c.kind === 'DEDUCTION')
            .reduce(
              (acc, item) => Money.sumPosted(acc, item.amount),
              Money.decimal(0),
            );
          const manualSocialSecurityDec = applicableComp
            .filter(
              (c) => c.kind === 'DEDUCTION' && c.category === 'SOCIAL_SECURITY',
            )
            .reduce(
              (acc, item) => Money.sumPosted(acc, item.amount),
              Money.decimal(0),
            );

          // 1.c Active advance/loan installments (for both login & standalone employees)
          const activeAdvances = await tx.employeeAdvance.findMany({
            where: {
              hospitalId,
              OR: ownerFilters,
              status: 'APPROVED',
              remainingAmount: { gt: 0 },
            },
            orderBy: { id: 'asc' },
            select: {
              id: true,
              advanceNumber: true,
              monthlyDeduction: true,
              remainingAmount: true,
            },
          });
          const loanInstallments: Array<{
            advanceId: number;
            advanceNumber: string;
            amount: string;
          }> = [];
          let advanceDeductionDec = Money.decimal(0);
          for (const adv of activeAdvances) {
            const remDec = Money.roundDecimal(adv.remainingAmount, 3);
            const monDec = Money.roundDecimal(adv.monthlyDeduction, 3);
            const installmentDec = remDec.lt(monDec) ? remDec : monDec;
            if (installmentDec.gt(0)) {
              advanceDeductionDec = Money.sumPosted(
                advanceDeductionDec,
                installmentDec,
              );
              loanInstallments.push({
                advanceId: adv.id,
                advanceNumber: adv.advanceNumber,
                amount: Money.toDbString(installmentDec),
              });
            }
          }

          const attendanceDeductionDec = Money.roundDecimal(
            Money.addDecimal(absentDeductionDec, lateDeductionDec),
          );

          // 2. Overtime pay (attendance overtime + approved OvertimeRequest)
          const attendanceOvertimeDec = Money.roundDecimal(
            Money.multiply(
              Money.multiply(stats.overtimeHours, hourlyRateDec),
              1.5,
            ),
          );
          const approvedOvertimes = await tx.overtimeRequest.findMany({
            where: {
              hospitalId,
              OR: ownerFilters,
              status: 'APPROVED',
              appliedInPayrollRunId: null,
              date: { gte: startDate, lte: endDate },
            },
            select: { approvedHours: true, multiplier: true },
          });
          let requestOvertimeDec = Money.decimal(0);
          for (const ot of approvedOvertimes) {
            if (ot.approvedHours) {
              requestOvertimeDec = Money.sumPosted(
                requestOvertimeDec,
                Money.roundDecimal(
                  Money.multiply(
                    Money.multiply(ot.approvedHours, hourlyRateDec),
                    ot.multiplier,
                  ),
                ),
              );
            }
          }
          const overtimePayDec = Money.sumPosted(
            attendanceOvertimeDec,
            requestOvertimeDec,
          );

          // 2.b Night Shift & On-Call Medical Allowances
          const nightShiftAllowanceDec = Money.roundDecimal(
            stats.nightShiftAllowance,
            3,
          );
          const onCallAllowanceDec =
            stats.onCallDaysCount > 0 && Money.isPositive(emp.onCallDailyRate)
              ? Money.roundDecimal(
                  Money.multiply(stats.onCallDaysCount, emp.onCallDailyRate),
                  3,
                )
              : Money.decimal(0);

          // 2.c Doctor & Surgery Commissions (3-mode engine + anti-double-settlement exclusion)
          let commissionDec = Money.decimal(0);
          if (emp.userId) {
            const [surgeryTeamEntries, settledLines] = await Promise.all([
              tx.surgeryTeam.findMany({
                where: {
                  userId: emp.userId,
                  surgeryCase: {
                    hospitalId,
                    status: SurgeryStatus.COMPLETED,
                    OR: [
                      { actualEnd: { gte: startDate, lte: endDate } },
                      {
                        actualEnd: null,
                        scheduledStart: { gte: startDate, lte: endDate },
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
                    doctorId: emp.userId,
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
            ]);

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

            const doctorCharges = emp.isDoctor
              ? await tx.encounterCharge.findMany({
                  where: {
                    hospitalId,
                    performerId: emp.userId,
                    createdAt: { gte: startDate, lte: endDate },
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
                                refunds: {
                                  select: { status: true, amount: true },
                                },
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
                })
              : [];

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
                    emp.userId,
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
                      emp.userId,
                      sType,
                      tx,
                    );
            }

            const breakdown = computeDoctorCommissionBreakdown({
              basisMode:
                activePolicy?.commissionBasisMode ??
                CommissionBasisMode.BILLED_ISSUED,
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
                    serviceType:
                      ch.serviceItem?.type ?? ServiceType.CONSULTATION,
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
              userFractionRate: emp.commissionRate ?? 0,
              excludedChargeIds,
              excludedSurgeryTeamIds,
            });

            commissionDec = Money.decimal(breakdown.totalCommission);
          }

          const otherAllowanceDec = Money.roundDecimal(
            Money.sumDecimal(
              otherBaseDec,
              commissionDec,
              overtimePayDec,
              nightShiftAllowanceDec,
              onCallAllowanceDec,
              recurringAllowanceDec,
            ),
          );
          const totalAdditionsSlipDec = Money.roundDecimal(
            Money.sumDecimal(housingDec, transportDec, otherAllowanceDec),
          );

          // 3. Statutory Deductions (Libyan Post-2025 Policy OR legacy TaxBracket fallback)
          const adjustedGrossDec = Money.subtractDecimal(
            Money.addDecimal(basicDec, totalAdditionsSlipDec),
            Money.sumPosted(attendanceDeductionDec, unpaidLeaveDeductionDec),
          );

          let employeeSsDec = Money.decimal(0);
          let employerSsDec = Money.decimal(0);
          let solidarityDec = Money.decimal(0);
          let familyExemptionDec = Money.decimal(0);
          let taxableIncomeDec = Money.decimal(0);
          let taxDeductionDec = Money.decimal(0);
          let statutoryBreakdownJson: Prisma.InputJsonValue | undefined;

          if (activePolicy) {
            const statutory = calculateLibyanStatutoryPayroll({
              grossSalary: adjustedGrossDec,
              policy: activePolicy,
              maritalStatus: emp.maritalStatus,
              dependentsCount: emp.dependentsCount,
              isTaxExempt: emp.isTaxExempt,
              isSocialInsuranceExempt: emp.isSocialInsuranceExempt,
              customEmployeeSocialSecurityRate: emp.socialInsuranceRate,
            });
            employeeSsDec = Money.decimal(statutory.employeeSocialSecurity);
            employerSsDec = Money.decimal(statutory.employerSocialSecurity);
            solidarityDec = Money.decimal(statutory.solidarityDeduction);
            familyExemptionDec = Money.decimal(statutory.familyExemptionAmount);
            taxableIncomeDec = Money.decimal(statutory.taxableIncome);
            taxDeductionDec = Money.decimal(statutory.incomeTax);
            statutoryBreakdownJson =
              statutory.statutoryBreakdownJson as unknown as Prisma.InputJsonValue;
          } else {
            taxableIncomeDec = adjustedGrossDec.gt(manualSocialSecurityDec)
              ? Money.subtractDecimal(adjustedGrossDec, manualSocialSecurityDec)
              : Money.decimal(0);
            taxDeductionDec =
              !emp.isTaxExempt && activeTaxBrackets.length > 0
                ? Money.decimal(
                    calculateProgressiveTax(
                      taxableIncomeDec,
                      activeTaxBrackets,
                    ),
                  )
                : Money.decimal(0);
          }

          const finalDeductionsSlipDec = Money.sumPosted(
            attendanceDeductionDec,
            unpaidLeaveDeductionDec,
            recurringDeductionDec,
            advanceDeductionDec,
            employeeSsDec,
            solidarityDec,
            taxDeductionDec,
          );
          const netSlipDec = Money.roundDecimal(
            Money.subtractDecimal(
              Money.addDecimal(basicDec, totalAdditionsSlipDec),
              finalDeductionsSlipDec,
            ),
          );

          // HR-Wave 3: Medical credential regulatory hold (when enabled on active policy)
          let isHold = false;
          let holdReason: string | null = null;
          if (activePolicy?.enforceRegulatoryHolds) {
            const creds = ownerFilters.length
              ? await tx.staffCredential.findMany({
                  where: { hospitalId, OR: ownerFilters },
                  select: {
                    credentialType: true,
                    title: true,
                    expiryDate: true,
                    status: true,
                  },
                })
              : [];
            const holdEval = evaluateMedicalRegulatoryHold(
              { staffCategory: emp.staffCategory, isDoctor: emp.isDoctor },
              creds,
              endDate,
            );
            isHold = holdEval.isHold;
            holdReason = holdEval.holdReason;
          }

          await tx.payrollSlip.create({
            data: {
              payrollRunId: run.id,
              userId: emp.userId,
              employeeId: emp.employeeId,
              isHold,
              holdReason,
              basicSalary: Money.toDbString(basicDec),
              housingAllowance: Money.toDbString(housingDec),
              transportAllowance: Money.toDbString(transportDec),
              otherAllowance: Money.toDbString(otherAllowanceDec),
              nightShiftAllowance: Money.toDbString(nightShiftAllowanceDec),
              onCallAllowance: Money.toDbString(onCallAllowanceDec),
              deductions: Money.toDbString(finalDeductionsSlipDec),
              netSalary: Money.toDbString(netSlipDec),
              commissionAmount: Money.toDbString(commissionDec),
              payBasis,
              workedHours: Money.toDbString(workedHoursDec),
              workedShiftsCount,
              nightShiftsCount: stats.nightShiftsCount,
              onCallDaysCount: stats.onCallDaysCount,
              prorationFactor: proration.prorationFactor,
              employeeSocialSecurity: Money.toDbString(employeeSsDec),
              employerSocialSecurity: Money.toDbString(employerSsDec),
              solidarityDeduction: Money.toDbString(solidarityDec),
              familyExemptionAmount: Money.toDbString(familyExemptionDec),
              taxableIncome: Money.toDbString(taxableIncomeDec),
              taxDeduction: Money.toDbString(taxDeductionDec),
              advanceDeduction: Money.toDbString(advanceDeductionDec),
              recurringDeduction: Money.toDbString(recurringDeductionDec),
              unpaidLeaveDeduction: Money.toDbString(unpaidLeaveDeductionDec),
              overtimePay: Money.toDbString(overtimePayDec),
              costCenterId: emp.costCenterId,
              statutoryBreakdownJson: statutoryBreakdownJson ?? Prisma.JsonNull,
              loanInstallmentsJson: loanInstallments.length
                ? (loanInstallments as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            },
          });

          totalBasicDec = Money.sumPosted(totalBasicDec, basicDec);
          totalAllowancesDec = Money.sumPosted(
            totalAllowancesDec,
            totalAdditionsSlipDec,
          );
          totalDeductionsDec = Money.sumPosted(
            totalDeductionsDec,
            finalDeductionsSlipDec,
          );
          totalNetDec = Money.sumPosted(totalNetDec, netSlipDec);
          totalEmployerSsDec = Money.sumPosted(
            totalEmployerSsDec,
            employerSsDec,
          );
          totalEmployeeSsDec = Money.sumPosted(
            totalEmployeeSsDec,
            employeeSsDec,
          );
          totalSolidarityDec = Money.sumPosted(
            totalSolidarityDec,
            solidarityDec,
          );
          totalTaxDec = Money.sumPosted(totalTaxDec, taxDeductionDec);
        }

        const updatedRun = await tx.payrollRun.update({
          where: { id: run.id },
          data: {
            totalBasic: Money.toDbString(totalBasicDec),
            totalAllowances: Money.toDbString(totalAllowancesDec),
            totalDeductions: Money.toDbString(totalDeductionsDec),
            totalNet: Money.toDbString(totalNetDec),
            totalEmployerSocialSecurity: Money.toDbString(totalEmployerSsDec),
            totalEmployeeSocialSecurity: Money.toDbString(totalEmployeeSsDec),
            totalSolidarity: Money.toDbString(totalSolidarityDec),
            totalTax: Money.toDbString(totalTaxDec),
          },
        });

        const auditFields = {
          hospitalId,
          userId,
          action: 'GENERATE_PAYROLL_RUN',
          entity: 'PayrollRun',
          entityId: updatedRun.id,
          details: {
            month,
            year,
            runType,
            employeesCount: processedCount,
            statutoryPolicyId: activePolicy?.id ?? null,
            totalBasic: Money.toDbString(totalBasicDec),
            totalAllowances: Money.toDbString(totalAllowancesDec),
            totalDeductions: Money.toDbString(totalDeductionsDec),
            totalNet: Money.toDbString(totalNetDec),
            totalEmployerSocialSecurity: Money.toDbString(totalEmployerSsDec),
            totalEmployeeSocialSecurity: Money.toDbString(totalEmployeeSsDec),
            totalSolidarity: Money.toDbString(totalSolidarityDec),
            totalTax: Money.toDbString(totalTaxDec),
          },
        };
        await appendChainedAuditInTransaction(tx, auditFields);
        committedAudit = auditFields;

        return updatedRun;
      },
      { timeout: 60000 },
    );
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 1.b SUBMIT TO FINANCE REVIEW (HR: DRAFT | RETURNED_TO_HR -> PENDING_FINANCE_REVIEW)
  // =========================================================================

  async submitPayrollForFinanceReview(
    hospitalId: number,
    id: number,
    userId: number,
  ) {
    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      const run = await tx.payrollRun.findUnique({
        where: { id },
        include: { slips: true },
      });
      if (!run || run.hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }
      if (
        run.status !== PayrollStatus.DRAFT &&
        run.status !== PayrollStatus.RETURNED_TO_HR
      ) {
        throw new BadRequestException(
          'يمكن إحالة مسودة الرواتب أو الكشف المُرجع من المالية فقط إلى الإدارة المالية.',
        );
      }
      if (!run.slips.length || !Money.isPositive(run.totalNet)) {
        throw new BadRequestException(
          'لا يمكن إحالة كشف رواتب فارغ أو بصافي صفري/سالب للإدارة المالية.',
        );
      }
      if (run.slips.some((s) => Money.decimal(s.netSalary).lt(0))) {
        throw new BadRequestException(
          'لا يمكن إحالة كشف يحتوي على قسيمة بصافي سالب؛ راجع السلف والخصومات أولاً.',
        );
      }

      const updated = await tx.payrollRun.update({
        where: { id: run.id },
        data: {
          status: PayrollStatus.PENDING_FINANCE_REVIEW,
          submittedById: userId,
          submittedAt: new Date(),
        },
      });

      const auditFields = {
        hospitalId,
        userId,
        action: 'SUBMIT_PAYROLL_FOR_FINANCE_REVIEW',
        entity: 'PayrollRun',
        entityId: run.id,
        details: {
          month: run.month,
          year: run.year,
          previousStatus: run.status,
          slipsCount: run.slips.length,
          totalNet: Money.toDbString(run.totalNet),
        },
      };
      await appendChainedAuditInTransaction(tx, auditFields);
      committedAudit = auditFields;

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 1.c RETURN TO HR (Finance: PENDING_FINANCE_REVIEW -> RETURNED_TO_HR)
  // =========================================================================

  async returnPayrollToHr(
    hospitalId: number,
    id: number,
    userId: number,
    reason: string,
  ) {
    const cleanReason = reason?.trim() || '';
    if (cleanReason.length < 5) {
      throw new BadRequestException(
        'سبب إرجاع كشف المرتبات للموارد البشرية يجب ألا يقل عن 5 أحرف.',
      );
    }

    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      const run = await tx.payrollRun.findUniqueOrThrow({ where: { id } });
      if (run.status !== PayrollStatus.PENDING_FINANCE_REVIEW) {
        throw new BadRequestException(
          'يمكن إرجاع كشف المرتبات المحال للمراجعة المالية فقط.',
        );
      }

      const updated = await tx.payrollRun.update({
        where: { id: run.id },
        data: {
          status: PayrollStatus.RETURNED_TO_HR,
          returnedById: userId,
          returnedAt: new Date(),
          returnReason: cleanReason,
        },
      });

      const auditFields = {
        hospitalId,
        userId,
        action: 'RETURN_PAYROLL_TO_HR',
        entity: 'PayrollRun',
        entityId: run.id,
        details: {
          month: run.month,
          year: run.year,
          reason: cleanReason,
        },
      };
      await appendChainedAuditInTransaction(tx, auditFields);
      committedAudit = auditFields;

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 2. APPROVE PAYROLL (4-EYES + COST CENTER GL + SPLIT STATUTORY ACCOUNTS)
  // =========================================================================

  async approvePayroll(hospitalId: number, id: number, userId: number) {
    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;

      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      const run = await tx.payrollRun.findUnique({
        where: { id },
        include: { slips: true },
      });

      if (!run || run.hospitalId !== hospitalId)
        throw new NotFoundException('كشف الرواتب غير موجود.');
      if (
        run.status === PayrollStatus.DRAFT ||
        run.status === PayrollStatus.RETURNED_TO_HR
      ) {
        throw new BadRequestException(
          'يجب إحالة كشف المرتبات من إدارة الموارد البشرية للمراجعة المالية أولاً قبل التصديق والاعتماد.',
        );
      }
      if (run.status !== PayrollStatus.PENDING_FINANCE_REVIEW) {
        throw new BadRequestException('الكشف معتمد أو مصروف أو معكوس مسبقاً.');
      }

      // 4-Eyes Segregation of Duties (HR creator/submitter != Finance approver)
      const policy = await tx.payrollStatutoryPolicy.findFirst({
        where: { hospitalId, isActive: true },
        orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }],
        select: { enforceFourEyesApproval: true },
      });
      const enforceFourEyes = policy ? policy.enforceFourEyesApproval : true;
      if (
        enforceFourEyes &&
        ((run.createdById && run.createdById === userId) ||
          (run.submittedById && run.submittedById === userId))
      ) {
        throw new ForbiddenException(
          'رقابة 4 عيون: لا يجوز لمن أعدّ أو أحال كشف المرتبات اعتماده مالياً بنفسه.',
        );
      }

      if (!run.slips.length || !Money.isPositive(run.totalNet)) {
        throw new BadRequestException(
          'لا يمكن اعتماد كشف رواتب فارغ أو بصافي صفري/سالب.',
        );
      }

      const slipsNetSum = Money.sumPosted(...run.slips.map((s) => s.netSalary));
      if (!Money.eq(slipsNetSum, run.totalNet)) {
        throw new BadRequestException(
          'عدم تطابق بين مجموع صافي القسائم وإجمالي الكشف.',
        );
      }
      if (run.slips.some((s) => Money.decimal(s.netSalary).lt(0))) {
        throw new BadRequestException(
          'لا يمكن اعتماد كشف رواتب يحتوي على قسيمة بصافي سالب؛ راجع السلف والخصومات.',
        );
      }

      // Accumulate totals & group expenses by department CostCenter
      let totalAdvanceDeductionDec = Money.decimal(0);
      let totalOtherRecurringDec = Money.decimal(0);
      let totalEmployeeSsDec = Money.decimal(0);
      let totalEmployerSsDec = Money.decimal(0);
      let totalSolidarityDec = Money.decimal(0);
      let totalTaxDec = Money.decimal(0);
      const salaryExpenseByCc = new Map<string, string>();
      const employerSsByCc = new Map<string, string>();
      const installmentPlan: Array<{ advanceId: number; amount: string }> = [];

      for (const slip of run.slips) {
        const ccKey =
          slip.costCenterId === null ? 'NONE' : String(slip.costCenterId);

        const slipExpenseDec = Money.sumPosted(
          slip.netSalary,
          slip.advanceDeduction,
          slip.recurringDeduction,
          slip.employeeSocialSecurity,
          slip.solidarityDeduction,
          slip.taxDeduction,
        );
        salaryExpenseByCc.set(
          ccKey,
          Money.toDbString(
            Money.sumPosted(
              salaryExpenseByCc.get(ccKey) ?? '0.000',
              slipExpenseDec,
            ),
          ),
        );

        if (Money.isPositive(slip.employerSocialSecurity)) {
          employerSsByCc.set(
            ccKey,
            Money.toDbString(
              Money.sumPosted(
                employerSsByCc.get(ccKey) ?? '0.000',
                slip.employerSocialSecurity,
              ),
            ),
          );
        }

        totalAdvanceDeductionDec = Money.sumPosted(
          totalAdvanceDeductionDec,
          slip.advanceDeduction,
        );
        totalOtherRecurringDec = Money.sumPosted(
          totalOtherRecurringDec,
          slip.recurringDeduction,
        );
        totalEmployeeSsDec = Money.sumPosted(
          totalEmployeeSsDec,
          slip.employeeSocialSecurity,
        );
        totalEmployerSsDec = Money.sumPosted(
          totalEmployerSsDec,
          slip.employerSocialSecurity,
        );
        totalSolidarityDec = Money.sumPosted(
          totalSolidarityDec,
          slip.solidarityDeduction,
        );
        totalTaxDec = Money.sumPosted(totalTaxDec, slip.taxDeduction);

        if (Array.isArray(slip.loanInstallmentsJson)) {
          for (const rawItem of slip.loanInstallmentsJson as Array<{
            advanceId?: number;
            amount?: string;
          }>) {
            if (rawItem.advanceId && rawItem.amount) {
              installmentPlan.push({
                advanceId: Number(rawItem.advanceId),
                amount: String(rawItem.amount),
              });
            }
          }
        }
      }

      // Lock & deduct advance installments atomically
      if (installmentPlan.length > 0) {
        const sortedIds = [
          ...new Set(installmentPlan.map((i) => i.advanceId)),
        ].sort((a, b) => a - b);
        for (const advId of sortedIds) {
          await tx.$executeRaw`SELECT "id" FROM "EmployeeAdvance" WHERE "id" = ${advId} AND "hospitalId" = ${hospitalId} FOR UPDATE`;
        }
        for (const item of installmentPlan) {
          const adv = await tx.employeeAdvance.findFirst({
            where: { id: item.advanceId, hospitalId },
          });
          if (
            !adv ||
            adv.status !== 'APPROVED' ||
            Money.decimal(adv.remainingAmount).lt(item.amount)
          ) {
            throw new BadRequestException(
              'رصيد إحدى السلف تغيّر بعد توليد المسودة؛ أعد توليد الكشف قبل الاعتماد.',
            );
          }
          const nextRemDec = Money.roundDecimal(
            Money.subtractDecimal(adv.remainingAmount, item.amount),
            3,
          );
          await tx.employeeAdvance.update({
            where: { id: adv.id },
            data: {
              remainingAmount: Money.toDbString(nextRemDec),
              status: nextRemDec.lte(0) ? 'SETTLED' : 'APPROVED',
            },
          });
        }
      }

      // Mark one-time allowances/deductions & approved overtime as applied
      const monthStart = new Date(
        Date.UTC(run.year, run.month - 1, 1, 0, 0, 0),
      );
      const monthEnd = new Date(
        Date.UTC(run.year, run.month, 0, 23, 59, 59, 999),
      );
      const slipUserIds = run.slips
        .map((s) => s.userId)
        .filter((uid): uid is number => uid !== null);
      const slipEmployeeIds = run.slips
        .map((s) => s.employeeId)
        .filter((eid): eid is number => eid !== null);
      const ownerTargets: Prisma.EmployeeDeductionWhereInput[] = [
        ...(slipUserIds.length ? [{ userId: { in: slipUserIds } }] : []),
        ...(slipEmployeeIds.length
          ? [{ employeeId: { in: slipEmployeeIds } }]
          : []),
      ];
      if (ownerTargets.length) {
        await tx.employeeDeduction.updateMany({
          where: {
            hospitalId,
            isActive: true,
            isRecurring: false,
            appliedInPayrollRunId: null,
            effectiveFrom: { lte: monthEnd },
            AND: [
              { OR: ownerTargets },
              {
                OR: [
                  { effectiveTo: null },
                  { effectiveTo: { gte: monthStart } },
                ],
              },
            ],
          },
          data: { appliedInPayrollRunId: run.id },
        });
        await tx.overtimeRequest.updateMany({
          where: {
            hospitalId,
            status: 'APPROVED',
            appliedInPayrollRunId: null,
            date: { gte: monthStart, lte: monthEnd },
            OR: ownerTargets as Prisma.OvertimeRequestWhereInput[],
          },
          data: { appliedInPayrollRunId: run.id },
        });
      }

      const payrollDate = new Date(Date.UTC(run.year, run.month - 1, 28));
      const { financialYear: fy, period } = await financialPeriod(
        tx,
        hospitalId,
        payrollDate,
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
      if (expenseAcc.type !== 'EXPENSE' || payableAcc.type !== 'LIABILITY') {
        throw new BadRequestException(
          'تصنيف حساب مصروف الرواتب أو الرواتب المستحقة غير صالح.',
        );
      }

      const entryLines: Array<{
        accountId: number;
        costCenterId?: number | null;
        debit: string;
        credit: string;
        description: string;
      }> = [];

      // DR SALARIES_EXPENSE grouped by department CostCenter
      for (const [ccKey, amountStr] of salaryExpenseByCc.entries()) {
        if (!Money.isPositive(amountStr)) continue;
        const ccId = ccKey === 'NONE' ? null : Number(ccKey);
        entryLines.push({
          accountId: expenseAcc.id,
          costCenterId: ccId,
          debit: amountStr,
          credit: '0.000',
          description: ccId
            ? `مصروف الرواتب والبدلات (مركز تكلفة #${ccId}) - ${run.month}/${run.year}`
            : `مصروف الرواتب والبدلات - ${run.month}/${run.year}`,
        });
      }

      // DR EMPLOYER_SOCIAL_SECURITY_EXPENSE grouped by department CostCenter
      if (totalEmployerSsDec.gt(0)) {
        const employerSsAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.EMPLOYER_SOCIAL_SECURITY_EXPENSE,
          tx,
        );
        for (const [ccKey, amountStr] of employerSsByCc.entries()) {
          if (!Money.isPositive(amountStr)) continue;
          const ccId = ccKey === 'NONE' ? null : Number(ccKey);
          entryLines.push({
            accountId: employerSsAcc.id,
            costCenterId: ccId,
            debit: amountStr,
            credit: '0.000',
            description: `حصة جهة العمل في الضمان الاجتماعي (مركز تكلفة #${ccId ?? 'عام'}) - ${run.month}/${run.year}`,
          });
        }
      }

      const netAmountText = Money.toDbString(run.totalNet);
      // CR SALARIES_PAYABLE
      entryLines.push({
        accountId: payableAcc.id,
        debit: '0.000',
        credit: netAmountText,
        description: 'صافي الرواتب المستحقة',
      });

      // CR EMPLOYEE_ADVANCES
      if (totalAdvanceDeductionDec.gt(0)) {
        const advAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.EMPLOYEE_ADVANCES,
          tx,
        );
        entryLines.push({
          accountId: advAcc.id,
          debit: '0.000',
          credit: Money.toDbString(totalAdvanceDeductionDec),
          description: `استرداد أقساط سلف الموظفين لشهر ${run.month}/${run.year}`,
        });
      }

      // CR SOCIAL_SECURITY_PAYABLE (Employee + Employer SS)
      const totalSsPayableDec = Money.sumPosted(
        totalEmployeeSsDec,
        totalEmployerSsDec,
      );
      if (totalSsPayableDec.gt(0)) {
        const ssPayableAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.SOCIAL_SECURITY_PAYABLE,
          tx,
        );
        entryLines.push({
          accountId: ssPayableAcc.id,
          debit: '0.000',
          credit: Money.toDbString(totalSsPayableDec),
          description: `التزامات صندوق الضمان الاجتماعي (موظف + مؤسسة) لشهر ${run.month}/${run.year}`,
        });
      }

      // CR SOLIDARITY_FUND_PAYABLE
      if (totalSolidarityDec.gt(0)) {
        const solidarityAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.SOLIDARITY_FUND_PAYABLE,
          tx,
        );
        entryLines.push({
          accountId: solidarityAcc.id,
          debit: '0.000',
          credit: Money.toDbString(totalSolidarityDec),
          description: `اشتراك صندوق التضامن الاجتماعي لشهر ${run.month}/${run.year}`,
        });
      }

      // CR PAYROLL_TAX_PAYABLE (fallback to EMPLOYEE_DEDUCTIONS_PAYABLE only for unmapped legacy hospitals)
      let legacyMergedDeductionsDec = totalOtherRecurringDec;
      if (totalTaxDec.gt(0)) {
        const taxMapping = await tx.systemAccountMapping.findFirst({
          where: {
            hospitalId,
            key: SystemAccountKey.PAYROLL_TAX_PAYABLE,
            isActive: true,
          },
          select: { accountId: true },
        });
        if (taxMapping) {
          entryLines.push({
            accountId: taxMapping.accountId,
            debit: '0.000',
            credit: Money.toDbString(totalTaxDec),
            description: `ضريبة المرتبات والأجور المستحقة (القانون 7/2010) لشهر ${run.month}/${run.year}`,
          });
        } else {
          legacyMergedDeductionsDec = Money.sumPosted(
            legacyMergedDeductionsDec,
            totalTaxDec,
          );
        }
      }

      // CR EMPLOYEE_DEDUCTIONS_PAYABLE
      if (legacyMergedDeductionsDec.gt(0)) {
        const dedAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE,
          tx,
        );
        entryLines.push({
          accountId: dedAcc.id,
          debit: '0.000',
          credit: Money.toDbString(legacyMergedDeductionsDec),
          description: `استقطاعات الموظفين لشهر ${run.month}/${run.year}`,
        });
      }

      // Final double-entry balance assertion
      const sumDr = Money.sumPosted(...entryLines.map((l) => l.debit));
      const sumCr = Money.sumPosted(...entryLines.map((l) => l.credit));
      if (!Money.eq(sumDr, sumCr)) {
        throw new BadRequestException(
          `القيد المحاسبي للمرتبات غير متوازن (مدين ${Money.toDbString(sumDr)} ≠ دائن ${Money.toDbString(sumCr)}).`,
        );
      }

      const entry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: payrollDate,
          financialYearId: fy.id,
          financialPeriodId: period.id,
          sourceModule: AccountingSourceModule.PAYROLL,
          sourceId: run.id,
          postingKey: `payroll-run:${hospitalId}:${run.id}`,
          description: `إستحقاق رواتب شهر ${run.month}/${run.year}`,
          createdById: userId,
          lines: { create: entryLines },
        },
      });

      const updated = await tx.payrollRun.update({
        where: { id: run.id },
        data: {
          status: PayrollStatus.APPROVED,
          accountingEntryId: entry.id,
          approvedById: userId,
        },
      });

      const auditFields = {
        hospitalId,
        userId,
        action: 'APPROVE_PAYROLL_RUN',
        entity: 'PayrollRun',
        entityId: run.id,
        details: {
          month: run.month,
          year: run.year,
          totalNet: netAmountText,
          totalEmployerSocialSecurity: Money.toDbString(totalEmployerSsDec),
          accountingEntryId: entry.id,
          costCenterCount: salaryExpenseByCc.size,
        },
      };
      await appendChainedAuditInTransaction(tx, auditFields);
      committedAudit = auditFields;

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 3. DISBURSE PAYROLL (APPROVED -> PAID: BANK / CASH / SPLIT)
  // =========================================================================

  async disbursePayroll(
    hospitalId: number,
    id: number,
    userId: number,
    input: DisbursePayrollInput,
  ) {
    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      const run = await tx.payrollRun.findUniqueOrThrow({
        where: { id },
        include: { slips: true },
      });
      if (run.status !== PayrollStatus.APPROVED) {
        throw new BadRequestException(
          'الصرف الفعلي متاح فقط لكشف مرتبات معتمد (APPROVED).',
        );
      }

      const payableSlips = run.slips.filter((s) => !s.isHold && !s.isPaid);
      const heldSlipsCount = run.slips.filter((s) => s.isHold).length;
      const payableNetDec = payableSlips.length
        ? Money.sumPosted(...payableSlips.map((s) => s.netSalary))
        : Money.decimal(0);

      let bankDec = Money.decimal(0);
      let cashDec = Money.decimal(0);

      if (input.paymentMethod === 'BANK') {
        bankDec = payableNetDec;
      } else if (input.paymentMethod === 'CASH') {
        cashDec = payableNetDec;
      } else if (input.paymentMethod === 'SPLIT') {
        bankDec = Money.roundDecimal(input.bankAmount ?? 0, 3);
        cashDec = Money.roundDecimal(input.cashAmount ?? 0, 3);
        if (bankDec.lt(0) || cashDec.lt(0)) {
          throw new BadRequestException('مبالغ الصرف لا يمكن أن تكون سالبة.');
        }
        if (!Money.eq(Money.sumPosted(bankDec, cashDec), payableNetDec)) {
          throw new BadRequestException(
            `مجموع الصرف المصرفي والنقدي يجب أن يساوي صافي المستحق غير المجمّد (${Money.toDbString(payableNetDec)} د.ل).`,
          );
        }
      } else {
        throw new BadRequestException('طريقة الصرف غير صالحة.');
      }

      const payDate = new Date();
      let disbursementEntryId: number | null = null;

      if (payableNetDec.gt(0)) {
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

        const lines: Array<{
          accountId: number;
          debit: string;
          credit: string;
          description: string;
        }> = [
          {
            accountId: payableAcc.id,
            debit: Money.toDbString(payableNetDec),
            credit: '0.000',
            description: `إقفال رواتب مستحقة لشهر ${run.month}/${run.year}`,
          },
        ];

        if (bankDec.gt(0)) {
          const bankAcc = await this.accounting.getSystemAccountOrThrow(
            hospitalId,
            SystemAccountKey.BANK_MAIN,
            tx,
          );
          lines.push({
            accountId: bankAcc.id,
            debit: '0.000',
            credit: Money.toDbString(bankDec),
            description: `تحويل مصرفي لرواتب شهر ${run.month}/${run.year}`,
          });
        }
        if (cashDec.gt(0)) {
          const cashAcc = await this.accounting.getSystemAccountOrThrow(
            hospitalId,
            SystemAccountKey.CASH_MAIN,
            tx,
          );
          lines.push({
            accountId: cashAcc.id,
            debit: '0.000',
            credit: Money.toDbString(cashDec),
            description: `صرف نقدي لرواتب شهر ${run.month}/${run.year}`,
          });
        }

        const entry = await tx.accountingEntry.create({
          data: {
            hospitalId,
            entryDate: payDate,
            financialYearId: fy.id,
            financialPeriodId: period.id,
            sourceModule: AccountingSourceModule.PAYROLL,
            sourceId: run.id,
            postingKey: `payroll-disbursement:${hospitalId}:${run.id}`,
            description: `صرف رواتب شهر ${run.month}/${run.year} (${input.paymentMethod})`,
            createdById: userId,
            lines: { create: lines },
          },
        });
        disbursementEntryId = entry.id;
      }

      if (payableSlips.length > 0) {
        await tx.payrollSlip.updateMany({
          where: { id: { in: payableSlips.map((s) => s.id) } },
          data: { isPaid: true, paidAt: payDate },
        });
      }

      const updated = await tx.payrollRun.update({
        where: { id: run.id },
        data: {
          status: PayrollStatus.PAID,
          paidById: userId,
          paidAt: payDate,
          paymentMethod: input.paymentMethod,
          bankDisbursedAmount: Money.toDbString(bankDec),
          cashDisbursedAmount: Money.toDbString(cashDec),
          paymentReference: input.paymentReference?.trim() || null,
          disbursementEntryId,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'DISBURSE_PAYROLL_RUN',
        entity: 'PayrollRun',
        entityId: run.id,
        details: {
          month: run.month,
          year: run.year,
          paymentMethod: input.paymentMethod,
          bankAmount: Money.toDbString(bankDec),
          cashAmount: Money.toDbString(cashDec),
          heldSlipsCount,
          paymentReference: updated.paymentReference,
          disbursementEntryId,
        },
      });

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 3.b RELEASE REGULATORY HOLD ON INDIVIDUAL SLIP (HR-Wave 3)
  // =========================================================================

  async releaseSlipHold(
    hospitalId: number,
    runId: number,
    slipId: number,
    userId: number,
    paymentMethod: 'BANK' | 'CASH' = 'BANK',
  ) {
    if (paymentMethod !== 'BANK' && paymentMethod !== 'CASH') {
      throw new BadRequestException('طريقة الصرف المدعومة: BANK أو CASH.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${runId} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }
      const runStatus = lockedRuns[0].status;
      if (
        runStatus !== PayrollStatus.APPROVED &&
        runStatus !== PayrollStatus.PAID
      ) {
        throw new BadRequestException(
          'فك التجميد متاح فقط لكشف مرتبات معتمد أو مصروف (APPROVED / PAID).',
        );
      }

      const lockedSlips = await tx.$queryRaw<
        Array<{ id: number; payrollRunId: number; isHold: boolean }>
      >`SELECT "id", "payrollRunId", "isHold" FROM "PayrollSlip" WHERE "id" = ${slipId} AND "payrollRunId" = ${runId} FOR UPDATE`;
      if (!lockedSlips.length) {
        throw new NotFoundException('قسيمة الراتب غير موجودة في هذا الكشف.');
      }

      const slip = await tx.payrollSlip.findUniqueOrThrow({
        where: { id: slipId },
        include: {
          employee: { select: { staffCategory: true, fullName: true } },
          user: { select: { isDoctor: true, fullName: true } },
        },
      });
      if (!slip.isHold) {
        throw new BadRequestException('هذه القسيمة غير مجمّدة حاليًا.');
      }

      const ownerFilters: Array<{ employeeId: number } | { userId: number }> = [
        ...(slip.employeeId ? [{ employeeId: slip.employeeId }] : []),
        ...(slip.userId ? [{ userId: slip.userId }] : []),
      ];
      const creds = ownerFilters.length
        ? await tx.staffCredential.findMany({
            where: { hospitalId, OR: ownerFilters },
            select: {
              credentialType: true,
              title: true,
              expiryDate: true,
              status: true,
            },
          })
        : [];
      const evalRes = evaluateMedicalRegulatoryHold(
        {
          staffCategory: slip.employee?.staffCategory ?? null,
          isDoctor: Boolean(slip.user?.isDoctor),
        },
        creds,
        new Date(),
      );
      if (evalRes.isHold) {
        throw new BadRequestException(
          `لا يمكن فك التجميد قبل تجديد الترخيص أو الشهادة الصحية: ${evalRes.holdReason}`,
        );
      }

      const now = new Date();
      let holdReleaseEntryId: number | null = null;
      let isPaid = slip.isPaid;
      let paidAt = slip.paidAt;

      if (
        runStatus === PayrollStatus.PAID &&
        !slip.isPaid &&
        Money.isPositive(slip.netSalary)
      ) {
        const { financialYear: fy, period } = await financialPeriod(
          tx,
          hospitalId,
          now,
        );
        const payableAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          SystemAccountKey.SALARIES_PAYABLE,
          tx,
        );
        const sourceAcc = await this.accounting.getSystemAccountOrThrow(
          hospitalId,
          paymentMethod === 'BANK'
            ? SystemAccountKey.BANK_MAIN
            : SystemAccountKey.CASH_MAIN,
          tx,
        );
        const netStr = Money.toDbString(slip.netSalary);
        const staffName =
          slip.employee?.fullName ?? slip.user?.fullName ?? `#${slip.id}`;
        const entry = await tx.accountingEntry.create({
          data: {
            hospitalId,
            entryDate: now,
            financialYearId: fy.id,
            financialPeriodId: period.id,
            sourceModule: AccountingSourceModule.PAYROLL,
            sourceId: runId,
            postingKey: `payroll-hold-release:${hospitalId}:${slip.id}`,
            description: `صرف راتب مجمّد بعد تجديد الترخيص: ${staffName}`,
            createdById: userId,
            lines: {
              create: [
                {
                  accountId: payableAcc.id,
                  debit: netStr,
                  credit: '0.000',
                  description: `تسوية مستحق مجمّد (${staffName})`,
                },
                {
                  accountId: sourceAcc.id,
                  debit: '0.000',
                  credit: netStr,
                  description: `صرف ${paymentMethod} لمستحق مجمّد (${staffName})`,
                },
              ],
            },
          },
        });
        holdReleaseEntryId = entry.id;
        isPaid = true;
        paidAt = now;
      }

      const updated = await tx.payrollSlip.update({
        where: { id: slipId },
        data: {
          isHold: false,
          holdReason:
            'تم فك التجميد بعد التحقق من سريان الترخيص والشهادة الصحية.',
          holdReleasedById: userId,
          holdReleasedAt: now,
          isPaid,
          paidAt,
          holdReleaseEntryId,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'RELEASE_PAYROLL_SLIP_HOLD',
        entity: 'PayrollSlip',
        entityId: slipId,
        details: {
          payrollRunId: runId,
          paymentMethod,
          isPaid,
          holdReleaseEntryId,
          netSalary: Money.toDbString(slip.netSalary),
        },
      });

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 3.c CLOSE PAYROLL RUN (PAID -> CLOSED once all holds resolved & paid)
  // =========================================================================

  async closePayroll(hospitalId: number, id: number, userId: number) {
    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }
      if (lockedRuns[0].status !== PayrollStatus.PAID) {
        throw new BadRequestException(
          'يمكن إقفال كشوف المرتبات المصروفة فقط (PAID).',
        );
      }

      const slips = await tx.payrollSlip.findMany({
        where: { payrollRunId: id },
        select: { id: true, isHold: true, isPaid: true, netSalary: true },
      });
      const unresolvedCount = slips.filter(
        (s) => s.isHold || (!s.isPaid && Money.isPositive(s.netSalary)),
      ).length;
      if (unresolvedCount > 0) {
        throw new BadRequestException(
          `لا يمكن إقفال كشف المرتبات نهائيًا لوجود ${unresolvedCount} قسيمة مجمّدة أو غير مصروفة؛ يجب فك التجميد وصرفها أولًا.`,
        );
      }

      const updated = await tx.payrollRun.update({
        where: { id },
        data: {
          status: PayrollStatus.CLOSED,
          closedById: userId,
          closedAt: new Date(),
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CLOSE_PAYROLL_RUN',
        entity: 'PayrollRun',
        entityId: id,
        details: {
          month: updated.month,
          year: updated.year,
          slipsCount: slips.length,
          totalNet: Money.toDbString(updated.totalNet),
        },
      });

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 4. CONTROLLED REVERSAL (APPROVED -> REVERSED)
  // =========================================================================

  async reversePayroll(
    hospitalId: number,
    id: number,
    userId: number,
    reason: string,
  ) {
    const cleanReason = reason?.trim() || '';
    if (cleanReason.length < 5) {
      throw new BadRequestException(
        'سبب عكس كشف المرتبات يجب أن لا يقل عن 5 أحرف.',
      );
    }

    let committedAudit: Record<string, unknown> | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;
      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      const run = await tx.payrollRun.findUniqueOrThrow({
        where: { id },
        include: {
          slips: true,
          accountingEntry: { include: { lines: true } },
        },
      });
      if (run.status !== PayrollStatus.APPROVED) {
        throw new BadRequestException(
          'يمكن عكس كشف مرتبات معتمد غير مصروف فقط (APPROVED). لا يمكن عكس كشف مسودة أو مصروف.',
        );
      }
      if (!run.accountingEntry) {
        throw new BadRequestException(
          'القيد المحاسبي المرتبط بالكشف غير موجود.',
        );
      }

      const revDate = new Date();
      const { financialYear: fy, period } = await financialPeriod(
        tx,
        hospitalId,
        revDate,
      );

      // Post balanced reversing entry
      const reversalEntry = await tx.accountingEntry.create({
        data: {
          hospitalId,
          entryDate: revDate,
          financialYearId: fy.id,
          financialPeriodId: period.id,
          sourceModule: AccountingSourceModule.JOURNAL_REVERSAL,
          sourceId: run.accountingEntry.id,
          postingKey: `payroll-reversal:${hospitalId}:${run.id}`,
          description: `عكس استحقاق رواتب شهر ${run.month}/${run.year} — السبب: ${cleanReason}`,
          createdById: userId,
          lines: {
            create: run.accountingEntry.lines.map((l) => ({
              accountId: l.accountId,
              costCenterId: l.costCenterId,
              debit: Money.toDbString(l.credit),
              credit: Money.toDbString(l.debit),
              description: `عكس: ${l.description ?? ''}`,
            })),
          },
        },
      });

      // Restore deducted advance installments atomically
      for (const slip of run.slips) {
        if (!Array.isArray(slip.loanInstallmentsJson)) continue;
        for (const rawItem of slip.loanInstallmentsJson as Array<{
          advanceId?: number;
          amount?: string;
        }>) {
          if (!rawItem.advanceId || !rawItem.amount) continue;
          const adv = await tx.employeeAdvance.findFirst({
            where: { id: Number(rawItem.advanceId), hospitalId },
          });
          if (!adv) continue;
          const restoredRemDec = Money.sumPosted(
            adv.remainingAmount,
            rawItem.amount,
          );
          const cappedRemDec = restoredRemDec.gt(adv.amount)
            ? Money.roundDecimal(adv.amount, 3)
            : restoredRemDec;
          await tx.employeeAdvance.update({
            where: { id: adv.id },
            data: {
              remainingAmount: Money.toDbString(cappedRemDec),
              status: 'APPROVED',
            },
          });
        }
      }

      // Release one-time deductions & approved overtime requests back to pending
      await tx.employeeDeduction.updateMany({
        where: { hospitalId, appliedInPayrollRunId: run.id },
        data: { appliedInPayrollRunId: null },
      });
      await tx.overtimeRequest.updateMany({
        where: { hospitalId, appliedInPayrollRunId: run.id },
        data: { appliedInPayrollRunId: null },
      });

      const updated = await tx.payrollRun.update({
        where: { id: run.id },
        data: {
          status: PayrollStatus.REVERSED,
          reversedById: userId,
          reversedAt: revDate,
          reversalReason: cleanReason,
          reversalEntryId: reversalEntry.id,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'REVERSE_PAYROLL_RUN',
        entity: 'PayrollRun',
        entityId: run.id,
        details: {
          month: run.month,
          year: run.year,
          reason: cleanReason,
          reversalEntryId: reversalEntry.id,
        },
      });

      return updated;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return result;
  }

  // =========================================================================
  // 5. QUERIES, INDIVIDUAL PAYSLIP & BANK SALARY FILE EXPORT (CSV / JSON)
  // =========================================================================

  async findAll(hospitalId: number) {
    return this.prisma.payrollRun.findMany({
      where: { hospitalId },
      orderBy: [{ year: 'desc' }, { month: 'desc' }, { id: 'desc' }],
    });
  }

  async findOne(hospitalId: number, id: number) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id, hospitalId },
      include: {
        hospital: {
          select: {
            name: true,
            nameAr: true,
            nameEn: true,
            displayName: true,
            displayNameAr: true,
            displayNameEn: true,
            addressLine1: true,
            addressLine1Ar: true,
            city: true,
            phone: true,
            email: true,
            website: true,
            logoUrl: true,
          },
        },
        slips: {
          include: {
            user: {
              select: {
                id: true,
                fullName: true,
                username: true,
                basicSalary: true,
                department: { select: { name: true, nameAr: true } },
              },
            },
            employee: {
              select: {
                id: true,
                employeeNo: true,
                biometricId: true,
                staffCategory: true,
                fullName: true,
                basicSalary: true,
                currency: true,
                bankName: true,
                bankAccountNo: true,
                iban: true,
                department: { select: { name: true, nameAr: true } },
                jobTitle: { select: { name: true, nameEn: true } },
              },
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!run) throw new NotFoundException('الكشف غير موجود.');
    return {
      ...run,
      slips: run.slips.map((s) => ({
        ...s,
        totalAllowances: Money.toDbString(
          Money.sumPosted(
            s.housingAllowance,
            s.transportAllowance,
            s.otherAllowance,
          ),
        ),
      })),
    };
  }

  async getSlipDetail(hospitalId: number, runId: number, slipId: number) {
    const slip = await this.prisma.payrollSlip.findFirst({
      where: { id: slipId, payrollRunId: runId, payrollRun: { hospitalId } },
      include: {
        payrollRun: {
          include: {
            hospital: {
              select: {
                name: true,
                nameAr: true,
                nameEn: true,
                displayName: true,
                displayNameAr: true,
                displayNameEn: true,
                addressLine1: true,
                addressLine1Ar: true,
                city: true,
                phone: true,
                email: true,
                website: true,
                logoUrl: true,
              },
            },
          },
        },
        user: {
          select: {
            id: true,
            fullName: true,
            username: true,
            department: { select: { name: true, nameAr: true } },
          },
        },
        employee: {
          select: {
            id: true,
            employeeNo: true,
            fullName: true,
            nationalId: true,
            currency: true,
            bankName: true,
            bankAccountNo: true,
            iban: true,
            maritalStatus: true,
            dependentsCount: true,
            socialInsuranceNo: true,
            department: { select: { name: true, nameAr: true } },
            jobTitle: { select: { name: true, nameEn: true } },
          },
        },
      },
    });
    if (!slip) {
      throw new NotFoundException('قسيمة الراتب غير موجودة.');
    }
    return {
      ...slip,
      totalAllowances: Money.toDbString(
        Money.sumPosted(
          slip.housingAllowance,
          slip.transportAllowance,
          slip.otherAllowance,
        ),
      ),
      jihadTax: '0.000',
      jihadTaxStatus: LIBYA_2025_STATUTORY_DEFAULTS.jihadTaxStatus,
    };
  }

  async exportBankSalaryFile(
    hospitalId: number,
    runId: number,
    format: 'csv' | 'json' = 'csv',
  ) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, hospitalId },
      include: {
        hospital: { select: { name: true } },
        slips: {
          include: {
            user: { select: { fullName: true, username: true } },
            employee: {
              select: {
                employeeNo: true,
                fullName: true,
                nationalId: true,
                currency: true,
                bankName: true,
                bankAccountNo: true,
                iban: true,
              },
            },
          },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!run) throw new NotFoundException('كشف الرواتب غير موجود.');
    if (
      run.status !== PayrollStatus.APPROVED &&
      run.status !== PayrollStatus.PAID &&
      run.status !== PayrollStatus.CLOSED
    ) {
      throw new BadRequestException(
        'تصدير حافظة المصرف متاح فقط بعد اعتماد كشف المرتبات (APPROVED / PAID / CLOSED).',
      );
    }

    const posted = run.status !== PayrollStatus.APPROVED;
    // A split entry has no bank allocation per employee. Never present it as a full bank batch.
    if (posted && run.paymentMethod !== 'BANK') {
      throw new BadRequestException(
        'لا تتوفر حافظة مصرفية مفصلة للصرف النقدي أو المختلط.',
      );
    }
    const rows = run.slips
      .filter(
        (s) =>
          !s.isHold &&
          (posted ? s.isPaid && s.holdReleaseEntryId === null : !s.isPaid) &&
          Money.isPositive(s.netSalary),
      )
      .map((s, idx) => ({
        seq: idx + 1,
        employeeNo: s.employee?.employeeNo ?? `USR-${s.userId ?? s.id}`,
        fullName: s.employee?.fullName ?? s.user?.fullName ?? '—',
        nationalId: s.employee?.nationalId ?? '',
        bankName: s.employee?.bankName ?? '',
        bankAccountNo: s.employee?.bankAccountNo ?? '',
        iban: s.employee?.iban ?? '',
        netSalary: Money.toDbString(s.netSalary),
        currency: s.employee?.currency ?? 'LYD',
        reference: `SAL-${run.year}${String(run.month).padStart(2, '0')}-${run.id}-${s.id}`,
      }));

    const exportedNet = Money.sumPosted(...rows.map((r) => r.netSalary));
    if (posted && !Money.eq(exportedNet, run.bankDisbursedAmount)) {
      throw new BadRequestException(
        'مجموع الحافظة لا يطابق الصرف المصرفي الأصلي.',
      );
    }
    if (format === 'json') {
      return {
        hospitalName: run.hospital.name,
        month: run.month,
        year: run.year,
        runId: run.id,
        status: run.status,
        totalNet: Money.toDbString(exportedNet),
        runTotalNet: Money.toDbString(run.totalNet),
        count: rows.length,
        rows,
      };
    }

    const headers = [
      'م',
      'الرقم الوظيفي',
      'اسم الموظف',
      'الرقم الوطني',
      'المصرف',
      'رقم الحساب',
      'IBAN',
      'صافي المرتب',
      'العملة',
      'المرجع',
    ];
    const csvLines = [
      headers.map(csvEscape).join(','),
      ...rows.map((r) =>
        [
          r.seq,
          r.employeeNo,
          r.fullName,
          r.nationalId,
          r.bankName,
          r.bankAccountNo,
          r.iban,
          r.netSalary,
          r.currency,
          r.reference,
        ]
          .map(csvEscape)
          .join(','),
      ),
    ];
    // UTF-8 BOM for proper Arabic rendering in Excel
    const csvContent = `\uFEFF${csvLines.join('\r\n')}\r\n`;
    return {
      filename: `saraya-bank-payroll-${run.year}-${String(run.month).padStart(2, '0')}-run${run.id}.csv`,
      buffer: Buffer.from(csvContent, 'utf8'),
    };
  }

  // ❌ حذف الكشف (مسموح فقط للـ DRAFT أو RETURNED_TO_HR)
  async deletePayroll(hospitalId: number, id: number) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(27006, ${hospitalId}::int)`;

      const lockedRuns = await tx.$queryRaw<
        Array<{ id: number; hospitalId: number; status: string }>
      >`SELECT "id", "hospitalId", "status" FROM "PayrollRun" WHERE "id" = ${id} FOR UPDATE`;

      if (!lockedRuns.length || lockedRuns[0].hospitalId !== hospitalId) {
        throw new NotFoundException('كشف الرواتب غير موجود.');
      }

      if (
        lockedRuns[0].status !== PayrollStatus.DRAFT &&
        lockedRuns[0].status !== PayrollStatus.RETURNED_TO_HR
      ) {
        throw new BadRequestException(
          'لا يمكن حذف كشف رواتب محال للمالية أو معتمد أو مصروف أو معكوس.',
        );
      }

      return tx.payrollRun.delete({
        where: { id },
      });
    });
  }
}
