// server/test/e2e/hr-payroll-wave1-enterprise.e2e-spec.ts
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import { MaritalStatus, ShiftType, SystemAccountKey } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Money } from '../../src/common/utils/money.util';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('Enterprise HR & Payroll 2.0 — Wave 1 (Employee-Centric, Libyan Post-2025 0% Jihad Tax, Cost Center GL, Disbursement & Reversal)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;
  let hospitalId: number;
  let creatorToken: string;
  let approverToken: string;
  let costCenterId: number;
  let departmentId: number;
  let accounts: Record<string, number> = {};

  beforeAll(async () => {
    const fixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(async () => {
    await resetDatabase(db);
    auth = new AuthHelper(db, app.get(JwtService));
    const hrPerms = [
      'hr:view',
      'hr:manage',
      'hr:employees:view',
      'hr:employees:manage',
      'attendance:manage',
      'payroll:view',
      'payroll:prepare',
    ];
    const financePerms = [
      'hr:view',
      'hr:manage',
      'hr:employees:view',
      'payroll:view',
      'payroll:approve',
      'payroll:disburse',
      'payroll:reverse',
    ];
    const creator = await auth.createTestUser('hr-w1-creator', 'synthetic', {
      permissions: hrPerms,
    });
    hospitalId = creator.user.hospitalId;
    creatorToken = creator.accessToken;

    const approver = await auth.createTestUser('hr-w1-approver', 'synthetic', {
      hospitalId,
      permissions: financePerms,
    });
    approverToken = approver.accessToken;

    await db.user.updateMany({
      where: { hospitalId },
      data: {
        basicSalary: '0.000',
        housingAllowance: '0.000',
        transportAllowance: '0.000',
        otherAllowance: '0.000',
      },
    });

    const nowYear = new Date().getUTCFullYear();
    for (const yr of new Set([2026, nowYear])) {
      const fy = await db.financialYear.create({
        data: {
          hospitalId,
          name: `FY ${yr}`,
          code: `FY-${yr}`,
          startDate: new Date(Date.UTC(yr, 0, 1)),
          endDate: new Date(Date.UTC(yr + 1, 0, 1) - 1),
          status: 'OPEN',
          isCurrent: yr === nowYear,
        },
      });
      await db.financialPeriod.createMany({
        data: Array.from({ length: 12 }, (_, m) => ({
          financialYearId: fy.id,
          periodIndex: m + 1,
          periodCode: `${yr}-${String(m + 1).padStart(2, '0')}`,
          monthStartDate: new Date(Date.UTC(yr, m, 1)),
          monthEndDate: new Date(Date.UTC(yr, m + 1, 1) - 1),
          numberOfDays: new Date(Date.UTC(yr, m + 1, 0)).getUTCDate(),
          isOpen: true,
        })),
      });
    }

    const cc = await db.costCenter.create({
      data: {
        hospitalId,
        code: 'CC-ER-01',
        name: 'قسم الطوارئ',
        type: 'MEDICAL',
      },
    });
    costCenterId = cc.id;

    const dept = await db.department.create({
      data: {
        hospitalId,
        name: 'الطوارئ والإسعاف',
        costCenterId: cc.id,
        isActive: true,
      },
    });
    departmentId = dept.id;

    const defs: Array<{
      key: SystemAccountKey;
      code: string;
      name: string;
      type: 'ASSET' | 'LIABILITY' | 'EXPENSE';
    }> = [
      {
        key: SystemAccountKey.CASH_MAIN,
        code: '100100',
        name: 'الخزينة',
        type: 'ASSET',
      },
      {
        key: SystemAccountKey.BANK_MAIN,
        code: '101100',
        name: 'المصرف الرئيسي',
        type: 'ASSET',
      },
      {
        key: SystemAccountKey.EMPLOYEE_ADVANCES,
        code: '120500',
        name: 'سلف الموظفين',
        type: 'ASSET',
      },
      {
        key: SystemAccountKey.SALARIES_EXPENSE,
        code: '500100',
        name: 'مصروف الرواتب',
        type: 'EXPENSE',
      },
      {
        key: SystemAccountKey.EMPLOYER_SOCIAL_SECURITY_EXPENSE,
        code: '500160',
        name: 'مصروف الضمان - جهة العمل',
        type: 'EXPENSE',
      },
      {
        key: SystemAccountKey.SALARIES_PAYABLE,
        code: '200300',
        name: 'رواتب مستحقة',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE,
        code: '200350',
        name: 'استقطاعات أخرى',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.SOCIAL_SECURITY_PAYABLE,
        code: '200360',
        name: 'التزامات الضمان',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.PAYROLL_TAX_PAYABLE,
        code: '200370',
        name: 'ضريبة المرتبات',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.SOLIDARITY_FUND_PAYABLE,
        code: '200380',
        name: 'صندوق التضامن',
        type: 'LIABILITY',
      },
    ];
    accounts = {};
    for (const d of defs) {
      const acc = await db.account.create({
        data: {
          hospitalId,
          code: d.code,
          name: d.name,
          type: d.type,
          isActive: true,
        },
      });
      accounts[d.key] = acc.id;
      await db.systemAccountMapping.create({
        data: { hospitalId, key: d.key, accountId: acc.id, isActive: true },
      });
    }
  });

  it('executes full Employee-centric Wave 1 lifecycle: standalone staff, Libyan Post-2025 0% Jihad tax, allowances, CostCenter GL, 4-eyes, reversal, split disbursement, CSV/JSON export & payslip', async () => {
    // 1. Seed Libyan Post-2025 Statutory Policy (Finance owns statutory policy; HR blocked)
    await request(app.getHttpServer())
      .post('/payroll/statutory-policy/seed-libya-2025')
      .auth(creatorToken, { type: 'bearer' })
      .expect(403);

    const policyRes = await request(app.getHttpServer())
      .post('/payroll/statutory-policy/seed-libya-2025')
      .auth(approverToken, { type: 'bearer' })
      .expect(201);
    expect((policyRes.body as { jihadTaxStatus: string }).jihadTaxStatus).toBe(
      'ABOLISHED_CONSTITUTIONAL_RULING_5_64Q_2025',
    );

    // 2. Create standalone non-login employee (married + 2 kids, ER CostCenter, IBAN, onCallDailyRate=50.000)
    const emp = await db.employee.create({
      data: {
        hospitalId,
        employeeNo: 'EMP-W1-001',
        firstNameAr: 'سالم',
        lastNameAr: 'الفزاني',
        fullName: 'سالم الفزاني',
        departmentId,
        hireDate: new Date('2025-01-01T00:00:00.000Z'),
        maritalStatus: MaritalStatus.MARRIED,
        dependentsCount: 2,
        basicSalary: '2000.000',
        housingAllowance: '0.000',
        transportAllowance: '0.000',
        otherAllowance: '0.000',
        onCallDailyRate: '50.000',
        bankName: 'مصرف الجمهورية',
        iban: 'LY83002012345678901234567',
        annualLeaveBalance: 21,
        isActive: true,
      },
    });

    // 3. Create mid-month hired standalone employee (Nov 16 -> 15/30 = 0.500000 proration)
    const midEmp = await db.employee.create({
      data: {
        hospitalId,
        employeeNo: 'EMP-W1-002',
        firstNameAr: 'منى',
        lastNameAr: 'الورفلي',
        fullName: 'منى الورفلي',
        departmentId,
        hireDate: new Date('2026-11-16T00:00:00.000Z'),
        maritalStatus: MaritalStatus.SINGLE,
        dependentsCount: 0,
        basicSalary: '1000.000',
        isActive: true,
      },
    });

    // 4. Night shift (nightAllowance=100.000) + ON_CALL day (50.000) + worked attendance + 1 UNPAID leave day
    const nightShift = await db.workShift.create({
      data: {
        hospitalId,
        name: 'مناوبة سهر طوارئ',
        type: ShiftType.NIGHT,
        startTime: '20:00',
        endTime: '08:00',
        nightAllowance: '100.000',
        isOvernight: true,
        isActive: true,
      },
    });
    await db.employeeShiftDay.createMany({
      data: [
        {
          hospitalId,
          employeeId: emp.id,
          rosterDate: new Date('2026-11-01T00:00:00.000Z'),
          dayType: 'WORK',
          shiftId: nightShift.id,
        },
        {
          hospitalId,
          employeeId: emp.id,
          rosterDate: new Date('2026-11-02T00:00:00.000Z'),
          dayType: 'ON_CALL',
        },
      ],
    });
    await db.attendanceRecord.create({
      data: {
        hospitalId,
        employeeId: emp.id,
        date: new Date('2026-11-01T00:00:00.000Z'),
        checkIn: new Date('2026-11-01T20:00:00.000Z'),
        checkOut: new Date('2026-11-02T08:00:00.000Z'),
        status: 'PRESENT',
      },
    });

    // Submit & approve ANNUAL leave (1 day) for standalone employee -> decrements LeaveBalance & Employee.annualLeaveBalance
    const annualLeaveRes = await request(app.getHttpServer())
      .post('/hr/leaves')
      .auth(creatorToken, { type: 'bearer' })
      .send({
        employeeId: emp.id,
        type: 'ANNUAL',
        startDate: '2026-11-10',
        endDate: '2026-11-10',
        reason: 'إجازة سنوية لموظف بدون حساب',
      })
      .expect(201);
    const annualLeaveId = (annualLeaveRes.body as { id: number }).id;
    await request(app.getHttpServer())
      .patch(`/hr/leaves/${annualLeaveId}/status`)
      .auth(approverToken, { type: 'bearer' })
      .send({ status: 'APPROVED' })
      .expect(200);
    const empAfterLeave = await db.employee.findUniqueOrThrow({
      where: { id: emp.id },
    });
    expect(empAfterLeave.annualLeaveBalance).toBe(20);

    // 5. Submit advance for standalone employee (userId: null) -> 600 LYD / 3 installments = 200 LYD
    const advRes = await request(app.getHttpServer())
      .post('/hr/financial/advances')
      .auth(creatorToken, { type: 'bearer' })
      .send({
        employeeId: emp.id,
        amount: 600,
        installments: 3,
        reason: 'سلفة موظف بدون حساب دخول',
      })
      .expect(201);
    const advanceId = (advRes.body as { id: number }).id;
    await request(app.getHttpServer())
      .post(`/hr/financial/advances/${advanceId}/approve`)
      .auth(approverToken, { type: 'bearer' })
      .send({ postAccounting: true, paymentMethod: 'CASH' })
      .expect(201);

    // 6. Generate Nov 2026 payroll (DRAFT)
    const genRes = await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(creatorToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(201);
    const runId = (genRes.body as { id: number }).id;

    // Verify standalone employee slip calculations
    const empSlip = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: runId, employeeId: emp.id },
    });
    expect(empSlip.userId).toBeNull();
    expect(empSlip.nightShiftsCount).toBe(1);
    expect(Money.toDbString(empSlip.nightShiftAllowance)).toBe('100.000');
    expect(empSlip.onCallDaysCount).toBe(1);
    expect(Money.toDbString(empSlip.onCallAllowance)).toBe('50.000');
    // Gross = 2000 + 100 + 50 = 2150.000
    // Employee SS (3.75%) = 80.625, Employer SS (10.50%) = 225.750 (NOT deducted from net!)
    // Solidarity (1%) = 21.500, Family Exemption = 200 + 2*25 = 250.000
    // Taxable = 2150 - 80.625 - 21.500 - 250.000 = 1797.875
    // Tax = 1000*0.05 + 797.875*0.10 = 50.000 + 79.788 = 129.788
    expect(Money.toDbString(empSlip.employeeSocialSecurity)).toBe('80.625');
    expect(Money.toDbString(empSlip.employerSocialSecurity)).toBe('225.750');
    expect(Money.toDbString(empSlip.solidarityDeduction)).toBe('21.500');
    expect(Money.toDbString(empSlip.familyExemptionAmount)).toBe('250.000');
    expect(Money.toDbString(empSlip.taxableIncome)).toBe('1797.875');
    expect(Money.toDbString(empSlip.taxDeduction)).toBe('129.788');
    expect(Money.toDbString(empSlip.advanceDeduction)).toBe('200.000');
    expect(empSlip.costCenterId).toBe(costCenterId);
    expect(
      (empSlip.statutoryBreakdownJson as { jihadTax: string }).jihadTax,
    ).toBe('0.000');

    // Verify mid-month proration slip (15/30 = 0.500000 -> basic 500.000)
    const midSlip = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: runId, employeeId: midEmp.id },
    });
    expect(midSlip.prorationFactor.toFixed(6)).toBe('0.500000');
    expect(Money.toDbString(midSlip.basicSalary)).toBe('500.000');

    // 7. Strict HR <-> Finance Segregation of Duties workflow:
    // 7a. Finance cannot generate payroll (403)
    await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(approverToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(403);

    // 7b. Finance cannot approve DRAFT before HR submits (400)
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/approve`)
      .auth(approverToken, { type: 'bearer' })
      .expect(400);

    // 7c. HR submits DRAFT -> PENDING_FINANCE_REVIEW
    const submitRes = await request(app.getHttpServer())
      .post(`/payroll/${runId}/submit`)
      .auth(creatorToken, { type: 'bearer' })
      .expect(201);
    expect((submitRes.body as { status: string }).status).toBe(
      'PENDING_FINANCE_REVIEW',
    );

    // 7d. HR cannot approve, disburse, reverse, or overwrite while PENDING_FINANCE_REVIEW
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/approve`)
      .auth(creatorToken, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(creatorToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(400);

    // 7e. Finance returns run to HR with mandatory reason -> RETURNED_TO_HR
    const returnRes = await request(app.getHttpServer())
      .post(`/payroll/${runId}/return`)
      .auth(approverToken, { type: 'bearer' })
      .send({ reason: 'مراجعة بدلات السهر والاستدعاء قبل الاعتماد' })
      .expect(201);
    expect((returnRes.body as { status: string }).status).toBe(
      'RETURNED_TO_HR',
    );
    expect((returnRes.body as { returnReason: string }).returnReason).toContain(
      'مراجعة بدلات السهر',
    );

    // 7f. HR re-submits RETURNED_TO_HR -> PENDING_FINANCE_REVIEW, then Finance approves -> APPROVED
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/submit`)
      .auth(creatorToken, { type: 'bearer' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/payroll/${runId}/approve`)
      .auth(approverToken, { type: 'bearer' })
      .expect(201);

    const approvedRun = await db.payrollRun.findUniqueOrThrow({
      where: { id: runId },
      include: { accountingEntry: { include: { lines: true } } },
    });
    const entryLines = approvedRun.accountingEntry!.lines;
    const salExpenseLine = entryLines.find(
      (l) => l.accountId === accounts[SystemAccountKey.SALARIES_EXPENSE],
    );
    const empSsExpenseLine = entryLines.find(
      (l) =>
        l.accountId ===
        accounts[SystemAccountKey.EMPLOYER_SOCIAL_SECURITY_EXPENSE],
    );
    expect(salExpenseLine?.costCenterId).toBe(costCenterId);
    expect(empSsExpenseLine?.costCenterId).toBe(costCenterId);
    expect(
      entryLines.some(
        (l) =>
          l.accountId === accounts[SystemAccountKey.SOCIAL_SECURITY_PAYABLE],
      ),
    ).toBe(true);
    expect(
      entryLines.some(
        (l) =>
          l.accountId === accounts[SystemAccountKey.SOLIDARITY_FUND_PAYABLE],
      ),
    ).toBe(true);
    expect(
      entryLines.some(
        (l) => l.accountId === accounts[SystemAccountKey.PAYROLL_TAX_PAYABLE],
      ),
    ).toBe(true);

    // 8. Controlled Reversal restores advance balance (400 -> 600) and allows replacement REGULAR run
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/reverse`)
      .auth(approverToken, { type: 'bearer' })
      .send({ reason: 'تصحيح بدلات ومراجعة الكشف' })
      .expect(201);
    const advRestored = await db.employeeAdvance.findUniqueOrThrow({
      where: { id: advanceId },
    });
    expect(Money.toDbString(advRestored.remainingAmount)).toBe('600.000');

    // Re-generate & re-submit by HR, then Finance approves replacement REGULAR run for 11/2026
    const gen2 = await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(creatorToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(201);
    const run2Id = (gen2.body as { id: number }).id;
    await request(app.getHttpServer())
      .post(`/payroll/${run2Id}/submit`)
      .auth(creatorToken, { type: 'bearer' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/payroll/${run2Id}/approve`)
      .auth(approverToken, { type: 'bearer' })
      .expect(201);

    const run2 = await db.payrollRun.findUniqueOrThrow({
      where: { id: run2Id },
    });
    const netTotal = Money.roundDecimal(run2.totalNet, 3);
    const cashPart = Money.decimal('100.000');
    const bankPart = Money.subtractDecimal(netTotal, cashPart);

    // 9. Bank export (CSV & JSON) and individual payslip detail
    const csvRes = await request(app.getHttpServer())
      .get(`/payroll/${run2Id}/bank-export?format=csv`)
      .auth(approverToken, { type: 'bearer' })
      .expect(200);
    expect(csvRes.text).toContain('LY83002012345678901234567');
    expect(csvRes.text).toContain('EMP-W1-001');

    const jsonRes = await request(app.getHttpServer())
      .get(`/payroll/${run2Id}/bank-export?format=json`)
      .auth(approverToken, { type: 'bearer' })
      .expect(200);
    expect((jsonRes.body as { count: number }).count).toBe(2);

    const slip2 = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: run2Id, employeeId: emp.id },
    });
    const slipDetailRes = await request(app.getHttpServer())
      .get(`/payroll/${run2Id}/slips/${slip2.id}`)
      .auth(approverToken, { type: 'bearer' })
      .expect(200);
    expect((slipDetailRes.body as { jihadTax: string }).jihadTax).toBe('0.000');

    // 10. Split Disbursement (APPROVED -> PAID) & verify reversal is blocked after PAID
    await request(app.getHttpServer())
      .post(`/payroll/${run2Id}/disburse`)
      .auth(approverToken, { type: 'bearer' })
      .send({
        paymentMethod: 'SPLIT',
        bankAmount: Money.toDbString(bankPart),
        cashAmount: Money.toDbString(cashPart),
        paymentReference: 'BNK-2026-11-01',
      })
      .expect(201);

    const paidRun = await db.payrollRun.findUniqueOrThrow({
      where: { id: run2Id },
      include: { disbursementEntry: { include: { lines: true } } },
    });
    expect(paidRun.status).toBe('PAID');
    for (const format of ['csv', 'json']) {
      await request(app.getHttpServer())
        .get(`/payroll/${run2Id}/bank-export?format=${format}`)
        .auth(approverToken, { type: 'bearer' })
        .expect(400);
    }
    expect(paidRun.disbursementEntry?.postingKey).toBe(
      `payroll-disbursement:${hospitalId}:${run2Id}`,
    );
    expect(paidRun.disbursementEntry?.lines).toHaveLength(3);

    await request(app.getHttpServer())
      .post(`/payroll/${run2Id}/reverse`)
      .auth(approverToken, { type: 'bearer' })
      .send({ reason: 'محاولة عكس بعد الصرف' })
      .expect(400);
  });
});
