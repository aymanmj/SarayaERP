// src/hr/my-hr.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { LeaveType, PayrollStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { HrService } from './hr.service';
import { Money } from '../common/utils/money.util';
import { LIBYA_2025_STATUTORY_DEFAULTS } from './libyan-payroll-statutory.util';

function parseMonthWindow(monthStr?: string) {
  const now = new Date();
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth() + 1;
  if (monthStr && /^\d{4}-\d{2}$/.test(monthStr)) {
    const [y, m] = monthStr.split('-').map(Number);
    if (y >= 2000 && y <= 2100 && m >= 1 && m <= 12) {
      year = y;
      month = m;
    }
  }
  const start = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  return {
    monthKey: `${year}-${String(month).padStart(2, '0')}`,
    start,
    end,
  };
}

@Injectable()
export class MyHrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hrService: HrService,
  ) {}

  private async resolveSelfEmployeeId(
    hospitalId: number,
    userId: number,
  ): Promise<number | null> {
    const emp = await this.prisma.employee.findFirst({
      where: { hospitalId, userId, deletedAt: null },
      select: { id: true },
    });
    return emp?.id ?? null;
  }

  async getMyProfile(hospitalId: number, userId: number) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, hospitalId, isDeleted: false },
      select: {
        id: true,
        fullName: true,
        username: true,
        email: true,
        phone: true,
        isDoctor: true,
        annualLeaveBalance: true,
        hireDate: true,
        employmentStatus: true,
        payBasis: true,
        department: { select: { name: true, nameAr: true } },
        employeeProfile: {
          select: {
            id: true,
            employeeNo: true,
            fullName: true,
            contractType: true,
            hireDate: true,
            annualLeaveBalance: true,
            status: true,
            bankName: true,
            iban: true,
            maritalStatus: true,
            dependentsCount: true,
            department: { select: { name: true, nameAr: true } },
            jobTitle: { select: { name: true, nameEn: true } },
          },
        },
      },
    });
    if (!user) {
      throw new NotFoundException('ملف الموظف غير موجود.');
    }

    const employeeId = user.employeeProfile?.id ?? null;
    const ownerFilter = employeeId
      ? { OR: [{ userId }, { employeeId }] }
      : { userId };

    const [activeAdvances, pendingLeaves] = await Promise.all([
      this.prisma.employeeAdvance.findMany({
        where: {
          hospitalId,
          ...ownerFilter,
          status: 'APPROVED',
          remainingAmount: { gt: 0 },
        },
        select: {
          id: true,
          advanceNumber: true,
          amount: true,
          monthlyDeduction: true,
          remainingAmount: true,
          status: true,
        },
      }),
      this.prisma.leaveRequest.count({
        where: {
          hospitalId,
          ...ownerFilter,
          status: 'PENDING',
        },
      }),
    ]);

    return {
      user: {
        id: user.id,
        fullName: user.employeeProfile?.fullName ?? user.fullName,
        username: user.username,
        email: user.email,
        phone: user.phone,
        isDoctor: user.isDoctor,
        employeeNo: user.employeeProfile?.employeeNo ?? null,
        contractType: user.employeeProfile?.contractType ?? null,
        hireDate: user.employeeProfile?.hireDate ?? user.hireDate,
        status: user.employeeProfile?.status ?? user.employmentStatus,
        payBasis: user.payBasis,
        department: user.employeeProfile?.department ?? user.department ?? null,
        jobTitle: user.employeeProfile?.jobTitle ?? null,
        bankName: user.employeeProfile?.bankName ?? null,
        iban: user.employeeProfile?.iban ?? null,
        maritalStatus: user.employeeProfile?.maritalStatus ?? null,
        dependentsCount: user.employeeProfile?.dependentsCount ?? 0,
      },
      annualLeaveBalance:
        user.employeeProfile?.annualLeaveBalance ?? user.annualLeaveBalance,
      pendingLeavesCount: pendingLeaves,
      activeAdvances: activeAdvances.map((a) => ({
        ...a,
        amount: Money.toDbString(a.amount),
        monthlyDeduction: Money.toDbString(a.monthlyDeduction),
        remainingAmount: Money.toDbString(a.remainingAmount),
      })),
    };
  }

  async getMyPayslips(hospitalId: number, userId: number) {
    const employeeId = await this.resolveSelfEmployeeId(hospitalId, userId);
    const ownerFilter = employeeId
      ? { OR: [{ userId }, { employeeId }] }
      : { userId };

    const slips = await this.prisma.payrollSlip.findMany({
      where: {
        ...ownerFilter,
        payrollRun: {
          hospitalId,
          status: {
            in: [
              PayrollStatus.APPROVED,
              PayrollStatus.PAID,
              PayrollStatus.CLOSED,
            ],
          },
        },
      },
      include: {
        payrollRun: {
          select: {
            id: true,
            month: true,
            year: true,
            status: true,
            paidAt: true,
            paymentMethod: true,
          },
        },
      },
      orderBy: [
        { payrollRun: { year: 'desc' } },
        { payrollRun: { month: 'desc' } },
        { id: 'desc' },
      ],
    });

    return slips.map((s) => ({
      id: s.id,
      payrollRunId: s.payrollRunId,
      month: s.payrollRun.month,
      year: s.payrollRun.year,
      status: s.payrollRun.status,
      paidAt: s.payrollRun.paidAt,
      paymentMethod: s.payrollRun.paymentMethod,
      basicSalary: Money.toDbString(s.basicSalary),
      totalAllowances: Money.toDbString(
        Money.sumPosted(
          s.housingAllowance,
          s.transportAllowance,
          s.otherAllowance,
        ),
      ),
      deductions: Money.toDbString(s.deductions),
      netSalary: Money.toDbString(s.netSalary),
      jihadTax: '0.000',
    }));
  }

  async getMyPayslipDetail(hospitalId: number, userId: number, slipId: number) {
    const employeeId = await this.resolveSelfEmployeeId(hospitalId, userId);
    const ownerFilter = employeeId
      ? { OR: [{ userId }, { employeeId }] }
      : { userId };

    const slip = await this.prisma.payrollSlip.findFirst({
      where: {
        id: slipId,
        ...ownerFilter,
        payrollRun: {
          hospitalId,
          status: {
            in: [
              PayrollStatus.APPROVED,
              PayrollStatus.PAID,
              PayrollStatus.CLOSED,
            ],
          },
        },
      },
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
      throw new NotFoundException(
        'قسيمة الراتب غير موجودة أو غير متاحة للعرض.',
      );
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

  async getMyLeaves(hospitalId: number, userId: number) {
    const employeeId = await this.resolveSelfEmployeeId(hospitalId, userId);
    const ownerFilter = employeeId
      ? { OR: [{ userId }, { employeeId }] }
      : { userId };

    return this.prisma.leaveRequest.findMany({
      where: { hospitalId, ...ownerFilter },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async requestMyLeave(
    hospitalId: number,
    userId: number,
    body: {
      type: LeaveType;
      startDate: string;
      endDate: string;
      reason?: string;
    },
  ) {
    return this.hrService.requestLeave({
      hospitalId,
      userId,
      employeeId: null,
      type: body.type,
      startDate: new Date(body.startDate),
      endDate: new Date(body.endDate),
      reason: body.reason,
    });
  }

  async getMyRoster(hospitalId: number, userId: number, monthStr?: string) {
    const { monthKey, start, end } = parseMonthWindow(monthStr);
    const employeeId = await this.resolveSelfEmployeeId(hospitalId, userId);

    const [shiftDaysRaw, legacyRosters] = await Promise.all([
      employeeId
        ? this.prisma.employeeShiftDay.findMany({
            where: {
              hospitalId,
              employeeId,
              rosterDate: { gte: start, lte: end },
            },
            include: {
              shift: {
                select: {
                  id: true,
                  name: true,
                  type: true,
                  startTime: true,
                  endTime: true,
                  nightAllowance: true,
                },
              },
            },
            orderBy: { rosterDate: 'asc' },
          })
        : Promise.resolve(null),
      this.prisma.employeeRoster.findMany({
        where: {
          hospitalId,
          userId,
          date: { gte: start, lte: end },
        },
        include: {
          shift: {
            select: {
              id: true,
              name: true,
              type: true,
              startTime: true,
              endTime: true,
              nightAllowance: true,
            },
          },
        },
        orderBy: { date: 'asc' },
      }),
    ]);

    const shiftDays = shiftDaysRaw ?? [];

    return {
      month: monthKey,
      items:
        shiftDays.length > 0
          ? shiftDays.map((sd) => ({
              id: sd.id,
              date: sd.rosterDate.toISOString().slice(0, 10),
              dayType: sd.dayType,
              shiftName: sd.shift?.name ?? null,
              startTime: sd.shift?.startTime ?? null,
              endTime: sd.shift?.endTime ?? null,
              nightAllowance: sd.shift
                ? Money.toDbString(sd.shift.nightAllowance)
                : '0.000',
            }))
          : legacyRosters.map((r) => ({
              id: r.id,
              date: r.date.toISOString().slice(0, 10),
              dayType: r.isOffDay ? 'OFF' : 'WORK',
              shiftName: r.shift.name,
              startTime: r.shift.startTime,
              endTime: r.shift.endTime,
              nightAllowance: Money.toDbString(r.shift.nightAllowance),
            })),
    };
  }

  async getMyAttendance(hospitalId: number, userId: number, monthStr?: string) {
    const { monthKey, start, end } = parseMonthWindow(monthStr);
    const employeeId = await this.resolveSelfEmployeeId(hospitalId, userId);
    const ownerFilter = employeeId
      ? { OR: [{ userId }, { employeeId }] }
      : { userId };

    const records = await this.prisma.attendanceRecord.findMany({
      where: {
        hospitalId,
        ...ownerFilter,
        date: { gte: start, lte: end },
      },
      orderBy: { date: 'asc' },
    });

    return {
      month: monthKey,
      records: records.map((r) => ({
        id: r.id,
        date: r.date.toISOString().slice(0, 10),
        checkIn: r.checkIn,
        checkOut: r.checkOut,
        status: r.status,
        lateMinutes: r.lateMinutes,
        workedHours: Money.toDbString(r.workedHours),
        overtimeHours: Money.toDbString(r.overtimeHours),
        overtimeMinutes: Money.roundDecimal(
          Money.decimal(r.overtimeHours).mul(60),
          0,
        ).toNumber(),
      })),
    };
  }

  async getMyCommissions(hospitalId: number, userId: number) {
    const [rules, settlements] = await Promise.all([
      this.prisma.commissionRule.findMany({
        where: { hospitalId, doctorId: userId, isActive: true },
        orderBy: { serviceType: 'asc' },
      }),
      this.prisma.doctorSettlement.findMany({
        where: {
          hospitalId,
          doctorId: userId,
          status: { not: 'DRAFT' },
        },
        select: {
          id: true,
          settlementNo: true,
          periodStart: true,
          periodEnd: true,
          basisMode: true,
          status: true,
          eligibleRevenue: true,
          totalCommission: true,
          withholdingTax: true,
          netPayable: true,
          paidAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return {
      rules: rules.map((r) => ({
        id: r.id,
        serviceType: r.serviceType,
        doctorRate: Money.toRateDbString(r.doctorRate),
      })),
      settlements: settlements.map((s) => ({
        ...s,
        eligibleRevenue: Money.toDbString(s.eligibleRevenue),
        totalCommission: Money.toDbString(s.totalCommission),
        withholdingTax: Money.toDbString(s.withholdingTax),
        netPayable: Money.toDbString(s.netPayable),
      })),
    };
  }
}
