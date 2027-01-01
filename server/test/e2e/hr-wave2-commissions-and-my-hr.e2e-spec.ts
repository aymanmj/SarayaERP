// server/test/e2e/hr-wave2-commissions-and-my-hr.e2e-spec.ts
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import {
  CommissionBasisMode,
  ServiceType,
  SystemAccountKey,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('HR-Wave 2: 3-Mode Doctor Commissions, Visiting Doctor Settlements & My HR Portal', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;
  let hospitalId: number;
  let hrUserId: number;
  let financeUserId: number;
  let hrToken: string;
  let financeToken: string;
  let doctorToken: string;
  let otherEmpToken: string;
  let doctorId: number;
  let costCenterId: number;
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

    const hr = await auth.createTestUser('w2-hr', 'synthetic', {
      permissions: [
        'hr:view',
        'hr:manage',
        'commission:view',
        'commission:manage',
        'payroll:view',
        'payroll:prepare',
        'hr:self:view',
        'hr:leaves:request',
      ],
    });
    hospitalId = hr.user.hospitalId;
    hrUserId = hr.user.id;
    hrToken = hr.accessToken;

    const finance = await auth.createTestUser('w2-finance', 'synthetic', {
      hospitalId,
      permissions: [
        'commission:view',
        'payroll:view',
        'payroll:approve',
        'payroll:disburse',
        'payroll:reverse',
      ],
    });
    financeUserId = finance.user.id;
    financeToken = finance.accessToken;

    const doc = await auth.createTestUser('w2-doctor', 'synthetic', {
      hospitalId,
      permissions: ['hr:self:view', 'hr:leaves:request'],
    });
    doctorId = doc.user.id;
    doctorToken = doc.accessToken;

    const other = await auth.createTestUser('w2-other-emp', 'synthetic', {
      hospitalId,
      permissions: ['hr:self:view', 'hr:leaves:request'],
    });
    otherEmpToken = other.accessToken;

    const cc = await db.costCenter.create({
      data: {
        hospitalId,
        code: 'CC-OPD-W2',
        name: 'العيادات الخارجية',
        type: 'MEDICAL',
      },
    });
    costCenterId = cc.id;

    const dept = await db.department.create({
      data: {
        hospitalId,
        name: 'الباطنية',
        costCenterId,
        isActive: true,
      },
    });

    await db.user.update({
      where: { id: doctorId },
      data: {
        isDoctor: true,
        departmentId: dept.id,
        basicSalary: '1000.000',
        annualLeaveBalance: 20,
      },
    });
    await db.user.updateMany({
      where: { id: { in: [hr.user.id, finance.user.id, other.user.id] } },
      data: { basicSalary: '0.000' },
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
        name: 'المصرف',
        type: 'ASSET',
      },
      {
        key: SystemAccountKey.SALARIES_EXPENSE,
        code: '500100',
        name: 'مصروف الرواتب والأتعاب',
        type: 'EXPENSE',
      },
      {
        key: SystemAccountKey.SALARIES_PAYABLE,
        code: '200300',
        name: 'رواتب ومستحقات الأطباء',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.PAYROLL_TAX_PAYABLE,
        code: '200370',
        name: 'ضريبة الاستقطاع',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE,
        code: '200350',
        name: 'استقطاعات أخرى',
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

  it('supports 3 commission basis modes, visiting doctor settlement SoD & anti-double-settlement with payroll, and self-scoped My HR portal with IDOR protection', async () => {
    // 1. Configure 25% consultation commission rule for doctor
    await db.commissionRule.create({
      data: {
        hospitalId,
        serviceType: ServiceType.CONSULTATION,
        doctorId,
        doctorRate: '25.000000',
        hospitalRate: '75.000000',
        isActive: true,
      },
    });

    // 2. Create insured invoice (1100 gross - 100 POSTED CREDIT adjustment = 1000 effective net)
    // patientShare=500 - 100 adj = 400; insuranceShare=600
    // Patient paid 400 - 100 EXECUTED TRANSFER refund = 300 net cash; Insurance settled = 200 -> totalCollected = 500
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-W2-${Date.now()}`,
        fullName: 'مريض اختبار العمولات',
        gender: 'MALE',
      },
    });
    const encounter = await db.encounter.create({
      data: {
        hospitalId,
        patientId: patient.id,
        doctorId,
        type: 'OPD',
        status: 'OPEN',
      },
    });
    const service = await db.serviceItem.create({
      data: {
        hospitalId,
        code: `CONS-W2-${Date.now()}`,
        name: 'كشف استشاري متقدم',
        type: ServiceType.CONSULTATION,
        defaultPrice: '1100.000',
        isActive: true,
        isBillable: true,
      },
    });
    const invoice = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'PARTIALLY_PAID',
        totalAmount: '1100.000',
        discountAmount: '0.000',
        paidAmount: '400.000',
        patientShare: '500.000',
        insuranceShare: '600.000',
        createdAt: new Date('2026-11-10T10:00:00.000Z'),
      },
    });
    const charge = await db.encounterCharge.create({
      data: {
        hospitalId,
        encounterId: encounter.id,
        serviceItemId: service.id,
        invoiceId: invoice.id,
        performerId: doctorId,
        sourceType: 'MANUAL',
        quantity: 1,
        unitPrice: '1100.000',
        totalAmount: '1100.000',
        createdAt: new Date('2026-11-10T10:00:00.000Z'),
      },
    });
    const payment = await db.payment.create({
      data: {
        hospitalId,
        invoiceId: invoice.id,
        amount: '400.000',
        method: 'TRANSFER',
      },
    });
    const adjEntry = await db.accountingEntry.create({
      data: {
        hospitalId,
        entryDate: new Date('2026-11-11T10:00:00.000Z'),
        sourceModule: 'BILLING',
        description: 'قيد تعديل دائن للاختبار',
        lines: {
          create: [
            {
              accountId: accounts[SystemAccountKey.SALARIES_EXPENSE],
              debit: '100.000',
              credit: '0.000',
            },
            {
              accountId: accounts[SystemAccountKey.BANK_MAIN],
              debit: '0.000',
              credit: '100.000',
            },
          ],
        },
      },
    });
    const refundEntry = await db.accountingEntry.create({
      data: {
        hospitalId,
        entryDate: new Date('2026-11-11T11:00:00.000Z'),
        sourceModule: 'PATIENT_REFUND',
        description: 'قيد استرداد مريض للاختبار',
        lines: {
          create: [
            {
              accountId: accounts[SystemAccountKey.SALARIES_EXPENSE],
              debit: '100.000',
              credit: '0.000',
            },
            {
              accountId: accounts[SystemAccountKey.BANK_MAIN],
              debit: '0.000',
              credit: '100.000',
            },
          ],
        },
      },
    });
    const adj = await db.invoiceAdjustment.create({
      data: {
        hospitalId,
        invoiceId: invoice.id,
        chargeId: charge.id,
        requestKey: `adj-w2-${Date.now()}`,
        status: 'POSTED',
        kind: 'CREDIT',
        previousAmount: '1100.000',
        correctedAmount: '1000.000',
        delta: '-100.000',
        insuranceDelta: '0.000',
        reason: 'تسوية دائن جزئية',
        snapshot: {},
        requestedById: doctorId,
        reviewedById: hrUserId,
        reviewedAt: new Date('2026-11-11T10:00:00.000Z'),
        reviewReason: 'اعتماد تعديل الفاتورة للاختبار',
        postingEntryId: adjEntry.id,
      },
    });
    await db.invoiceRefund.create({
      data: {
        hospitalId,
        invoiceId: invoice.id,
        adjustmentId: adj.id,
        paymentId: payment.id,
        requestKey: `ref-w2-${Date.now()}`,
        status: 'EXECUTED',
        amount: '100.000',
        method: 'TRANSFER',
        reason: 'استرداد جزئي للمريض',
        snapshot: {},
        requestedById: doctorId,
        reviewedById: hrUserId,
        approvedAt: new Date('2026-11-11T10:30:00.000Z'),
        assignedExecutorId: financeUserId,
        claimedAt: new Date('2026-11-11T10:45:00.000Z'),
        claimRequestKey: `claim-req-w2-${Date.now()}`,
        executedById: financeUserId,
        executedAt: new Date('2026-11-11T11:00:00.000Z'),
        executionReference: `REF-EXEC-W2-${Date.now()}`,
        executionEvidence: 'تحويل مصرفي موثّق',
        executionKey: `exec-key-w2-${Date.now()}`,
        executionRequestKey: `exec-req-w2-${Date.now()}`,
        postingEntryId: refundEntry.id,
      },
    });

    await db.claim.create({
      data: {
        hospitalId,
        invoiceId: invoice.id,
        claimNumber: `CLM-W2-${Date.now()}`,
        status: 'PARTIALLY_PAID',
        claimedAmount: '600.000',
        paidAmount: '200.000',
        paidAt: new Date('2026-11-12T10:00:00.000Z'),
      },
    });

    // 3. Verify all 3 basis modes via preview API
    const pBilled = await request(app.getHttpServer())
      .get('/doctor-settlements/preview')
      .query({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.BILLED_ISSUED,
      })
      .auth(hrToken, { type: 'bearer' })
      .expect(200);
    expect((pBilled.body as { totalCommission: string }).totalCommission).toBe(
      '250.000',
    );

    const pCash = await request(app.getHttpServer())
      .get('/doctor-settlements/preview')
      .query({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.COLLECTED_CASH_ONLY,
      })
      .auth(hrToken, { type: 'bearer' })
      .expect(200);
    expect(
      (pCash.body as { eligibleRevenue: string; totalCommission: string })
        .eligibleRevenue,
    ).toBe('300.000');
    expect((pCash.body as { totalCommission: string }).totalCommission).toBe(
      '75.000',
    );

    const pTotal = await request(app.getHttpServer())
      .get('/doctor-settlements/preview')
      .query({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.COLLECTED_TOTAL,
      })
      .auth(hrToken, { type: 'bearer' })
      .expect(200);
    expect(
      (pTotal.body as { eligibleRevenue: string; totalCommission: string })
        .eligibleRevenue,
    ).toBe('500.000');
    expect((pTotal.body as { totalCommission: string }).totalCommission).toBe(
      '125.000',
    );

    // 4. Create Visiting Doctor Settlement DRAFT under COLLECTED_TOTAL (125.000)
    const draftRes = await request(app.getHttpServer())
      .post('/doctor-settlements')
      .auth(hrToken, { type: 'bearer' })
      .send({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.COLLECTED_TOTAL,
        withholdingTaxRate: '0',
      })
      .expect(201);
    const settlementId = (draftRes.body as { id: number }).id;

    // 5. Anti-double-settlement: second draft in same period fails (no unsettled charges left)
    await request(app.getHttpServer())
      .post('/doctor-settlements')
      .auth(hrToken, { type: 'bearer' })
      .send({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.COLLECTED_TOTAL,
      })
      .expect(400);

    // 6. Payroll excludes charges already settled in DoctorSettlement (commissionAmount = 0.000)
    const genRes = await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(hrToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(201);
    const runId = (genRes.body as { id: number }).id;
    const draftSlip = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: runId, userId: doctorId },
    });
    expect(draftSlip.commissionAmount.toFixed(3)).toBe('0.000');

    // Doctor cannot see DRAFT payslip in My HR!
    const myDraftSlips = await request(app.getHttpServer())
      .get('/hr/my/payslips')
      .auth(doctorToken, { type: 'bearer' })
      .expect(200);
    expect(myDraftSlips.body).toHaveLength(0);

    // 7. DoctorSettlement SoD: submit -> HR blocked (403) -> Finance approves with CostCenter GL -> reverse -> re-create -> approve -> disburse PAID -> reverse blocked
    await request(app.getHttpServer())
      .post(`/doctor-settlements/${settlementId}/submit`)
      .auth(hrToken, { type: 'bearer' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/doctor-settlements/${settlementId}/approve`)
      .auth(hrToken, { type: 'bearer' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/doctor-settlements/${settlementId}/approve`)
      .auth(financeToken, { type: 'bearer' })
      .expect(201);

    const approvedSettle = await db.doctorSettlement.findUniqueOrThrow({
      where: { id: settlementId },
      include: { accountingEntry: { include: { lines: true } } },
    });
    const expLine = approvedSettle.accountingEntry!.lines.find(
      (l) => l.accountId === accounts[SystemAccountKey.SALARIES_EXPENSE],
    );
    expect(expLine?.costCenterId).toBe(costCenterId);
    expect(expLine?.debit.toFixed(3)).toBe('125.000');

    await request(app.getHttpServer())
      .post(`/doctor-settlements/${settlementId}/reverse`)
      .auth(financeToken, { type: 'bearer' })
      .send({ reason: 'تصحيح أساس الاحتساب والمراجعة' })
      .expect(201);

    // Re-create after reversal succeeds
    const draft2 = await request(app.getHttpServer())
      .post('/doctor-settlements')
      .auth(hrToken, { type: 'bearer' })
      .send({
        doctorId,
        from: '2026-11-01',
        to: '2026-11-30',
        basisMode: CommissionBasisMode.COLLECTED_TOTAL,
      })
      .expect(201);
    const s2Id = (draft2.body as { id: number }).id;
    await request(app.getHttpServer())
      .post(`/doctor-settlements/${s2Id}/submit`)
      .auth(hrToken, { type: 'bearer' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/doctor-settlements/${s2Id}/approve`)
      .auth(financeToken, { type: 'bearer' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/doctor-settlements/${s2Id}/disburse`)
      .auth(financeToken, { type: 'bearer' })
      .send({ paymentMethod: 'BANK', paymentReference: 'DOC-BNK-01' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/doctor-settlements/${s2Id}/reverse`)
      .auth(financeToken, { type: 'bearer' })
      .send({ reason: 'محاولة عكس بعد الصرف' })
      .expect(400);

    // 8. Approve payroll -> Doctor can now see & print own slip, while another employee gets 404 (IDOR protection)
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/submit`)
      .auth(hrToken, { type: 'bearer' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/approve`)
      .auth(financeToken, { type: 'bearer' })
      .expect(201);

    const mySlips = await request(app.getHttpServer())
      .get('/hr/my/payslips')
      .auth(doctorToken, { type: 'bearer' })
      .expect(200);
    expect(mySlips.body).toHaveLength(1);
    const mySlipId = (mySlips.body as Array<{ id: number }>)[0].id;

    await request(app.getHttpServer())
      .get(`/hr/my/payslips/${mySlipId}`)
      .auth(doctorToken, { type: 'bearer' })
      .expect(200);

    await request(app.getHttpServer())
      .get(`/hr/my/payslips/${mySlipId}`)
      .auth(otherEmpToken, { type: 'bearer' })
      .expect(404);

    // 9. My HR profile, leave request, commissions
    const profileRes = await request(app.getHttpServer())
      .get('/hr/my/profile')
      .auth(doctorToken, { type: 'bearer' })
      .expect(200);
    expect(
      (profileRes.body as { annualLeaveBalance: number }).annualLeaveBalance,
    ).toBe(20);

    await request(app.getHttpServer())
      .post('/hr/my/leaves')
      .auth(doctorToken, { type: 'bearer' })
      .send({
        type: 'ANNUAL',
        startDate: '2026-12-10',
        endDate: '2026-12-12',
        reason: 'إجازة شخصية عبر بوابة الخدمة الذاتية',
      })
      .expect(201);

    const commRes = await request(app.getHttpServer())
      .get('/hr/my/commissions')
      .auth(doctorToken, { type: 'bearer' })
      .expect(200);
    expect(
      (commRes.body as { rules: unknown[]; settlements: unknown[] }).rules,
    ).toHaveLength(1);
    expect(
      (commRes.body as { settlements: unknown[] }).settlements,
    ).toHaveLength(2);
  });
});
