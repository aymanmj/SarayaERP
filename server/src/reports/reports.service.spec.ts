import { Prisma, ServiceType } from '@prisma/client';
import { ReportsService } from './reports.service';
import { ConsolidatedReportingService } from '../common/tenant/consolidated-reporting.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { CommissionService } from '../commission/commission.service';
import type { TenantService } from '../common/tenant/tenant.service';

describe('ReportsService & ConsolidatedReportingService Money precision (FIN02 & FLOW04)', () => {
  it('preserves 3-decimal LYD precision in getDoctorPerformance, getRevenueByDepartment, and getFinancialSummary net of refunds', async () => {
    const prismaMock = {
      payment: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('1000.375') },
        }),
      },
      invoiceRefund: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('100.125') },
        }),
      },
      purchaseInvoice: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { netAmount: new Prisma.Decimal('300.050') },
        }),
      },
      payrollRun: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { totalNet: new Prisma.Decimal('200.100') },
        }),
      },
      encounter: {
        groupBy: jest
          .fn()
          .mockResolvedValue([{ doctorId: 5, _count: { id: 3 } }]),
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 5,
            fullName: 'د. سالم',
            commissionRate: new Prisma.Decimal('0.1500'),
            specialty: { name: 'باطنة' },
          },
        ]),
      },
      admission: {
        groupBy: jest.fn().mockResolvedValue([]),
      },
      surgeryTeam: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      encounterCharge: {
        groupBy: jest
          .fn()
          // 1st call: getDoctorPerformance revenueByDoctor
          .mockResolvedValueOnce([
            {
              performerId: 5,
              _sum: { totalAmount: new Prisma.Decimal('333.335') },
            },
          ])
          // 2nd call: getRevenueByDepartment byServiceType
          .mockResolvedValueOnce([
            {
              serviceItemId: 1,
              _sum: { totalAmount: new Prisma.Decimal('120.125') },
              _count: { _all: 2 },
            },
          ]),
        findMany: jest.fn().mockResolvedValue([
          {
            totalAmount: new Prisma.Decimal('120.125'),
            performer: { specialty: { name: 'باطنة' } },
          },
        ]),
      },
      serviceItem: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 1, type: ServiceType.CONSULTATION, name: 'كشف' },
          ]),
      },
    };
    const commissionMock = {
      getDoctorRate: jest.fn().mockResolvedValue(15),
    };

    const reports = new ReportsService(
      prismaMock as unknown as PrismaService,
      commissionMock as unknown as CommissionService,
    );

    const summary = await reports.getFinancialSummary(1, 2026);
    // Net revenue = 1000.375 - 100.125 = 900.250; Expense = 300.050 + 200.100 = 500.150; Profit = 400.100
    expect(summary[0].revenue).toBe(900.25);
    expect(summary[0].expense).toBe(500.15);
    expect(summary[0].profit).toBe(400.1);

    const perf = await reports.getDoctorPerformance(1);
    // 333.335 LYD preserved to 3 decimals (not truncated to 333.34), 15% = 50.00025 -> 50.000
    expect(perf.doctors[0].totalRevenue).toBe(333.335);
    expect(perf.doctors[0].doctorCommission).toBe(50);
    expect(perf.summary.totalRevenue).toBe(333.335);

    const dept = await reports.getRevenueByDepartment(1);
    expect(dept.byServiceType[0].revenue).toBe(120.125);
    expect(dept.bySpecialty[0].revenue).toBe(120.125);
    expect(dept.total.revenue).toBe(120.125);
  });

  it('excludes CANCELLED and DRAFT invoices in ConsolidatedReportingService.getBranchComparison and sums with Money', async () => {
    const invoiceGroupByMock = jest
      .fn()
      .mockResolvedValueOnce([
        {
          hospitalId: 10,
          _count: 2,
          _sum: {
            totalAmount: new Prisma.Decimal('100.105'),
            paidAmount: new Prisma.Decimal('80.005'),
            insuranceShare: new Prisma.Decimal('20.100'),
            patientShare: new Prisma.Decimal('80.005'),
          },
        },
        {
          hospitalId: 20,
          _count: 1,
          _sum: {
            totalAmount: new Prisma.Decimal('50.205'),
            paidAmount: new Prisma.Decimal('50.205'),
            insuranceShare: new Prisma.Decimal('0.000'),
            patientShare: new Prisma.Decimal('50.205'),
          },
        },
      ])
      .mockResolvedValueOnce([
        {
          hospitalId: 10,
          _sum: {
            totalAmount: new Prisma.Decimal('100.105'),
            paidAmount: new Prisma.Decimal('80.005'),
          },
        },
      ]);

    const prismaMock = {
      invoice: { groupBy: invoiceGroupByMock },
      encounter: {
        groupBy: jest.fn().mockResolvedValue([{ hospitalId: 10, _count: 4 }]),
      },
      hospital: {
        findMany: jest.fn().mockResolvedValue([
          { id: 10, name: 'فرع طرابلس', code: 'TRP' },
          { id: 20, name: 'فرع بنغازي', code: 'BNG' },
        ]),
      },
    };
    const tenantMock = {
      getOrganizationHospitalIds: jest.fn().mockResolvedValue([10, 20]),
    };

    const consolidated = new ConsolidatedReportingService(
      prismaMock as unknown as PrismaService,
      tenantMock as unknown as TenantService,
    );

    const rev = await consolidated.getConsolidatedRevenue(
      1,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-12-31T23:59:59.999Z'),
    );
    expect(rev.grandTotal).toBe(150.31);

    const comp = await consolidated.getBranchComparison(
      1,
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-12-31T23:59:59.999Z'),
    );
    expect(invoiceGroupByMock.mock.calls[1]).toMatchObject([
      {
        where: {
          status: { notIn: ['CANCELLED', 'DRAFT'] },
        },
      },
    ]);
    expect(comp[0].revenue).toEqual({ total: 100.105, paid: 80.005 });
  });

  it('includes insurance settlements and claim receipts net of approved refunds in getFinancialSummary', async () => {
    const prismaMock = {
      payment: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('100.250') },
        }),
      },
      invoiceRefund: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('10.000') },
        }),
      },
      insuranceSettlement: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('324.000') },
        }),
      },
      claimReceipt: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('50.500') },
        }),
      },
      insuranceSettlementRefund: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('24.000') },
        }),
      },
      claimReceiptRefund: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { amount: new Prisma.Decimal('0.500') },
        }),
      },
      purchaseInvoice: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { netAmount: new Prisma.Decimal('100.000') },
        }),
      },
      payrollRun: {
        aggregate: jest.fn().mockResolvedValue({
          _sum: { totalNet: new Prisma.Decimal('40.250') },
        }),
      },
    };

    const reports = new ReportsService(
      prismaMock as unknown as PrismaService,
      {} as CommissionService,
    );

    const summary = await reports.getFinancialSummary(1, 2026);
    // Patient net = 100.250 - 10.000 = 90.250
    // Insurance net = (324.000 + 50.500) - (24.000 + 0.500) = 350.000
    // Total revenue = 440.250; Expense = 140.250; Profit = 300.000
    expect(summary[0]).toMatchObject({
      patientRevenue: 90.25,
      insuranceRevenue: 350,
      revenue: 440.25,
      expense: 140.25,
      profit: 300,
      revenueText: '440.250',
      patientRevenueText: '90.250',
      insuranceRevenueText: '350.000',
      expenseText: '140.250',
      profitText: '300.000',
    });
  });

  it('uses ServiceType Arabic fallbacks and includes uncharged non-cancelled invoices in getOperationalStats', async () => {
    const invoiceFindMany = jest.fn().mockResolvedValue([
      {
        totalAmount: new Prisma.Decimal('3200.000'),
        discountAmount: new Prisma.Decimal('0.000'),
        encounter: { type: 'ICU', department: { name: 'العناية المركزة' } },
      },
      {
        totalAmount: new Prisma.Decimal('450.000'),
        discountAmount: new Prisma.Decimal('50.000'),
        encounter: { type: 'OPD', department: null },
      },
    ]);

    const prismaMock = {
      encounterCharge: {
        groupBy: jest.fn().mockResolvedValue([
          {
            serviceItemId: 1,
            _sum: { totalAmount: new Prisma.Decimal('675.000') },
          },
          {
            serviceItemId: 2,
            _sum: { totalAmount: new Prisma.Decimal('60.000') },
          },
        ]),
      },
      serviceItem: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, type: ServiceType.LAB, category: null },
          { id: 2, type: ServiceType.CONSULTATION, category: null },
        ]),
      },
      invoice: { findMany: invoiceFindMany },
    };

    const reports = new ReportsService(
      prismaMock as unknown as PrismaService,
      {} as CommissionService,
    );

    const stats = await reports.getOperationalStats(1);
    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hospitalId: 1,
          type: 'INVOICE',
          status: { notIn: ['CANCELLED', 'DRAFT'] },
          charges: { none: {} },
        },
      }),
    );
    expect(stats.revenueByService).toEqual([
      { name: 'العناية المركزة', value: 3200 },
      { name: 'المختبر', value: 675 },
      { name: 'الاستشارات', value: 460 },
    ]);
  });

  it('resolves specialty fallbacks, keeps performerId-null charges, and includes uncharged invoices in getRevenueByDepartment', async () => {
    const chargeFindMany = jest.fn().mockResolvedValue([
      {
        totalAmount: new Prisma.Decimal('675.000'),
        serviceItem: { type: ServiceType.LAB, category: null },
        performer: { specialty: null, doctorSchedule: null, department: null },
        encounter: {
          type: 'OPD',
          department: null,
          doctor: {
            specialty: null,
            doctorSchedule: { specialty: 'الباطنية والقلب' },
            department: null,
          },
        },
      },
      {
        totalAmount: new Prisma.Decimal('60.000'),
        serviceItem: { type: ServiceType.CONSULTATION, category: null },
        performer: null,
        encounter: {
          type: 'OPD',
          department: { name: 'العيادات الخارجية' },
          doctor: null,
        },
      },
    ]);

    const prismaMock = {
      encounterCharge: {
        groupBy: jest.fn().mockResolvedValue([
          {
            serviceItemId: 1,
            _sum: { totalAmount: new Prisma.Decimal('675.000') },
            _count: { _all: 15 },
          },
          {
            serviceItemId: 2,
            _sum: { totalAmount: new Prisma.Decimal('60.000') },
            _count: { _all: 2 },
          },
        ]),
        findMany: chargeFindMany,
      },
      serviceItem: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, type: ServiceType.LAB, name: 'CBC' },
          { id: 2, type: ServiceType.CONSULTATION, name: 'كشف' },
        ]),
      },
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            totalAmount: new Prisma.Decimal('3200.000'),
            discountAmount: new Prisma.Decimal('0.000'),
            encounter: {
              type: 'ICU',
              department: { name: 'العناية المركزة' },
              doctor: null,
            },
          },
        ]),
      },
    };

    const reports = new ReportsService(
      prismaMock as unknown as PrismaService,
      {} as CommissionService,
    );

    const dept = await reports.getRevenueByDepartment(1);
    expect(chargeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { hospitalId: 1 },
      }),
    );
    expect(dept.byServiceType).toEqual([
      { type: 'ICU', label: 'العناية المركزة', revenue: 3200, count: 1 },
      { type: 'LAB', label: 'المختبر', revenue: 675, count: 15 },
      { type: 'CONSULTATION', label: 'الاستشارات', revenue: 60, count: 2 },
    ]);
    expect(dept.bySpecialty).toEqual([
      { specialty: 'العناية المركزة', revenue: 3200, count: 1 },
      { specialty: 'الباطنية والقلب', revenue: 675, count: 1 },
      { specialty: 'العيادات الخارجية', revenue: 60, count: 1 },
    ]);
    expect(dept.total).toEqual({ revenue: 3935, count: 18 });
  });

  it('falls back to doctorSchedule specialty and includes uncharged encounter invoices in getDoctorPerformance', async () => {
    const prismaMock = {
      encounter: {
        groupBy: jest.fn().mockResolvedValue([
          { doctorId: 1, _count: { id: 4 } },
          { doctorId: 2, _count: { id: 1 } },
        ]),
        findMany: jest.fn().mockResolvedValue([]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1,
            fullName: 'أحمد الورفلي',
            commissionRate: new Prisma.Decimal('0'),
            specialty: null,
            doctorSchedule: { specialty: 'الباطنية والقلب' },
            department: null,
          },
          {
            id: 2,
            fullName: 'د. سارة',
            commissionRate: new Prisma.Decimal('0'),
            specialty: null,
            doctorSchedule: null,
            department: { name: 'طب الأطفال' },
          },
        ]),
      },
      admission: { groupBy: jest.fn().mockResolvedValue([]) },
      surgeryTeam: { findMany: jest.fn().mockResolvedValue([]) },
      encounterCharge: {
        groupBy: jest.fn().mockResolvedValue([
          {
            performerId: 1,
            _sum: { totalAmount: new Prisma.Decimal('735.000') },
          },
        ]),
      },
      invoice: {
        findMany: jest.fn().mockResolvedValue([
          {
            totalAmount: new Prisma.Decimal('3200.000'),
            discountAmount: new Prisma.Decimal('200.000'),
            encounter: { doctorId: 2 },
          },
        ]),
      },
    };
    const commissionMock = { getDoctorRate: jest.fn().mockResolvedValue(0) };

    const reports = new ReportsService(
      prismaMock as unknown as PrismaService,
      commissionMock as unknown as CommissionService,
    );

    const perf = await reports.getDoctorPerformance(1);
    expect(perf.doctors).toEqual([
      expect.objectContaining({
        id: 1,
        specialty: 'الباطنية والقلب',
        totalRevenue: 735,
      }),
      expect.objectContaining({
        id: 2,
        specialty: 'طب الأطفال',
        totalRevenue: 3000,
      }),
    ]);
    expect(perf.summary.totalRevenue).toBe(3735);
  });
});
