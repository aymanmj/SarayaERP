import { createHash, createHmac, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { responseBody } from '../http-response';
type TestResponse = {
  id: number;
  isActive: boolean;
  claimedAmount: string;
  status: string;
  paidAmount: string;
  adjustmentAmount: string;
  defaultCopayRate: string;
  patientCopayRate: string;
  maxCopayAmount: string;
  maxCoverageAmount: string;
  totals: { claimed: string; paid: string };
  totalDenials: number;
  totalDeniedAmount: string;
};
import { withSupplementUpgrade } from '../support/supplement-upgrade';
import { BatchSubmissionService } from '../../src/rcm/batch-submission.service';
import { withNationalPartner } from '../support/nchic-partner';
import { NationalClearinghouseConnectorService } from '../../src/rcm/national-clearinghouse-connector.service';
import { registerAppBodyParsers } from '../../src/common/http/body-parsers.config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { Prisma, PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import {
  withOperatorCapacityGateway,
  type CapacityGateway,
} from '../support/operator-capacity-gateway';
import {
  approveOperatorOperation,
  requestOperatorOperation,
} from '../../src/rcm/operator-fee-operations';
import {
  auditRecordHash,
  drainPendingAuditWrites,
} from '../../src/audit/audit-chain';
import {
  rehearseOffsetUpgrade,
  writeOffsetEvidence,
} from '../support/operator-offset-acceptance';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AccountingService } from '../../src/accounting/accounting.service';
import { InsuranceCalculationService } from '../../src/insurance/insurance-calculation.service';
import { ClaimService } from '../../src/rcm/claim.service';
import {
  receiveNationalSettlement,
  receiveSettlementCorrection,
} from '../../src/rcm/national-settlement';
import { Money } from '../../src/common/utils/money.util';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('Insurance Providers, Policies, Plans, Coverage Calculation, Pre-Auth, Claims Settlement & RCM Integrity (FLOW03 / FLOW04 / SEC03 / OPS03 / FIN02)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;
  let calcService: InsuranceCalculationService;
  let accountingService: AccountingService;
  let hospitalId: number;
  let otherHospitalId: number;
  let adminUserId: number;
  let adminToken: string;
  let otherToken: string;
  let bankAccountId: number;
  let secondBankId: number;
  const seedBanks = async () => {
    const currency = await db.currency.create({
      data: {
        hospitalId,
        code: 'LYD',
        nameAr: 'دينار',
        nameEn: 'Dinar',
        symbol: 'LYD',
        decimalPlaces: 3,
        isBase: true,
        createdById: adminUserId,
      },
    });
    const createBank = async (code: string, accountNumber: string) => {
      const account = await db.account.findFirstOrThrow({
        where: { hospitalId, code },
      });
      return db.bankAccount.create({
        data: {
          hospitalId,
          bankName: 'National bank',
          accountNumber,
          accountId: account.id,
          currencyId: currency.id,
          createdById: adminUserId,
        },
      });
    };
    bankAccountId = (await createBank('101100', 'LY88-001-2026')).id;
    secondBankId = (await createBank('101200', 'LY88-002-2027')).id;
  };
  let attachmentRoot = '';

  beforeAll(async () => {
    attachmentRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-preauth-'));
    process.env.INSURANCE_ATTACHMENT_ROOT = attachmentRoot;
    const fixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = fixture.createNestApplication({ bodyParser: false });
    registerAppBodyParsers(app);
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
    db = app.get(PrismaService);
    calcService = app.get(InsuranceCalculationService);
    accountingService = app.get(AccountingService);
  });

  afterAll(async () => {
    if (db) {
      await db
        .$executeRawUnsafe(
          `DROP TRIGGER IF EXISTS trg_fail_insurance_claim_audit ON "AuditLog"`,
        )
        .catch(() => undefined);
      await db
        .$executeRawUnsafe(
          `DROP FUNCTION IF EXISTS fail_insurance_claim_audit()`,
        )
        .catch(() => undefined);
    }
    if (app) await app.close();
    delete process.env.INSURANCE_ATTACHMENT_ROOT;
    if (attachmentRoot) {
      fs.rmSync(attachmentRoot, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    await db
      .$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS trg_fail_insurance_claim_audit ON "AuditLog"`,
      )
      .catch(() => undefined);
    await db
      .$executeRawUnsafe(`DROP FUNCTION IF EXISTS fail_insurance_claim_audit()`)
      .catch(() => undefined);
    await resetDatabase(db);

    auth = new AuthHelper(db, app.get(JwtService));
    const admin = await auth.createTestUser(
      'insurance-rcm-admin',
      'synthetic',
      {
        permissions: [
          'insurance:view',
          'insurance:manage',
          'claims:create',
          'claims:read',
          'claims:update',
        ],
      },
    );
    hospitalId = admin.user.hospitalId;
    adminUserId = admin.user.id;
    adminToken = admin.accessToken;

    const otherHospital = await db.hospital.create({
      data: {
        code: `HOSP_OTHER_INS_${Date.now()}`,
        name: 'Other Insurance Hospital',
        isActive: true,
      },
    });
    otherHospitalId = otherHospital.id;

    const otherAdmin = await auth.createTestUser(
      'other-insurance-admin',
      'synthetic',
      {
        hospitalId: otherHospitalId,
        permissions: [
          'insurance:view',
          'insurance:manage',
          'claims:create',
          'claims:read',
          'claims:update',
        ],
      },
    );
    otherToken = otherAdmin.accessToken;

    // Seed open financial year & covering period for current date
    const now = new Date();
    const yearStart = new Date(Date.UTC(now.getUTCFullYear(), 0, 1, 0, 0, 0));
    const yearEnd = new Date(
      Date.UTC(now.getUTCFullYear(), 11, 31, 23, 59, 59, 999),
    );
    const monthStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0),
    );
    const monthEnd = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
    );

    const fy = await db.financialYear.create({
      data: {
        hospitalId,
        name: `FY ${now.getUTCFullYear()}`,
        code: `FY-${now.getUTCFullYear()}`,
        startDate: yearStart,
        endDate: yearEnd,
        status: 'OPEN',
        isCurrent: true,
      },
    });

    await db.financialPeriod.create({
      data: {
        financialYearId: fy.id,
        periodIndex: now.getUTCMonth() + 1,
        periodCode: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`,
        monthStartDate: monthStart,
        monthEndDate: monthEnd,
        numberOfDays: 30,
        isOpen: true,
      },
    });

    await accountingService.ensureDefaultAccountsForHospital(hospitalId);
  });

  it('enforces tenant isolation, copay normalization, pre-auth expiration, and Money precision across providers, plans, policies, and coverage calculation', async () => {
    // 1. Create Insurance Provider
    const provRes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'شركة السرايا للتأمين الطبي',
        code: `INS-SAR-${Date.now()}`,
        phone: '0910001122',
        email: 'claims@saraya-ins.ly',
      })
      .expect(201);

    const providerId = responseBody<TestResponse>(provRes).id;

    // Cross-tenant access to provider details, policy creation, plan creation, update, and delete must fail (404)
    await request(app.getHttpServer())
      .get(`/insurance/providers/${providerId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/plans`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ name: 'Cross-Tenant Plan', defaultCopayRate: 10 })
      .expect(404);

    await request(app.getHttpServer())
      .patch(`/insurance/providers/${providerId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ name: 'Hijacked Provider' })
      .expect(404);

    // 2. Create Insurance Plan with percentage input (20 -> normalized to 0.2000) and maxCopayAmount = 45.000
    const planRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/plans`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'الخطة الذهبية 2026',
        defaultCopayRate: 20,
        maxCopayAmount: 45,
      })
      .expect(201);

    const planId = responseBody<TestResponse>(planRes).id;
    expect(
      Money.toFixed(responseBody<TestResponse>(planRes).defaultCopayRate, 4),
    ).toBe('0.2000');
    expect(
      Money.toDbString(responseBody<TestResponse>(planRes).maxCopayAmount),
    ).toBe('45.000');

    // Reject invalid copay rate (> 100%)
    await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/plans`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Invalid Copay Plan',
        defaultCopayRate: 150,
      })
      .expect(400);

    // Cross-tenant getPlan must fail (404)
    await request(app.getHttpServer())
      .get(`/insurance/plans/${planId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    // 3. Create Insurance Policy linked to Plan
    const now = new Date();
    const startDate = new Date(now.getTime() - 7 * 86400000).toISOString();
    const endDate = new Date(now.getTime() + 90 * 86400000).toISOString();

    // Reject policy where endDate < startDate
    await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/policies`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Invalid Dates Policy',
        policyNumber: 'POL-INVALID',
        startDate: endDate,
        endDate: startDate,
        patientCopayRate: 15,
      })
      .expect(400);

    for (const terms of [
      { releaseCoverageOnPartialDispense: true },
      {
        releaseCoverageOnPartialDispense: 'true',
        maxCoverageAmount: '10000.000',
      },
    ]) {
      await request(app.getHttpServer())
        .post(`/insurance/providers/${providerId}/policies`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Invalid coverage release terms', ...terms })
        .expect(400);
    }

    const policyRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/policies`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'بوليصة الشركات الكبرى',
        policyNumber: 'POL-GOLD-2026',
        startDate,
        endDate,
        planId,
        patientCopayRate: 15,
        maxCoverageAmount: 10000,
        releaseCoverageOnPartialDispense: true,
      })
      .expect(201);

    const policyId = responseBody<TestResponse>(policyRes).id;
    expect(responseBody<TestResponse>(policyRes)).toMatchObject({
      releaseCoverageOnPartialDispense: true,
    });
    expect(
      Money.toFixed(responseBody<TestResponse>(policyRes).patientCopayRate, 4),
    ).toBe('0.1500');
    expect(
      Money.toDbString(responseBody<TestResponse>(policyRes).maxCoverageAmount),
    ).toBe('10000.000');

    // 4. Create ServiceItem and CoverageRule requiring pre-auth with 25% copay
    const serviceCategory = await db.serviceCategory.create({
      data: {
        hospitalId,
        name: 'أشعة تشخيصية متقدمة',
        code: `CAT-MRI-${Date.now()}`,
      },
    });

    const serviceItem = await db.serviceItem.create({
      data: {
        hospitalId,
        categoryId: serviceCategory.id,
        code: `SRV-MRI-${Date.now()}`,
        name: 'رنين مغناطيسي للدماغ',
        type: 'RADIOLOGY',
        defaultPrice: '200.000',
        isActive: true,
        isBillable: true,
      },
    });

    // Cross-tenant rule addition must fail (404)
    await request(app.getHttpServer())
      .post(`/insurance/plans/${planId}/rules`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({
        serviceItemId: serviceItem.id,
        ruleType: 'INCLUSION',
        copayType: 'PERCENTAGE',
        copayValue: 25,
        requiresApproval: true,
      })
      .expect(404);

    await request(app.getHttpServer())
      .post(`/insurance/plans/${planId}/rules`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        serviceItemId: serviceItem.id,
        ruleType: 'INCLUSION',
        copayType: 'PERCENTAGE',
        copayValue: 25,
        requiresApproval: true,
      })
      .expect(201);

    // 5. Create Patient with Policy and test CoverageCalculationService
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-INS-${Date.now()}`,
        fullName: 'سالم الفيتوري',
        gender: 'MALE',
        dateOfBirth: new Date('1988-05-15T00:00:00.000Z'),
        insurancePolicyId: policyId,
        insuranceMemberId: 'MEM-2026-7788',
      },
    });

    // 5a. Without Pre-Auth: requiresPreAuth = true, 25% of 200 = 50 -> capped by maxCopayAmount (45.000) -> patientShare = 45, insuranceShare = 155
    const covNoAuth = await calcService.calculateCoverage(
      patient.id,
      serviceItem.id,
      200,
    );
    expect(covNoAuth.covered).toBe(true);
    expect(covNoAuth.patientShare).toBe(45);
    expect(covNoAuth.insuranceShare).toBe(155);
    expect(covNoAuth.requiresPreAuth).toBe(true);
    expect(covNoAuth.preAuthCode).toBeUndefined();

    // 5b. Create Pre-Auth and approve it with an EXPIRED date -> must still require pre-auth!
    const preAuthRes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId: patient.id,
        policyId,
        serviceItemId: serviceItem.id,
        requestedAmount: 155,
        notes: 'طلب موافقة رنين مغناطيسي',
      })
      .expect(201);

    const preAuthId = responseBody<TestResponse>(preAuthRes).id;

    // Cross-tenant updatePreAuth must fail (404)
    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${preAuthId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ status: 'APPROVED', authCode: 'HACK-AUTH' })
      .expect(404);

    // Approve with expired date (yesterday) using governed decisionReason
    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${preAuthId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'APPROVED',
        authCode: 'AUTH-EXPIRED-001',
        approvedAmount: 155,
        decisionReason: 'اعتماد مبدئي مع تاريخ انتهاء ماضٍ للاختبار',
        expiresAt: new Date(now.getTime() - 86400000).toISOString(),
      })
      .expect(200);

    // Re-deciding an already-decided PreAuth via PATCH must be blocked (409)
    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${preAuthId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'APPROVED',
        authCode: 'AUTH-VALID-2026',
        approvedAmount: 155,
        decisionReason: 'محاولة إعادة فتح قرار معتمد مسبقاً',
        expiresAt: new Date(now.getTime() + 14 * 86400000).toISOString(),
      })
      .expect(409);

    const covExpiredAuth = await calcService.calculateCoverage(
      patient.id,
      serviceItem.id,
      200,
    );
    expect(covExpiredAuth.requiresPreAuth).toBe(true);
    expect(covExpiredAuth.preAuthCode).toBeUndefined();

    // 5c. Create a fresh Pre-Auth and approve with valid future expiration -> requiresPreAuth = false & preAuthCode returned
    const validPreAuthRes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        patientId: patient.id,
        policyId,
        serviceItemId: serviceItem.id,
        requestedAmount: 155,
        notes: 'طلب موافقة رنين مغناطيسي ساري',
      })
      .expect(201);
    const validPreAuthId = responseBody<TestResponse>(validPreAuthRes).id;

    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${validPreAuthId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'APPROVED',
        authCode: 'AUTH-VALID-2026',
        approvedAmount: 155,
        decisionReason: 'موافقة سارية المفعول عبر مسار الضامن الموحد',
        expiresAt: new Date(now.getTime() + 14 * 86400000).toISOString(),
      })
      .expect(200);

    const covValidAuth = await calcService.calculateCoverage(
      patient.id,
      serviceItem.id,
      200,
    );
    expect(covValidAuth.covered).toBe(true);
    expect(covValidAuth.patientShare).toBe(45);
    expect(covValidAuth.insuranceShare).toBe(155);
    expect(covValidAuth.requiresPreAuth).toBe(false);
    expect(covValidAuth.preAuthCode).toBe('AUTH-VALID-2026');
  });

  it('serializes concurrent insurance claim settlements, rolls back on audit failure, protects settlement GL entry from manual reversal, and blocks soft-deleting providers with pending claims', async () => {
    const provider = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: `INS-SETTLE-${Date.now()}`,
        name: 'شركة الضمان للتأمين الصحي',
        isActive: true,
      },
    });

    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-SETTLE-${Date.now()}`,
        fullName: 'فاطمة السنوسي',
        gender: 'FEMALE',
      },
    });

    const encounter = await db.encounter.create({
      data: {
        hospitalId,
        patientId: patient.id,
        type: 'OPD',
        status: 'OPEN',
      },
    });

    // Create 2 insured invoices with 3-decimal LYD shares:
    // inv1: patient fully paid their share (45.000 / 45.000), insuranceShare = 155.125
    // inv2: patient partially paid their share (20.000 / 55.125), insuranceShare = 244.875
    // Total insurance settlement = 155.125 + 244.875 = 400.000 LYD
    const inv1 = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'PARTIALLY_PAID',
        totalAmount: '200.125',
        discountAmount: '0.000',
        paidAmount: '45.000',
        patientShare: '45.000',
        insuranceShare: '155.125',
        insuranceProviderId: provider.id,
        claimStatus: 'SUBMITTED',
      },
    });

    const inv2 = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'PARTIALLY_PAID',
        totalAmount: '300.000',
        discountAmount: '0.000',
        paidAmount: '20.000',
        patientShare: '55.125',
        insuranceShare: '244.875',
        insuranceProviderId: provider.id,
        claimStatus: 'SUBMITTED',
      },
    });

    await accountingService.recordInvoiceEntry({
      hospitalId,
      invoiceId: inv1.id,
      userId: adminUserId,
    });
    const customReceivable = await db.account.create({
      data: {
        hospitalId,
        code: 'AR-INS-SETTLE',
        name: 'Synthetic insurer ledger',
        type: 'ASSET',
      },
    });
    await db.insuranceProvider.update({
      where: { id: provider.id },
      data: { accountId: customReceivable.id },
    });
    await accountingService.recordInvoiceEntry({
      hospitalId,
      invoiceId: inv2.id,
      userId: adminUserId,
    });
    const settlementPath = '/insurance/claims/settlements';
    const payload = {
      providerId: provider.id,
      invoiceIds: [inv1.id, inv2.id],
      amount: '400.000',
      bankReference: 'BANK-SETTLE-123',
      confirmed: true,
    };
    const settle = (body = payload, token = adminToken) =>
      request(app.getHttpServer())
        .post(settlementPath)
        .auth(token, { type: 'bearer' })
        .send(body);

    await request(app.getHttpServer())
      .post('/insurance/claims/update-status')
      .auth(adminToken, { type: 'bearer' })
      .send({ invoiceIds: payload.invoiceIds, status: 'PAID' })
      .expect(400);
    await settle(payload, otherToken).expect(400);
    await settle({ ...payload, confirmed: false }).expect(400);
    await settle({ ...payload, amount: '399.999' }).expect(400);
    const secondProvider = await db.insuranceProvider.create({
      data: { hospitalId, code: 'INS-SETTLE-OTHER', name: 'Other insurer' },
    });
    const otherInvoice = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '244.875',
        patientShare: '0.000',
        insuranceShare: '244.875',
        insuranceProviderId: secondProvider.id,
        claimStatus: 'SUBMITTED',
      },
    });
    await settle({ ...payload, invoiceIds: [inv1.id, otherInvoice.id] }).expect(
      400,
    );
    await db.financialPeriod.updateMany({ data: { isOpen: false } });
    await settle().expect(400);
    await db.financialPeriod.updateMany({ data: { isOpen: true } });

    // 1. Soft-deleting provider while pending/submitted claims exist must fail (400)
    await request(app.getHttpServer())
      .delete(`/insurance/providers/${provider.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);

    // 2. Simulate audit failure on INSURANCE_CLAIMS_SETTLED -> must roll back GL entry and invoice updates
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION fail_insurance_claim_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'INSURANCE_CLAIMS_SETTLED' THEN
          RAISE EXCEPTION 'Simulated insurance claim settlement audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER trg_fail_insurance_claim_audit
      BEFORE INSERT ON "AuditLog"
      FOR EACH ROW EXECUTE FUNCTION fail_insurance_claim_audit();
    `);

    await settle().expect(500);

    // Verify full rollback
    const postingKey = `insurance-claim-settlement:${hospitalId}:${inv1.id},${inv2.id}`;
    const rolledBackEntry = await db.accountingEntry.findFirst({
      where: { hospitalId, postingKey },
    });
    expect(rolledBackEntry).toBeNull();
    expect(await db.insuranceSettlement.count()).toBe(0);

    const checkInv1Before = await db.invoice.findUniqueOrThrow({
      where: { id: inv1.id },
    });
    expect(checkInv1Before.claimStatus).toBe('SUBMITTED');

    // Remove failure trigger
    await db.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS trg_fail_insurance_claim_audit ON "AuditLog"`,
    );
    await db.$executeRawUnsafe(
      `DROP FUNCTION IF EXISTS fail_insurance_claim_audit()`,
    );

    // 3. Exact concurrent retries return the same posted settlement.
    const [resA, resB] = await Promise.all([
      settle({
        ...payload,
        invoiceIds: [inv2.id, inv1.id],
        bankReference: payload.bankReference.toLowerCase(),
      }).expect(201),
      settle().expect(201),
    ]);
    expect(resA.body).toEqual(resB.body);
    await settle({ ...payload, amount: '400.001' }).expect(409);
    await settle({ ...payload, bankReference: 'DIFFERENT-BANK-123' }).expect(
      400,
    );

    // Verify AccountingEntry and invoice statuses
    const entries = await db.accountingEntry.findMany({
      where: { hospitalId, postingKey },
      include: { lines: true },
    });
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.lines).toHaveLength(3);
    expect(
      entry.lines
        .find((line) => line.accountId === customReceivable.id)
        ?.credit.toFixed(3),
    ).toBe('244.875');
    const settlement = await db.insuranceSettlement.findUniqueOrThrow({
      where: { postingEntryId: entry.id },
      include: {
        allocations: {
          orderBy: { invoiceId: 'asc' },
          include: { originalReceivable: true },
        },
      },
    });
    expect(
      settlement.allocations.map((item) => [
        item.invoiceId,
        item.amount.toFixed(3),
      ]),
    ).toEqual([
      [inv1.id, '155.125'],
      [inv2.id, '244.875'],
    ]);
    expect(settlement.allocations[1].originalReceivable.accountId).toBe(
      customReceivable.id,
    );
    await expect(
      db.insuranceSettlement.update({
        where: { id: settlement.id },
        data: { bankReference: 'TAMPERED' },
      }),
    ).rejects.toThrow('history is immutable');
    await expect(
      db.invoice.update({
        where: { id: inv1.id },
        data: { claimStatus: 'SUBMITTED' },
      }),
    ).rejects.toThrow('documented correction');
    await expect(
      app.get(ClaimService).createClaim(hospitalId, inv1.id),
    ).rejects.toThrow('تسوية مثبتة');
    await expect(
      accountingService.reverseEntry(
        hospitalId,
        settlement.allocations[0].originalReceivable.entryId,
        adminUserId,
        'Synthetic reversal',
      ),
    ).rejects.toThrow('يلزم تصحيح موثق');

    const totalDebit = Money.sumPosted(...entry.lines.map((l) => l.debit));
    const totalCredit = Money.sumPosted(...entry.lines.map((l) => l.credit));
    expect(Money.toDbString(totalDebit)).toBe('400.000');
    expect(Money.toDbString(totalCredit)).toBe('400.000');

    const [updatedInv1, updatedInv2] = await Promise.all([
      db.invoice.findUniqueOrThrow({ where: { id: inv1.id } }),
      db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ]);
    expect(updatedInv1.claimStatus).toBe('PAID');
    expect(updatedInv1.status).toBe('PAID');
    expect(updatedInv2.claimStatus).toBe('PAID');
    expect(updatedInv2.status).toBe('PARTIALLY_PAID');

    // 4. Manual reversal of the protected settlement entry must be rejected
    await expect(
      accountingService.reverseEntry(
        hospitalId,
        entry.id,
        adminUserId,
        'محاولة عكس يدوي غير مصرح بها',
      ),
    ).rejects.toThrow(/محمي/);

    // 5. Now that all claims for provider are settled (PAID), soft-delete succeeds
    const softDelRes = await request(app.getHttpServer())
      .delete(`/insurance/providers/${provider.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(responseBody<TestResponse>(softDelRes).isActive).toBe(false);

    const refundUrl = `${settlementPath}/${settlement.id}/refunds`;
    const reviewer = await auth.createTestUser(
      'settlement-refund-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    const firstAllocation = settlement.allocations[0];
    const secondAllocation = settlement.allocations[1];
    const refundRequest = {
      requestId: randomUUID(),
      reason: 'Synthetic documented bank refund',
      lines: [
        { allocationId: firstAllocation.id, amount: '155.125' },
        { allocationId: secondAllocation.id, amount: '0.125' },
      ],
    };
    const askRefund = (body = refundRequest, token = adminToken) =>
      request(app.getHttpServer())
        .post(refundUrl)
        .auth(token, { type: 'bearer' })
        .send(body);
    const approval = {
      decision: 'POST',
      note: 'Verified outgoing transfer',
      bankReference: 'BANK-REF-140',
      confirmed: true,
    };
    const reviewRefund = (
      id: number,
      body: object = approval,
      token = reviewer.accessToken,
    ) =>
      request(app.getHttpServer())
        .post(`${refundUrl}/${id}/review`)
        .auth(token, { type: 'bearer' })
        .send(body);
    await askRefund(refundRequest, otherToken).expect(404);
    await askRefund({
      ...refundRequest,
      lines: [{ allocationId: firstAllocation.id, amount: '155.126' }],
    }).expect(400);
    const [asked, repeated] = await Promise.all([
      askRefund().expect(201),
      askRefund().expect(201),
    ]);
    expect(asked.body).toEqual(repeated.body);
    const refundId = responseBody<{ id: number }>(asked).id;
    await askRefund({ ...refundRequest, requestId: randomUUID() }).expect(400);
    await reviewRefund(refundId, approval, adminToken).expect(403);
    await reviewRefund(refundId, { ...approval, confirmed: false }).expect(400);
    await db.financialPeriod.updateMany({ data: { isOpen: false } });
    await reviewRefund(refundId).expect(400);
    await db.financialPeriod.updateMany({ data: { isOpen: true } });
    const [posted, retry] = await Promise.all([
      reviewRefund(refundId).expect(201),
      reviewRefund(refundId).expect(201),
    ]);
    expect(posted.body).toEqual(retry.body);
    const refund = await db.insuranceSettlementRefund.findUniqueOrThrow({
      where: { id: refundId },
      include: { postingEntry: { include: { lines: true } } },
    });
    expect(refund.amount.toFixed(3)).toBe('155.250');
    expect(
      refund.postingEntry?.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [firstAllocation.originalReceivable.accountId, '155.125', '0.000'],
        [customReceivable.id, '0.125', '0.000'],
        [
          entry.lines.find((line) => line.debit.gt(0))!.accountId,
          '0.000',
          '155.250',
        ],
      ]),
    );
    await expect(
      accountingService.reverseEntry(
        hospitalId,
        refund.postingEntryId!,
        adminUserId,
        'Synthetic reversal',
      ),
    ).rejects.toThrow('محمي');
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } }),
    ).toMatchObject({
      claimStatus: 'SUBMITTED',
      status: 'PARTIALLY_PAID',
      paidAmount: inv1.paidAmount,
    });
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({
      claimStatus: 'PARTIALLY_PAID',
      paidAmount: inv2.paidAmount,
    });

    const withdrawal = (id: number, confirmed = true) =>
      request(app.getHttpServer())
        .post(`/insurance/claims/${id}/withdrawal`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          payerReference: `INSURER-WITHDRAWAL-${id}`,
          reason: 'Verified insurer confirmation',
          confirmed,
        });
    await withdrawal(inv2.id).expect(400);
    await withdrawal(inv1.id, false).expect(400);

    await db.insuranceProvider.update({
      where: { id: provider.id },
      data: { isActive: true },
    });
    await withdrawal(inv1.id).expect(201);
    const reopenedClaims = await request(app.getHttpServer())
      .get('/insurance/claims?status=PARTIALLY_PAID')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(reopenedClaims.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: inv2.id,
          settlementOutstanding: '0.125',
        }),
      ]),
    );
    await request(app.getHttpServer())
      .delete(`/insurance/providers/${provider.id}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(400);
    const recollect = {
      ...payload,
      invoiceIds: [inv2.id],
      bankReference: 'BANK-RECOLLECT-141',
      amount: '0.125',
    };
    await settle({ ...recollect, amount: '0.126' }).expect(400);
    const [recollected, recollectRetry] = await Promise.all([
      settle(recollect).expect(201),
      settle(recollect).expect(201),
    ]);
    expect(recollected.body).toEqual(recollectRetry.body);
    const recollection = await db.insuranceSettlement.findUniqueOrThrow({
      where: { id: responseBody<{ id: number }>(recollected).id },
      include: {
        postingEntry: { include: { lines: true } },
        allocations: true,
      },
    });
    expect(recollection.allocations).toEqual([
      expect.objectContaining({
        invoiceId: inv2.id,
        originalReceivableId: secondAllocation.originalReceivableId,
      }),
    ]);
    expect(recollection.allocations[0].amount.toFixed(3)).toBe('0.125');
    expect(
      recollection.postingEntry.lines
        .find((line) => line.accountId === customReceivable.id)
        ?.credit.toFixed(3),
    ).toBe('0.125');
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({ claimStatus: 'PAID', paidAmount: inv2.paidAmount });
    const paidClaims = await request(app.getHttpServer())
      .get('/insurance/claims?status=PAID')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(paidClaims.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: inv2.id,
          settlementOutstanding: '0.000',
          insuranceSettlementAllocations: [
            expect.objectContaining({ amount: '0.125' }),
            expect.objectContaining({ amount: '244.875' }),
          ],
        }),
      ]),
    );

    const remaining = {
      ...refundRequest,
      requestId: randomUUID(),
      lines: [{ allocationId: secondAllocation.id, amount: '244.750' }],
    };
    const rejectedRequest = await askRefund(remaining).expect(201);
    await reviewRefund(responseBody<{ id: number }>(rejectedRequest).id, {
      decision: 'REJECT',
      note: 'Synthetic denial',
    }).expect(201);
    const finalRequest = await askRefund({
      ...remaining,
      requestId: randomUUID(),
    }).expect(201);
    const finalId = responseBody<{ id: number }>(finalRequest).id;
    await reviewRefund(finalId, {
      ...approval,
      bankReference: approval.bankReference.toLowerCase(),
    }).expect(409);
    await reviewRefund(finalId, {
      ...approval,
      bankReference: 'BANK-REF-141',
    }).expect(201);
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({ claimStatus: 'PARTIALLY_PAID' });
    await withdrawal(inv2.id).expect(400);
    const newRefundUrl = `${settlementPath}/${recollection.id}/refunds`;
    const refundRecollection = await request(app.getHttpServer())
      .post(newRefundUrl)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        reason: 'Refunded the second transfer',
        lines: [
          { allocationId: recollection.allocations[0].id, amount: '0.125' },
        ],
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(
        `${newRefundUrl}/${responseBody<{ id: number }>(refundRecollection).id}/review`,
      )
      .auth(reviewer.accessToken, { type: 'bearer' })
      .send({ ...approval, bankReference: 'BANK-REF-142' })
      .expect(201);
    const ledger = await request(app.getHttpServer())
      .get(refundUrl)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(ledger.body).toMatchObject({
      amount: '400.000',
      allocations: [
        { invoiceId: inv1.id, refunded: '155.125', available: '0.000' },
        { invoiceId: inv2.id, refunded: '244.875', available: '0.000' },
      ],
    });
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({ claimStatus: 'SUBMITTED', paidAmount: inv2.paidAmount });
    const [withdrawn, withdrawalRetry] = await Promise.all([
      withdrawal(inv2.id).expect(201),
      withdrawal(inv2.id).expect(201),
    ]);
    expect(withdrawn.body).toEqual(withdrawalRetry.body);
    await settle({
      ...recollect,
      bankReference: 'BANK-RECOLLECT-BLOCKED',
      amount: '244.875',
    }).expect(400);
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({ claimStatus: 'WITHDRAWN', paidAmount: inv2.paidAmount });
  });

  it('posts the documented partial transfer and preserves the exact balances and allocations', async () => {
    const provider = await db.insuranceProvider.create({
      data: { hospitalId, code: 'PARTIAL-INSURER', name: 'Synthetic insurer' },
    });
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'PARTIAL-TRANSFER',
        fullName: 'Synthetic patient',
        gender: 'FEMALE',
      },
    });
    const encounter = await db.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD', status: 'OPEN' },
    });
    const issue = async (share: string) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: patient.id,
          encounterId: encounter.id,
          totalAmount: share,
          insuranceShare: share,
          patientShare: '0.000',
          status: 'ISSUED',
          claimStatus: 'SUBMITTED',
          insuranceProviderId: provider.id,
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      return invoice;
    };
    const first = await issue('1.000');
    const second = await issue('0.450');
    const allocations = [
      { invoiceId: first.id, amount: '0.650' },
      { invoiceId: second.id, amount: '0.450' },
    ];
    const payload = {
      providerId: provider.id,
      invoiceIds: [first.id, second.id],
      bankReference: 'PARTIAL-TRANSFER-01',
      amount: '1.100',
      confirmed: true,
      allocations,
    };
    const settle = (body: object) =>
      request(app.getHttpServer())
        .post('/insurance/claims/settlements')
        .auth(adminToken, { type: 'bearer' })
        .send(body);
    await settle({ ...payload, allocations: undefined }).expect(400);
    await settle({ ...payload, amount: '1.101' }).expect(400);
    await settle({
      ...payload,
      allocations: [
        { ...allocations[0], amount: '0.649' },
        { ...allocations[1], amount: '0.451' },
      ],
    }).expect(400);
    await settle({
      ...payload,
      allocations: [
        { ...allocations[0], amount: '0.650' },
        { ...allocations[1], amount: '0.450', invoiceId: first.id },
      ],
    }).expect(400);
    expect(await db.insuranceSettlement.count({ where: { hospitalId } })).toBe(
      0,
    );
    const [result, replay] = await Promise.all([
      settle(payload).expect(201),
      settle({
        ...payload,
        invoiceIds: [...payload.invoiceIds].reverse(),
        allocations: [...allocations].reverse(),
      }).expect(201),
    ]);
    expect(replay.body).toEqual(result.body);
    await settle({
      ...payload,
      allocations: [
        { ...allocations[0], amount: '0.651' },
        { ...allocations[1], amount: '0.449' },
      ],
    }).expect(409);
    await settle({ ...payload, allocations: undefined }).expect(409);
    const settlement = await db.insuranceSettlement.findUniqueOrThrow({
      where: { id: responseBody<{ id: number }>(result).id },
      include: {
        allocations: { orderBy: { invoiceId: 'asc' } },
        postingEntry: { include: { lines: true } },
      },
    });
    expect(
      settlement.allocations.map((item) => [
        item.amount.toFixed(3),
        item.outstandingBefore.toFixed(3),
      ]),
    ).toEqual([
      ['0.650', '1.000'],
      ['0.450', '0.450'],
    ]);
    expect(
      Money.sumDecimal(
        ...settlement.postingEntry.lines.map((line) => line.debit),
      ).toFixed(3),
    ).toBe('1.100');
    expect(
      Money.sumDecimal(
        ...settlement.postingEntry.lines.map((line) => line.credit),
      ).toFixed(3),
    ).toBe('1.100');
    const receipt = await request(app.getHttpServer())
      .get(`/insurance/claims/settlements/${settlement.id}/refunds`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(receipt.body).toMatchObject({
      allocations: [
        {
          invoiceId: first.id,
          outstandingBefore: '1.000',
          remainingAfterReceipt: '0.350',
        },
        {
          invoiceId: second.id,
          outstandingBefore: '0.450',
          remainingAfterReceipt: '0.000',
        },
      ],
    });
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: first.id } }),
    ).toMatchObject({
      claimStatus: 'PARTIALLY_PAID',
      status: 'PARTIALLY_PAID',
      paidAmount: first.paidAmount,
    });
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: second.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });
    const claims = await request(app.getHttpServer())
      .get('/insurance/claims?status=PARTIALLY_PAID')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(claims.body).toContainEqual(
      expect.objectContaining({ id: first.id, settlementOutstanding: '0.350' }),
    );
    await settle({
      ...payload,
      invoiceIds: [first.id],
      bankReference: 'PARTIAL-TRANSFER-02',
      amount: '0.350',
      allocations: undefined,
    }).expect(201);
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: first.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });
    expect(await db.insuranceSettlement.count({ where: { hospitalId } })).toBe(
      2,
    );
  });

  it('records overpaid and pure unallocated remittances, applies unallocated credit to invoices, enforces 4-eyes unallocated refunds, and blocks journal reversals', async () => {
    const provider = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: 'UNALLOC-INSURER',
        name: 'Synthetic Unallocated Insurer',
      },
    });
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'UNALLOC-PATIENT',
        fullName: 'Synthetic patient',
        gender: 'MALE',
      },
    });
    const encounter = await db.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD', status: 'OPEN' },
    });
    const reviewer = await auth.createTestUser(
      'unallocated-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    const issue = async (share: string) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: patient.id,
          encounterId: encounter.id,
          totalAmount: share,
          insuranceShare: share,
          patientShare: '0.000',
          status: 'ISSUED',
          claimStatus: 'SUBMITTED',
          insuranceProviderId: provider.id,
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      return invoice;
    };

    const inv1 = await issue('1.000');
    const inv2 = await issue('1.000');
    const inv3 = await issue('0.500');

    const settle = (body: object, token = adminToken) =>
      request(app.getHttpServer())
        .post('/insurance/claims/settlements')
        .auth(token, { type: 'bearer' })
        .send(body);

    // 1. Overpayment without explicit unallocatedAmount must still be rejected (400)
    await settle({
      providerId: provider.id,
      invoiceIds: [inv1.id],
      amount: '1.500',
      bankReference: 'OVERPAY-REJECT-01',
      confirmed: true,
    }).expect(400);

    // Pure unallocated without unallocatedAmount must be rejected (400)
    await settle({
      providerId: provider.id,
      invoiceIds: [],
      amount: '2.000',
      bankReference: 'PURE-REJECT-01',
      confirmed: true,
    }).expect(400);

    // 2. Record overpaid remittance (1.000 allocated to inv1 + 0.500 unallocated = 1.500)
    const overpaidPayload = {
      providerId: provider.id,
      invoiceIds: [inv1.id],
      amount: '1.500',
      bankReference: 'OVERPAY-TRANSFER-01',
      confirmed: true,
      unallocatedAmount: '0.500',
    };
    const [overpaidRes, overpaidReplay] = await Promise.all([
      settle(overpaidPayload).expect(201),
      settle(overpaidPayload).expect(201),
    ]);
    expect(overpaidReplay.body).toEqual(overpaidRes.body);
    await settle({
      ...overpaidPayload,
      amount: '1.400',
      unallocatedAmount: '0.400',
    }).expect(409);

    const overpaid = responseBody<{
      id: number;
      postingEntryId: number;
      unallocatedAccountId: number;
      allocations: { id: number; invoiceId: number; amount: string }[];
    }>(overpaidRes);

    const bankAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '101100' },
    });
    const receivableAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '120200' },
    });
    const unallocatedAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '200600' },
    });
    expect(overpaid.unallocatedAccountId).toBe(unallocatedAccount.id);

    const overpaidEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: overpaid.postingEntryId },
      include: { lines: true },
    });
    expect(
      overpaidEntry.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [bankAccount.id, '1.500', '0.000'],
        [receivableAccount.id, '0.000', '1.000'],
        [unallocatedAccount.id, '0.000', '0.500'],
      ]),
    );
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });

    // 3. Record pure unallocated remittance (2.000)
    const pureRes = await settle({
      providerId: provider.id,
      invoiceIds: [],
      amount: '2.000',
      bankReference: 'PURE-UNALLOC-01',
      confirmed: true,
      unallocatedAmount: '2.000',
    }).expect(201);
    const pure = responseBody<{ id: number; postingEntryId: number }>(pureRes);

    const pureEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: pure.postingEntryId },
      include: { lines: true },
    });
    expect(
      pureEntry.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [bankAccount.id, '2.000', '0.000'],
        [unallocatedAccount.id, '0.000', '2.000'],
      ]),
    );

    const listUnallocated = await request(app.getHttpServer())
      .get('/insurance/claims/settlements?onlyUnallocated=true')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(listUnallocated.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: pure.id,
          availableUnallocated: '2.000',
        }),
        expect.objectContaining({
          id: overpaid.id,
          availableUnallocated: '0.500',
        }),
      ]),
    );
    const crossTenantList = await request(app.getHttpServer())
      .get('/insurance/claims/settlements?onlyUnallocated=true')
      .auth(otherToken, { type: 'bearer' })
      .expect(200);
    expect(crossTenantList.body).toEqual([]);

    // 4. Subsequent credit applications & tenant isolation
    const applyCredit = (
      settlementId: number,
      body: object,
      token = adminToken,
    ) =>
      request(app.getHttpServer())
        .post(`/insurance/claims/settlements/${settlementId}/apply`)
        .auth(token, { type: 'bearer' })
        .send(body);

    const apply1Req = {
      requestId: randomUUID(),
      invoiceIds: [inv2.id],
      amount: '0.600',
      allocations: [{ invoiceId: inv2.id, amount: '0.600' }],
    };
    await applyCredit(pure.id, apply1Req, otherToken).expect(404);
    await applyCredit(pure.id, {
      ...apply1Req,
      requestId: randomUUID(),
      amount: '2.001',
      allocations: undefined,
    }).expect(400);

    const [applied1, applied1Replay] = await Promise.all([
      applyCredit(pure.id, apply1Req).expect(201),
      applyCredit(pure.id, apply1Req).expect(201),
    ]);
    expect(applied1Replay.body).toEqual(applied1.body);
    await applyCredit(pure.id, {
      ...apply1Req,
      amount: '0.500',
      allocations: [{ invoiceId: inv2.id, amount: '0.500' }],
    }).expect(409);

    const app1Body = responseBody<{ id: number; postingEntryId: number }>(
      applied1,
    );
    const app1Entry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: app1Body.postingEntryId },
      include: { lines: true },
    });
    expect(
      app1Entry.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [unallocatedAccount.id, '0.600', '0.000'],
        [receivableAccount.id, '0.000', '0.600'],
      ]),
    );
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({
      claimStatus: 'PARTIALLY_PAID',
      status: 'PARTIALLY_PAID',
    });

    // Second application from the SAME pure settlement finishes inv2 (0.400) + inv3 (0.500)
    await applyCredit(pure.id, {
      requestId: randomUUID(),
      invoiceIds: [inv2.id, inv3.id],
      amount: '0.900',
    }).expect(201);
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv2.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv3.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });

    // 5. 4-eyes Maker-Checker unallocated refund & pending reservation
    const pureRefundRes = await request(app.getHttpServer())
      .post(`/insurance/claims/settlements/${pure.id}/refunds`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        reason: 'Reserve part of pure unallocated remittance',
        unallocatedAmount: '0.300',
      })
      .expect(201);
    const reservedRefundId = responseBody<{ id: number }>(pureRefundRes).id;

    // Applying 0.300 now exceeds remaining 0.200 because 0.300 is PENDING refund
    const inv4 = await issue('0.300');
    await applyCredit(pure.id, {
      requestId: randomUUID(),
      invoiceIds: [inv4.id],
      amount: '0.300',
    }).expect(400);

    // Reject releases the 0.300 reservation cleanly
    await request(app.getHttpServer())
      .post(
        `/insurance/claims/settlements/${pure.id}/refunds/${reservedRefundId}/review`,
      )
      .auth(reviewer.accessToken, { type: 'bearer' })
      .send({
        decision: 'REJECT',
        note: 'Hold off pending final reconciliation',
      })
      .expect(201);

    // Request full remaining 0.500 unallocated refund -> Maker blocked (403) -> Reviewer POSTs
    const finalUnallocReq = await request(app.getHttpServer())
      .post(`/insurance/claims/settlements/${pure.id}/refunds`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        reason: 'Return unused unallocated transfer balance',
        unallocatedAmount: '0.500',
      })
      .expect(201);
    const finalUnallocId = responseBody<{ id: number }>(finalUnallocReq).id;

    await request(app.getHttpServer())
      .post(
        `/insurance/claims/settlements/${pure.id}/refunds/${finalUnallocId}/review`,
      )
      .auth(adminToken, { type: 'bearer' })
      .send({
        decision: 'POST',
        note: 'Self approval must fail',
        bankReference: 'REFUND-UNALLOC-SELF',
        confirmed: true,
      })
      .expect(403);

    const postedPureRefund = await request(app.getHttpServer())
      .post(
        `/insurance/claims/settlements/${pure.id}/refunds/${finalUnallocId}/review`,
      )
      .auth(reviewer.accessToken, { type: 'bearer' })
      .send({
        decision: 'POST',
        note: 'Confirmed bank wire for unallocated excess',
        bankReference: 'REFUND-UNALLOC-01',
        confirmed: true,
      })
      .expect(201);
    const pureRefundEntryId = responseBody<{ postingEntryId: number }>(
      postedPureRefund,
    ).postingEntryId;
    const pureRefundEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: pureRefundEntryId },
      include: { lines: true },
    });
    expect(
      pureRefundEntry.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [unallocatedAccount.id, '0.500', '0.000'],
        [bankAccount.id, '0.000', '0.500'],
      ]),
    );

    const pureLedger = await request(app.getHttpServer())
      .get(`/insurance/claims/settlements/${pure.id}/refunds`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(pureLedger.body).toMatchObject({
      unallocatedAmount: '2.000',
      appliedUnallocated: '1.500',
      refundedUnallocated: '0.500',
      availableUnallocated: '0.000',
    });

    // 6. Mixed refund on overpaid settlement (allocation 0.250 on inv1 + unallocated 0.500 = 0.750)
    const mixedReq = await request(app.getHttpServer())
      .post(`/insurance/claims/settlements/${overpaid.id}/refunds`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        reason: 'Mixed refund of allocation and unallocated excess',
        lines: [{ allocationId: overpaid.allocations[0].id, amount: '0.250' }],
        unallocatedAmount: '0.500',
      })
      .expect(201);
    const mixedId = responseBody<{ id: number }>(mixedReq).id;
    const mixedPosted = await request(app.getHttpServer())
      .post(
        `/insurance/claims/settlements/${overpaid.id}/refunds/${mixedId}/review`,
      )
      .auth(reviewer.accessToken, { type: 'bearer' })
      .send({
        decision: 'POST',
        note: 'Verified mixed refund bank transfer',
        bankReference: 'REFUND-MIXED-02',
        confirmed: true,
      })
      .expect(201);
    const mixedEntryId = responseBody<{ postingEntryId: number }>(
      mixedPosted,
    ).postingEntryId;
    const mixedEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: mixedEntryId },
      include: { lines: true },
    });
    expect(
      mixedEntry.lines.map((line) => [
        line.accountId,
        line.debit.toFixed(3),
        line.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [receivableAccount.id, '0.250', '0.000'],
        [unallocatedAccount.id, '0.500', '0.000'],
        [bankAccount.id, '0.000', '0.750'],
      ]),
    );
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: inv1.id } }),
    ).toMatchObject({ claimStatus: 'PARTIALLY_PAID' });

    const remainingList = await request(app.getHttpServer())
      .get('/insurance/claims/settlements?onlyUnallocated=true')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(remainingList.body).toEqual([]);

    // 7. Manual reversal must be blocked on settlement, application, and refund journal entries
    for (const protectedEntryId of [
      overpaid.postingEntryId,
      pure.postingEntryId,
      app1Body.postingEntryId,
      pureRefundEntryId,
      mixedEntryId,
    ]) {
      await expect(
        accountingService.reverseEntry(
          hospitalId,
          protectedEntryId,
          adminUserId,
          'Synthetic unauthorized reversal',
        ),
      ).rejects.toThrow();
    }
  });

  it('enforces 4-eyes approved contractual and bad-debt claim write-offs, reservation blocking, settlement continuity, tenant isolation, and reversal protection', async () => {
    await accountingService.ensureDefaultAccountsForHospital(hospitalId);
    const provider = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: 'WRITEOFF-INSURER',
        name: 'Synthetic WriteOff Insurer',
      },
    });
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'WRITEOFF-PATIENT',
        fullName: 'Synthetic WriteOff Patient',
        gender: 'MALE',
      },
    });
    const encounter = await db.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD', status: 'OPEN' },
    });
    const reviewer = await auth.createTestUser(
      'writeoff-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    const issue = async (
      share: string,
      claimStatus: 'SUBMITTED' | 'REJECTED',
    ) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: patient.id,
          encounterId: encounter.id,
          totalAmount: share,
          insuranceShare: share,
          patientShare: '0.000',
          status: 'ISSUED',
          claimStatus,
          insuranceProviderId: provider.id,
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      return invoice;
    };

    const invContract = await issue('1.000', 'SUBMITTED');
    const invBadDebt = await issue('1.000', 'REJECTED');

    // 1. Settle 0.700 partially on invContract -> remaining 0.300
    await request(app.getHttpServer())
      .post('/insurance/claims/settlements')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: provider.id,
        invoiceIds: [invContract.id],
        amount: '0.700',
        bankReference: 'WRITEOFF-PARTIAL-01',
        confirmed: true,
        allocations: [{ invoiceId: invContract.id, amount: '0.700' }],
      })
      .expect(201);

    // 2. Request CONTRACTUAL_ALLOWANCE write-off of 0.300 + idempotency + 409 conflict
    const writeOffReqKey = randomUUID();
    const requestWriteOff = (
      invoiceId: number,
      body: object,
      token = adminToken,
    ) =>
      request(app.getHttpServer())
        .post(`/insurance/claims/${invoiceId}/write-offs`)
        .auth(token, { type: 'bearer' })
        .send(body);

    const woReqBody = {
      requestId: writeOffReqKey,
      category: 'CONTRACTUAL_ALLOWANCE',
      amount: '0.300',
      reason: 'Contractual fee schedule adjustment on claim',
    };
    const [wo1, wo1Replay] = await Promise.all([
      requestWriteOff(invContract.id, woReqBody).expect(201),
      requestWriteOff(invContract.id, woReqBody).expect(201),
    ]);
    expect(wo1Replay.body).toEqual(wo1.body);
    await requestWriteOff(invContract.id, {
      ...woReqBody,
      amount: '0.250',
    }).expect(409);

    // Cross-tenant isolation blocked with 404
    await requestWriteOff(
      invContract.id,
      { ...woReqBody, requestId: randomUUID() },
      otherToken,
    ).expect(404);

    // Pending write-off blocks concurrent settlement & withdrawal (400)
    await request(app.getHttpServer())
      .post('/insurance/claims/settlements')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: provider.id,
        invoiceIds: [invContract.id],
        amount: '0.300',
        bankReference: 'WRITEOFF-BLOCKED-02',
        confirmed: true,
      })
      .expect(400);

    // Over-limit second write-off blocked (400)
    await requestWriteOff(invContract.id, {
      ...woReqBody,
      requestId: randomUUID(),
      amount: '0.001',
    }).expect(400);

    const wo1Id = responseBody<{ id: number }>(wo1).id;
    const reviewWriteOff = (
      invoiceId: number,
      writeOffId: number,
      body: object,
      token = reviewer.accessToken,
    ) =>
      request(app.getHttpServer())
        .post(`/insurance/claims/${invoiceId}/write-offs/${writeOffId}/review`)
        .auth(token, { type: 'bearer' })
        .send(body);

    // Maker cannot self-approve (403)
    await reviewWriteOff(
      invContract.id,
      wo1Id,
      { decision: 'POST', note: 'Self approval must fail' },
      adminToken,
    ).expect(403);

    // Reviewer approves CONTRACTUAL_ALLOWANCE -> Dr 400800 / Cr 120200, invoice becomes PAID
    const postedContractWo = await reviewWriteOff(invContract.id, wo1Id, {
      decision: 'POST',
      note: 'Approved per contract tariff table',
    }).expect(201);
    const contractEntryId = responseBody<{ postingEntryId: number }>(
      postedContractWo,
    ).postingEntryId;

    const contraRevAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '400800' },
    });
    const badDebtAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '510900' },
    });
    const receivableAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '120200' },
    });
    const contractEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: contractEntryId },
      include: { lines: true },
    });
    expect(
      contractEntry.lines.map((l) => [
        l.accountId,
        l.debit.toFixed(3),
        l.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [contraRevAccount.id, '0.300', '0.000'],
        [receivableAccount.id, '0.000', '0.300'],
      ]),
    );
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: invContract.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });

    // 3. BAD_DEBT write-off on REJECTED invoice: reject releases reservation -> re-request -> POST -> settle remainder
    const rejectedWoReq = await requestWriteOff(invBadDebt.id, {
      requestId: randomUUID(),
      category: 'BAD_DEBT',
      amount: '0.700',
      reason: 'Initial partial bad debt reserve',
    }).expect(201);
    const rejectedWoId = responseBody<{ id: number }>(rejectedWoReq).id;
    await reviewWriteOff(invBadDebt.id, rejectedWoId, {
      decision: 'REJECT',
      note: 'Reduce write-off amount to 0.400 only',
    }).expect(201);

    const badDebtReq = await requestWriteOff(invBadDebt.id, {
      requestId: randomUUID(),
      category: 'BAD_DEBT',
      amount: '0.400',
      reason: 'Final disallowed claim portion after appeal',
    }).expect(201);
    const badDebtId = responseBody<{ id: number }>(badDebtReq).id;
    const postedBadDebt = await reviewWriteOff(invBadDebt.id, badDebtId, {
      decision: 'POST',
      note: 'Approved bad debt write-off by finance manager',
    }).expect(201);
    const badDebtEntryId = responseBody<{ postingEntryId: number }>(
      postedBadDebt,
    ).postingEntryId;

    const badDebtEntry = await db.accountingEntry.findUniqueOrThrow({
      where: { id: badDebtEntryId },
      include: { lines: true },
    });
    expect(
      badDebtEntry.lines.map((l) => [
        l.accountId,
        l.debit.toFixed(3),
        l.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [badDebtAccount.id, '0.400', '0.000'],
        [receivableAccount.id, '0.000', '0.400'],
      ]),
    );
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: invBadDebt.id } }),
    ).toMatchObject({
      claimStatus: 'PARTIALLY_PAID',
      status: 'PARTIALLY_PAID',
    });

    // Claims list shows settlementWrittenOff & settlementOutstanding = 0.600
    const claimsList = await request(app.getHttpServer())
      .get('/insurance/claims?status=PARTIALLY_PAID')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(claimsList.body).toContainEqual(
      expect.objectContaining({
        id: invBadDebt.id,
        settlementWrittenOff: '0.400',
        settlementOutstanding: '0.600',
      }),
    );

    // Withdrawal blocked once write-off posted (400)
    await request(app.getHttpServer())
      .post(`/insurance/claims/${invBadDebt.id}/withdrawal`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        payerReference: 'WITHDRAW-WO-BLOCK',
        reason: 'Cannot withdraw after write-off',
        confirmed: true,
      })
      .expect(400);

    // Subsequent bank settlement for remaining 0.600 succeeds -> invoice PAID
    await request(app.getHttpServer())
      .post('/insurance/claims/settlements')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: provider.id,
        invoiceIds: [invBadDebt.id],
        amount: '0.600',
        bankReference: 'WRITEOFF-REMAINDER-01',
        confirmed: true,
      })
      .expect(201);
    expect(
      await db.invoice.findUniqueOrThrow({ where: { id: invBadDebt.id } }),
    ).toMatchObject({ claimStatus: 'PAID', status: 'PAID' });

    // Write-off ledger returns complete audit summary
    const ledgerRes = await request(app.getHttpServer())
      .get(`/insurance/claims/${invBadDebt.id}/write-offs`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(ledgerRes.body).toMatchObject({
      invoiceId: invBadDebt.id,
      effectiveShare: '1.000',
      settledNet: '0.600',
      postedWriteOff: '0.400',
      pendingWriteOff: '0.000',
      available: '0.000',
    });

    // Manual reversal must be blocked on write-off entries
    for (const entryId of [contractEntryId, badDebtEntryId]) {
      await expect(
        accountingService.reverseEntry(
          hospitalId,
          entryId,
          adminUserId,
          'Synthetic unauthorized write-off reversal',
        ),
      ).rejects.toThrow();
    }
  });

  it('enforces RCM claim creation concurrency, scrubbing, payment validation, denial/appeal workflow, and tenant isolation', async () => {
    const provider = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: `INS-RCM-${Date.now()}`,
        name: 'شركة الثقة للتأمين الطبي',
        isActive: true,
      },
    });

    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-RCM-${Date.now()}`,
        fullName: 'عمر المختار الزوي',
        gender: 'MALE',
        dateOfBirth: new Date('1975-03-20T00:00:00.000Z'),
      },
    });

    const encounter = await db.encounter.create({
      data: {
        hospitalId,
        patientId: patient.id,
        type: 'OPD',
        status: 'OPEN',
      },
    });

    const insuredInvoice = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '400.550',
        discountAmount: '0.000',
        paidAmount: '80.000',
        patientShare: '80.000',
        insuranceShare: '320.550',
        insuranceProviderId: provider.id,
        claimStatus: 'PENDING',
      },
    });

    const secondInsuredInvoice = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '250.000',
        discountAmount: '0.000',
        paidAmount: '50.000',
        patientShare: '50.000',
        insuranceShare: '200.000',
        insuranceProviderId: provider.id,
        claimStatus: 'PENDING',
      },
    });

    for (const invoiceId of [insuredInvoice.id, secondInsuredInvoice.id]) {
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId,
        userId: adminUserId,
      });
    }
    // 1. Concurrent createClaim for the same invoice -> 1 succeeds (201) and 1 fails (400)
    const [claimResA, claimResB] = await Promise.all([
      request(app.getHttpServer())
        .post('/rcm/claims/claims')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ invoiceId: insuredInvoice.id }),
      request(app.getHttpServer())
        .post('/rcm/claims/claims')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ invoiceId: insuredInvoice.id }),
    ]);

    const createStatuses = [claimResA.status, claimResB.status].sort(
      (a, b) => a - b,
    );
    expect(createStatuses).toEqual([201, 400]);

    const createdClaim =
      claimResA.status === 201
        ? responseBody<TestResponse>(claimResA)
        : responseBody<TestResponse>(claimResB);
    const claimId = createdClaim.id;
    expect(Money.toDbString(createdClaim.claimedAmount)).toBe('320.550');

    await request(app.getHttpServer())
      .post('/insurance/claims/update-status')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        invoiceIds: [insuredInvoice.id, secondInsuredInvoice.id],
        status: 'SUBMITTED',
      })
      .expect(400);
    expect(
      await db.invoice.count({
        where: {
          id: { in: [insuredInvoice.id, secondInsuredInvoice.id] },
          claimStatus: 'PENDING',
        },
      }),
    ).toBe(2);

    // 2. Cross-tenant isolation on RCM claim routes must return 404
    await request(app.getHttpServer())
      .get(`/rcm/claims/claims/${claimId}`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/scrub`)
      .set('Authorization', `Bearer ${otherToken}`)
      .expect(404);

    await request(app.getHttpServer())
      .put(`/rcm/claims/claims/${claimId}/status`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ status: 'SUBMITTED' })
      .expect(404);

    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ paidAmount: '50', requestId: randomUUID() })
      .expect(404);

    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/deny`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ denialCode: 'CO-4', denialReason: 'Cross-tenant denial' })
      .expect(404);

    await request(app.getHttpServer())
      .put(`/rcm/claims/claims/${claimId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'SUBMITTED' })
      .expect(200);
    // 3. Payment posting validations (reject <= 0, partial payment, reject overpayment, full settlement with adjustment)
    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ paidAmount: '0', requestId: randomUUID() })
      .expect(400);

    const partialPayRes = await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ paidAmount: '120.55', requestId: randomUUID() })
      .expect(201);
    expect(responseBody<TestResponse>(partialPayRes).status).toBe(
      'PARTIALLY_PAID',
    );
    expect(
      Money.toDbString(responseBody<TestResponse>(partialPayRes).paidAmount),
    ).toBe('120.550');

    // Overpayment beyond remaining 200.000 must fail (400)
    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ paidAmount: '210', requestId: randomUUID() })
      .expect(400);

    // Complete the remaining200.000 without an unapproved write-off -> PAID
    const finalPayRes = await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        paidAmount: '200',
        requestId: randomUUID(),
        adjustmentAmount: '0',
        adjustmentReason: 'خصم تعاقدي حسب الاتفاقية',
      })
      .expect(201);
    expect(responseBody<TestResponse>(finalPayRes).status).toBe('PAID');
    expect(
      Money.toDbString(responseBody<TestResponse>(finalPayRes).paidAmount),
    ).toBe('320.550');
    expect(
      Money.toDbString(
        responseBody<TestResponse>(finalPayRes).adjustmentAmount,
      ),
    ).toBe('0.000');

    // Further payments on a PAID claim must be rejected (400)
    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claimId}/payment`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ paidAmount: '10', requestId: randomUUID() })
      .expect(400);

    // 4. Create second claim, deny it, and verify dashboard & denial analytics
    const secondClaimRes = await request(app.getHttpServer())
      .post('/rcm/claims/claims')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ invoiceId: secondInsuredInvoice.id })
      .expect(201);
    const secondClaimId = responseBody<TestResponse>(secondClaimRes).id;

    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${secondClaimId}/deny`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        denialCode: 'CO-197',
        denialReason: 'الموافقة المسبقة غير مرفقة',
        appealDeadline: new Date(Date.now() + 5 * 86400000).toISOString(),
      })
      .expect(201);

    const [dashboardRes, denialAnalyticsRes] = await Promise.all([
      request(app.getHttpServer())
        .get('/rcm/claims/dashboard')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200),
      request(app.getHttpServer())
        .get('/rcm/claims/denials/analytics')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200),
    ]);

    expect(
      Money.toDbString(responseBody<TestResponse>(dashboardRes).totals.claimed),
    ).toBe('520.550');
    expect(
      Money.toDbString(responseBody<TestResponse>(dashboardRes).totals.paid),
    ).toBe('320.550');
    expect(responseBody<TestResponse>(denialAnalyticsRes).totalDenials).toBe(1);
    expect(
      Money.toDbString(
        responseBody<TestResponse>(denialAnalyticsRes).totalDeniedAmount,
      ),
    ).toBe('200.000');
  });

  it('ingests ERA files, posts receipts and rejections atomically with idempotency, rolls back partial failures, isolates tenants, and protects reconciled ERA records', async () => {
    await accountingService.ensureDefaultAccountsForHospital(hospitalId);
    const provider = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: `ERA-INS-${Date.now()}`,
        name: 'شركة المتوسط للتأمين ERA',
        isActive: true,
      },
    });
    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-ERA-${Date.now()}`,
        fullName: 'سالم علي السنوسي',
        gender: 'MALE',
      },
    });
    const encounter = await db.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD', status: 'OPEN' },
    });

    const createSubmittedClaim = async (share: string) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: patient.id,
          encounterId: encounter.id,
          status: 'ISSUED',
          totalAmount: share,
          patientShare: '0.000',
          insuranceShare: share,
          insuranceProviderId: provider.id,
          claimStatus: 'PENDING',
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      const claimRes = await request(app.getHttpServer())
        .post('/rcm/claims/claims')
        .auth(adminToken, { type: 'bearer' })
        .send({ invoiceId: invoice.id })
        .expect(201);
      const claim = responseBody<{ id: number; claimNumber: string }>(claimRes);
      await request(app.getHttpServer())
        .put(`/rcm/claims/claims/${claim.id}/status`)
        .auth(adminToken, { type: 'bearer' })
        .send({ status: 'SUBMITTED' })
        .expect(200);
      return claim;
    };

    const clm1 = await createSubmittedClaim('100.000');
    const clm2 = await createSubmittedClaim('80.000');
    const clmRollback1 = await createSubmittedClaim('50.000');
    const clmRollback2 = await createSubmittedClaim('40.000');

    // 1. Ingest ERA for clm1 (underpaid 75.000) + clm2 (denied CO-197)
    const eraRes = await request(app.getHttpServer())
      .post('/rcm/claims/era')
      .auth(adminToken, { type: 'bearer' })
      .send({
        insuranceProviderId: provider.id,
        eraNumber: `ERA-${Date.now()}-01`,
        paymentDate: '2026-11-23T10:00:00.000Z',
        totalPaid: '75.000',
        lineItems: [
          {
            claimNumber: clm1.claimNumber,
            billedAmount: '100.000',
            allowedAmount: '75.000',
            paidAmount: '75.000',
            adjustmentAmount: '25.000',
            adjustmentCode: 'CO-45',
            adjustmentReason: 'Contractual fee schedule difference',
          },
          {
            claimNumber: clm2.claimNumber,
            billedAmount: '80.000',
            paidAmount: '0.000',
            denialCode: 'CO-197',
            denialReason: 'Precertification/authorization absent',
          },
        ],
      })
      .expect(201);
    const era = responseBody<{
      id: number;
      status: string;
      lineItems: { id: number; status: string; claimId: number }[];
    }>(eraRes);
    expect(era.status).toBe('PROCESSING');
    expect(era.lineItems.map((l) => l.status)).toEqual(['UNDERPAID', 'DENIED']);

    // Cross-tenant isolation on GET list, GET detail, POST financial
    const otherList = await request(app.getHttpServer())
      .get('/rcm/claims/era')
      .auth(otherToken, { type: 'bearer' })
      .expect(200);
    expect(otherList.body).toEqual([]);
    await request(app.getHttpServer())
      .get(`/rcm/claims/era/${era.id}`)
      .auth(otherToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${era.id}/post`)
      .auth(otherToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankReference: 'ERA-CROSS-TENANT',
        confirmed: true,
      })
      .expect(404);

    // 2. Atomic financial ERA posting + idempotent concurrent replay + 409 mismatch
    const postKey = randomUUID();
    const postPayload = {
      requestId: postKey,
      bankReference: 'ERA-BANK-WIRE-01',
      confirmed: true,
    };
    const [postRes, postReplay] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/era/${era.id}/post`)
        .auth(adminToken, { type: 'bearer' })
        .send(postPayload)
        .expect(201),
      request(app.getHttpServer())
        .post(`/rcm/claims/era/${era.id}/post`)
        .auth(adminToken, { type: 'bearer' })
        .send(postPayload)
        .expect(201),
    ]);
    expect(postReplay.body).toEqual(postRes.body);
    expect(postRes.body).toMatchObject({
      success: true,
      eraId: era.id,
      bankReference: 'ERA-BANK-WIRE-01',
      postedReceiptsCount: 1,
      deniedClaimsCount: 1,
      totalPaid: '75.000',
    });

    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${era.id}/post`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankReference: 'ERA-BANK-WIRE-02',
        confirmed: true,
      })
      .expect(409);

    // 3. Verify ledger, ClaimReceipt linkage, Claim states, AuditLog & DB immutability triggers
    const updatedEra = await db.eRATransaction.findUniqueOrThrow({
      where: { id: era.id },
      include: { lineItems: { orderBy: { id: 'asc' } } },
    });
    expect(updatedEra.status).toBe('RECONCILED');
    expect(updatedEra.bankReference).toBe('ERA-BANK-WIRE-01');
    const paidLine = updatedEra.lineItems.find((l) => l.claimId === clm1.id)!;
    const deniedLine = updatedEra.lineItems.find((l) => l.claimId === clm2.id)!;
    expect(paidLine.receiptId).not.toBeNull();
    expect(deniedLine.receiptId).toBeNull();

    const bankAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '101100' },
    });
    const receivableAccount = await db.account.findFirstOrThrow({
      where: { hospitalId, code: '120200' },
    });
    const receiptEntry = await db.accountingEntry.findUniqueOrThrow({
      where: {
        postingKey: `claim-receipt:${hospitalId}:${paidLine.receiptId}`,
      },
      include: { lines: true },
    });
    expect(
      receiptEntry.lines.map((l) => [
        l.accountId,
        l.debit.toFixed(3),
        l.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        [bankAccount.id, '75.000', '0.000'],
        [receivableAccount.id, '0.000', '75.000'],
      ]),
    );
    expect(
      await db.claim.findUniqueOrThrow({ where: { id: clm1.id } }),
    ).toMatchObject({ status: 'PARTIALLY_PAID' });
    expect(
      (
        await db.claim.findUniqueOrThrow({ where: { id: clm1.id } })
      ).paidAmount?.toFixed(3),
    ).toBe('75.000');
    expect(
      await db.claim.findUniqueOrThrow({ where: { id: clm2.id } }),
    ).toMatchObject({ status: 'REJECTED', denialCode: 'CO-197' });

    const audit = await db.auditLog.findFirst({
      where: {
        hospitalId,
        entity: 'ERATransaction',
        entityId: era.id,
        action: 'POST_ERA_FINANCIAL_RECONCILIATION',
      },
    });
    expect(audit).not.toBeNull();

    await expect(
      db.eRATransaction.update({
        where: { id: era.id },
        data: { notes: 'tamper' },
      }),
    ).rejects.toThrow();
    await expect(
      db.eRALineItem.delete({ where: { id: paidLine.id } }),
    ).rejects.toThrow();

    // 4. Atomic rollback on partial failure (valid clmRollback1 + overpaid clmRollback2)
    const badEraRes = await request(app.getHttpServer())
      .post('/rcm/claims/era')
      .auth(adminToken, { type: 'bearer' })
      .send({
        insuranceProviderId: provider.id,
        eraNumber: `ERA-${Date.now()}-ROLLBACK`,
        totalPaid: '100.000',
        lineItems: [
          {
            claimNumber: clmRollback1.claimNumber,
            billedAmount: '50.000',
            paidAmount: '50.000',
          },
          {
            claimNumber: clmRollback2.claimNumber,
            billedAmount: '40.000',
            paidAmount: '50.000',
          },
        ],
      })
      .expect(201);
    const badEraId = responseBody<{ id: number }>(badEraRes).id;

    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${badEraId}/post`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankReference: 'ERA-ROLLBACK-01',
        confirmed: true,
      })
      .expect(400);

    expect(
      await db.claimReceipt.count({
        where: { claimId: { in: [clmRollback1.id, clmRollback2.id] } },
      }),
    ).toBe(0);
    expect(
      (await db.eRATransaction.findUniqueOrThrow({ where: { id: badEraId } }))
        .status,
    ).toBe('PROCESSING');
  });

  it('enforces PreAuth attachment magic bytes, size limit, tenant isolation, integrity sha256, retirement locks, and chained audit (UI07)', async () => {
    const providerRes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'شركة المدار للتأمين الصحي',
        code: `INS-PREAUTH-${Date.now()}`,
      })
      .expect(201);
    const providerId = responseBody<{ id: number }>(providerRes).id;

    const policyRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/policies`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'بوليصة المرفقات الطبية',
        policyNumber: `POL-ATT-${Date.now()}`,
        startDate: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        endDate: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        patientCopayRate: 10,
      })
      .expect(201);
    const policyId = responseBody<{ id: number }>(policyRes).id;

    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-ATT-${Date.now()}`,
        fullName: 'عبد السلام الورفلي',
        gender: 'MALE',
        insurancePolicyId: policyId,
      },
    });

    const preAuthRes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: patient.id,
        policyId,
        requestedAmount: 350,
        notes: 'موافقة مسبقة مع مرفقات سريرية',
      })
      .expect(201);
    const preAuthId = responseBody<{ id: number }>(preAuthRes).id;

    const pdfBuf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n',
      'utf8',
    );
    const expectedSha = createHash('sha256').update(pdfBuf).digest('hex');

    // 1. Valid PDF with traversal filename -> sanitized, sha256 verified, saved at storageKey
    const uploadRes = await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .field('title', 'تقرير طبي مرفق')
      .attach('file', pdfBuf, {
        filename: '../../evil report.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const att1 = responseBody<{
      id: number;
      sha256: string;
      originalFileName: string;
      storageKey: string;
      sizeBytes: number;
      retiredAt: string | null;
    }>(uploadRes);
    expect(att1.sha256).toBe(expectedSha);
    expect(att1.sizeBytes).toBe(pdfBuf.length);
    expect(att1.originalFileName).not.toContain('/');
    expect(att1.originalFileName).not.toContain('..');
    expect(att1.retiredAt).toBeNull();
    const diskPath = path.resolve(attachmentRoot, att1.storageKey);
    expect(fs.existsSync(diskPath)).toBe(true);

    // 2. Duplicate active content -> 409
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', pdfBuf, {
        filename: 'duplicate.pdf',
        contentType: 'application/pdf',
      })
      .expect(409);

    // 3. Mismatched magic bytes -> 400
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', Buffer.from('plain text fake pdf', 'utf8'), {
        filename: 'x.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);

    const pngMagic = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'IMAGING')
      .attach('file', pngMagic, {
        filename: 'fake.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);

    // 4. Exceeding 10 MB limit -> 413
    const oversizeBuf = Buffer.alloc(10 * 1024 * 1024 + 1, 0);
    Buffer.from('%PDF-').copy(oversizeBuf, 0);
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', oversizeBuf, {
        filename: 'oversize.pdf',
        contentType: 'application/pdf',
      })
      .expect(413);

    // 5. List contains 1 active attachment
    const listRes = await request(app.getHttpServer())
      .get(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(Array.isArray(listRes.body)).toBe(true);
    expect((listRes.body as unknown[]).length).toBe(1);

    // 6. Download returns exact bytes with security headers
    const dlRes = await request(app.getHttpServer())
      .get(`/insurance/pre-auth/${preAuthId}/attachments/${att1.id}/download`)
      .auth(adminToken, { type: 'bearer' })
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(Buffer.compare(dlRes.body as Buffer, pdfBuf)).toBe(0);
    expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(String(dlRes.headers['content-disposition'])).toContain(
      'attachment',
    );

    // 7. Cross-tenant isolation -> 404
    await request(app.getHttpServer())
      .get(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(otherToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/insurance/pre-auth/${preAuthId}/attachments/${att1.id}/download`)
      .auth(otherToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(otherToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', pngMagic, {
        filename: 'other.png',
        contentType: 'image/png',
      })
      .expect(404);

    // 8. Tampering on disk -> 409, then restore
    fs.appendFileSync(diskPath, Buffer.from('TAMPER'));
    await request(app.getHttpServer())
      .get(`/insurance/pre-auth/${preAuthId}/attachments/${att1.id}/download`)
      .auth(adminToken, { type: 'bearer' })
      .expect(409);
    fs.writeFileSync(diskPath, pdfBuf);

    // 9. Short retire reason -> 400; valid reason -> retired; re-upload same PDF -> 201
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments/${att1.id}/retire`)
      .auth(adminToken, { type: 'bearer' })
      .send({ reason: 'abc' })
      .expect(400);

    const retireRes = await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments/${att1.id}/retire`)
      .auth(adminToken, { type: 'bearer' })
      .send({ reason: 'مستند غير واضح وسيتم استبداله بنسخة أحدث' })
      .expect(201);
    expect(
      responseBody<{ retiredAt: string | null }>(retireRes).retiredAt,
    ).not.toBeNull();

    const reUploadRes = await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', pdfBuf, {
        filename: 'replacement.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    const att2 = responseBody<{ id: number }>(reUploadRes);

    // 10. Decide PreAuth (REJECTED) -> upload & retire blocked (409)
    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${preAuthId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        status: 'REJECTED',
        decisionReason: 'مرفوض لعدم اكتمال المبررات السريرية المطلوبة',
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'LAB_RESULT')
      .attach('file', pngMagic, {
        filename: 'late.png',
        contentType: 'image/png',
      })
      .expect(409);

    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments/${att2.id}/retire`)
      .auth(adminToken, { type: 'bearer' })
      .send({ reason: 'محاولة سحب بعد حسم الموافقة المسبقة' })
      .expect(409);

    // 11. Database trigger immutability enforcement
    await expect(
      db.preAuthorizationAttachment.delete({ where: { id: att2.id } }),
    ).rejects.toThrow();
    await expect(
      db.preAuthorizationAttachment.update({
        where: { id: att2.id },
        data: { sha256: '0'.repeat(64) },
      }),
    ).rejects.toThrow();

    // 12. Chained AuditLog actions present
    const auditActions = await db.auditLog.findMany({
      where: {
        hospitalId,
        entity: 'PreAuthorizationAttachment',
      },
      select: { action: true },
    });
    const actionSet = new Set(auditActions.map((a) => a.action));
    expect(actionSet.has('UPLOAD_PREAUTH_ATTACHMENT')).toBe(true);
    expect(actionSet.has('DOWNLOAD_PREAUTH_ATTACHMENT')).toBe(true);
    expect(actionSet.has('RETIRE_PREAUTH_ATTACHMENT')).toBe(true);
  });

  it('enforces cross-hospital MPI coverage caps, Payer Portal PreAuth review, cross-hospital duplicate scrubbing, and local clearinghouse batch adjudication into ERA settlement', async () => {
    const uniqueSuffix = Date.now();
    const sharedPolicyNumber = `NAT-POL-${uniqueSuffix}`;
    const sharedMemberId = `LY-MEM-${uniqueSuffix}`;

    const gp = await db.globalPatient.create({
      data: {
        fullName: 'مختار علي السنوسي',
        nationalId: `119900${String(uniqueSuffix).slice(-6)}`,
        gender: 'MALE',
        dateOfBirth: new Date('1990-01-15T00:00:00.000Z'),
      },
    });

    const providerRes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'صندوق التأمين الصحي الليبي',
        code: `INS-LY-A-${uniqueSuffix}`,
      })
      .expect(201);
    const providerId = responseBody<{ id: number }>(providerRes).id;

    const policyRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/policies`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'الوثيقة الوطنية الموحدة',
        policyNumber: sharedPolicyNumber,
        startDate: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        endDate: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        patientCopayRate: 0,
        maxCoverageAmount: 500,
      })
      .expect(201);
    const policyId = responseBody<{ id: number }>(policyRes).id;

    const localPatient = await db.patient.create({
      data: {
        hospitalId,
        globalPatientId: gp.id,
        mrn: `MRN-NAT-A-${uniqueSuffix}`,
        fullName: 'مختار علي السنوسي',
        gender: 'MALE',
        dateOfBirth: new Date('1990-01-15T00:00:00.000Z'),
        insurancePolicyId: policyId,
        insuranceMemberId: sharedMemberId,
      },
    });

    // Other connected hospital consumes 320.000 of the shared MPI coverage and files a same-day claim
    const otherProvider = await db.insuranceProvider.create({
      data: {
        hospitalId: otherHospitalId,
        name: 'صندوق التأمين الصحي الليبي - فرع',
        code: `INS-LY-B-${uniqueSuffix}`,
        isActive: true,
      },
    });
    const otherPolicy = await db.insurancePolicy.create({
      data: {
        insuranceProviderId: otherProvider.id,
        name: 'الوثيقة الوطنية الموحدة',
        policyNumber: sharedPolicyNumber,
        patientCopayRate: 0,
        maxCoverageAmount: 500,
        isActive: true,
      },
    });
    const otherPatient = await db.patient.create({
      data: {
        hospitalId: otherHospitalId,
        globalPatientId: gp.id,
        mrn: `MRN-NAT-B-${uniqueSuffix}`,
        fullName: 'مختار علي السنوسي',
        gender: 'MALE',
        dateOfBirth: new Date('1990-01-15T00:00:00.000Z'),
        insurancePolicyId: otherPolicy.id,
        insuranceMemberId: sharedMemberId,
      },
    });
    const otherEncounter = await db.encounter.create({
      data: {
        hospitalId: otherHospitalId,
        patientId: otherPatient.id,
        type: 'OPD',
        status: 'OPEN',
      },
    });
    const otherInvoice = await db.invoice.create({
      data: {
        hospitalId: otherHospitalId,
        patientId: otherPatient.id,
        encounterId: otherEncounter.id,
        status: 'ISSUED',
        totalAmount: '320.000',
        patientShare: '0.000',
        insuranceShare: '320.000',
        insuranceProviderId: otherProvider.id,
        claimStatus: 'SUBMITTED',
      },
    });
    await db.claim.create({
      data: {
        hospitalId: otherHospitalId,
        invoiceId: otherInvoice.id,
        claimNumber: `CLM-OTHER-MPI-${uniqueSuffix}`,
        claimedAmount: '320.000',
        status: 'SUBMITTED',
      },
    });

    // 1. Cross-hospital MPI coverage balance aggregates 320.000 from otherHospitalId -> 180.000 remaining across network
    const covRes = await request(app.getHttpServer())
      .get(`/insurance/coverage-balance/${localPatient.id}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(covRes.body).toMatchObject({
      policyId,
      cap: '500.000',
      usedAmount: '0.000',
      remainingAmount: '500.000',
      mpiLinked: true,
      globalPatientId: gp.id,
      linkedHospitalsCount: 2,
      networkUsedAmount: '320.000',
      otherHospitalsUsedAmount: '320.000',
      networkRemainingAmount: '180.000',
    });

    // PreAuth exceeding networkRemainingAmount (180.000) is blocked (400), within remaining succeeds (201)
    await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: localPatient.id,
        policyId,
        requestedAmount: 200,
        notes: 'تجاوز السقف الشبكي MPI',
      })
      .expect(400);

    const preAuthRes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: localPatient.id,
        policyId,
        requestedAmount: 150,
        notes: 'طلب موافقة ضمن سقف MPI',
      })
      .expect(201);
    const preAuthId = responseBody<{ id: number }>(preAuthRes).id;

    // 2. Attach clinical report and review via Payer Portal Inbox with idempotent replay & 409 conflict
    const pdfBuf = Buffer.from('%PDF-1.4\n<<>>\n%%EOF\n', 'utf8');
    await request(app.getHttpServer())
      .post(`/insurance/pre-auth/${preAuthId}/attachments`)
      .auth(adminToken, { type: 'bearer' })
      .field('category', 'MEDICAL_REPORT')
      .attach('file', pdfBuf, {
        filename: 'mpi-report.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    const inboxRes = await request(app.getHttpServer())
      .get(`/insurance/payer-portal/pre-auths?providerId=${providerId}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    const inboxItem = (inboxRes.body as Array<Record<string, unknown>>).find(
      (x) => x.id === preAuthId,
    );
    expect(inboxItem).toBeDefined();
    expect((inboxItem?.attachments as unknown[]).length).toBe(1);
    expect(inboxItem?.mpiCoverage).toMatchObject({
      networkRemainingAmount: '180.000',
    });

    const reviewReqId = randomUUID();
    const [revA, revB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/insurance/payer-portal/pre-auths/${preAuthId}/decision`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: reviewReqId,
          decision: 'APPROVED',
          decisionReason: 'اعتماد لجنة المراجعة الطبية ضمن السقف الشبكي',
          authCode: 'LY-AUTH-2026',
          approvedAmount: '150.000',
        }),
      request(app.getHttpServer())
        .post(`/insurance/payer-portal/pre-auths/${preAuthId}/decision`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: reviewReqId,
          decision: 'APPROVED',
          decisionReason: 'اعتماد لجنة المراجعة الطبية ضمن السقف الشبكي',
          authCode: 'LY-AUTH-2026',
          approvedAmount: '150.000',
        }),
    ]);
    expect([revA.status, revB.status]).toEqual([201, 201]);

    await request(app.getHttpServer())
      .post(`/insurance/payer-portal/pre-auths/${preAuthId}/decision`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        decision: 'REJECTED',
        decisionReason: 'محاولة تغيير قرار معتمد',
      })
      .expect(409);

    // 3. Cross-hospital MPI duplicate scrubbing + Local Clearinghouse Batch -> Auto-ERA -> Ledger Settlement
    const svcCat = await db.serviceCategory.create({
      data: { hospitalId, name: 'عيادات', code: `CAT-LY-${uniqueSuffix}` },
    });
    const svcItem = await db.serviceItem.create({
      data: {
        hospitalId,
        categoryId: svcCat.id,
        code: `SRV-LY-${uniqueSuffix}`,
        name: 'كشف استشاري',
        type: 'CONSULTATION',
        defaultPrice: '100.000',
        isActive: true,
        isBillable: true,
      },
    });
    const diagCode = await db.diagnosisCode.create({
      data: {
        code: `J06.${String(uniqueSuffix).slice(-2)}`,
        nameEn: 'Acute URI',
        icd10Code: 'J06.9',
      },
    });
    const encounterA = await db.encounter.create({
      data: {
        hospitalId,
        patientId: localPatient.id,
        type: 'OPD',
        status: 'OPEN',
        createdAt: otherEncounter.createdAt,
      },
    });
    await db.encounterDiagnosis.create({
      data: {
        encounterId: encounterA.id,
        diagnosisCodeId: diagCode.id,
        type: 'PRIMARY',
      },
    });

    const makeScrubbedClaim = async (amount: string) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: localPatient.id,
          encounterId: encounterA.id,
          status: 'ISSUED',
          totalAmount: amount,
          patientShare: '0.000',
          insuranceShare: amount,
          insuranceProviderId: providerId,
          claimStatus: 'PENDING',
        },
      });
      await db.encounterCharge.create({
        data: {
          hospitalId,
          encounterId: encounterA.id,
          serviceItemId: svcItem.id,
          sourceType: 'MANUAL',
          quantity: 1,
          unitPrice: amount,
          totalAmount: amount,
          invoiceId: invoice.id,
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      const clmRes = await request(app.getHttpServer())
        .post('/rcm/claims/claims')
        .auth(adminToken, { type: 'bearer' })
        .send({ invoiceId: invoice.id })
        .expect(201);
      const clm = responseBody<{ id: number; claimNumber: string }>(clmRes);
      const scrubRes = await request(app.getHttpServer())
        .post(`/rcm/claims/claims/${clm.id}/scrub`)
        .auth(adminToken, { type: 'bearer' })
        .expect(201);
      return {
        ...clm,
        scrub: responseBody<{
          passed: boolean;
          scrubResults: Array<{ ruleCode: string; severity: string }>;
        }>(scrubRes),
      };
    };

    const claim1 = await makeScrubbedClaim('100.000');
    const claim2 = await makeScrubbedClaim('60.000');
    expect(claim1.scrub.passed).toBe(true);
    expect(
      claim1.scrub.scrubResults.some(
        (r) =>
          r.ruleCode === 'CROSS_HOSPITAL_MPI_DUPLICATE' &&
          r.severity === 'WARNING',
      ),
    ).toBe(true);

    const batchRes = await request(app.getHttpServer())
      .post('/rcm/claims/batches')
      .auth(adminToken, { type: 'bearer' })
      .send({ providerId })
      .expect(201);
    const batch = responseBody<{
      id: number;
      status: string;
      clearingChannel: string;
      totalAmount: string;
    }>(batchRes);
    expect(batch.status).toBe('OPEN');
    expect(batch.clearingChannel).toBe('LOCAL_CLEARINGHOUSE');
    expect(Money.toDbString(batch.totalAmount)).toBe('160.000');

    // Cross-tenant isolation & suspended NPHIES channel rejection
    await request(app.getHttpServer())
      .get(`/rcm/claims/batches/${batch.id}`)
      .auth(otherToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/submit`)
      .auth(adminToken, { type: 'bearer' })
      .send({ channel: 'NPHIES' })
      .expect(400);

    const submitReqId = randomUUID();
    const [subA, subB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/submit`)
        .auth(adminToken, { type: 'bearer' })
        .send({ requestId: submitReqId, channel: 'LOCAL_CLEARINGHOUSE' }),
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/submit`)
        .auth(adminToken, { type: 'bearer' })
        .send({ requestId: submitReqId, channel: 'LOCAL_CLEARINGHOUSE' }),
    ]);
    expect([subA.status, subB.status]).toEqual([201, 201]);

    const settlementDelivery = randomUUID();
    const earlyTransfer = {
      externalBatchId: (
        await db.claimBatch.findUniqueOrThrow({ where: { id: batch.id } })
      ).batchNumber,
      disbursementNumber: `STL-${uniqueSuffix}`,
      bankTransferRef: `BANK-CLH-${uniqueSuffix}`,
      valueDate: new Date().toISOString(),
      grossApprovedAmount: '90.000',
      clearingFeeAmount: '0.000',
      netPayableAmount: '90.000',
      currency: 'LYD',
    };
    const receiveTransfer = () =>
      receiveNationalSettlement(db, settlementDelivery, earlyTransfer);
    const concurrent = await Promise.all([
      receiveTransfer(),
      receiveTransfer(),
    ]);
    expect(concurrent.filter((result) => result.alreadyProcessed)).toHaveLength(
      1,
    );
    expect(concurrent.every((result) => result.status === 'PENDING_ERA')).toBe(
      true,
    );
    await expect(
      receiveNationalSettlement(db, settlementDelivery, {
        ...earlyTransfer,
        bankTransferRef: 'CONFLICTING-REF',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      receiveNationalSettlement(db, randomUUID(), {
        ...earlyTransfer,
        netPayableAmount: '89.999',
      }),
    ).rejects.toMatchObject({ status: 400 });

    const adjReqId = randomUUID();
    const adjRes = await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/adjudicate`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: adjReqId,
        decisions: [
          {
            claimId: claim1.id,
            approvedAmount: '90.000',
            adjustmentReason: 'تعرفة المقاصة الليبية',
          },
          {
            claimId: claim2.id,
            approvedAmount: '0.000',
            denialCode: 'CO-50',
            denialReason: 'خدمة غير مشمولة بالبروتوكول',
          },
        ],
      })
      .expect(201);

    const adjBody = responseBody<{
      status: string;
      approvedAmount: string;
      rejectedClaimsCount: number;
      eraTransaction: { id: number; eraNumber: string; totalPaid: string };
    }>(adjRes);
    expect(adjBody.status).toBe('CLOSED');
    expect(adjBody.approvedAmount).toBe('90.000');
    expect(adjBody.rejectedClaimsCount).toBe(1);
    expect(adjBody.eraTransaction.eraNumber).toBe(`ERA-CLH-${batch.id}`);
    await expect(receiveTransfer()).resolves.toMatchObject({
      status: 'LINKED',
      alreadyProcessed: true,
    });
    expect(
      await db.eRATransaction.findUniqueOrThrow({
        where: { id: adjBody.eraTransaction.id },
      }),
    ).toMatchObject({
      bankReference: earlyTransfer.bankTransferRef.toUpperCase(),
      checkNumber: earlyTransfer.disbursementNumber,
    });
    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${adjBody.eraTransaction.id}/post`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        confirmed: true,
        bankReference: 'WRONG-BANK-REF',
      })
      .expect(409);

    // Idempotent replay -> 201; conflicting adjudication -> 409; DB trigger immutability
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/adjudicate`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: adjReqId,
        decisions: [
          { claimId: claim1.id, approvedAmount: '90.000' },
          { claimId: claim2.id, approvedAmount: '0.000', denialCode: 'CO-50' },
        ],
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/adjudicate`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        decisions: [
          { claimId: claim1.id, approvedAmount: '100.000' },
          { claimId: claim2.id, approvedAmount: '0.000', denialCode: 'CO-50' },
        ],
      })
      .expect(409);

    await expect(
      db.claimBatch.delete({ where: { id: batch.id } }),
    ).rejects.toThrow();
    await expect(
      db.claimBatch.update({
        where: { id: batch.id },
        data: { status: 'OPEN' },
      }),
    ).rejects.toThrow();

    // Post auto-generated ERA financially -> ClaimReceipt & ledger updated atomically
    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${adjBody.eraTransaction.id}/post`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankReference: `BANK-CLH-${uniqueSuffix}`,
        confirmed: true,
      })
      .expect(201);

    const updatedClaim1 = await db.claim.findUniqueOrThrow({
      where: { id: claim1.id },
    });
    expect(updatedClaim1.status).toBe('PARTIALLY_PAID');
    expect(Money.toDbString(updatedClaim1.paidAmount)).toBe('90.000');

    const directReceipt = await db.claimReceipt.findFirstOrThrow({
      where: { hospitalId, claimId: claim1.id },
    });
    const refundPath = `/insurance/claims/${updatedClaim1.invoiceId}/receipt-refunds`;
    const pendingRefund = await request(app.getHttpServer())
      .post(refundPath)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        receiptId: directReceipt.id,
        amount: '90.000',
        reason: 'Review full direct collection',
      })
      .expect(201);
    const refundReviewer = await auth.createTestUser(
      'direct-refund-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    const pendingId = responseBody<{ id: number }>(pendingRefund).id;
    await request(app.getHttpServer())
      .post(`${refundPath}/${pendingId}/review`)
      .auth(refundReviewer.accessToken, { type: 'bearer' })
      .send({ decision: 'REJECT', note: 'No evidence for refund' })
      .expect(201);
    const releasedLedger = await request(app.getHttpServer())
      .get(refundPath)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(releasedLedger.body).toMatchObject({
      netAmount: '90.000',
      receipts: [{ id: directReceipt.id, availableAmount: '90.000' }],
    });

    const gatewayAudits = await db.auditLog.findMany({
      where: { hospitalId },
      select: { action: true },
    });
    const gwActions = new Set(gatewayAudits.map((a) => a.action));
    expect(gwActions.has('PAYER_REVIEW_PREAUTH')).toBe(true);
    expect(gwActions.has('SUBMIT_CLAIM_BATCH_CLEARINGHOUSE')).toBe(true);
    expect(gwActions.has('ADJUDICATE_CLAIM_BATCH_CLEARINGHOUSE')).toBe(true);
    expect(gwActions.has('POST_ERA_FINANCIAL_RECONCILIATION')).toBe(true);
  });

  it('enforces B2B gateway clearing fee accrual, double-entry ledger posting, bank statement import & reconciliation against ERA and gateway fees, tenant isolation, and trigger/reversal immutability', async () => {
    const uniqueSuffix = Date.now() + 500;

    const providerRes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'شركة ليبيا للتأمين - مقاصة',
        code: `INS-CLH-D-${uniqueSuffix}`,
      })
      .expect(201);
    const providerId = responseBody<{ id: number }>(providerRes).id;

    const policyRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${providerId}/policies`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'وثيقة مقاصة الشركات',
        policyNumber: `POL-D-${uniqueSuffix}`,
        startDate: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        endDate: new Date(Date.now() + 365 * 86_400_000).toISOString(),
        patientCopayRate: 0,
        maxCoverageAmount: 5000,
      })
      .expect(201);
    const policyId = responseBody<{ id: number }>(policyRes).id;

    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-CLH-D-${uniqueSuffix}`,
        fullName: 'عبدالسلام الفيتوري',
        gender: 'MALE',
        dateOfBirth: new Date('1985-06-10T00:00:00.000Z'),
        insurancePolicyId: policyId,
        insuranceMemberId: `MEM-D-${uniqueSuffix}`,
      },
    });

    const svcCat = await db.serviceCategory.create({
      data: { hospitalId, name: 'تخصصية', code: `CAT-D-${uniqueSuffix}` },
    });
    const svcItem = await db.serviceItem.create({
      data: {
        hospitalId,
        categoryId: svcCat.id,
        code: `SRV-D-${uniqueSuffix}`,
        name: 'فحص تخصصي شامل',
        type: 'CONSULTATION',
        defaultPrice: '120.000',
        isActive: true,
        isBillable: true,
      },
    });
    const diag = await db.diagnosisCode.create({
      data: {
        code: `I10.${String(uniqueSuffix).slice(-2)}`,
        nameEn: 'Essential hypertension',
        icd10Code: 'I10',
      },
    });
    const encounter = await db.encounter.create({
      data: {
        hospitalId,
        patientId: patient.id,
        type: 'OPD',
        status: 'OPEN',
      },
    });
    await db.encounterDiagnosis.create({
      data: {
        encounterId: encounter.id,
        diagnosisCodeId: diag.id,
        type: 'PRIMARY',
      },
    });

    const createScrubbedClaim = async (amount: string) => {
      const invoice = await db.invoice.create({
        data: {
          hospitalId,
          patientId: patient.id,
          encounterId: encounter.id,
          status: 'ISSUED',
          totalAmount: amount,
          patientShare: '0.000',
          insuranceShare: amount,
          insuranceProviderId: providerId,
          claimStatus: 'PENDING',
        },
      });
      await db.encounterCharge.create({
        data: {
          hospitalId,
          encounterId: encounter.id,
          serviceItemId: svcItem.id,
          sourceType: 'MANUAL',
          quantity: 1,
          unitPrice: amount,
          totalAmount: amount,
          invoiceId: invoice.id,
        },
      });
      await accountingService.recordInvoiceEntry({
        hospitalId,
        invoiceId: invoice.id,
        userId: adminUserId,
      });
      const clmRes = await request(app.getHttpServer())
        .post('/rcm/claims/claims')
        .auth(adminToken, { type: 'bearer' })
        .send({ invoiceId: invoice.id })
        .expect(201);
      const clm = responseBody<{ id: number; claimNumber: string }>(clmRes);
      await request(app.getHttpServer())
        .post(`/rcm/claims/claims/${clm.id}/scrub`)
        .auth(adminToken, { type: 'bearer' })
        .expect(201);
      return clm;
    };

    const claimA = await createScrubbedClaim('120.000');
    const claimB = await createScrubbedClaim('80.000');

    const batchRes = await request(app.getHttpServer())
      .post('/rcm/claims/batches')
      .auth(adminToken, { type: 'bearer' })
      .send({ providerId })
      .expect(201);
    const batch = responseBody<{ id: number }>(batchRes);

    // Accruing fee before batch is CLOSED must fail (400)
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/gateway-fee`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        flatFeePerClaim: '2.500',
        feeRate: '0.0050',
        confirmed: true,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/submit`)
      .auth(adminToken, { type: 'bearer' })
      .send({ requestId: randomUUID(), channel: 'LOCAL_CLEARINGHOUSE' })
      .expect(201);

    const adjRes = await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/adjudicate`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        decisions: [
          { claimId: claimA.id, approvedAmount: '110.000' },
          { claimId: claimB.id, approvedAmount: '70.000' },
        ],
      })
      .expect(201);
    const adjBody = responseBody<{
      eraTransaction: { id: number; eraNumber: string; totalPaid: string };
    }>(adjRes);
    expect(Money.toDbString(adjBody.eraTransaction.totalPaid)).toBe('180.000');

    // 1. Accrue B2B Gateway Clearing Fee (2 claims * 2.500 = 5.000 + 180.000 * 0.0050 = 0.900 -> 5.900)
    const accrueReqId = randomUUID();
    const [feeResA, feeResB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/gateway-fee`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: accrueReqId,
          flatFeePerClaim: '2.500',
          feeRate: '0.0050',
          confirmed: true,
        }),
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/gateway-fee`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: accrueReqId,
          flatFeePerClaim: '2.500',
          feeRate: '0.0050',
          confirmed: true,
        }),
    ]);
    expect([feeResA.status, feeResB.status]).toEqual([201, 201]);

    const feeEntry = responseBody<{
      id: number;
      b2bInvoiceNumber: string;
      flatFeeTotal: string;
      percentageFeeTotal: string;
      totalFeeAmount: string;
      status: string;
      accrualEntryId: number;
    }>(feeResA);
    expect(feeEntry.b2bInvoiceNumber).toBe(
      `SARAYA-B2B-${hospitalId}-${batch.id}`,
    );
    expect(Money.toDbString(feeEntry.flatFeeTotal)).toBe('5.000');
    expect(Money.toDbString(feeEntry.percentageFeeTotal)).toBe('0.900');
    expect(Money.toDbString(feeEntry.totalFeeAmount)).toBe('5.900');
    expect(feeEntry.status).toBe('ACCRUED');

    // Conflicting accrual request -> 409
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/gateway-fee`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        flatFeePerClaim: '3.000',
        feeRate: '0.0050',
        confirmed: true,
      })
      .expect(409);

    const accrualJournal = await db.accountingEntry.findUniqueOrThrow({
      where: { id: feeEntry.accrualEntryId },
      include: { lines: { include: { account: true } } },
    });
    expect(
      accrualJournal.lines.map((l) => [
        l.account.code,
        l.debit.toFixed(3),
        l.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['511000', '5.900', '0.000'],
        ['200700', '0.000', '5.900'],
      ]),
    );

    await expect(
      accountingService.reverseEntry(
        hospitalId,
        feeEntry.accrualEntryId,
        adminUserId,
        'Attempt manual reversal of gateway fee accrual',
      ),
    ).rejects.toThrow('محمي');

    // 2. Import Bank Statement Lines (CREDIT for ERA 180.000, DEBIT for B2B Fee 5.900)
    const creditBankRef = `CBL-CR-ERA-${uniqueSuffix}`;
    const debitBankRef = `CBL-DR-FEE-${uniqueSuffix}`;
    await seedBanks();
    const importReqId = randomUUID();
    const importPayload = {
      requestId: importReqId,
      bankAccountId,
      lines: [
        {
          bankReference: creditBankRef,
          direction: 'CREDIT',
          amount: '180.000',
          description: 'تحويل تسوية مطالبات تأمين',
        },
        {
          bankReference: debitBankRef,
          direction: 'DEBIT',
          amount: '5.900',
          description: 'سداد فاتورة عمولة المشغّل الوطني السرايا',
        },
      ],
    };

    const [impA, impB] = await Promise.all([
      request(app.getHttpServer())
        .post('/rcm/claims/bank-statements/import')
        .auth(adminToken, { type: 'bearer' })
        .send(importPayload),
      request(app.getHttpServer())
        .post('/rcm/claims/bank-statements/import')
        .auth(adminToken, { type: 'bearer' })
        .send(importPayload),
    ]);
    expect([impA.status, impB.status]).toEqual([201, 201]);

    const importedLines =
      responseBody<
        Array<{ id: number; direction: string; bankReference: string }>
      >(impA);
    expect(importedLines).toHaveLength(2);
    expect(impA.body).toContainEqual(
      expect.objectContaining({ bankAccountId, accountNumber: '••••2026' }),
    );
    const banks = await request(app.getHttpServer())
      .get('/rcm/claims/clearing-bank-accounts')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(banks.body).toContainEqual(
      expect.objectContaining({
        id: bankAccountId,
        accountNumber: '••••2026',
        ledgerCode: '101100',
      }),
    );
    const sendImport = (token: string, payload: object) =>
      request(app.getHttpServer())
        .post('/rcm/claims/bank-statements/import')
        .auth(token, { type: 'bearer' })
        .send(payload);
    await sendImport(otherToken, importPayload).expect(404);
    await sendImport(adminToken, {
      ...importPayload,
      bankAccountId: undefined,
      bankName: 'National bank',
    }).expect(400);
    await sendImport(adminToken, {
      ...importPayload,
      bankAccountId: secondBankId,
    }).expect(409);
    await sendImport(adminToken, {
      ...importPayload,
      lines: importPayload.lines.slice(0, 1),
    }).expect(409);
    const alternate = {
      ...importPayload,
      bankAccountId: secondBankId,
      requestId: randomUUID(),
    };
    const secondary = await db.bankAccount.findUniqueOrThrow({
      where: { id: secondBankId },
    });
    const foreignCurrency = await db.currency.create({
      data: {
        hospitalId,
        code: 'USD',
        nameAr: 'دولار',
        nameEn: 'Dollar',
        symbol: 'USD',
        decimalPlaces: 2,
        createdById: adminUserId,
      },
    });
    await db.bankAccount.update({
      where: { id: secondBankId },
      data: { currencyId: foreignCurrency.id },
    });
    await sendImport(adminToken, alternate).expect(404);
    await db.bankAccount.update({
      where: { id: secondBankId },
      data: { isActive: false, currencyId: secondary.currencyId },
    });
    await sendImport(adminToken, alternate).expect(404);
    await db.bankAccount.update({
      where: { id: secondBankId },
      data: { isActive: true },
    });
    const wrongLines = responseBody<Array<{ id: number; direction: string }>>(
      await sendImport(adminToken, alternate).expect(201),
    );
    for (const wrong of wrongLines) {
      const credit = wrong.direction === 'CREDIT';
      await request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${wrong.id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          confirmed: true,
          targetType: credit ? 'ERA' : 'GATEWAY_FEE',
          targetId: credit ? adjBody.eraTransaction.id : feeEntry.id,
        })
        .expect(409);
      expect(
        await db.bankStatementLine.findUniqueOrThrow({
          where: { id: wrong.id },
        }),
      ).toMatchObject({ status: 'UNMATCHED' });
    }
    const creditLine = importedLines.find((l) => l.direction === 'CREDIT')!;
    const debitLine = importedLines.find((l) => l.direction === 'DEBIT')!;

    // Duplicate bank reference with different requestId -> 409
    await request(app.getHttpServer())
      .post('/rcm/claims/bank-statements/import')
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankAccountId,
        lines: [
          {
            bankReference: creditBankRef,
            direction: 'CREDIT',
            amount: '180.000',
          },
        ],
      })
      .expect(409);

    // Cross-tenant isolation -> 404
    await request(app.getHttpServer())
      .post(`/rcm/claims/gateway-fees/${feeEntry.id}/settle`)
      .auth(otherToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankReference: debitBankRef,
        confirmed: true,
      })
      .expect(404);
    await request(app.getHttpServer())
      .post(`/rcm/claims/bank-statements/${creditLine.id}/reconcile`)
      .auth(otherToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        targetType: 'ERA',
        targetId: adjBody.eraTransaction.id,
        confirmed: true,
      })
      .expect(404);

    // Direction mismatch (CREDIT line matched against GATEWAY_FEE) -> 400
    await request(app.getHttpServer())
      .post(`/rcm/claims/bank-statements/${creditLine.id}/reconcile`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        targetType: 'GATEWAY_FEE',
        targetId: feeEntry.id,
        confirmed: true,
      })
      .expect(400);

    // 3. Reconcile CREDIT bank line with ERA -> atomically posts ERA & receipts
    const matchEraReqId = randomUUID();
    const [recEraA, recEraB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${creditLine.id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: matchEraReqId,
          targetType: 'ERA',
          targetId: adjBody.eraTransaction.id,
          confirmed: true,
        }),
      request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${creditLine.id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: matchEraReqId,
          targetType: 'ERA',
          targetId: adjBody.eraTransaction.id,
          confirmed: true,
        }),
    ]);
    expect([recEraA.status, recEraB.status]).toEqual([201, 201]);

    const reconciledEra = await db.eRATransaction.findUniqueOrThrow({
      where: { id: adjBody.eraTransaction.id },
    });
    expect(reconciledEra.status).toBe('RECONCILED');
    expect(reconciledEra.bankReference).toBe(creditBankRef);
    // Bypass the service guard: the database must still check the actual posted account.
    await expect(
      db.bankStatementLine.update({
        where: { id: wrongLines.find((l) => l.direction === 'CREDIT')!.id },
        data: {
          status: 'MATCHED',
          matchedAt: new Date(),
          matchedEraId: reconciledEra.id,
          matchedById: adminUserId,
          matchRequestKey: randomUUID(),
        },
      }),
    ).rejects.toThrow('Bank match differs from posted ledger balance');
    // 4. Reconcile DEBIT bank line with GatewayClearingFeeEntry -> atomically settles B2B fee (Dr 200700 / Cr 101100)
    const matchFeeReqId = randomUUID();
    const [recFeeA, recFeeB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${debitLine.id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: matchFeeReqId,
          targetType: 'GATEWAY_FEE',
          targetId: feeEntry.id,
          confirmed: true,
        }),
      request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${debitLine.id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: matchFeeReqId,
          targetType: 'GATEWAY_FEE',
          targetId: feeEntry.id,
          confirmed: true,
        }),
    ]);
    expect([recFeeA.status, recFeeB.status]).toEqual([201, 201]);

    const settledFee = await db.gatewayClearingFeeEntry.findUniqueOrThrow({
      where: { id: feeEntry.id },
    });
    expect(settledFee.status).toBe('SETTLED');
    expect(settledFee.settlementBankReference).toBe(debitBankRef);
    expect(settledFee.settlementEntryId).not.toBeNull();
    const refundReviewer = await auth.createTestUser(
      'split-refund-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    const askRefund = async (claimId: number, amount: string) => {
      const receipt = await db.claimReceipt.findFirstOrThrow({
        where: { hospitalId, claimId },
        include: { claim: true },
      });
      const result = await request(app.getHttpServer())
        .post(`/insurance/claims/${receipt.claim.invoiceId}/receipt-refunds`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          receiptId: receipt.id,
          amount,
          reason: 'Documented refund allocation',
          requestId: randomUUID(),
        })
        .expect(201);
      return responseBody<{ id: number }>(result).id;
    };
    const firstRefund = await askRefund(claimA.id, '12.125');
    const secondRefund = await askRefund(claimB.id, '7.875');
    const duplicateReceipt = await askRefund(claimA.id, '7.875');
    const importDebits = await request(app.getHttpServer())
      .post('/rcm/claims/bank-statements/import')
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankAccountId,
        lines: [
          {
            direction: 'DEBIT',
            bankReference: 'MULTI-' + randomUUID(),
            amount: '20.000',
          },
          {
            direction: 'DEBIT',
            bankReference: 'SHORT-' + randomUUID(),
            amount: '19.999',
          },
        ],
      })
      .expect(201);
    const [split, short] = responseBody<Array<{ id: number }>>(importDebits);
    const refundPath = `/insurance/refund-debits/${split.id}`;
    const candidates = await request(app.getHttpServer())
      .get(refundPath + '/candidates')
      .auth(refundReviewer.accessToken, { type: 'bearer' })
      .expect(200);
    expect(
      responseBody<Array<{ id: number }>>(candidates).map((f) => f.id),
    ).toEqual([firstRefund, secondRefund, duplicateReceipt]);
    const splitKey = randomUUID();
    const allocate = (
      refundIds: number[],
      token = refundReviewer.accessToken,
      lineId = split.id,
      key = splitKey,
    ) =>
      request(app.getHttpServer())
        .post(`/insurance/refund-debits/${lineId}/allocate`)
        .auth(token, { type: 'bearer' })
        .send({
          refundIds,
          requestId: key,
          note: 'Verified two receipts and debit',
          confirmed: true,
        });
    const pair = [firstRefund, secondRefund];
    await allocate(pair, otherToken).expect(404);
    await allocate(pair, adminToken).expect(403);
    await allocate([firstRefund, firstRefund]).expect(400);
    await allocate([firstRefund, duplicateReceipt]).expect(409);
    await allocate(pair, refundReviewer.accessToken, short.id).expect(400);
    // Fail at the last write, after both journals and the bank match.
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION fail_insurance_claim_audit() RETURNS trigger AS $$
      BEGIN
        IF NEW.action = 'ALLOCATE_REFUND_DEBIT' THEN
          RAISE EXCEPTION 'Simulated refund allocation audit failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);
    try {
      await db.$executeRawUnsafe(`
        CREATE TRIGGER trg_fail_insurance_claim_audit BEFORE INSERT ON "AuditLog"
        FOR EACH ROW EXECUTE FUNCTION fail_insurance_claim_audit();
      `);
      await allocate(pair).expect(500);
    } finally {
      await db.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS trg_fail_insurance_claim_audit ON "AuditLog"`,
      );
      await db.$executeRawUnsafe(
        `DROP FUNCTION IF EXISTS fail_insurance_claim_audit()`,
      );
    }
    expect(
      await db.bankStatementLine.findUniqueOrThrow({ where: { id: split.id } }),
    ).toMatchObject({ status: 'UNMATCHED', matchRequestKey: null });
    expect(
      await db.accountingEntry.count({
        where: {
          hospitalId,
          postingKey: {
            in: pair.map((id) => `claim-refund:${hospitalId}:${id}`),
          },
        },
      }),
    ).toBe(0);
    expect(
      (
        await db.claim.findUniqueOrThrow({ where: { id: claimA.id } })
      ).paidAmount?.toFixed(3),
    ).toBe('110.000');
    expect(
      await db.claimReceiptRefund.count({
        where: { id: { in: pair }, status: 'PENDING' },
      }),
    ).toBe(2);
    const pairResults = await Promise.all([
      allocate(pair).expect(201),
      allocate([...pair].reverse()).expect(201),
    ]);
    expect(pairResults[0].body).toEqual(pairResults[1].body);
    await allocate([firstRefund, duplicateReceipt]).expect(409);
    await allocate(
      pair,
      refundReviewer.accessToken,
      split.id,
      randomUUID(),
    ).expect(409);
    const matched = await db.bankStatementLine.findUniqueOrThrow({
      where: { id: split.id },
      include: { matchedRefunds: { orderBy: { id: 'asc' } } },
    });
    expect(matched.status).toBe('MATCHED');
    expect(
      matched.matchedRefunds.map((f) => [f.id, f.status, f.amount.toFixed(3)]),
    ).toEqual([
      [firstRefund, 'POSTED', '12.125'],
      [secondRefund, 'POSTED', '7.875'],
    ]);
    expect(
      await db.accountingEntry.count({
        where: {
          hospitalId,
          postingKey: {
            in: pair.map((id) => `claim-refund:${hospitalId}:${id}`),
          },
        },
      }),
    ).toBe(2);
    expect(
      await db.auditLog.count({
        where: { hospitalId, action: 'ALLOCATE_REFUND_DEBIT' },
      }),
    ).toBe(1);
    expect(
      (
        await db.claim.findUniqueOrThrow({ where: { id: claimA.id } })
      ).paidAmount?.toFixed(3),
    ).toBe('97.875');
    expect(
      (
        await db.claim.findUniqueOrThrow({ where: { id: claimB.id } })
      ).paidAmount?.toFixed(3),
    ).toBe('62.125');
    const closedBatch = await db.claimBatch.findUniqueOrThrow({
      where: { id: batch.id },
    });
    await expect(
      receiveNationalSettlement(db, randomUUID(), {
        externalBatchId: closedBatch.batchNumber,
        disbursementNumber: reconciledEra.checkNumber || `STL-${randomUUID()}`,
        bankTransferRef: creditBankRef,
        valueDate: new Date().toISOString(),
        grossApprovedAmount: '180.000',
        clearingFeeAmount: '1.000',
        netPayableAmount: '179.000',
        currency: 'LYD',
      }),
    ).resolves.toMatchObject({ status: 'DISCREPANCY', eraUpdated: false });
    const lateReviewUrl = `/rcm/claims/batches/${batch.id}/settlement-review`;
    const lateReview = await request(app.getHttpServer())
      .post(lateReviewUrl)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        previousId: 0,
        action: 'ESCALATE',
        confirmed: true,
        note: 'Net amount differs after closing',
      })
      .expect(201);
    const independent = await auth.createTestUser(
      'late-reviewer',
      'synthetic',
      {
        hospitalId,
        permissions: ['insurance:manage'],
      },
    );
    await request(app.getHttpServer())
      .post(lateReviewUrl)
      .auth(independent.accessToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        previousId: responseBody<{ id: number }>(lateReview).id,
        action: 'LINK_REFERENCE',
        confirmed: true,
        note: 'Attempt to override closed settlement',
      })
      .expect(409);
    const lateReceipt = await db.nationalSettlementReceipt.findUniqueOrThrow({
      where: { batchId: batch.id },
    });
    const lateNotice = await receiveSettlementCorrection(db, randomUUID(), {
      externalBatchId: closedBatch.batchNumber,
      disbursementNumber: lateReceipt.disbursementNumber,
      originalDeliveryId: lateReceipt.deliveryId,
      bankTransferRef: creditBankRef,
      currency: 'LYD',
      grossApprovedAmount: '180.000',
      clearingFeeAmount: '0.000',
      netPayableAmount: '180.000',
      reason: 'Verified after bank reconciliation',
      evidenceRef: 'CLOSED-ADVICE',
      correctionNumber: randomUUID(),
    });
    const referLate = (token: string, previousId: number, action: string) =>
      request(app.getHttpServer())
        .post(lateReviewUrl)
        .auth(token, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          previousId,
          action,
          correctionId: lateNotice.correctionId,
          confirmed: true,
          note: 'Review of evidence after reconciliation',
        });
    const previous = responseBody<{ id: number }>(lateReview).id;
    await referLate(
      independent.accessToken,
      previous,
      'APPLY_CORRECTION',
    ).expect(409);
    const newReferral = await referLate(
      adminToken,
      previous,
      'ESCALATE',
    ).expect(201);
    await referLate(
      independent.accessToken,
      responseBody<{ id: number }>(newReferral).id,
      'APPLY_CORRECTION',
    ).expect(409);
    expect(
      await db.nationalSettlementReceipt.findUniqueOrThrow({
        where: { batchId: batch.id },
      }),
    ).toEqual(lateReceipt);
    expect(
      await db.eRATransaction.findUniqueOrThrow({
        where: { id: reconciledEra.id },
      }),
    ).toEqual(reconciledEra);

    const settlementJournal = await db.accountingEntry.findUniqueOrThrow({
      where: { id: settledFee.settlementEntryId! },
      include: { lines: { include: { account: true } } },
    });
    expect(
      settlementJournal.lines.map((l) => [
        l.account.code,
        l.debit.toFixed(3),
        l.credit.toFixed(3),
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['200700', '5.900', '0.000'],
        ['101100', '0.000', '5.900'],
      ]),
    );

    await expect(
      accountingService.reverseEntry(
        hospitalId,
        settledFee.settlementEntryId!,
        adminUserId,
        'Attempt manual reversal of gateway fee settlement',
      ),
    ).rejects.toThrow('محمي');

    // PostgreSQL triggers enforce immutability on settled fee entries and matched bank lines
    await expect(
      db.gatewayClearingFeeEntry.delete({ where: { id: feeEntry.id } }),
    ).rejects.toThrow();
    await expect(
      db.gatewayClearingFeeEntry.update({
        where: { id: feeEntry.id },
        data: { status: 'ACCRUED' },
      }),
    ).rejects.toThrow();
    await expect(
      db.bankStatementLine.delete({ where: { id: creditLine.id } }),
    ).rejects.toThrow();
    await expect(
      db.bankStatementLine.update({
        where: { id: creditLine.id },
        data: { status: 'UNMATCHED' },
      }),
    ).rejects.toThrow();

    const stageDAudits = await db.auditLog.findMany({
      where: { hospitalId },
      select: { action: true },
    });
    const stageDActions = new Set(stageDAudits.map((a) => a.action));
    expect(stageDActions.has('ACCRUE_GATEWAY_CLEARING_FEE')).toBe(true);
    expect(stageDActions.has('SETTLE_GATEWAY_CLEARING_FEE')).toBe(true);
    expect(stageDActions.has('IMPORT_BANK_STATEMENT_LINES')).toBe(true);
    expect(stageDActions.has('RECONCILE_BANK_STATEMENT_LINE')).toBe(true);
  });

  it('applies a signed settlement correction before matching and refunding', () =>
    verifySettlement(true));

  it('enforces Layer 5 Payer FHIR R4 bundle export, HMAC-SHA256 signed ClaimResponse webhooks, mTLS subject DN binding, replay protection, cross-payer Zero-Trust isolation, and webhook log immutability', () =>
    verifySettlement(false));

  it('reverses a posted match, voids an erroneous note, offsets three documents and reverses their entire journal', async () => {
    const credit = await verifySettlement(true, 'CREDIT_NOTE');
    const debit = await verifySettlement(true, 'DEBIT_NOTE', true);
    if (!credit || !debit)
      throw new Error('Operator offset fixtures were not created');
    const { url, token, approvalToken, extraId } = debit;
    if (!extraId) throw new Error('Second debit note was not created');
    const requestId = randomUUID();
    const propose = (counterpartIds: number[]) =>
      request(app.getHttpServer())
        .post(`${url}/operations`)
        .auth(token, { type: 'bearer' })
        .send({
          kind: 'OFFSET',
          requestId,
          counterpartIds,
          confirmed: true,
          reason: 'Offset opposite fee balances',
          evidenceRef: 'OFFSET-STATEMENT-1',
        });
    await propose([credit.id, credit.id]).expect(400);
    await propose([credit.id]).expect(409);
    const approved = responseBody<{ id: number }>(
      await propose([credit.id, extraId]).expect(201),
    );
    expect(
      responseBody<{ id: number }>(
        await propose([extraId, credit.id]).expect(201),
      ).id,
    ).toBe(approved.id);
    const approve = (bearer: string, approvalRequestId: string) =>
      request(app.getHttpServer())
        .post(`${url}/operations/${approved.id}/approve`)
        .auth(bearer, { type: 'bearer' })
        .send({ requestId: approvalRequestId, confirmed: true });
    await approve(token, randomUUID()).expect(403);
    const approvalId = randomUUID();
    const [applied, replay] = await Promise.all([
      approve(approvalToken, approvalId).expect(201),
      approve(approvalToken, approvalId).expect(201),
    ]);
    const outcome = responseBody<{ id: number; postingEntryId: number }>(
      applied,
    );
    expect(
      responseBody<{ postingEntryId: number }>(replay).postingEntryId,
    ).toBe(outcome.postingEntryId);
    const notes = await db.operatorFeeNote.findMany({
      where: { id: { in: [credit.id, debit.id, extraId] } },
      include: { bankLine: true },
    });
    expect(notes).toHaveLength(3);
    for (const note of notes)
      expect(note).toMatchObject({
        resolution: 'OFFSET',
        resolutionId: outcome.id,
        bankLine: null,
      });
    const journal = await db.accountingEntry.findUniqueOrThrow({
      where: { id: outcome.postingEntryId },
      include: { lines: { include: { account: true } } },
    });
    expect(
      journal.lines
        .map((line) => [
          line.account.code,
          line.debit.toFixed(3),
          line.credit.toFixed(3),
        ])
        .sort(),
    ).toEqual([
      ['200700', '0.000', '0.015'],
      ['200700', '0.005', '0.000'],
      ['200700', '0.010', '0.000'],
    ]);
    const reverseUrl = `${credit.url}/operations`;
    const reversal = responseBody<{ id: number }>(
      await request(app.getHttpServer())
        .post(reverseUrl)
        .auth(credit.token, { type: 'bearer' })
        .send({
          kind: 'REVERSE_OFFSET',
          requestId: randomUUID(),
          confirmed: true,
          reason: 'Reverse entire offset journal',
          evidenceRef: 'OFFSET-REVERSAL-1',
        })
        .expect(201),
    );
    const reverse = (bearer: string, requestId: string) =>
      request(app.getHttpServer())
        .post(`${reverseUrl}/${reversal.id}/approve`)
        .auth(bearer, { type: 'bearer' })
        .send({ requestId, confirmed: true });
    await reverse(approvalToken, randomUUID()).expect(403);
    const reversalId = randomUUID();
    const [result, repeated] = await Promise.all([
      reverse(credit.approvalToken, reversalId).expect(201),
      reverse(credit.approvalToken, reversalId).expect(201),
    ]);
    expect(result.body).toEqual(repeated.body);
    const reversalResult = responseBody<{ id: number; postingEntryId: number }>(
      result,
    );
    const reversedNotes = await db.operatorFeeNote.findMany({
      where: { id: { in: [credit.id, debit.id, extraId] } },
      include: { bankLine: true },
    });
    expect(
      reversedNotes.every(
        (note) =>
          note.offsetReversalId === reversalResult.id &&
          note.resolutionId === outcome.id &&
          !note.bankLine,
      ),
    ).toBe(true);
    const reversedJournal = await db.accountingEntryLine.findMany({
      where: { entryId: reversalResult.postingEntryId },
    });
    expect(
      reversedJournal
        .map((line) => [
          line.accountId,
          line.debit.toFixed(3),
          line.credit.toFixed(3),
        ])
        .sort(),
    ).toEqual(
      journal.lines
        .map((line) => [
          line.accountId,
          line.credit.toFixed(3),
          line.debit.toFixed(3),
        ])
        .sort(),
    );
    await request(app.getHttpServer())
      .post(reverseUrl)
      .auth(credit.token, { type: 'bearer' })
      .send({
        kind: 'REVERSE_OFFSET',
        requestId: randomUUID(),
        confirmed: true,
        reason: 'Duplicate group reversal',
        evidenceRef: 'REV-DUPE',
      })
      .expect(409);
    const [creditNote] = reversedNotes.filter((note) => note.id === credit.id);
    const [debitNote] = reversedNotes.filter((note) => note.id === debit.id);
    const reissue = (
      note: typeof creditNote,
      noteUrl: string,
      bearer: string,
    ) =>
      request(app.getHttpServer())
        .post(noteUrl.substring(0, noteUrl.lastIndexOf('/')))
        .auth(bearer, { type: 'bearer' })
        .send({
          kind: note.kind,
          reference: note.reference,
          amount: '0.015',
          reviewId: note.reviewId,
          requestId: randomUUID(),
          confirmed: true,
        })
        .expect(201);
    const newCredit = responseBody<{ id: number }>(
      await reissue(creditNote, credit.url, credit.token),
    );
    const newDebit = responseBody<{ id: number }>(
      await reissue(debitNote, debit.url, debit.token),
    );
    const pairUrl = `${url.substring(0, url.lastIndexOf('/'))}/${newDebit.id}/operations`;
    const legacy = responseBody<{ id: number }>(
      await request(app.getHttpServer())
        .post(pairUrl)
        .auth(token, { type: 'bearer' })
        .send({
          kind: 'OFFSET',
          counterpartId: newCredit.id,
          requestId: randomUUID(),
          confirmed: true,
          reason: 'Verify existing pair API',
          evidenceRef: 'PAIR-1',
        })
        .expect(201),
    );
    await request(app.getHttpServer())
      .post(`${pairUrl}/${legacy.id}/approve`)
      .auth(approvalToken, { type: 'bearer' })
      .send({ requestId: randomUUID(), confirmed: true })
      .expect(201);
  });

  async function outstanding(client: PrismaClient, batchIds: number[]) {
    const result = await client.$queryRaw<
      { batchId: number; balance: string }[]
    >`
      SELECT b.id AS "batchId", (c."feeAmount"-r."feeAmount"-COALESCE((
        SELECT SUM(CASE WHEN n.kind='DEBIT_NOTE' THEN n.amount ELSE -n.amount END)
        FROM "OperatorFeeNote" n WHERE n."batchId"=b.id AND
          ((n."postingEntryId" IS NOT NULL AND n.resolution IS NULL) OR
           (n.resolution='OFFSET' AND n."offsetReversalId" IS NULL))
      ),0))::text AS balance
      FROM "ClaimBatch" b JOIN "NationalSettlementReceipt" r ON r."batchId"=b.id
      JOIN LATERAL (SELECT "correctionId" FROM "NationalSettlementReview"
        WHERE "batchId"=b.id AND action='POST_CLOSING' ORDER BY id DESC LIMIT 1) v ON true
      JOIN "NationalSettlementCorrection" c ON c.id=v."correctionId"
      WHERE b.id IN (${Prisma.join(batchIds)}) ORDER BY b.id`;
    return result.map((row) => Money.toDbString(row.balance));
  }

  type AcceptanceBatch = NonNullable<
    Awaited<ReturnType<typeof verifySettlement>>
  >;
  const acceptanceNoteUrl = (batch: AcceptanceBatch) =>
    batch.url.substring(0, batch.url.lastIndexOf('/'));
  const acceptanceRecordNote = async (
    batch: AcceptanceBatch,
    kind: string,
    amount: string,
    reference: string,
  ) =>
    responseBody<{ id: number }>(
      await request(app.getHttpServer())
        .post(acceptanceNoteUrl(batch))
        .auth(batch.token, { type: 'bearer' })
        .send({
          kind,
          amount,
          reference,
          reviewId: batch.reviewId,
          requestId: randomUUID(),
          confirmed: true,
        })
        .expect(201),
    );

  async function acceptanceAudit(
    client: PrismaClient,
    operationIds: number[],
    targetHospitalId: number,
  ) {
    const chain = await client.auditLog.findMany({
      where: { hospitalId: targetHospitalId, hash: { not: null } },
      orderBy: { id: 'asc' },
    });
    let previousHash = 'GENESIS';
    for (const { id, hash, ...event } of chain) {
      expect({ id, previousHash: event.previousHash }).toEqual({
        id,
        previousHash,
      });
      expect({ id, hash }).toEqual({ id, hash: auditRecordHash(event) });
      previousHash = hash!;
    }
    const approvals = chain.filter(
      (row) =>
        row.entity === 'OperatorFeeOperation' &&
        operationIds.includes(row.entityId ?? 0) &&
        row.action === 'APPROVE_OPERATOR_FEE_OPERATION',
    );
    expect(approvals.map((event) => event.entityId).sort()).toEqual(
      [...operationIds].sort(),
    );
    return { verifiedRows: chain.length, approvalRecords: approvals.length };
  }

  async function acceptanceJournal(
    client: PrismaClient,
    entryId: number,
    lineCount: number,
    amount: string,
  ) {
    const entry = await client.accountingEntry.findUniqueOrThrow({
      where: { id: entryId },
      include: {
        lines: {
          orderBy: { id: 'asc' },
          include: { account: { select: { code: true } } },
        },
      },
    });
    const period = await client.financialPeriod.findUniqueOrThrow({
      where: { id: entry.financialPeriodId! },
    });
    expect(period.isOpen).toBe(true);
    expect(entry.lines).toHaveLength(lineCount);
    expect(entry.lines.every((line) => line.account.code === '200700')).toBe(
      true,
    );
    expect(
      Money.toDbString(
        Money.sumDecimal(...entry.lines.map((line) => line.debit)),
      ),
    ).toBe(amount);
    expect(
      Money.toDbString(
        Money.sumDecimal(...entry.lines.map((line) => line.credit)),
      ),
    ).toBe(amount);
    return entry.lines.map((line) => ({
      accountId: line.accountId,
      debit: line.debit.toFixed(3),
      credit: line.credit.toFixed(3),
    }));
  }

  it('rehearses a populated migration from release 100 and approves and reverses historical offsets', async () => {
    const credit = await verifySettlement(true, 'CREDIT_NOTE');
    const debit = await verifySettlement(true, 'DEBIT_NOTE', true);
    if (!credit || !debit) throw new Error('Missing offset fixtures');
    const batches = [credit.batchId, debit.batchId];
    const initial = await outstanding(db, batches);
    expect(initial).toEqual(['-0.025', '0.015']);
    const pairs: {
      id: number;
      creditId: number;
      debitId: number;
      amount: string;
    }[] = [];
    for (const [state, amount] of [
      ['posted', '0.005'],
      ['pending', '0.010'],
    ]) {
      const c = await acceptanceRecordNote(
        credit,
        'CREDIT_NOTE',
        amount,
        `HIST-C-${state}`,
      );
      const d = await acceptanceRecordNote(
        debit,
        'DEBIT_NOTE',
        amount,
        `HIST-D-${state}`,
      );
      const url = `${acceptanceNoteUrl(debit)}/${d.id}/operations`;
      const proposal = responseBody<{ id: number }>(
        await request(app.getHttpServer())
          .post(url)
          .auth(debit.token, { type: 'bearer' })
          .send({
            kind: 'OFFSET',
            counterpartId: c.id,
            requestId: randomUUID(),
            confirmed: true,
            reason: 'Historical pair fixture',
            evidenceRef: `HIST-${state}`,
          })
          .expect(201),
      );
      if (state === 'posted')
        await request(app.getHttpServer())
          .post(`${url}/${proposal.id}/approve`)
          .auth(debit.approvalToken, { type: 'bearer' })
          .send({ requestId: randomUUID(), confirmed: true })
          .expect(201);
      pairs.push({ id: proposal.id, creditId: c.id, debitId: d.id, amount });
    }
    const [posted, pending] = pairs;
    const before = await outstanding(db, batches);
    expect(before).toEqual(['-0.020', '0.010']);
    await drainPendingAuditWrites();
    const upgrade = rehearseOffsetUpgrade();
    const clone = new PrismaClient({ datasourceUrl: upgrade.url });
    try {
      expect(upgrade.after).toEqual(upgrade.before);
      expect(upgrade.upgradedPairs).toEqual(upgrade.originalPairs);
      expect(upgrade.originalPairs).toEqual([
        `${posted.id}|${posted.debitId}|${posted.creditId}|t`,
        `${pending.id}|${pending.debitId}|${pending.creditId}|f`,
      ]);
      expect(upgrade.membershipRows.split(/\r?\n/)).toEqual(
        pairs.map((pair) => `${pair.id}|{${pair.creditId},${pair.debitId}}`),
      );
      expect(await outstanding(clone, batches)).toEqual(before);
      const historicalJournal =
        await clone.operatorFeeOperation.findUniqueOrThrow({
          where: { id: posted.id },
        });
      const historicalLines = await acceptanceJournal(
        clone,
        historicalJournal.postingEntryId!,
        2,
        posted.amount,
      );

      // Invoke the same transaction services that the authorized HTTP routes use against the upgraded clone.
      const service = clone as PrismaService;
      const reverse = await requestOperatorOperation(
        service,
        hospitalId,
        credit.actorId,
        credit.batchId,
        posted.creditId,
        {
          kind: 'REVERSE_OFFSET',
          reason: 'Reverse migrated historic pair',
          evidenceRef: 'HIST-REV',
          requestId: randomUUID(),
          confirmed: true,
        },
      );
      const reversed = await approveOperatorOperation(
        service,
        hospitalId,
        credit.reviewerId,
        credit.batchId,
        posted.creditId,
        reverse.id,
        { requestId: randomUUID(), confirmed: true },
      );
      const reversedLines = await acceptanceJournal(
        clone,
        reversed.postingEntryId!,
        2,
        posted.amount,
      );
      expect(
        reversedLines.map((line) => ({
          ...line,
          debit: line.credit,
          credit: line.debit,
        })),
      ).toEqual(historicalLines);
      expect(await outstanding(clone, batches)).toEqual(initial);
      const settled = await approveOperatorOperation(
        service,
        hospitalId,
        debit.reviewerId,
        debit.batchId,
        pending.debitId,
        pending.id,
        { requestId: randomUUID(), confirmed: true },
      );
      const pendingLines = await acceptanceJournal(
        clone,
        settled.postingEntryId!,
        2,
        pending.amount,
      );
      const final = await outstanding(clone, batches);
      expect(final).toEqual(['-0.015', '0.005']);
      const auditChain = await acceptanceAudit(
        clone,
        [reverse.id, pending.id],
        hospitalId,
      );
      writeOffsetEvidence('upgrade', {
        status: 'PASS',
        from: upgrade.historicalHead,
        to: upgrade.upgradedHead,
        upgradeMs: upgrade.upgradeMs,
        historicalFixtures: {
          postedPairs: 1,
          pendingPairs: 1,
          source:
            'synthetic projected fixtures loaded into the true release-100 schema',
        },
        controlComparison: {
          match: true,
          before: upgrade.before,
          after: upgrade.after,
        },
        balances: {
          before,
          afterUpgrade: before,
          afterReversal: initial,
          afterPendingApproval: final,
        },
        journalLines: {
          original: historicalLines,
          reversal: reversedLines,
          historicalPendingApproval: pendingLines,
        },
        auditChain,
      });
    } finally {
      await clone.$disconnect();
      upgrade.dispose();
    }
  }, 180000);

  it('waives operator fee to 0.000 post-closing, blocks conflicting open notes, and rejects post-closing gross changes', async () => {
    const batch = await verifySettlement(true, 'CREDIT_NOTE');
    if (!batch) throw new Error('Missing post-closing waiver fixture');
    const receipt = await db.nationalSettlementReceipt.findUniqueOrThrow({
      where: { batchId: batch.batchId },
      include: {
        corrections: { orderBy: { revision: 'desc' }, take: 1 },
        reviews: { orderBy: { id: 'desc' }, take: 1 },
      },
    });
    const prevCorrection = receipt.corrections[0];
    const prevReview = receipt.reviews[0];
    const batchRow = await db.claimBatch.findUniqueOrThrow({
      where: { id: batch.batchId },
      select: { batchNumber: true },
    });

    const waiverNumber = randomUUID();
    const waived = await receiveSettlementCorrection(db, randomUUID(), {
      externalBatchId: batchRow.batchNumber,
      originalDeliveryId: receipt.deliveryId,
      bankTransferRef: receipt.bankReference,
      disbursementNumber: receipt.disbursementNumber,
      previousCorrectionNumber: prevCorrection.correctionNumber,
      correctionNumber: waiverNumber,
      grossApprovedAmount: '140.000',
      clearingFeeAmount: '0.000',
      netPayableAmount: '140.000',
      currency: 'LYD',
      reason: 'Full operator fee waiver after closing',
      evidenceRef: 'WAIVER-EVD-001',
    });

    const escalateWaiver = responseBody<{ id: number }>(
      await request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.batchId}/settlement-review`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          action: 'ESCALATE',
          correctionId: waived.correctionId,
          previousId: prevReview.id,
          requestId: randomUUID(),
          note: 'Escalate full fee waiver for review',
          confirmed: true,
        })
        .expect(201),
    );

    const postClosed = (
      action: 'POST_CLOSING' | 'RETURN',
      correctionId: number,
      previousId: number,
    ) =>
      request(app.getHttpServer())
        .post(
          action === 'POST_CLOSING'
            ? `/rcm/claims/batches/${batch.batchId}/settlement-review/closed`
            : `/rcm/claims/batches/${batch.batchId}/settlement-review`,
        )
        .auth(batch.approvalToken, { type: 'bearer' })
        .send({
          action,
          correctionId,
          previousId,
          requestId: randomUUID(),
          note:
            action === 'POST_CLOSING'
              ? 'Approve post-closing correction'
              : 'Return gross change to supplement flow',
          confirmed: true,
        });

    // While unposted open OperatorFeeNotes exist on the batch, POST_CLOSING must be blocked (409).
    await postClosed(
      'POST_CLOSING',
      waived.correctionId,
      escalateWaiver.id,
    ).expect(409);

    const noteBaseUrl = acceptanceNoteUrl(batch);
    for (const openId of [batch.id, batch.extraId].filter(
      (v): v is number => typeof v === 'number',
    )) {
      const op = responseBody<{ id: number }>(
        await request(app.getHttpServer())
          .post(`${noteBaseUrl}/${openId}/operations`)
          .auth(batch.token, { type: 'bearer' })
          .send({
            kind: 'VOID',
            requestId: randomUUID(),
            confirmed: true,
            reason: 'Clear open note before full fee waiver',
            evidenceRef: 'VOID-BEFORE-WAIVER',
          })
          .expect(201),
      );
      await request(app.getHttpServer())
        .post(`${noteBaseUrl}/${openId}/operations/${op.id}/approve`)
        .auth(batch.approvalToken, { type: 'bearer' })
        .send({ requestId: randomUUID(), confirmed: true })
        .expect(201);
    }

    const waiverApproved = responseBody<{
      id: number;
      reversalEntryId: number | null;
      replacementEntryId: number | null;
    }>(
      await postClosed(
        'POST_CLOSING',
        waived.correctionId,
        escalateWaiver.id,
      ).expect(201),
    );
    expect(waiverApproved.reversalEntryId).not.toBeNull();
    expect(waiverApproved.replacementEntryId).toBeNull();
    expect(await outstanding(db, [batch.batchId])).toEqual(['-1.125']);

    // Full CREDIT_NOTE for entire original fee (1.125) succeeds under DB operator_note_guard.
    await request(app.getHttpServer())
      .post(noteBaseUrl)
      .auth(batch.token, { type: 'bearer' })
      .send({
        kind: 'CREDIT_NOTE',
        amount: '1.125',
        reference: `FULL-WAIVER-${randomUUID().slice(0, 8)}`,
        reviewId: waiverApproved.id,
        requestId: randomUUID(),
        confirmed: true,
      })
      .expect(201);

    // Post-closing gross decision change must be rejected by POST_CLOSING (409) and cleanly returned (201).
    const grossChange = await receiveSettlementCorrection(db, randomUUID(), {
      externalBatchId: batchRow.batchNumber,
      originalDeliveryId: receipt.deliveryId,
      bankTransferRef: receipt.bankReference,
      disbursementNumber: receipt.disbursementNumber,
      previousCorrectionNumber: waiverNumber,
      correctionNumber: randomUUID(),
      grossApprovedAmount: '150.000',
      clearingFeeAmount: '0.000',
      netPayableAmount: '150.000',
      currency: 'LYD',
      reason: 'Gross decision total changed after settlement',
      evidenceRef: 'GROSS-CHANGE-EVD',
    });
    const escalateGross = responseBody<{ id: number }>(
      await request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.batchId}/settlement-review`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          action: 'ESCALATE',
          correctionId: grossChange.correctionId,
          previousId: waiverApproved.id,
          requestId: randomUUID(),
          note: 'Escalate gross decision change',
          confirmed: true,
        })
        .expect(201),
    );
    await postClosed(
      'POST_CLOSING',
      grossChange.correctionId,
      escalateGross.id,
    ).expect(409);
    const grossReviewer = await auth.createTestUser(
      `gross-reviewer-${randomUUID().slice(0, 8)}`,
      'synthetic',
      { hospitalId, permissions: ['insurance:manage'] },
    );
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.batchId}/settlement-review`)
      .auth(grossReviewer.accessToken, { type: 'bearer' })
      .send({
        action: 'RETURN',
        correctionId: grossChange.correctionId,
        previousId: escalateGross.id,
        requestId: randomUUID(),
        note: 'Return gross change to supplement flow',
        confirmed: true,
      })
      .expect(201);
  }, 180000);

  it(
    'repeats a 50-note offset and reversal under concurrent HTTP approval and checks all balances',
    () => withOperatorCapacityGateway(runCapacityWorkload),
    240000,
  );

  async function runCapacityWorkload(gateway: CapacityGateway | null) {
    const credit = await verifySettlement(true, 'CREDIT_NOTE');
    const debit = await verifySettlement(true, 'DEBIT_NOTE', true, true);
    if (!credit || !debit) throw new Error('Missing load fixtures');
    const batches = [credit.batchId, debit.batchId];
    const opening = await outstanding(db, batches);
    expect(opening).toEqual(['-0.025', '0.025']);
    const snapshotCash = () =>
      db.bankStatementLine.findMany({
        where: { hospitalId },
        orderBy: { id: 'asc' },
      });
    const cash = await snapshotCash();
    const bankLedger = () => db.$queryRaw<{ code: string; balance: string }[]>`
      SELECT a.code, COALESCE(SUM(l.debit-l.credit),0)::text AS balance FROM "Account" a
      LEFT JOIN "AccountingEntryLine" l ON l."accountId"=a.id
      WHERE a."hospitalId"=${hospitalId} AND a.code IN ('101100','101200') GROUP BY a.code ORDER BY a.code`;
    const bankBefore = await bankLedger();
    const approvedOperations: number[] = [];
    const expectedMap = {
      BANK_MAIN: { code: '101100', type: 'ASSET' },
      NATIONAL_CLEARING_RECEIVABLE: { code: '120900', type: 'ASSET' },
      GATEWAY_CLEARING_FEE_PAYABLE: { code: '200700', type: 'LIABILITY' },
      GATEWAY_CLEARING_FEE_EXPENSE: { code: '511000', type: 'EXPENSE' },
    } as const;
    const accountMappings = await db.systemAccountMapping.findMany({
      where: {
        hospitalId,
        isActive: true,
        key: {
          in: [
            'BANK_MAIN',
            'NATIONAL_CLEARING_RECEIVABLE',
            'GATEWAY_CLEARING_FEE_PAYABLE',
            'GATEWAY_CLEARING_FEE_EXPENSE',
          ],
        },
      },
      include: {
        account: {
          select: {
            hospitalId: true,
            code: true,
            type: true,
            isActive: true,
          },
        },
      },
      orderBy: { key: 'asc' },
    });
    expect(accountMappings).toHaveLength(4);
    expect(
      Object.fromEntries(
        accountMappings.map((row) => {
          expect(row.account).toMatchObject({ hospitalId, isActive: true });
          return [row.key, { code: row.account.code, type: row.account.type }];
        }),
      ),
    ).toEqual(expectedMap);
    const configuredPeriod = await db.financialPeriod.findFirstOrThrow({
      where: { isOpen: true, financialYear: { hospitalId } },
      include: { financialYear: true },
    });
    const observedWorkers = new Set<string>();
    const capacityPhases: {
      rate: number;
      sampleCount: number;
      requests: { status: number; ms: number }[];
    }[] = [];
    const viaEdge = (method: 'get' | 'post', endpoint: string) =>
      gateway
        ? request(gateway.url)
            [method]('/api' + endpoint)
            .ca(gateway.ca)
            .timeout({ response: 10000, deadline: 15000 })
        : request(app.getHttpServer())[method](endpoint);
    const recordWorker = (response: Parameters<typeof responseBody>[0]) => {
      const worker = response.get('X-Saraya-Rehearsal-Worker');
      if (worker) observedWorkers.add(worker);
    };
    async function readUnderLoad(rate: number) {
      const samples = rate * 6;
      return Promise.all(
        Array.from({ length: samples }, async (_, index) => {
          await delay(Math.round((index * 1000) / rate));
          const started = performance.now();
          try {
            const response = await viaEdge(
              'get',
              index % 2 ? '/rcm/claims/bank-statements' : '/rcm/claims/batches',
            ).auth(adminToken, { type: 'bearer' });
            recordWorker(response);
            // Match staff traffic without issuing writes to unrelated modules.
            return {
              status: response.status,
              ms: Math.round(performance.now() - started),
            };
          } catch {
            return { status: 0, ms: Math.round(performance.now() - started) };
          }
        }),
      );
    }
    const rounds: {
      round: number;
      noteCount: number;
      requestLimitRejected: number;
      offsetEntryId: number;
      reversalEntryId: number;
      debitTotal: string;
      creditTotal: string;
      lineCount: number;
      offsetStatuses: number[];
      reversalStatuses: number[];
      offsetMs: number[];
      reversalMs: number[];
    }[] = [];
    for (let round = 1; round <= 3; round++) {
      const creditIds: number[] = [];
      const debitIds: number[] = [];
      for (let start = 0; start < 25; start += 5) {
        const indices = Array.from({ length: 5 }, (_, index) => start + index);
        const entries = await Promise.all(
          indices.flatMap((index) => [
            acceptanceRecordNote(
              credit,
              'CREDIT_NOTE',
              '0.001',
              `LOAD-C-${round}-${index}`,
            ),
            acceptanceRecordNote(
              debit,
              'DEBIT_NOTE',
              '0.001',
              `LOAD-D-${round}-${index}`,
            ),
          ]),
        );
        for (let i = 0; i < entries.length; i += 2) {
          creditIds.push(entries[i].id);
          debitIds.push(entries[i + 1].id);
        }
      }
      const noteIds = [...debitIds, ...creditIds];
      const [anchor, ...counterpartIds] = noteIds;
      const url = `${acceptanceNoteUrl(debit)}/${anchor}/operations`;
      const propose = (ids: number[], requestId: string) =>
        request(app.getHttpServer())
          .post(url)
          .auth(debit.token, { type: 'bearer' })
          .send({
            kind: 'OFFSET',
            counterpartIds: ids,
            requestId,
            reason: 'Synthetic 50 note load test',
            evidenceRef: `LOAD-${round}`,
            confirmed: true,
          });
      const extra = await acceptanceRecordNote(
        credit,
        'CREDIT_NOTE',
        '0.001',
        `LOAD-LIMIT-${round}`,
      );
      await propose([...counterpartIds, extra.id], randomUUID()).expect(400);
      const [winner, competing] = await Promise.all([
        propose(counterpartIds, randomUUID()).expect(201),
        propose(counterpartIds, randomUUID()).expect(201),
      ]);
      const first = responseBody<{ id: number }>(winner);
      const second = responseBody<{ id: number }>(competing);
      expect(first.id).not.toBe(second.id);
      const approve = (endpoint: string, bearer: string, requestId: string) =>
        viaEdge('post', endpoint)
          .auth(bearer, { type: 'bearer' })
          .send({ requestId, confirmed: true });
      const requestId = randomUUID();
      if (round === 1) {
        await db.financialPeriod.update({
          where: { id: configuredPeriod.id },
          data: { isOpen: false },
        });
        try {
          await approve(
            `${url}/${first.id}/approve`,
            debit.approvalToken,
            randomUUID(),
          ).expect(400);
          expect(
            await db.operatorFeeOperation.findUnique({
              where: { id: first.id },
              select: { approvedAt: true, postingEntryId: true },
            }),
          ).toEqual({ approvedAt: null, postingEntryId: null });
          expect(await outstanding(db, batches)).toEqual(opening);
        } finally {
          await db.financialPeriod.update({
            where: { id: configuredPeriod.id },
            data: { isOpen: true },
          });
        }
        const loggedPayable = accountMappings.find(
          (row) => row.key === 'GATEWAY_CLEARING_FEE_PAYABLE',
        )!;
        await db.account.update({
          where: { id: loggedPayable.accountId },
          data: { isActive: false },
        });
        try {
          await approve(
            `${url}/${first.id}/approve`,
            debit.approvalToken,
            randomUUID(),
          ).expect(409);
          expect(
            await db.operatorFeeOperation.findUnique({
              where: { id: first.id },
              select: { approvedAt: true, postingEntryId: true },
            }),
          ).toEqual({ approvedAt: null, postingEntryId: null });
          expect(await outstanding(db, batches)).toEqual(opening);
        } finally {
          await db.account.update({
            where: { id: loggedPayable.accountId },
            data: { isActive: true },
          });
        }
      }
      const measure = async (action: () => PromiseLike<unknown>) => {
        const start = performance.now();
        const response = (await action()) as Parameters<typeof responseBody>[0];
        recordWorker(response);
        return {
          response,
          ms: Math.round(performance.now() - start),
        };
      };
      // Race two different proposals for the same balance, each with four retries of one approval key.
      const rate = [12, 24, 36][round - 1];
      const reads = gateway ? readUnderLoad(rate) : null;
      if (reads) await delay(750);
      const competingId = randomUUID();
      const responses = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          measure(() =>
            approve(
              `${url}/${index % 2 ? second.id : first.id}/approve`,
              debit.approvalToken,
              index % 2 ? competingId : requestId,
            ),
          ),
        ),
      );
      const success = responses.filter(
        (result) => result.response.status === 201,
      );
      expect(success).toHaveLength(4);
      expect(
        responses.filter((result) => result.response.status === 409),
      ).toHaveLength(4);
      const applied = responseBody<{ id: number; postingEntryId: number }>(
        success[0].response,
      );
      for (const result of success)
        expect(
          responseBody<{ postingEntryId: number }>(result.response)
            .postingEntryId,
        ).toBe(applied.postingEntryId);
      const original = await acceptanceJournal(
        db,
        applied.postingEntryId,
        50,
        '0.025',
      );
      expect(await outstanding(db, batches)).toEqual(['0.000', '0.000']);
      expect(
        await db.operatorFeeNote.count({
          where: { id: { in: noteIds }, resolutionId: applied.id },
        }),
      ).toBe(50);
      const reverseUrl = `${acceptanceNoteUrl(credit)}/${creditIds[0]}/operations`;
      const reverseRequest = responseBody<{ id: number }>(
        await request(app.getHttpServer())
          .post(reverseUrl)
          .auth(credit.token, { type: 'bearer' })
          .send({
            kind: 'REVERSE_OFFSET',
            requestId: randomUUID(),
            reason: 'Reverse entire load round',
            evidenceRef: `LOAD-REV-${round}`,
            confirmed: true,
          })
          .expect(201),
      );
      const reverseId = randomUUID();
      const reversed = await Promise.all(
        Array.from({ length: 8 }, () =>
          measure(() =>
            approve(
              `${reverseUrl}/${reverseRequest.id}/approve`,
              credit.approvalToken,
              reverseId,
            ).expect(201),
          ),
        ),
      );
      const reversedPosting = responseBody<{ postingEntryId: number }>(
        reversed[0].response,
      ).postingEntryId;
      for (const result of reversed)
        expect(
          responseBody<{ postingEntryId: number }>(result.response)
            .postingEntryId,
        ).toBe(reversedPosting);
      const flipped = await acceptanceJournal(db, reversedPosting, 50, '0.025');
      expect(
        flipped.map((line) => ({
          ...line,
          debit: line.credit,
          credit: line.debit,
        })),
      ).toEqual(original);
      expect(await outstanding(db, batches)).toEqual(opening);
      expect(
        await db.operatorFeeNote.count({
          where: {
            id: { in: noteIds },
            resolutionId: applied.id,
            offsetReversalId: reverseRequest.id,
          },
        }),
      ).toBe(50);
      expect(
        await db.accountingEntry.count({
          where: { id: { in: [applied.postingEntryId, reversedPosting] } },
        }),
      ).toBe(2);
      expect(
        await db.auditLog.count({
          where: {
            entity: 'OperatorFeeOperation',
            entityId: { in: [applied.id, reverseRequest.id] },
            action: 'APPROVE_OPERATOR_FEE_OPERATION',
            hash: { not: null },
          },
        }),
      ).toBe(2);
      if (reads) {
        const requests = await reads;
        expect(requests.every((sample) => sample.status === 200)).toBe(true);
        capacityPhases.push({ rate, sampleCount: requests.length, requests });
      }
      approvedOperations.push(applied.id, reverseRequest.id);
      rounds.push({
        round,
        noteCount: 50,
        requestLimitRejected: 51,
        offsetEntryId: applied.postingEntryId,
        reversalEntryId: reversedPosting,
        debitTotal: '0.025',
        creditTotal: '0.025',
        lineCount: 50,
        offsetStatuses: responses.map((r) => r.response.status),
        reversalStatuses: reversed.map((r) => r.response.status),
        offsetMs: responses.map((r) => r.ms),
        reversalMs: reversed.map((r) => r.ms),
      });
    }
    expect(await snapshotCash()).toEqual(cash);
    expect(await bankLedger()).toEqual(bankBefore);
    const stats = (samples: number[]) => {
      const sorted = [...samples].sort((a, b) => a - b);
      return {
        count: sorted.length,
        min: sorted[0],
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        max: sorted[sorted.length - 1],
      };
    };
    if (gateway) expect(observedWorkers.size).toBe(2);
    writeOffsetEvidence(gateway ? 'capacity' : 'load', {
      status: 'PASS',
      rounds,
      environment: gateway
        ? 'TLS through production Nginx routing and two compiled Nest workers on isolated PostgreSQL and Redis'
        : 'loopback PostgreSQL and Redis, in-process Nest HTTP integration',
      ...(gateway && {
        gatewayImageId: gateway.imageId,
        workers: observedWorkers.size,
        levels: capacityPhases.map((phase) => ({
          offeredReadsPerSecond: phase.rate,
          readRequests: phase.sampleCount,
          successfulReads: phase.requests.filter(
            (sample) => sample.status === 200,
          ).length,
          latencyMs: stats(phase.requests.map((sample) => sample.ms)),
        })),
      }),
      balances: {
        opening,
        afterEachOffset: ['0.000', '0.000'],
        afterEachReversal: opening,
      },
      controls: {
        syntheticAccountMappings: expectedMap,
        syntheticPostingPeriod: {
          year: configuredPeriod.financialYear.code,
          period: configuredPeriod.periodCode,
          start: configuredPeriod.monthStartDate.toISOString().slice(0, 10),
          end: configuredPeriod.monthEndDate.toISOString().slice(0, 10),
        },
        closedPeriodRejectedWithoutPosting: true,
        inactivePayableRejectedWithoutPosting: true,
        unchangedBankRows: cash.length,
        unchangedBankLedger: bankBefore,
        auditChain: await acceptanceAudit(db, approvedOperations, hospitalId),
      },
      timingsMs: {
        offset: stats(rounds.flatMap((r) => r.offsetMs)),
        reversal: stats(rounds.flatMap((r) => r.reversalMs)),
      },
    });
  }

  if (process.env.SARAYA_NCHIC_E2E === 'true') {
    it.each([
      'APPROVED',
      'PARTIALLY_APPROVED',
      'REJECTED',
      'SUPPLEMENT',
      'HISTORICAL_MATCH',
      'HISTORICAL_PENDING',
    ] as const)(
      'exchanges a real NCHIC batch (%s), retries lost ACKs and returns the approved correction to the payer',
      async (initialDecision) => {
        const multi = initialDecision === 'PARTIALLY_APPROVED';
        const historical =
          initialDecision === 'HISTORICAL_MATCH' ||
          initialDecision === 'HISTORICAL_PENDING';
        const paidAppeal = initialDecision === 'SUPPLEMENT' || historical;
        const { uniqueSuffix, patient, svcItem, policyId, invoice, payerAId } =
          await prepareInsuredInvoice();
        const provider = await db.hospital.findUniqueOrThrow({
          where: { id: hospitalId },
        });
        const payerCode = 'INS-FHIR-A-' + uniqueSuffix;
        const policyNumber = 'POL-FHIR-' + uniqueSuffix;
        const memberNumber = patient.insuranceMemberId!;

        const localPost = (
          route: string,
          data: Record<string, unknown>,
          token = adminToken,
        ) =>
          request(app.getHttpServer())
            .post('/rcm/claims/' + route)
            .auth(token, { type: 'bearer' })
            .send(data);
        await withNationalPartner(
          app.getHttpServer(),
          {
            provider: provider.code,
            payer: payerCode,
            policy: policyNumber,
            member: memberNumber,
            patient: String(patient.globalPatientId ?? patient.mrn),
          },
          async (peer) => {
            const remote = request(peer.url);
            const authResult = await remote
              .post('/oauth/token')
              .send({
                client_id: payerCode,
                client_secret: peer.payerSecret,
                grant_type: 'client_credentials',
              })
              .expect(201);
            const payerToken = responseBody<{ access_token: string }>(
              authResult,
            ).access_token;
            const payerPost = (route: string, data: Record<string, unknown>) =>
              remote
                .post('/payer/' + route)
                .auth(payerToken, { type: 'bearer' })
                .send(data);
            const eligibility = async () =>
              responseBody<{
                eligible: boolean;
                coverage: {
                  reservedAmount: string;
                  usedAmount: string;
                  remainingAmount: string;
                };
              }>(
                await localPost('clearinghouse/eligibility', {
                  payerCode,
                  memberNumber,
                  policyNumber,
                }).expect(201),
              );
            expect(await eligibility()).toMatchObject({
              eligible: true,
              coverage: {
                reservedAmount: '0.000',
                usedAmount: '0.000',
                remainingAmount: '500.000',
              },
            });
            const pa = responseBody<{ id: number }>(
              await request(app.getHttpServer())
                .post('/insurance/pre-auth')
                .auth(adminToken, { type: 'bearer' })
                .send({
                  patientId: patient.id,
                  policyId,
                  serviceItemId: svcItem.id,
                  requestedAmount: '150.000',
                  notes: 'Pre-authorization test',
                })
                .expect(201),
            );
            const sent = responseBody<{
              caseNumber: string;
              remoteCase: { id: number };
            }>(
              await localPost(
                'clearinghouse/pre-auths/' + pa.id + '/dispatch',
                {
                  payerCode,
                  requestId: randomUUID(),
                  icd10Code: 'I20.9',
                  ...(multi
                    ? {
                        services: [
                          {
                            code: svcItem.cptCode || svcItem.code,
                            name: svcItem.name,
                            quantity: 1,
                            unitPrice: '150.000',
                          },
                          {
                            code: 'TEST-B',
                            name: 'Second',
                            quantity: 1,
                            unitPrice: '10.000',
                          },
                          {
                            code: 'TEST-C',
                            name: 'Third',
                            quantity: 1,
                            unitPrice: '25.000',
                          },
                        ],
                      }
                    : {}),
                },
              ).expect(201),
            );
            const { claim, batch } = await prepareClaimBatch(
              invoice.id,
              payerAId,
            );
            const localClaim = await db.claim.findUniqueOrThrow({
              where: { id: claim.id },
            });
            const loseResponse = async (
              path: string,
              send: () => Promise<unknown>,
            ) => {
              const realFetch = global.fetch;
              let remoteId = 0;
              const relay = jest
                .spyOn(global, 'fetch')
                .mockImplementation(async (url, init) => {
                  const response = await realFetch(url, init);
                  if (
                    !remoteId &&
                    url === peer.url + '/provider/' + path &&
                    response.ok
                  ) {
                    remoteId = ((await response.json()) as { id: number }).id;
                    throw new Error('Lost partner response');
                  }
                  return response;
                });
              try {
                await send();
                expect(remoteId).toBeGreaterThan(0);
                return remoteId;
              } finally {
                relay.mockRestore();
              }
            };
            const submit = (caseNumber: string, requestId = randomUUID()) =>
              localPost('batches/' + batch.id + '/clearinghouse-dispatch', {
                payerCode,
                requestId,
                approvals: [{ claimId: claim.id, caseNumber }],
              });
            await submit(sent.caseNumber).expect(400);
            await payerPost('pre-auths/' + sent.remoteCase.id + '/decision', {
              decision: multi ? 'PARTIALLY_APPROVED' : 'APPROVED',
              approvedAmount: multi ? '155.000' : '150.000',
              ...(multi
                ? {
                    serviceDecisions: [
                      { sequence: 2, approvedAmount: '5.000' },
                      { sequence: 1, approvedAmount: '150.000' },
                      { sequence: 3, approvedAmount: '0.000' },
                    ],
                  }
                : {}),
              decisionReason: 'Approved for isolated test',
            }).expect(201);
            expect(await peer.dispatch()).toMatchObject({
              delivered: 1,
              rows: [{ eventType: 'PREAUTH_DECISION', lastHttpStatus: 200 }],
            });
            expect(
              await db.preAuthorization.findUniqueOrThrow({
                where: { id: pa.id },
                select: { reviewedById: true },
              }),
            ).toEqual({ reviewedById: null });
            expect(
              await db.auditLog.findFirstOrThrow({
                where: {
                  hospitalId,
                  entity: 'PreAuthorization',
                  entityId: pa.id,
                  action: 'INGEST_CLEARINGHOUSE_PREAUTH_DECISION_WEBHOOK',
                },
                orderBy: { id: 'desc' },
              }),
            ).toMatchObject({ userId: null, clientName: 'NCHIC' });
            expect(await eligibility()).toMatchObject({
              coverage: {
                reservedAmount: multi ? '155.000' : '150.000',
                remainingAmount: multi ? '345.000' : '350.000',
              },
            });
            if (multi) {
              const lines = await db.nationalPreAuthLine.findMany({
                where: { preAuthorizationId: pa.id },
                orderBy: { sequence: 'asc' },
              });
              expect(
                lines.map((l) =>
                  l.approvedAmount == null
                    ? null
                    : Money.toDbString(l.approvedAmount),
                ),
              ).toEqual(['150.000', '5.000', '0.000']);
            }
            await submit('UNKNOWN-' + randomUUID()).expect(400);
            const dispatchId = randomUUID();
            const lostBatchId =
              initialDecision === 'REJECTED'
                ? await loseResponse('claim-batches', async () =>
                    submit(sent.caseNumber, dispatchId).expect(400),
                  )
                : null;
            const submitted = await submit(sent.caseNumber, dispatchId).expect(
              201,
            );
            const receipt = responseBody<{
              clearinghouseReceipt: { id: number; batchNumber: string };
            }>(submitted).clearinghouseReceipt;
            expect(receipt.id).toBeGreaterThan(0);
            if (lostBatchId !== null) expect(receipt.id).toBe(lostBatchId);
            await localPost('batches/' + batch.id + '/clearinghouse-dispatch', {
              payerCode,
              requestId: randomUUID(),
            }).expect(400);
            await submit(sent.caseNumber)
              .expect(201)
              .expect(({ body }) =>
                expect(body).toMatchObject({
                  clearinghouseReceipt: { id: receipt.id },
                }),
              );
            const path = 'claim-batches/' + receipt.id + '/';
            const bankReference = 'RTGS-' + randomUUID().toUpperCase();
            const settle = async () =>
              responseBody<{
                netPayableAmount: string;
                disbursementNumber: string;
              }>(
                await payerPost(path + 'settle', {
                  bankTransferRef: bankReference,
                  paymentChannel: 'RTGS',
                  valueDate: new Date().toISOString().slice(0, 10),
                }).expect(201),
              );
            let earlyTransfer: Awaited<ReturnType<typeof settle>> | undefined;
            let earlyDispatch:
              | Awaited<ReturnType<typeof peer.dispatch>>
              | undefined;
            await payerPost(path + 'adjudicate', {
              decisions: [
                {
                  externalClaimId: localClaim.claimNumber,
                  status: paidAppeal ? 'PARTIALLY_APPROVED' : initialDecision,
                  ...(initialDecision === 'REJECTED'
                    ? { denialCode: 'CO-16', approvedAmount: '0.000' }
                    : {
                        approvedAmount:
                          initialDecision === 'APPROVED'
                            ? '150.000'
                            : '100.000',
                      }),
                  reason: 'Verified test claim',
                },
              ],
            }).expect(201);
            expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
              eventType: 'CLAIM_BATCH_ADJUDICATED',
              lastHttpStatus: 200,
            });
            expect(
              await db.claimBatch.findUniqueOrThrow({
                where: { id: batch.id },
                select: { adjudicatedById: true },
              }),
            ).toEqual({ adjudicatedById: null });
            expect(
              await db.auditLog.findFirstOrThrow({
                where: {
                  hospitalId,
                  entity: 'ClaimBatch',
                  entityId: batch.id,
                  action: 'INGEST_CLEARINGHOUSE_ADJUDICATION_WEBHOOK',
                },
                orderBy: { id: 'desc' },
              }),
            ).toMatchObject({ userId: null, clientName: 'NCHIC' });
            if (paidAppeal) {
              const original = await settle();
              expect(Money.toDbString(original.netPayableAmount)).toBe(
                '97.750',
              );
              await peer.dispatch();
              await peer.dispatch();
              await seedBanks();
              const importCredit = async (ref: string, amount: string) =>
                responseBody<{ id: number }[]>(
                  await localPost('bank-statements/import', {
                    requestId: randomUUID(),
                    bankAccountId,
                    lines: [
                      { bankReference: ref, direction: 'CREDIT', amount },
                    ],
                  }).expect(201),
                )[0].id;
              const originalCredit = await importCredit(
                bankReference,
                '97.750',
              );
              await localPost('batches/' + batch.id + '/gateway-fee', {
                requestId: randomUUID(),
                flatFeePerClaim: '2.250',
                feeRate: '0',
                confirmed: true,
              }).expect(201);
              const originalEraId = (
                await db.claimBatch.findUniqueOrThrow({
                  where: { id: batch.id },
                })
              ).eraTransactionId!;
              const post = (
                id: number,
                targetId: number,
                token = adminToken,
                requestId = randomUUID(),
                additionalLineIds?: number[],
              ) =>
                localPost(
                  'bank-statements/' + id + '/reconcile',
                  {
                    requestId,
                    targetType: 'ERA',
                    targetId,
                    confirmed: true,
                    additionalLineIds,
                  },
                  token,
                );
              await post(originalCredit, originalEraId).expect(201);
              const readOriginal = () =>
                db.eRATransaction.findUniqueOrThrow({
                  where: { id: originalEraId },
                  include: { lineItems: true },
                });
              const snapshot = await readOriginal();
              const originalEntries = () =>
                db.accountingEntry.findMany({
                  where: {
                    hospitalId,
                    OR: [
                      {
                        postingKey: `claim-receipt:${hospitalId}:${snapshot.lineItems[0].receiptId}`,
                      },
                      {
                        postingKey: {
                          startsWith: `gateway-clearing-fee-settlement:${hospitalId}:`,
                        },
                      },
                    ],
                  },
                  include: { lines: { orderBy: { id: 'asc' } } },
                  orderBy: { id: 'asc' },
                });
              const baselineEntries = await originalEntries();
              expect(baselineEntries).toHaveLength(2);
              const readClaims = async () =>
                responseBody<{ id: number; claims: unknown[] }[]>(
                  await request(app.getHttpServer())
                    .get('/insurance/claims')
                    .auth(adminToken, { type: 'bearer' })
                    .query({ providerId: payerAId })
                    .expect(200),
                ).find((row) => row.id === invoice.id)?.claims[0];
              expect(await readClaims()).toMatchObject({
                nationalAppealOriginalDisbursement: original.disbursementNumber,
                nationalAppealAvailableAmount: '50.000',
              });
              const submitSupplement = (ref: string, amount = '50.000') =>
                localPost(claim.id + '/clearinghouse/appeal', {
                  requestId: randomUUID(),
                  originalDisbursementNumber: ref,
                  disputedAmount: amount,
                  justification:
                    'Late clinical evidence after financial closing',
                });
              await submitSupplement('UNKNOWN-ORIGINAL').expect(409);
              await submitSupplement(
                original.disbursementNumber,
                '50.001',
              ).expect(400);
              const { remoteAppeal } = responseBody<{
                remoteAppeal: { id: number };
              }>(
                await submitSupplement(original.disbursementNumber).expect(201),
              );
              expect(await readClaims()).toMatchObject({
                nationalSupplementPending: true,
                nationalAppealAvailableAmount: null,
              });
              await submitSupplement(original.disbursementNumber).expect(409);
              await localPost('claims/' + claim.id + '/payment', {
                requestId: randomUUID(),
                paidAmount: '50.000',
              }).expect(409);
              const route = 'appeals/' + remoteAppeal.id;
              await payerPost(route + '/decision', {
                decision: 'APPROVED',
                approvedDeltaAmount: '50.000',
                decisionReason: 'Validated additional benefit',
              }).expect(201);
              const supplementRef = 'EXTRA-' + randomUUID().toUpperCase();
              const send = (ref: string) =>
                payerPost(route + '/settle', {
                  bankTransferRef: ref,
                  valueDate: new Date().toISOString().slice(0, 10),
                });
              await send(bankReference).expect(409);
              const payments = await Promise.all([
                send(supplementRef).expect(201),
                send(supplementRef).expect(201),
              ]);
              const number = responseBody<{ disbursementNumber: string }>(
                payments[0],
              ).disbursementNumber;
              expect(
                responseBody<{ disbursementNumber: string }>(payments[1])
                  .disbursementNumber,
              ).toBe(number);
              await send('DIFF-' + randomUUID()).expect(409);
              peer.deferAppealOnce();
              const deferred = await peer.dispatch();
              expect(deferred.rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_SETTLED',
                lastHttpStatus: 503,
              });
              expect(
                await db.nationalAppealSupplement.count({
                  where: { disbursementNumber: number },
                }),
              ).toBe(0);
              expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_SETTLED',
                lastHttpStatus: 503,
              });
              expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_SETTLED',
                lastHttpStatus: 200,
                attemptCount: 3,
              });
              const extra = await db.nationalAppealSupplement.findUniqueOrThrow(
                { where: { disbursementNumber: number } },
              );
              const current = () =>
                db.claim.findUniqueOrThrow({ where: { id: claim.id } });
              expect(Money.toDbString((await current()).paidAmount)).toBe(
                '100.000',
              );
              await localPost('era/' + extra.eraId + '/post', {
                requestId: randomUUID(),
                bankReference: supplementRef,
                confirmed: true,
              }).expect(409);
              if (historical) {
                const matched = initialDecision === 'HISTORICAL_MATCH';
                if (matched) {
                  const staff = await auth.createTestUser(
                    'historical-matcher',
                    'synthetic',
                    { hospitalId, permissions: ['claims:update'] },
                  );
                  const single = await importCredit(supplementRef, '50.000');
                  await post(single, extra.eraId, staff.accessToken).expect(
                    201,
                  );
                  // Keep the source fixture out of the network while testing only the upgraded copy.
                  await db.supplementResultDelivery.updateMany({
                    where: { supplementId: extra.requestId },
                    data: { nextAttemptAt: new Date(Date.now() + 3600000) },
                  });
                }
                await withSupplementUpgrade(async (clone) => {
                  const rows = await clone.supplementResultDelivery.findMany();
                  expect(rows).toHaveLength(matched ? 1 : 0);
                  const sender = new NationalClearinghouseConnectorService(
                    clone as PrismaService,
                    app.get(BatchSubmissionService),
                  );
                  await sender.deliverSupplementResults();
                  if (matched) {
                    const [first] = rows;
                    expect(first).toMatchObject({
                      supplementId: extra.requestId,
                      sequence: 1,
                      action: 'MATCHED',
                      attempts: 0,
                      deliveredAt: null,
                    });
                    expect(Money.toDbString(first.amount)).toBe('50.000');
                    const delivered =
                      await clone.supplementResultDelivery.findUniqueOrThrow({
                        where: { id: first.id },
                      });
                    expect(delivered.attempts).toBe(1);
                    expect(delivered.deliveredAt).toBeInstanceOf(Date);
                    await sender.deliverSupplementResults();
                    expect(
                      await clone.supplementResultDelivery.findUniqueOrThrow({
                        where: { id: first.id },
                      }),
                    ).toEqual(delivered);
                  }
                  const appeals = responseBody<
                    {
                      supplement: {
                        results: {
                          sequence: number;
                          action: string;
                          amount: string;
                        }[];
                      };
                    }[]
                  >(
                    await remote
                      .get('/payer/appeals')
                      .auth(payerToken, { type: 'bearer' })
                      .expect(200),
                  );
                  expect(
                    appeals[0].supplement.results.map((r) => [
                      r.sequence,
                      r.action,
                      Money.toDbString(r.amount),
                    ]),
                  ).toEqual(matched ? [[1, 'MATCHED', '50.000']] : []);
                });
                return;
              }
              const credit = await importCredit(supplementRef, '29.999');
              const part = await importCredit('PART-' + randomUUID(), '20.001');
              await post(credit, extra.eraId).expect(400);
              await post(credit, extra.eraId, adminToken, randomUUID(), [
                part,
              ]).expect(409);
              const reviewer = await auth.createTestUser(
                'supplement-reviewer',
                'synthetic',
                {
                  hospitalId,
                  permissions: ['claims:update', 'insurance:manage'],
                },
              );
              const key = randomUUID();
              const match = () =>
                post(credit, extra.eraId, reviewer.accessToken, key, [part]);
              await post(credit, extra.eraId, reviewer.accessToken, key, [
                credit,
              ]).expect(400);
              const oldPeriod = await db.financialPeriod.findFirstOrThrow({
                where: { isOpen: true, financialYear: { hospitalId } },
              });
              await db.financialPeriod.update({
                where: { id: oldPeriod.id },
                data: { isOpen: false },
              });
              await match().expect(400);
              expect(Money.toDbString((await current()).paidAmount)).toBe(
                '100.000',
              );
              // Synthetic adjustment period. The original period remains closed.
              const adjustmentPeriod = await db.financialPeriod.create({
                data: {
                  financialYearId: oldPeriod.financialYearId,
                  periodIndex: 13,
                  periodCode: 'ADJ-SUPPLEMENT',
                  monthStartDate: oldPeriod.monthStartDate,
                  monthEndDate: oldPeriod.monthEndDate,
                  numberOfDays: oldPeriod.numberOfDays,
                  isOpen: true,
                },
              });
              await Promise.all([match().expect(201), match().expect(201)]);
              // Keep sequence 1 out of the 60s background interval until the outage spy is installed.
              await db.supplementResultDelivery.updateMany({
                where: { supplementId: extra.requestId },
                data: { nextAttemptAt: new Date(Date.now() + 3600000) },
              });
              const updated = await current();
              expect(updated.status).toBe('PAID');
              expect(Money.toDbString(updated.paidAmount)).toBe('150.000');
              expect(await readOriginal()).toEqual(snapshot);
              expect(await originalEntries()).toEqual(baselineEntries);
              expect(
                await db.claimReceipt.count({ where: { claimId: claim.id } }),
              ).toBe(2);
              const posted = await db.eRALineItem.findFirstOrThrow({
                where: { eraId: extra.eraId },
              });
              const entry = await db.accountingEntry.findUniqueOrThrow({
                where: {
                  postingKey:
                    'claim-receipt:' + hospitalId + ':' + posted.receiptId,
                },
                include: { lines: true },
              });
              expect(entry.financialPeriodId).toBe(adjustmentPeriod.id);
              expect(
                await db.financialPeriod.findUniqueOrThrow({
                  where: { id: oldPeriod.id },
                }),
              ).toMatchObject({ isOpen: false });
              expect(await readClaims()).toMatchObject({
                nationalSupplementPending: false,
                nationalAppealAvailableAmount: null,
              });
              expect(
                Money.toDbString(
                  Money.sumDecimal(...entry.lines.map((l) => l.debit)),
                ),
              ).toBe('50.000');
              expect(
                Money.toDbString(
                  Money.sumDecimal(...entry.lines.map((l) => l.credit)),
                ),
              ).toBe('50.000');
              expect(await eligibility()).toMatchObject({
                coverage: { usedAmount: '150.000', reservedAmount: '0.000' },
              });
              await post(credit, extra.eraId, reviewer.accessToken, key).expect(
                409,
              );
              const url =
                '/insurance/claims/' + updated.invoiceId + '/receipt-refunds';
              const requestRefund = (
                receiptId: number,
                amount: string,
                reverseMatch = false,
                requestId = randomUUID(),
              ) =>
                request(app.getHttpServer())
                  .post(url)
                  .auth(adminToken, { type: 'bearer' })
                  .send({
                    requestId,
                    receiptId,
                    amount,
                    reverseMatch,
                    reason: 'Supplement adjustment evidence',
                  });
              const approve = (id: number, token: string, bankRef?: string) =>
                request(app.getHttpServer())
                  .post(url + '/' + id + '/review')
                  .auth(token, { type: 'bearer' })
                  .send({
                    decision: 'POST',
                    confirmed: true,
                    note: 'Independent evidence review',
                    bankReference: bankRef,
                  });
              const approver = await auth.createTestUser(
                'reversal-reviewer',
                'synthetic',
                { hospitalId, permissions: ['insurance:manage'] },
              );
              await requestRefund(posted.receiptId!, '49.999', true).expect(
                409,
              );
              const reversalKey = randomUUID();
              const requestReversal = () =>
                requestRefund(
                  posted.receiptId!,
                  '50.000',
                  true,
                  reversalKey,
                ).expect(201);
              const initialReversal = await requestReversal();
              const reversal = responseBody<{ id: number }>(initialReversal);
              expect((await requestReversal()).body).toEqual(
                initialReversal.body,
              );
              expect(initialReversal.body).not.toHaveProperty('reversal');
              await requestRefund(
                posted.receiptId!,
                '50.000',
                false,
                reversalKey,
              ).expect(409);
              await approve(reversal.id, adminToken).expect(403);
              await approve(reversal.id, reviewer.accessToken).expect(403);
              await approve(
                reversal.id,
                approver.accessToken,
                'FAKE-REF',
              ).expect(400);
              const reverse = () => approve(reversal.id, approver.accessToken);
              const initialApproval = await reverse().expect(201);
              const reversed = responseBody<{ postingEntryId: number }>(
                initialApproval,
              );
              expect((await reverse().expect(201)).body).toEqual(
                initialApproval.body,
              );
              expect(initialApproval.body).not.toHaveProperty('reversal');
              const mirror = await db.accountingEntry.findUniqueOrThrow({
                where: { id: reversed.postingEntryId },
                include: { lines: true },
              });
              expect(mirror.financialPeriodId).toBe(adjustmentPeriod.id);
              for (const l of entry.lines)
                expect(mirror.lines).toContainEqual(
                  expect.objectContaining({
                    accountId: l.accountId,
                    credit: l.debit,
                    debit: l.credit,
                  }),
                );
              expect(
                await db.bankStatementLine.count({
                  where: { id: { in: [credit, part] }, status: 'UNMATCHED' },
                }),
              ).toBe(2);
              expect(Money.toDbString((await current()).paidAmount)).toBe(
                '100.000',
              );
              expect(await readClaims()).toMatchObject({
                nationalSupplementPending: true,
              });
              await match().expect(409);
              const distributed = responseBody<{ id: number }[]>(
                await localPost('bank-statements/import', {
                  requestId: randomUUID(),
                  bankAccountId,
                  lines: Array.from({ length: 49 }, (_, i) => ({
                    direction: 'CREDIT',
                    bankReference: 'DIST-' + randomUUID().toUpperCase(),
                    amount: i === 48 ? '0.801' : '0.400',
                  })),
                }).expect(201),
              ).map((line) => line.id);
              await post(
                credit,
                extra.eraId,
                reviewer.accessToken,
                randomUUID(),
                [part, ...distributed],
              ).expect(400);
              await post(
                credit,
                extra.eraId,
                reviewer.accessToken,
                randomUUID(),
                distributed,
              ).expect(201);
              expect(
                await db.bankStatementLine.count({
                  where: { matchedEraId: extra.eraId },
                }),
              ).toBe(50);
              const reissued = await db.eRALineItem.findUniqueOrThrow({
                where: { id: posted.id },
              });
              expect(reissued.receiptId).not.toBe(posted.receiptId);
              const refund = responseBody<{ id: number }>(
                await requestRefund(reissued.receiptId!, '10.001').expect(201),
              );
              const debitRef = 'RETURN-' + randomUUID().toUpperCase();
              await approve(refund.id, approver.accessToken, debitRef).expect(
                409,
              );
              await localPost('bank-statements/import', {
                requestId: randomUUID(),
                bankAccountId,
                lines: [
                  {
                    bankReference: debitRef,
                    direction: 'DEBIT',
                    amount: '10.001',
                  },
                ],
              }).expect(201);
              await approve(refund.id, approver.accessToken, debitRef).expect(
                201,
              );
              expect(Money.toDbString((await current()).paidAmount)).toBe(
                '139.999',
              );
              await requestRefund(reissued.receiptId!, '50.000', true).expect(
                400,
              );
              expect(await readOriginal()).toEqual(snapshot);
              expect(await originalEntries()).toEqual(baselineEntries);
              const totals = await request(app.getHttpServer())
                .get(url)
                .auth(adminToken, { type: 'bearer' })
                .expect(200);
              expect(totals.body).toMatchObject({
                grossAmount: '200.000',
                reversedAmount: '50.000',
                refundedAmount: '10.001',
                netAmount: '139.999',
              });
              const sender = app.get(NationalClearinghouseConnectorService);
              const deliveries = db.supplementResultDelivery;
              const first = await deliveries.findFirstOrThrow({
                where: { supplementId: extra.requestId, sequence: 1 },
              });
              const resultRoute = 'era/' + extra.eraId + '/supplement-results/';
              const retry = (
                expectedNextAttemptAt: string,
                token = adminToken,
                id = first.id,
              ) =>
                localPost(
                  resultRoute + id + '/retry',
                  { confirmed: true, expectedNextAttemptAt },
                  token,
                );
              const readEra = async () =>
                responseBody<{
                  supplementDelivery: {
                    status: string;
                    head: { nextAttemptAt: string };
                  };
                }>(
                  await request(app.getHttpServer())
                    .get('/rcm/claims/era/' + extra.eraId)
                    .auth(adminToken, { type: 'bearer' })
                    .expect(200),
                );
              const realFetch = global.fetch;
              let attempts = 0;
              let lostAck: unknown;
              // Lose the first ACK after the actual platform commit. Keep the result
              // endpoint offline for the next attempts, while OAuth remains reachable.
              const outage = jest
                .spyOn(global, 'fetch')
                .mockImplementation(async (url, init) => {
                  if (url !== peer.url + '/provider/supplement-results')
                    return realFetch(url, init);
                  attempts++;
                  if (attempts === 1) {
                    const result = await realFetch(url, init);
                    if (!result.ok) throw new Error('Missing platform commit');
                    lostAck = await result.json();
                    throw new Error('Lost result acknowledgement');
                  }
                  return new Response('Unavailable', { status: 503 });
                });
              const expired = new Date(Date.now() - 60000);
              try {
                await deliveries.update({
                  where: { id: first.id },
                  data: { nextAttemptAt: expired },
                });
                await Promise.all([
                  sender.deliverSupplementResults(),
                  sender.deliverSupplementResults(),
                ]);
                expect(attempts).toBe(1);
                expect(lostAck).toMatchObject({
                  acknowledged: true,
                  requestId: first.id,
                });
                for (let i = 1; i < 5; i++) {
                  await deliveries.update({
                    where: { id: first.id },
                    data: { nextAttemptAt: expired },
                  });
                  await sender.deliverSupplementResults();
                }
                expect(attempts).toBe(5);
                const leased = await readEra();
                expect(leased.supplementDelivery.status).toBe('PENDING');
                await retry(
                  leased.supplementDelivery.head.nextAttemptAt,
                ).expect(409);
                await deliveries.update({
                  where: { id: first.id },
                  data: { nextAttemptAt: expired },
                });
                await sender.deliverSupplementResults();
                expect(attempts).toBe(5);
              } finally {
                outage.mockRestore();
              }
              expect(await readEra()).toMatchObject({
                supplementDelivery: {
                  status: 'STALLED',
                  total: 4,
                  head: {
                    id: first.id,
                    attempts: 5,
                    blocked: 3,
                    action: 'MATCHED',
                    amount: '50.000',
                  },
                },
              });
              expect(
                await deliveries.count({
                  where: {
                    supplementId: extra.requestId,
                    sequence: { gt: 1 },
                    attempts: 0,
                  },
                }),
              ).toBe(3);
              const expected = expired.toISOString();
              const viewer = await auth.createTestUser(
                'supplement-read',
                'synthetic',
                { hospitalId, permissions: ['claims:read'] },
              );
              await retry(expected, viewer.accessToken).expect(403);
              await retry(expected, otherToken).expect(409);
              const blocked = await deliveries.findFirstOrThrow({
                where: { supplementId: extra.requestId, sequence: 2 },
              });
              await retry(expected, adminToken, blocked.id).expect(409);
              await retry(new Date(0).toISOString()).expect(409);
              await localPost(resultRoute + first.id + '/retry', {
                confirmed: false,
                expectedNextAttemptAt: expected,
              }).expect(400);
              const actions = await Promise.all([
                retry(expected),
                retry(expected),
              ]);
              expect(actions.map((r) => r.status).sort()).toEqual([201, 409]);
              expect(
                await db.auditLog.count({
                  where: { hospitalId, action: 'REQUEUE_SUPPLEMENT_RESULT' },
                }),
              ).toBe(1);
              expect(await readEra()).toMatchObject({
                supplementDelivery: {
                  status: 'PENDING',
                  head: { id: first.id, attempts: 0 },
                },
              });
              const restarted = new NationalClearinghouseConnectorService(
                db,
                app.get(BatchSubmissionService),
              );
              for (let i = 0; i < 4; i++)
                await restarted.deliverSupplementResults();
              expect(await readEra()).toMatchObject({
                supplementDelivery: {
                  status: 'DELIVERED',
                  head: null,
                  total: 4,
                },
              });
              await retry(expected).expect(409);
              expect(
                await deliveries.count({
                  where: {
                    supplementId: extra.requestId,
                    deliveredAt: { not: null },
                  },
                }),
              ).toBe(4);
              const appeals = responseBody<
                {
                  supplement?: {
                    results: {
                      action: string;
                      sequence: number;
                      amount: string;
                    }[];
                  };
                }[]
              >(
                await remote
                  .get('/payer/appeals')
                  .auth(payerToken, { type: 'bearer' })
                  .expect(200),
              );
              expect(
                appeals[0].supplement?.results.map((r) => [
                  r.sequence,
                  r.action,
                  Money.toDbString(r.amount),
                ]),
              ).toEqual([
                [1, 'MATCHED', '50.000'],
                [2, 'REVERSED', '50.000'],
                [3, 'MATCHED', '50.000'],
                [4, 'REFUNDED', '10.001'],
              ]);
              expect(await eligibility()).toMatchObject({
                coverage: { usedAmount: '150.000', reservedAmount: '0.000' },
              });
              return;
            }
            if (initialDecision !== 'APPROVED') {
              const wasRejected = initialDecision === 'REJECTED';
              const balance = wasRejected ? '150.000' : '50.000';
              const appeal = (data: Record<string, unknown>) =>
                localPost(claim.id + '/clearinghouse/appeal', data);
              const firstRequest = {
                requestId: randomUUID(),
                justification: 'Clinical evidence for underpaid service',
                disputedAmount: balance,
              };
              const checkAvailable = async (amount: string | null) => {
                const res = await request(app.getHttpServer())
                  .get('/insurance/claims')
                  .auth(adminToken, { type: 'bearer' })
                  .query({ providerId: payerAId })
                  .expect(200);
                expect(
                  responseBody<{ id: number; claims: unknown[] }[]>(res).find(
                    (row) => row.id === invoice.id,
                  )?.claims,
                ).toEqual([
                  expect.objectContaining({
                    id: claim.id,
                    nationalAppealAvailableAmount: amount,
                  }),
                ]);
              };
              await checkAvailable(balance);
              await appeal({
                ...firstRequest,
                disputedAmount: wasRejected ? '150.001' : '50.001',
              }).expect(400);
              const loseRegistrationResponse = (
                input: Record<string, unknown>,
              ) =>
                loseResponse('appeals', async () => appeal(input).expect(400));
              if (wasRejected) {
                const lostId = await loseRegistrationResponse(firstRequest);
                const pending = () =>
                  db.nationalClaimAppeal.findUniqueOrThrow({
                    where: { requestId: firstRequest.requestId },
                  });
                expect(await pending()).toMatchObject({
                  status: 'SENDING',
                  attempts: 1,
                  leaseUntil: null,
                });
                const until = Date.now() + 30000;
                while (
                  (await pending()).status === 'SENDING' &&
                  Date.now() < until
                )
                  await new Promise((resolve) => setTimeout(resolve, 250));
                expect(await pending()).toMatchObject({
                  status: 'SUBMITTED',
                  remoteId: lostId,
                  attempts: 2,
                  leaseUntil: null,
                });
              }
              const firstAppeal = responseBody<{
                remoteAppeal: { id: number };
              }>(await appeal(firstRequest).expect(201));
              await checkAvailable(null);
              await localPost('batches/' + batch.id + '/gateway-fee', {
                requestId: randomUUID(),
                confirmed: true,
                flatFeePerClaim: '2.250',
                feeRate: '0',
              }).expect(409);
              await localPost('claims/' + claim.id + '/deny', {
                denialCode: 'CO-16',
                denialReason: 'Manual override during appeal',
              }).expect(400);
              await appeal(firstRequest)
                .expect(201)
                .expect(({ body }) =>
                  expect(body).toMatchObject({
                    alreadyProcessed: true,
                    remoteAppeal: firstAppeal.remoteAppeal,
                  }),
                );
              await appeal({
                ...firstRequest,
                disputedAmount: '49.999',
              }).expect(409);
              await appeal({ ...firstRequest, requestId: randomUUID() }).expect(
                409,
              );
              await payerPost(path + 'settle', {
                bankTransferRef: 'PENDING-' + randomUUID(),
                paymentChannel: 'RTGS',
                valueDate: new Date().toISOString().slice(0, 10),
              }).expect(409);
              const decide = (
                id: number,
                decision: string,
                approvedDeltaAmount: string,
              ) =>
                payerPost('appeals/' + id + '/decision', {
                  decision,
                  approvedDeltaAmount,
                  decisionReason: 'Validated supporting records',
                });
              await decide(
                firstAppeal.remoteAppeal.id,
                'PARTIALLY_APPROVED',
                wasRejected ? '130.001' : '30.001',
              ).expect(201);
              expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_DECIDED',
                lastHttpStatus: 503,
              });
              expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_DECIDED',
                lastHttpStatus: 200,
                attemptCount: 2,
              });
              const readBatch = () =>
                db.claimBatch.findUniqueOrThrow({
                  where: { id: batch.id },
                  include: {
                    eraTransaction: { include: { lineItems: true } },
                    claims: true,
                  },
                });
              const after = await readBatch();
              expect(Money.toDbString(after.approvedAmount)).toBe(
                wasRejected ? '0.000' : '100.000',
              );
              expect(Money.toDbString(after.eraTransaction!.totalPaid)).toBe(
                '130.001',
              );
              expect(
                Money.toDbString(after.eraTransaction!.totalAdjustments),
              ).toBe('19.999');
              expect(after.eraTransaction!.lineItems[0].status).toBe(
                'UNDERPAID',
              );
              expect(Money.toDbString(after.claims[0].paidAmount ?? 0)).toBe(
                '0.000',
              );
              await checkAvailable('19.999');
              const secondRequest = {
                requestId: randomUUID(),
                justification: 'Request second review of remainder',
              };
              const deniedId = await loseRegistrationResponse(secondRequest);
              await decide(deniedId, 'REJECTED', '0.000').expect(201);
              expect((await peer.dispatch()).rows.at(-1)).toMatchObject({
                eventType: 'CLAIM_APPEAL_DECIDED',
                lastHttpStatus: 200,
              });
              expect(
                await db.nationalClaimAppeal.findUniqueOrThrow({
                  where: { requestId: secondRequest.requestId },
                }),
              ).toMatchObject({
                remoteId: deniedId,
                attempts: 1,
                status: 'REJECTED',
                leaseUntil: null,
              });
              await appeal(secondRequest)
                .expect(201)
                .expect(({ body }) =>
                  expect(body).toMatchObject({
                    alreadyProcessed: true,
                    remoteAppeal: { id: deniedId, status: 'REJECTED' },
                  }),
                );
              await checkAvailable('19.999');
              expect(
                Money.toDbString((await readBatch()).eraTransaction!.totalPaid),
              ).toBe('130.001');
              const next = responseBody<{ remoteAppeal: { id: number } }>(
                await appeal({
                  requestId: randomUUID(),
                  justification: 'Reconsider the remaining balance',
                }).expect(201),
              );
              expect(next.remoteAppeal.id).not.toBe(
                firstAppeal.remoteAppeal.id,
              );
              await decide(next.remoteAppeal.id, 'APPROVED', '19.999').expect(
                201,
              );
              if (initialDecision === 'PARTIALLY_APPROVED') {
                peer.deferAppealOnce();
                earlyTransfer = await settle();
                const outOfOrder = await peer.dispatch();
                expect(outOfOrder.rows.slice(-2)).toMatchObject([
                  { eventType: 'CLAIM_APPEAL_DECIDED', lastHttpStatus: 503 },
                  { eventType: 'CLAIM_BATCH_SETTLED', lastHttpStatus: 503 },
                ]);
                expect(
                  await db.nationalSettlementReceipt.findUnique({
                    where: { batchId: batch.id },
                  }),
                ).toBeNull();
                earlyDispatch = await peer.dispatch();
              }
              expect(
                earlyDispatch
                  ? earlyDispatch.rows.at(-2)
                  : (await peer.dispatch()).rows.at(-1),
              ).toMatchObject({
                eventType: 'CLAIM_APPEAL_DECIDED',
                lastHttpStatus: 200,
              });
              const finalBatch = await readBatch();
              expect(finalBatch.eraTransaction!.lineItems[0]).toMatchObject({
                status: 'MATCHED',
                receiptId: null,
              });
              expect(
                Money.toDbString(finalBatch.eraTransaction!.totalAdjustments),
              ).toBe('0.000');
              expect(
                await db.nationalClaimAppeal.count({
                  where: { claimId: claim.id, decidedAt: { not: null } },
                }),
              ).toBe(3);
              await checkAvailable(null);
              await appeal(firstRequest)
                .expect(201)
                .expect(({ body }) =>
                  expect(body).toMatchObject({ alreadyProcessed: true }),
                );
              await appeal({ ...firstRequest, requestId: randomUUID() }).expect(
                409,
              );
            }
            expect(await eligibility()).toMatchObject({
              coverage: {
                reservedAmount: multi ? '5.000' : '0.000',
                usedAmount: '150.000',
                remainingAmount: multi ? '345.000' : '350.000',
              },
            });
            const closed = await db.claimBatch.findUniqueOrThrow({
              where: { id: batch.id },
            });
            expect(closed.status).toBe('CLOSED');
            const era = await db.eRATransaction.findUniqueOrThrow({
              where: { id: closed.eraTransactionId! },
            });
            expect(Money.toDbString(era.totalPaid)).toBe('150.000');
            await localPost('claims/' + claim.id + '/payment', {
              requestId: randomUUID(),
              paidAmount: '150.000',
            }).expect(400);
            await localPost('era/' + era.id + '/post', {
              requestId: randomUUID(),
              confirmed: true,
              bankReference: 'UNCONFIRMED-' + randomUUID(),
            }).expect(409);
            const transfer = earlyTransfer ?? (await settle());
            expect(Money.toDbString(transfer.netPayableAmount)).toBe('147.750');
            const restart = initialDecision === 'APPROVED';
            const first =
              earlyDispatch ??
              (restart
                ? await peer.interruptSettlement()
                : await peer.dispatch());
            expect(first.rows.at(-1)).toMatchObject({
              eventType: 'CLAIM_BATCH_SETTLED',
              status: 'RETRY_SCHEDULED',
              lastHttpStatus: 503,
            });
            const readReceipt = () =>
              db.nationalSettlementReceipt.findUniqueOrThrow({
                where: { batchId: batch.id },
              });
            const original = await readReceipt();
            expect(original).toMatchObject({
              status: 'LINKED',
              bankReference,
              disbursementNumber: transfer.disbursementNumber,
            });
            expect(Money.toDbString(original.netAmount)).toBe('147.750');
            const retried = restart
              ? await peer.awaitAutomaticDelivery()
              : await peer.dispatch();
            expect(retried.rows.at(-1)).toMatchObject({
              deliveryId: original.deliveryId,
              status: 'DELIVERED',
              attemptCount: earlyTransfer ? 3 : 2,
              lastHttpStatus: 200,
            });
            expect(await readReceipt()).toEqual(original);
            const correction = {
              correctionNumber: randomUUID(),
              reason: 'Verified corrected bank fee',
              evidenceRef: 'ADVICE-TEST',
              clearingFeeAmount: '2.249',
              netPayableAmount: '147.751',
            };
            const issued = await payerPost(
              path + 'settlement-corrections',
              correction,
            ).expect(201);
            const notice = responseBody<{ deliveryId: string }>(issued);
            await payerPost(path + 'settlement-corrections', correction)
              .expect(201)
              .expect(({ body }) =>
                expect(body).toMatchObject({
                  alreadyProcessed: true,
                  deliveryId: notice.deliveryId,
                }),
              );
            expect(await peer.dispatch()).toMatchObject({ delivered: 1 });
            const [change] = await db.nationalSettlementCorrection.findMany({
              where: { batchId: batch.id },
            });
            expect(change).toMatchObject({
              deliveryId: notice.deliveryId,
              correctionNumber: correction.correctionNumber,
            });
            expect((await readReceipt()).status).toBe('DISCREPANCY');
            const reviewer = await auth.createTestUser(
              'partner-reviewer',
              'synthetic',
              { hospitalId, permissions: ['insurance:manage'] },
            );
            const reviewRoute = 'batches/' + batch.id + '/settlement-review';
            const referral = {
              action: 'ESCALATE',
              correctionId: change.id,
              previousId: 0,
              requestId: randomUUID(),
              note: 'Independent bank evidence',
              confirmed: true,
            };
            const escalated = responseBody<{ id: number }>(
              await localPost(reviewRoute, referral).expect(201),
            );
            const decision = {
              ...referral,
              action: 'APPLY_CORRECTION',
              previousId: escalated.id,
              requestId: randomUUID(),
            };
            await localPost(reviewRoute, decision).expect(403);
            await localPost(reviewRoute, decision, reviewer.accessToken).expect(
              409,
            );
            await seedBanks();
            const bank = responseBody<{ id: number }[]>(
              await localPost('bank-statements/import', {
                requestId: randomUUID(),
                bankAccountId,
                lines: [
                  {
                    bankReference,
                    direction: 'CREDIT',
                    amount: correction.netPayableAmount,
                  },
                ],
              }).expect(201),
            );
            const approved = responseBody<{ id: number }>(
              await localPost(
                reviewRoute,
                decision,
                reviewer.accessToken,
              ).expect(201),
            );
            const accrued = responseBody<{ id: number }>(
              await localPost('batches/' + batch.id + '/gateway-fee', {
                requestId: randomUUID(),
                flatFeePerClaim: correction.clearingFeeAmount,
                feeRate: '0',
                confirmed: true,
              }).expect(201),
            );
            const reconcile = () =>
              localPost(
                'bank-statements/' + bank[0].id + '/reconcile',
                match,
              ).expect(201);
            const match = {
              requestId: randomUUID(),
              targetType: 'ERA',
              targetId: era.id,
              confirmed: true,
            };
            await Promise.all([reconcile(), reconcile()]);
            const fee = await db.gatewayClearingFeeEntry.findUniqueOrThrow({
              where: { id: accrued.id },
            });
            const journal = await db.accountingEntry.findUniqueOrThrow({
              where: { id: fee.settlementEntryId! },
              include: { lines: { include: { account: true } } },
            });
            expect(
              journal.lines
                .map((l) => [
                  l.account.code,
                  Money.toDbString(l.debit),
                  Money.toDbString(l.credit),
                ])
                .sort(),
            ).toEqual([
              ['101100', '147.751', '0.000'],
              ['120900', '0.000', '150.000'],
              ['200700', '2.249', '0.000'],
            ]);
            expect(
              await db.claimReceipt.count({
                where: { hospitalId, claimId: claim.id },
              }),
            ).toBe(1);
            const connector = app.get(NationalClearinghouseConnectorService);
            if (initialDecision === 'REJECTED') {
              // Simulate a lost ACK after a successful remote write and an exhausted local queue.
              await connector.deliverSettlementResults();
              const expired = new Date(Date.now() - 1000);
              await db.settlementResultDelivery.update({
                where: { reviewId: approved.id, deliveredAt: { not: null } },
                data: {
                  deliveredAt: null,
                  attempts: 5,
                  nextAttemptAt: expired,
                },
              });
              await connector.deliverSettlementResults();
              expect(
                await db.settlementResultDelivery.findUniqueOrThrow({
                  where: { reviewId: approved.id },
                }),
              ).toMatchObject({ attempts: 5, deliveredAt: null });
              const retryResult = (id: number) =>
                localPost(
                  'batches/' +
                    id +
                    '/settlement-results/' +
                    approved.id +
                    '/retry',
                  {
                    confirmed: true,
                    expectedNextAttemptAt: expired.toISOString(),
                  },
                );
              await retryResult(batch.id + 1).expect(409);
              const retries = await Promise.all([
                retryResult(batch.id),
                retryResult(batch.id),
              ]);
              expect(retries.map((r) => r.status).sort()).toEqual([201, 409]);
              expect(
                await db.auditLog.count({
                  where: {
                    hospitalId,
                    entity: 'ClaimBatch',
                    entityId: batch.id,
                    action: 'REQUEUE_SETTLEMENT_RESULT',
                  },
                }),
              ).toBe(1);
            }
            await connector.deliverSettlementResults();
            await connector.deliverSettlementResults();
            expect(
              (
                await db.settlementResultDelivery.findUniqueOrThrow({
                  where: { reviewId: approved.id },
                })
              ).deliveredAt,
            ).toBeInstanceOf(Date);
            const poll = await remote
              .get('/payer/events/poll')
              .auth(payerToken, { type: 'bearer' })
              .expect(200);
            const events = responseBody<{
              events: {
                eventType: string;
                deliveryId: string;
                payload: Record<string, unknown>;
              }[];
            }>(poll).events.filter(
              (e) => e.eventType === 'SETTLEMENT_REVIEW_RESULT',
            );
            expect(events).toHaveLength(1);
            expect(events[0].payload).toMatchObject({
              requestId: decision.requestId,
              decision: decision.action,
              noticeDeliveryId: notice.deliveryId,
              reviewId: approved.id,
            });
            const ack = () =>
              payerPost('events/' + events[0].deliveryId + '/ack', {}).expect(
                201,
              );
            const confirmations = await Promise.all([ack(), ack()]);
            expect(
              confirmations
                .map(
                  (r) =>
                    responseBody<{ alreadyAcknowledged: boolean }>(r)
                      .alreadyAcknowledged,
                )
                .sort(),
            ).toEqual([false, true]);
            expect(
              responseBody<{ alreadyAcknowledged: boolean }>(await ack())
                .alreadyAcknowledged,
            ).toBe(true);
          },
        );
      },
      180000,
    );
  }

  async function prepareInsuredInvoice() {
    const uniqueSuffix = Date.now() + 900;

    const payerARes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'التأمين الطبي الليبي (أ)',
        code: `INS-FHIR-A-${uniqueSuffix}`,
      })
      .expect(201);
    const payerAId = responseBody<{ id: number }>(payerARes).id;

    const policyRes = await request(app.getHttpServer())
      .post(`/insurance/providers/${payerAId}/policies`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'وثيقة FHIR القياسية',
        policyNumber: `POL-FHIR-${uniqueSuffix}`,
        startDate: '2020-01-01T00:00:00.000Z',
        endDate: '2099-12-31T00:00:00.000Z',
        patientCopayRate: 0,
        maxCoverageAmount: 5000,
      })
      .expect(201);
    const policyId = responseBody<{ id: number }>(policyRes).id;

    const patient = await db.patient.create({
      data: {
        hospitalId,
        mrn: `MRN-FHIR-${uniqueSuffix}`,
        fullName: 'محمود الهوني',
        gender: 'MALE',
        dateOfBirth: new Date('1988-04-20T00:00:00.000Z'),
        insurancePolicyId: policyId,
        insuranceMemberId: `MEM-FHIR-${uniqueSuffix}`,
      },
    });
    const svcCat = await db.serviceCategory.create({
      data: { hospitalId, name: 'قلب', code: `CAT-FHIR-${uniqueSuffix}` },
    });
    const svcItem = await db.serviceItem.create({
      data: {
        hospitalId,
        categoryId: svcCat.id,
        code: `SRV-FHIR-${uniqueSuffix}`,
        name: 'تخطيط قلب',
        type: 'CONSULTATION',
        defaultPrice: '150.000',
        isActive: true,
        isBillable: true,
      },
    });
    const diagCode = `I20.${String(uniqueSuffix).slice(-2)}`;
    const diag = await db.diagnosisCode.upsert({
      where: { code: diagCode },
      update: {},
      create: {
        code: diagCode,
        nameEn: 'Angina pectoris',
        icd10Code: 'I20.9',
      },
    });
    const encounter = await db.encounter.create({
      data: {
        hospitalId,
        patientId: patient.id,
        type: 'OPD',
        status: 'OPEN',
      },
    });
    await db.encounterDiagnosis.create({
      data: {
        encounterId: encounter.id,
        diagnosisCodeId: diag.id,
        type: 'PRIMARY',
      },
    });

    const invoice = await db.invoice.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '150.000',
        patientShare: '0.000',
        insuranceShare: '150.000',
        insuranceProviderId: payerAId,
        claimStatus: 'PENDING',
      },
    });
    await db.encounterCharge.create({
      data: {
        hospitalId,
        encounterId: encounter.id,
        serviceItemId: svcItem.id,
        sourceType: 'MANUAL',
        quantity: 1,
        unitPrice: '150.000',
        totalAmount: '150.000',
        invoiceId: invoice.id,
      },
    });
    await accountingService.recordInvoiceEntry({
      hospitalId,
      invoiceId: invoice.id,
      userId: adminUserId,
    });
    return { uniqueSuffix, payerAId, invoice, patient, svcItem, policyId };
  }

  async function prepareClaimBatch(invoiceId: number, providerId: number) {
    const clmRes = await request(app.getHttpServer())
      .post('/rcm/claims/claims')
      .auth(adminToken, { type: 'bearer' })
      .send({ invoiceId })
      .expect(201);
    const claim = responseBody<{ id: number }>(clmRes);
    await request(app.getHttpServer())
      .post(`/rcm/claims/claims/${claim.id}/scrub`)
      .auth(adminToken, { type: 'bearer' })
      .expect(201);

    const batchRes = await request(app.getHttpServer())
      .post('/rcm/claims/batches')
      .auth(adminToken, { type: 'bearer' })
      .send({ providerId })
      .expect(201);
    const batch = responseBody<{ id: number }>(batchRes);

    return { claim, batch };
  }

  async function verifySettlement(
    correcting: boolean,
    prepareOffset?: 'CREDIT_NOTE' | 'DEBIT_NOTE',
    reuseBanks = false,
    loadFixture = false,
  ) {
    const { uniqueSuffix, payerAId, invoice } = await prepareInsuredInvoice();
    const { claim, batch } = await prepareClaimBatch(invoice.id, payerAId);
    const payerBRes = await request(app.getHttpServer())
      .post('/insurance/providers')
      .auth(adminToken, { type: 'bearer' })
      .send({
        name: 'المتحدة للتأمين (ب)',
        code: `INS-FHIR-B-${uniqueSuffix}`,
      })
      .expect(201);
    const payerBId = responseBody<{ id: number }>(payerBRes).id;

    // Non-HTTPS webhookUrl must be rejected (400)
    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/profiles')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: payerAId,
        webhookUrl: 'http://insecure.payer-a.ly/webhook',
      })
      .expect(400);

    const profileARes = await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/profiles')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: payerAId,
        webhookUrl: 'https://api.payer-a.ly/fhir/webhooks',
        mtlsSubjectDn: 'CN=payer-a.saraya-health.ly,O=PayerA',
      })
      .expect(201);
    const profileA = responseBody<{
      id: number;
      clientId: string;
      apiKey: string;
      webhookSigningSecret: string;
      mtlsSubjectDn: string;
    }>(profileARes);
    expect(profileA.clientId).toContain('payer_client_');
    expect(profileA.apiKey).toContain('sry_payer_');
    expect(profileA.webhookSigningSecret).toHaveLength(64);

    const profileBRes = await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/profiles')
      .auth(adminToken, { type: 'bearer' })
      .send({
        providerId: payerBId,
        webhookUrl: 'https://api.payer-b.ly/fhir/webhooks',
      })
      .expect(201);
    const profileB = responseBody<{
      id: number;
      clientId: string;
      apiKey: string;
      webhookSigningSecret: string;
    }>(profileBRes);

    // Listing profiles redacts full signing secret and hides raw apiKey
    const listProfilesRes = await request(app.getHttpServer())
      .get('/rcm/claims/payer-gateway/profiles')
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    const listedA = (
      listProfilesRes.body as Array<Record<string, unknown>>
    ).find((p) => p.id === profileA.id);
    expect(listedA).toBeDefined();
    expect(listedA?.apiKey).toBeUndefined();
    expect(String(listedA?.signingSecretHint)).toBe(
      `...${profileA.webhookSigningSecret.slice(-4)}`,
    );

    // Cannot export FHIR bundle while batch is still OPEN (400)
    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/fhir-bundle`)
      .auth(adminToken, { type: 'bearer' })
      .send({ requestId: randomUUID() })
      .expect(400);

    await request(app.getHttpServer())
      .post(`/rcm/claims/batches/${batch.id}/submit`)
      .auth(adminToken, { type: 'bearer' })
      .send({ requestId: randomUUID(), channel: 'LOCAL_CLEARINGHOUSE' })
      .expect(201);

    // 1. Export HMAC-Signed FHIR R4 Bundle with idempotent replay
    const exportReqId = randomUUID();
    const [expA, expB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/fhir-bundle`)
        .auth(adminToken, { type: 'bearer' })
        .send({ requestId: exportReqId }),
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/fhir-bundle`)
        .auth(adminToken, { type: 'bearer' })
        .send({ requestId: exportReqId }),
    ]);
    expect([expA.status, expB.status]).toEqual([201, 201]);

    const outboundEvent = responseBody<{
      id: number;
      direction: string;
      fhirResourceType: string;
      hmacSignature: string;
      fhirPayload: { resourceType: string; entry: unknown[] };
    }>(expA);
    expect(outboundEvent.direction).toBe('OUTBOUND');
    expect(outboundEvent.fhirResourceType).toBe('Bundle');
    expect(outboundEvent.hmacSignature).toMatch(/^sha256=[\da-f]{64}$/);
    expect(outboundEvent.fhirPayload.resourceType).toBe('Bundle');
    expect(outboundEvent.fhirPayload.entry).toHaveLength(3);

    // 2. Inbound Signed FHIR R4 ClaimResponse Webhook
    const fhirClaimResponse = {
      resourceType: 'ClaimResponse' as const,
      batchId: batch.id,
      decisions: [
        {
          claimId: claim.id,
          approvedAmount: '140.000',
          adjustmentReason: 'تسوية FHIR آلية',
        },
      ],
    };
    const payloadSha256 = createHash('sha256')
      .update(JSON.stringify(fhirClaimResponse), 'utf8')
      .digest('hex');

    const signWebhook = (
      secret: string,
      ts: string,
      delivId: string,
      hash = payloadSha256,
    ) =>
      `sha256=${createHmac('sha256', secret)
        .update(`${ts}.${delivId.toLowerCase()}.${hash}`, 'utf8')
        .digest('hex')}`;

    const nowIso = new Date().toISOString();
    const deliveryId = randomUUID();
    const validSignatureA = signWebhook(
      profileA.webhookSigningSecret,
      nowIso,
      deliveryId,
    );

    // Tampered HMAC signature -> 401
    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(adminToken, { type: 'bearer' })
      .send({
        clientId: profileA.clientId,
        apiKey: profileA.apiKey,
        deliveryId: randomUUID(),
        timestamp: nowIso,
        signature: `sha256=${'f'.repeat(64)}`,
        mtlsClientSubjectDn: profileA.mtlsSubjectDn,
        fhirClaimResponse,
      })
      .expect(401);

    // Mismatched mTLS certificate Subject DN -> 403
    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(adminToken, { type: 'bearer' })
      .send({
        clientId: profileA.clientId,
        apiKey: profileA.apiKey,
        deliveryId,
        timestamp: nowIso,
        signature: validSignatureA,
        mtlsClientSubjectDn: 'CN=wrong-cert.payer.ly',
        fhirClaimResponse,
      })
      .expect(403);

    // Cross-Payer Isolation (Payer B signed credentials trying to adjudicate Payer A's batch) -> 403
    const crossDeliveryId = randomUUID();
    const validSignatureB = signWebhook(
      profileB.webhookSigningSecret,
      nowIso,
      crossDeliveryId,
    );
    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(adminToken, { type: 'bearer' })
      .send({
        clientId: profileB.clientId,
        apiKey: profileB.apiKey,
        deliveryId: crossDeliveryId,
        timestamp: nowIso,
        signature: validSignatureB,
        fhirClaimResponse,
      })
      .expect(403);

    // Cross-Tenant Isolation -> 404
    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(otherToken, { type: 'bearer' })
      .send({
        clientId: profileA.clientId,
        apiKey: profileA.apiKey,
        deliveryId,
        timestamp: nowIso,
        signature: validSignatureA,
        mtlsClientSubjectDn: profileA.mtlsSubjectDn,
        fhirClaimResponse,
      })
      .expect(404);

    // Valid Payer A webhook -> 201 + idempotent replay -> 201
    const whRes1 = await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(adminToken, { type: 'bearer' })
      .send({
        clientId: profileA.clientId,
        apiKey: profileA.apiKey,
        deliveryId,
        timestamp: nowIso,
        signature: validSignatureA,
        mtlsClientSubjectDn: profileA.mtlsSubjectDn,
        fhirClaimResponse,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/rcm/claims/payer-gateway/webhooks/claim-response')
      .auth(adminToken, { type: 'bearer' })
      .send({
        clientId: profileA.clientId,
        apiKey: profileA.apiKey,
        deliveryId,
        timestamp: nowIso,
        signature: validSignatureA,
        mtlsClientSubjectDn: profileA.mtlsSubjectDn,
        fhirClaimResponse,
      })
      .expect(201);

    const whBody = responseBody<{
      webhookEvent: { id: number; direction: string; status: string };
      adjudication: {
        status: string;
        approvedAmount: string;
        eraTransaction: { eraNumber: string };
      };
    }>(whRes1);
    expect(whBody.webhookEvent.direction).toBe('INBOUND');
    expect(whBody.webhookEvent.status).toBe('VERIFIED');
    expect(whBody.adjudication.status).toBe('CLOSED');
    expect(whBody.adjudication.approvedAmount).toBe('140.000');
    expect(whBody.adjudication.eraTransaction.eraNumber).toBe(
      `ERA-CLH-${batch.id}`,
    );

    const settledBatch = await db.claimBatch.findUniqueOrThrow({
      where: { id: batch.id },
    });
    const netTransfer = {
      externalBatchId: settledBatch.batchNumber,
      disbursementNumber: `STL-${randomUUID()}`,
      bankTransferRef: `REF-${randomUUID()}`,
      valueDate: new Date().toISOString(),
      grossApprovedAmount: '140.000',
      clearingFeeAmount: '1.125',
      netPayableAmount: '138.875',
      currency: 'LYD',
    };
    await db.eRATransaction.update({
      where: { id: settledBatch.eraTransactionId! },
      data: { bankReference: correcting ? null : 'ERRONEOUS-REF' },
    });
    const originalDeliveryId = randomUUID();
    const original = correcting
      ? {
          ...netTransfer,
          grossApprovedAmount: '140.001',
          clearingFeeAmount: '1.127',
          netPayableAmount: '138.874',
        }
      : netTransfer;
    const replayOriginal = () =>
      receiveNationalSettlement(db, originalDeliveryId, original);
    await expect(replayOriginal()).resolves.toMatchObject({
      status: 'DISCREPANCY',
    });
    const decision = correcting ? 'APPLY_CORRECTION' : 'LINK_REFERENCE';
    let correctionId: number | undefined;
    const notice = {
      ...netTransfer,
      eventType: 'CLAIM_BATCH_SETTLEMENT_CORRECTED',
      originalDeliveryId,
      correctionNumber: randomUUID(),
      reason: 'Verified fee statement',
      evidenceRef: 'BANK-ADVICE-1',
    };
    const noticeDelivery = randomUUID();
    const correct = () =>
      receiveSettlementCorrection(db, noticeDelivery, notice);
    if (correcting) {
      await expect(
        receiveSettlementCorrection(db, noticeDelivery, {
          ...notice,
          netPayableAmount: '138.874',
        }),
      ).rejects.toThrow();
      await expect(
        receiveSettlementCorrection(db, noticeDelivery, {
          ...notice,
          originalDeliveryId: randomUUID(),
        }),
      ).rejects.toThrow();
      const previousSecret = process.env.CLEARINGHOUSE_HMAC_SECRET;
      const secret = randomUUID();
      const stamp = new Date().toISOString();
      const sha = createHash('sha256')
        .update(JSON.stringify(notice))
        .digest('hex');
      const signature =
        'sha256=' +
        createHmac('sha256', secret)
          .update([stamp, noticeDelivery, sha].join('.'))
          .digest('hex');
      const deliver = (event: string, sig: string) =>
        request(app.getHttpServer())
          .post('/webhooks/clearinghouse/inbound')
          .set('X-Saraya-Delivery-Id', noticeDelivery)
          .set('X-Saraya-Timestamp', stamp)
          .set('X-Saraya-Event-Type', event)
          .set('X-Saraya-Signature', sig)
          .send(notice);
      process.env.CLEARINGHOUSE_HMAC_SECRET = secret;
      let received: Array<{ alreadyProcessed: boolean; correctionId: number }>;
      try {
        await deliver(notice.eventType, 'sha256=' + '0'.repeat(64)).expect(401);
        await deliver('CLAIM_BATCH_SETTLED', signature).expect(400);
        const send = async () =>
          responseBody<{ alreadyProcessed: boolean; correctionId: number }>(
            await deliver(notice.eventType, signature).expect(200),
          );
        received = await Promise.all([send(), send()]);
      } finally {
        if (previousSecret === undefined)
          delete process.env.CLEARINGHOUSE_HMAC_SECRET;
        else process.env.CLEARINGHOUSE_HMAC_SECRET = previousSecret;
      }
      expect(received.filter((x) => x.alreadyProcessed)).toHaveLength(1);
      correctionId = received[0].correctionId;
      await expect(
        receiveSettlementCorrection(db, noticeDelivery, {
          ...notice,
          evidenceRef: 'CHANGED',
        }),
      ).rejects.toThrow();
      await expect(
        db.nationalSettlementCorrection.delete({ where: { id: correctionId } }),
      ).rejects.toThrow();
      await expect(
        db.nationalSettlementReceipt.update({
          where: { batchId: batch.id },
          data: { status: 'LINKED' },
        }),
      ).rejects.toThrow();
    }
    const reviewer = await auth.createTestUser(
      `national-reviewer-${uniqueSuffix}`,
      'synthetic',
      { hospitalId, permissions: ['insurance:manage'] },
    );
    const review = (
      token: string,
      action: string,
      previousId: number,
      requestId = randomUUID(),
    ) =>
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/settlement-review`)
        .auth(token, { type: 'bearer' })
        .send({
          action,
          correctionId,
          previousId,
          requestId,
          note: 'Verified transfer evidence',
          confirmed: true,
        });
    await review(otherToken, 'ESCALATE', 0).expect(404);
    const escalationId = randomUUID();
    const escalated = responseBody<{ id: number }>(
      await review(adminToken, 'ESCALATE', 0, escalationId).expect(201),
    );
    await review(adminToken, 'ESCALATE', 0, escalationId).expect(201);
    await review(adminToken, 'ESCALATE', 0).expect(409);
    await review(adminToken, decision, escalated.id).expect(403);
    await review(reviewer.accessToken, decision, escalated.id).expect(409);
    const returned = responseBody<{ id: number }>(
      await review(reviewer.accessToken, 'RETURN', escalated.id).expect(201),
    );
    const reopened = responseBody<{ id: number }>(
      await review(adminToken, 'ESCALATE', returned.id).expect(201),
    );
    await request(app.getHttpServer())
      .post(`/rcm/claims/era/${settledBatch.eraTransactionId}/post`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        confirmed: true,
        bankReference: netTransfer.bankTransferRef,
      })
      .expect(409);
    expect(
      await db.eRATransaction.findUniqueOrThrow({
        where: { id: settledBatch.eraTransactionId! },
      }),
    ).toMatchObject({ status: 'PROCESSING', postingRequestKey: null });

    const accrue = (flatFeePerClaim: string) =>
      request(app.getHttpServer())
        .post(`/rcm/claims/batches/${batch.id}/gateway-fee`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          flatFeePerClaim,
          feeRate: '0',
          confirmed: true,
        });
    await accrue('1.126').expect(409);
    if (!reuseBanks) await seedBanks();
    const imported = await request(app.getHttpServer())
      .post('/rcm/claims/bank-statements/import')
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankAccountId,
        lines: [
          {
            bankReference: netTransfer.bankTransferRef,
            direction: 'CREDIT',
            amount: '138.875',
          },
          {
            bankReference: 'GROSS-' + randomUUID(),
            direction: 'CREDIT',
            amount: '140.000',
          },
        ],
      })
      .expect(201);
    const lines =
      responseBody<Array<{ id: number; bankReference: string }>>(imported);
    const line = lines.find(
      (l) => l.bankReference === netTransfer.bankTransferRef.toUpperCase(),
    )!;
    const approvalId = randomUUID();
    const approve = () =>
      review(reviewer.accessToken, decision, reopened.id, approvalId).expect(
        201,
      );
    const [first, second] = await Promise.all([approve(), approve()]);
    expect(first.body).toEqual(second.body);
    if (correcting) {
      await expect(replayOriginal()).resolves.toMatchObject({
        alreadyProcessed: true,
        status: 'LINKED',
      });
      await expect(correct()).resolves.toMatchObject({
        alreadyProcessed: true,
        status: 'LINKED',
      });
      const active = await db.nationalSettlementReceipt.findUniqueOrThrow({
        where: { batchId: batch.id },
      });
      expect(Money.toDbString(active.netAmount)).toBe('138.875');
      await expect(
        receiveNationalSettlement(db, originalDeliveryId, netTransfer),
      ).rejects.toThrow();
    }
    expect(
      await db.nationalSettlementReview.count({ where: { batchId: batch.id } }),
    ).toBe(4);
    await expect(
      db.nationalSettlementReview.delete({ where: { id: reopened.id } }),
    ).rejects.toThrow();
    expect(
      await db.eRATransaction.findUniqueOrThrow({
        where: { id: settledBatch.eraTransactionId! },
      }),
    ).toMatchObject({
      bankReference: netTransfer.bankTransferRef.toUpperCase(),
      status: 'PROCESSING',
    });
    await accrue('1.126').expect(409);
    const matchKey = randomUUID();
    const match = (id: number) =>
      request(app.getHttpServer())
        .post(`/rcm/claims/bank-statements/${id}/reconcile`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: matchKey,
          confirmed: true,
          targetType: 'ERA',
          targetId: settledBatch.eraTransactionId,
        });
    await match(lines.find((l) => l.id !== line.id)!.id).expect(400);
    await match(line.id).expect(409);
    const fee = responseBody<{ id: number }>(await accrue('1.125').expect(201));
    const separate = () =>
      request(app.getHttpServer())
        .post(`/rcm/claims/gateway-fees/${fee.id}/settle`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          bankReference: 'OTHER-' + randomUUID(),
          confirmed: true,
        });
    await separate().expect(409);
    const matches = await Promise.all([match(line.id), match(line.id)]);
    for (const result of matches) {
      expect(result.status).toBe(201);
      expect(responseBody<{ status: string }>(result).status).toBe('MATCHED');
    }
    await separate().expect(409);
    const paidFee = await db.gatewayClearingFeeEntry.findUniqueOrThrow({
      where: { id: fee.id },
    });
    expect(paidFee.status).toBe('SETTLED');
    const journal = await db.accountingEntry.findUniqueOrThrow({
      where: { id: paidFee.settlementEntryId! },
      include: { lines: { include: { account: true } } },
    });
    expect(
      journal.lines
        .map((l) => [l.account.code, l.debit.toFixed(3), l.credit.toFixed(3)])
        .sort(),
    ).toEqual([
      ['101100', '138.875', '0.000'],
      ['120900', '0.000', '140.000'],
      ['200700', '1.125', '0.000'],
    ]);
    const collected = await db.claimReceipt.findMany({
      where: { hospitalId, claimId: claim.id },
    });
    expect(collected).toHaveLength(1);
    const collection = await db.accountingEntry.findUniqueOrThrow({
      where: { postingKey: `claim-receipt:${hospitalId}:${collected[0].id}` },
      include: { lines: { include: { account: true } } },
    });
    expect(
      collection.lines
        .filter((l) => l.debit.gt(0))
        .map((l) => [l.account.code, l.debit.toFixed(3)]),
    ).toEqual([['120900', '140.000']]);
    if (correcting) {
      const accountant = await auth.createTestUser(
        `settlement-accountant-${uniqueSuffix}`,
        'synthetic',
        { hospitalId, permissions: ['accounting:manage'] },
      );
      const noteReviewer = await auth.createTestUser(
        `operator-note-reviewer-${uniqueSuffix}`,
        'synthetic',
        {
          hospitalId,
          permissions: ['accounting:manage'],
        },
      );
      let previousCorrectionNumber: string = notice.correctionNumber;
      let previousId = responseBody<{ id: number }>(first).id;
      for (const [oldFee, newFee, newNet] of [
        ['1.125', '1.100', '138.900'],
        loadFixture
          ? ['1.100', '1.140', '138.860']
          : ['1.100', '1.130', '138.870'],
      ]) {
        const updated = {
          ...notice,
          previousCorrectionNumber,
          correctionNumber: randomUUID(),
          clearingFeeAmount: newFee,
          netPayableAmount: newNet,
        };
        const noticeId = randomUUID();
        const revised = await receiveSettlementCorrection(
          db,
          noticeId,
          updated,
        );
        await expect(
          receiveSettlementCorrection(db, randomUUID(), {
            ...updated,
            correctionNumber: randomUUID(),
          }),
        ).rejects.toThrow();
        await review(adminToken, 'ESCALATE', previousId).expect(409);
        correctionId = revised.correctionId;
        const refer = await review(adminToken, 'ESCALATE', previousId).expect(
          201,
        );
        const requestId = randomUUID();
        const post = (token: string) =>
          request(app.getHttpServer())
            .post(`/rcm/claims/batches/${batch.id}/settlement-review/closed`)
            .auth(token, { type: 'bearer' })
            .send({
              requestId,
              previousId: responseBody<{ id: number }>(refer).id,
              correctionId,
              action: 'POST_CLOSING',
              confirmed: true,
              note: 'Approved fee adjustment',
            });
        await post(reviewer.accessToken).expect(403);
        if (oldFee === '1.125') {
          const periodId = journal.financialPeriodId!;
          await db.financialPeriod.update({
            where: { id: periodId },
            data: { isOpen: false },
          });
          try {
            await post(accountant.accessToken).expect(400);
          } finally {
            await db.financialPeriod.update({
              where: { id: periodId },
              data: { isOpen: true },
            });
          }
          await db.$executeRawUnsafe(`CREATE FUNCTION fail_result_enqueue() RETURNS trigger AS $$
            BEGIN RAISE EXCEPTION 'test queue failure'; END $$ LANGUAGE plpgsql`);
          try {
            await db.$executeRawUnsafe(
              'CREATE TRIGGER test_result_enqueue BEFORE INSERT ON "SettlementResultDelivery" FOR EACH ROW EXECUTE FUNCTION fail_result_enqueue()',
            );
            await post(accountant.accessToken).expect(500);
          } finally {
            await db.$executeRawUnsafe(
              'DROP TRIGGER IF EXISTS test_result_enqueue ON "SettlementResultDelivery"',
            );
            await db.$executeRawUnsafe(
              'DROP FUNCTION IF EXISTS fail_result_enqueue()',
            );
          }
          expect(
            await db.accountingEntry.count({
              where: {
                postingKey: {
                  in: [
                    `gateway-clearing-fee:reverse:${correctionId}`,
                    `gateway-clearing-fee:replace:${correctionId}`,
                  ],
                },
              },
            }),
          ).toBe(0);
          expect(
            await db.nationalSettlementReview.count({ where: { requestId } }),
          ).toBe(0);
        }
        const [accepted, again] = await Promise.all([
          post(accountant.accessToken).expect(201),
          post(accountant.accessToken).expect(201),
        ]);
        expect(accepted.body).toEqual(again.body);
        const recorded = responseBody<{
          id: number;
          reversalEntryId: number;
          replacementEntryId: number;
        }>(accepted);
        const entries = await db.accountingEntry.findMany({
          where: {
            id: { in: [recorded.reversalEntryId, recorded.replacementEntryId] },
          },
          orderBy: { id: 'asc' },
          include: { lines: true },
        });
        expect(
          entries.map((e) =>
            e.lines
              .map((l) => [
                l.accountId,
                l.debit.toFixed(3),
                l.credit.toFixed(3),
              ])
              .sort(),
          ),
        ).toEqual([
          [
            [paidFee.expenseAccountId, '0.000', oldFee],
            [paidFee.payableAccountId, oldFee, '0.000'],
          ].sort(),
          [
            [paidFee.expenseAccountId, newFee, '0.000'],
            [paidFee.payableAccountId, '0.000', newFee],
          ].sort(),
        ]);
        expect(
          await db.settlementResultDelivery.count({
            where: { reviewId: recorded.id, deliveredAt: null },
          }),
        ).toBe(1);
        const inbound = newFee === '1.100';
        const amount = inbound ? '0.010' : loadFixture ? '0.025' : '0.015';
        const bankReference = `OPERATOR-${randomUUID()}`.toUpperCase();
        const noteUrl = `/rcm/claims/batches/${batch.id}/operator-fee-notes`;
        const note = {
          requestId: randomUUID(),
          reviewId: recorded.id,
          amount,
          confirmed: true,
          reference: `NOTE-${randomUUID()}`,
          bankReference,
          kind: inbound ? 'CREDIT_NOTE' : 'DEBIT_NOTE',
        };
        const createNote = (token: string, override = {}) =>
          request(app.getHttpServer())
            .post(noteUrl)
            .auth(token, { type: 'bearer' })
            .send({ ...note, ...override });
        await createNote(reviewer.accessToken).expect(403);
        await createNote(accountant.accessToken, { amount: '0.026' }).expect(
          409,
        );
        await createNote(accountant.accessToken, {
          kind: inbound ? 'DEBIT_NOTE' : 'CREDIT_NOTE',
        }).expect(409);
        const doc = responseBody<{ id: number }>(
          await createNote(accountant.accessToken).expect(201),
        );
        expect(
          responseBody<{ id: number }>(
            await createNote(accountant.accessToken).expect(201),
          ).id,
        ).toBe(doc.id);
        await createNote(accountant.accessToken, {
          requestId: randomUUID(),
          bankReference: netTransfer.bankTransferRef,
        }).expect(409);
        const movement = responseBody<{ id: number }[]>(
          await request(app.getHttpServer())
            .post('/rcm/claims/bank-statements/import')
            .auth(adminToken, { type: 'bearer' })
            .send({
              requestId: randomUUID(),
              bankAccountId: inbound ? bankAccountId : secondBankId,
              lines: [
                {
                  bankReference,
                  direction: inbound ? 'CREDIT' : 'DEBIT',
                  amount,
                },
                {
                  bankReference,
                  direction: inbound ? 'DEBIT' : 'CREDIT',
                  amount,
                },
              ],
            })
            .expect(201),
        );
        const matchId = randomUUID();
        const matchNote = (token: string, bankLineId = movement[0].id) =>
          request(app.getHttpServer())
            .post(`${noteUrl}/${doc.id}/match`)
            .auth(token, { type: 'bearer' })
            .send({ requestId: matchId, bankLineId, confirmed: true });
        await matchNote(accountant.accessToken).expect(403);
        await matchNote(noteReviewer.accessToken, movement[1].id).expect(409);
        const results = await Promise.all([
          matchNote(noteReviewer.accessToken).expect(201),
          matchNote(noteReviewer.accessToken).expect(201),
        ]);
        expect(results[0].body).toEqual(results[1].body);
        const posting = responseBody<{ postingEntryId: number }>(results[0]);
        const bankPosting = await db.accountingEntry.findUniqueOrThrow({
          where: { id: posting.postingEntryId },
          include: { lines: { include: { account: true } } },
        });
        expect(
          bankPosting.lines
            .map((l) => [
              l.account.code,
              l.debit.toFixed(3),
              l.credit.toFixed(3),
            ])
            .sort(),
        ).toEqual([
          [
            inbound ? '101100' : '101200',
            inbound ? amount : '0.000',
            inbound ? '0.000' : amount,
          ],
          ['200700', inbound ? '0.000' : amount, inbound ? amount : '0.000'],
        ]);
        expect(
          await db.bankStatementLine.findUnique({
            where: { id: movement[0].id },
          }),
        ).toMatchObject({ status: 'MATCHED', matchedOperatorNoteId: doc.id });
        if (!inbound)
          await createNote(accountant.accessToken, {
            requestId: randomUUID(),
            reference: 'EXTRA-DOC',
          }).expect(409);
        if (prepareOffset && prepareOffset === note.kind) {
          const lifecycleReviewer = await auth.createTestUser(
            `lifecycle-reviewer-${uniqueSuffix}`,
            'synthetic',
            {
              hospitalId,
              permissions: ['accounting:manage'],
            },
          );
          const invokeOperation = async (
            id: number,
            kind: 'VOID' | 'REVERSE',
          ) => {
            const url = `${noteUrl}/${id}/operations`;
            const submitted = await request(app.getHttpServer())
              .post(url)
              .auth(accountant.accessToken, { type: 'bearer' })
              .send({
                kind,
                confirmed: true,
                requestId: randomUUID(),
                reason: 'Correct invalid note allocation',
                evidenceRef: 'VERIFIED-EVIDENCE',
              })
              .expect(201);
            const operation = responseBody<{ id: number }>(submitted);
            const requestId = randomUUID();
            const approve = (token: string) =>
              request(app.getHttpServer())
                .post(`${url}/${operation.id}/approve`)
                .auth(token, { type: 'bearer' })
                .send({ requestId, confirmed: true });
            await approve(accountant.accessToken).expect(403);
            if (kind === 'REVERSE')
              await approve(noteReviewer.accessToken).expect(403);
            return responseBody<{ id: number; postingEntryId: number | null }>(
              await approve(lifecycleReviewer.accessToken).expect(201),
            );
          };
          const reversal = await invokeOperation(doc.id, 'REVERSE');
          expect(
            await db.bankStatementLine.findUnique({
              where: { id: movement[0].id },
            }),
          ).toMatchObject({ status: 'UNMATCHED', matchedOperatorNoteId: null });
          const reversed = await db.accountingEntry.findUniqueOrThrow({
            where: { id: reversal.postingEntryId! },
            include: { lines: true },
          });
          expect(
            reversed.lines
              .map((l) => [
                l.accountId,
                l.debit.toFixed(3),
                l.credit.toFixed(3),
              ])
              .sort(),
          ).toEqual(
            bankPosting.lines
              .map((l) => [
                l.accountId,
                l.credit.toFixed(3),
                l.debit.toFixed(3),
              ])
              .sort(),
          );
          await matchNote(noteReviewer.accessToken).expect(409);

          const nonCash = {
            bankReference: null,
            amount: '0.015',
            requestId: randomUUID(),
          };
          const erroneous = responseBody<{ id: number }>(
            await createNote(accountant.accessToken, nonCash).expect(201),
          );
          const voided = await invokeOperation(erroneous.id, 'VOID');
          expect(voided.postingEntryId).toBeNull();
          expect(
            await db.operatorFeeNote.findUnique({
              where: { id: erroneous.id },
            }),
          ).toMatchObject({ resolution: 'VOID' });
          const replacement = responseBody<{ id: number }>(
            await createNote(accountant.accessToken, {
              ...nonCash,
              amount: inbound ? '0.015' : '0.005',
              requestId: randomUUID(),
            }).expect(201),
          );
          const extra = inbound
            ? null
            : responseBody<{ id: number }>(
                await createNote(accountant.accessToken, {
                  ...nonCash,
                  amount: '0.010',
                  requestId: randomUUID(),
                  reference: `EXTRA-${randomUUID()}`,
                }).expect(201),
              );
          return {
            id: replacement.id,
            extraId: extra?.id,
            batchId: batch.id,
            reviewId: recorded.id,
            actorId: accountant.user.id,
            reviewerId: lifecycleReviewer.user.id,
            url: `${noteUrl}/${replacement.id}`,
            token: accountant.accessToken,
            approvalToken: lifecycleReviewer.accessToken,
          };
        }
        previousCorrectionNumber = updated.correctionNumber;
        previousId = recorded.id;
      }
      await expect(correct()).resolves.toMatchObject({
        alreadyProcessed: true,
        status: 'LINKED',
      });
      expect(
        await db.gatewayClearingFeeEntry.findUnique({ where: { id: fee.id } }),
      ).toEqual(paidFee);
    }
    const refundsUrl = `/insurance/claims/${invoice.id}/receipt-refunds`;
    const ask = (amount: string, requestId = randomUUID()) =>
      request(app.getHttpServer())
        .post(refundsUrl)
        .auth(adminToken, { type: 'bearer' })
        .send({
          receiptId: collected[0].id,
          requestId,
          amount,
          reason: 'Documented correction to batch payment',
        });
    await request(app.getHttpServer())
      .get(refundsUrl)
      .auth(otherToken, { type: 'bearer' })
      .expect(404);
    const refundKey = randomUUID();
    const requests = await Promise.all([
      ask('1.125', refundKey).expect(201),
      ask('1.125', refundKey).expect(201),
    ]);
    const refundId = responseBody<{ id: number }>(requests[0]).id;
    expect(responseBody<{ id: number }>(requests[1]).id).toBe(refundId);
    await ask('138.876').expect(400);
    const debitRef = 'REFUND-' + randomUUID();
    const wrongRef = 'WRONG-' + randomUUID();
    const finalRef = 'FINAL-' + randomUUID();
    const postRefund = (token: string, bankReference: string, id = refundId) =>
      request(app.getHttpServer())
        .post(`${refundsUrl}/${id}/review`)
        .auth(token, { type: 'bearer' })
        .send({
          decision: 'POST',
          note: 'Confirmed outgoing bank debit',
          confirmed: true,
          bankReference,
        });
    await postRefund(adminToken, debitRef).expect(403);
    const replacement = await db.bankAccount.findUniqueOrThrow({
      where: { id: secondBankId },
    });
    await db.systemAccountMapping.update({
      where: { hospitalId_key: { hospitalId, key: 'BANK_MAIN' } },
      data: { accountId: replacement.accountId },
    });
    await request(app.getHttpServer())
      .post('/rcm/claims/bank-statements/import')
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankAccountId: secondBankId,
        lines: [
          { bankReference: debitRef, direction: 'DEBIT', amount: '1.125' },
        ],
      })
      .expect(201);
    await postRefund(reviewer.accessToken, debitRef).expect(409);
    await request(app.getHttpServer())
      .post('/rcm/claims/bank-statements/import')
      .auth(adminToken, { type: 'bearer' })
      .send({
        requestId: randomUUID(),
        bankAccountId,
        lines: [
          { bankReference: debitRef, direction: 'DEBIT', amount: '1.125' },
          { bankReference: wrongRef, direction: 'DEBIT', amount: '1.124' },
          { bankReference: finalRef, direction: 'DEBIT', amount: '138.875' },
        ],
      })
      .expect(201);
    await postRefund(reviewer.accessToken, wrongRef).expect(409);
    expect(
      await db.claimReceiptRefund.findUniqueOrThrow({
        where: { id: refundId },
      }),
    ).toMatchObject({ status: 'PENDING', postingEntryId: null });
    await Promise.all([
      postRefund(reviewer.accessToken, debitRef).expect(201),
      postRefund(reviewer.accessToken, debitRef.toUpperCase()).expect(201),
    ]);
    const postedRefund = await db.claimReceiptRefund.findUniqueOrThrow({
      where: { id: refundId },
      include: {
        matchedBankLine: true,
        postingEntry: { include: { lines: { include: { account: true } } } },
      },
    });
    expect(postedRefund.matchedBankLine).toMatchObject({
      bankAccountId,
      bankReference: debitRef.toUpperCase(),
      status: 'MATCHED',
      direction: 'DEBIT',
    });
    expect(
      postedRefund.postingEntry?.lines
        .map((l) => [l.account.code, l.debit.toFixed(3), l.credit.toFixed(3)])
        .sort(),
    ).toEqual([
      ['101100', '0.000', '1.125'],
      ['120200', '1.125', '0.000'],
    ]);
    const ledger = await request(app.getHttpServer())
      .get(refundsUrl)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(ledger.body).toMatchObject({
      batchId: batch.id,
      grossAmount: '140.000',
      refundedAmount: '1.125',
      netAmount: '138.875',
    });
    const remaining = responseBody<{ id: number }>(
      await ask('138.875').expect(201),
    );
    await postRefund(reviewer.accessToken, debitRef, remaining.id).expect(409);
    await postRefund(reviewer.accessToken, finalRef, remaining.id).expect(201);
    const restored = await db.claim.findUniqueOrThrow({
      where: { id: claim.id },
    });
    expect(restored.status).toBe('ACCEPTED');
    expect(restored.paidAmount?.toFixed(3)).toBe('0.000');
    expect(
      await db.eRATransaction.findUniqueOrThrow({
        where: { id: settledBatch.eraTransactionId! },
      }),
    ).toMatchObject({
      status: 'RECONCILED',
      bankReference: netTransfer.bankTransferRef.toUpperCase(),
    });
    await ask('0.001').expect(400);
    expect(
      await db.gatewayClearingFeeEntry.findUniqueOrThrow({
        where: { id: fee.id },
      }),
    ).toEqual(paidFee);
    await expect(
      accountingService.reverseEntry(
        hospitalId,
        postedRefund.postingEntryId!,
        adminUserId,
        'Invalid manual reversal',
      ),
    ).rejects.toThrow('محمي');
    // PostgreSQL trigger blocks mutating or deleting PayerWebhookEvent
    await expect(
      db.payerWebhookEvent.delete({ where: { id: outboundEvent.id } }),
    ).rejects.toThrow();
    await expect(
      db.payerWebhookEvent.update({
        where: { id: outboundEvent.id },
        data: { status: 'VERIFIED' },
      }),
    ).rejects.toThrow();

    const layer5Audits = await db.auditLog.findMany({
      where: { hospitalId },
      select: { action: true },
    });
    const layer5Actions = new Set(layer5Audits.map((a) => a.action));
    expect(layer5Actions.has('CONFIGURE_PAYER_INTEGRATION_PROFILE')).toBe(true);
    expect(layer5Actions.has('EXPORT_FHIR_CLAIM_BATCH_BUNDLE')).toBe(true);
    expect(layer5Actions.has('PROCESS_PAYER_FHIR_CLAIM_RESPONSE_WEBHOOK')).toBe(
      true,
    );
  }

  it('Wave 3 Acceptance: enforces active policy ownership/validity on createPreAuth, requires governed decisionReason on PATCH, and serializes concurrent cross-hospital PreAuth approvals against shared 100 LYD national MPI ceiling', async () => {
    const unique = Date.now();
    const gp = await db.globalPatient.create({
      data: {
        nationalId: `219900${String(unique).slice(-6)}`,
        fullName: 'National Beneficiary Wave 3',
        gender: 'MALE',
      },
    });

    // Hospital A & B providers with shared policyNumber 'NAT-POL-W3' and 100.000 LYD cap
    const provA = await db.insuranceProvider.create({
      data: {
        hospitalId,
        code: `PROV-A-W3-${unique}`,
        name: 'Payer A',
        isActive: true,
      },
    });
    const provB = await db.insuranceProvider.create({
      data: {
        hospitalId: otherHospitalId,
        code: `PROV-B-W3-${unique}`,
        name: 'Payer B',
        isActive: true,
      },
    });

    const startPast = new Date(Date.now() - 86_400_000);
    const endFuture = new Date(Date.now() + 90 * 86_400_000);
    const endExpired = new Date(Date.now() - 1_000);

    const polA = await db.insurancePolicy.create({
      data: {
        insuranceProviderId: provA.id,
        name: 'National Gold A',
        policyNumber: `NAT-POL-W3-${unique}`,
        startDate: startPast,
        endDate: endFuture,
        maxCoverageAmount: '100.000',
        patientCopayRate: '0.000000',
        isActive: true,
      },
    });
    const polOtherOwned = await db.insurancePolicy.create({
      data: {
        insuranceProviderId: provA.id,
        name: 'Other Plan',
        policyNumber: `NAT-POL-OTHER-${unique}`,
        startDate: startPast,
        endDate: endFuture,
        maxCoverageAmount: '500.000',
        patientCopayRate: '0.000000',
        isActive: true,
      },
    });
    const polExpired = await db.insurancePolicy.create({
      data: {
        insuranceProviderId: provA.id,
        name: 'Expired Plan',
        policyNumber: `NAT-POL-EXP-${unique}`,
        startDate: new Date(Date.now() - 10 * 86_400_000),
        endDate: endExpired,
        maxCoverageAmount: '500.000',
        patientCopayRate: '0.000000',
        isActive: true,
      },
    });
    const polB = await db.insurancePolicy.create({
      data: {
        insuranceProviderId: provB.id,
        name: 'National Gold B',
        policyNumber: `NAT-POL-W3-${unique}`,
        startDate: startPast,
        endDate: endFuture,
        maxCoverageAmount: '100.000',
        patientCopayRate: '0.000000',
        isActive: true,
      },
    });

    const patA = await db.patient.create({
      data: {
        hospitalId,
        mrn: `W3-A-${unique}`,
        fullName: 'Wave 3 Patient A',
        gender: 'MALE',
        globalPatientId: gp.id,
        insurancePolicyId: polA.id,
        insuranceMemberId: `MEM-W3-${unique}`,
      },
    });
    const patB = await db.patient.create({
      data: {
        hospitalId: otherHospitalId,
        mrn: `W3-B-${unique}`,
        fullName: 'Wave 3 Patient B',
        gender: 'MALE',
        globalPatientId: gp.id,
        insurancePolicyId: polB.id,
        insuranceMemberId: `MEM-W3-${unique}`,
      },
    });
    const patExpired = await db.patient.create({
      data: {
        hospitalId,
        mrn: `W3-EXP-${unique}`,
        fullName: 'Wave 3 Expired Patient',
        gender: 'MALE',
        insurancePolicyId: polExpired.id,
      },
    });

    // 1. Rejects mismatched policy, expired policy, and ungoverned PATCH without decisionReason
    await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: patA.id,
        policyId: polOtherOwned.id,
        requestedAmount: 50,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: patExpired.id,
        policyId: polExpired.id,
        requestedAmount: 50,
      })
      .expect(400);

    // 2. Both Hospital A and Hospital B submit 80.000 LYD PreAuths under 100.000 LYD national cap
    const preAuthARes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(adminToken, { type: 'bearer' })
      .send({
        patientId: patA.id,
        policyId: polA.id,
        requestedAmount: 80,
        notes: 'Hospital A surgery PreAuth',
      })
      .expect(201);
    const preAuthAId = responseBody<{ id: number }>(preAuthARes).id;

    // PATCH without decisionReason is blocked (400)
    await request(app.getHttpServer())
      .patch(`/insurance/pre-auth/${preAuthAId}`)
      .auth(adminToken, { type: 'bearer' })
      .send({
        status: 'APPROVED',
        authCode: 'BYPASS-01',
        approvedAmount: 80,
      })
      .expect(400);

    const preAuthBRes = await request(app.getHttpServer())
      .post('/insurance/pre-auth')
      .auth(otherToken, { type: 'bearer' })
      .send({
        patientId: patB.id,
        policyId: polB.id,
        requestedAmount: 80,
        notes: 'Hospital B concurrent PreAuth',
      })
      .expect(201);
    const preAuthBId = responseBody<{ id: number }>(preAuthBRes).id;

    // 3. Concurrent payer approval (80 + 80 against 100 cap across two DIFFERENT hospitals!) -> [201, 400]
    const [decA, decB] = await Promise.all([
      request(app.getHttpServer())
        .post(`/insurance/payer-portal/pre-auths/${preAuthAId}/decision`)
        .auth(adminToken, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          decision: 'APPROVED',
          decisionReason: 'اعتماد متزامن من المستشفى أ',
          authCode: 'W3-AUTH-A',
          approvedAmount: '80.000',
        }),
      request(app.getHttpServer())
        .post(`/insurance/payer-portal/pre-auths/${preAuthBId}/decision`)
        .auth(otherToken, { type: 'bearer' })
        .send({
          requestId: randomUUID(),
          decision: 'APPROVED',
          decisionReason: 'اعتماد متزامن من المستشفى ب',
          authCode: 'W3-AUTH-B',
          approvedAmount: '80.000',
        }),
    ]);

    expect([decA.status, decB.status].sort()).toEqual([201, 400]);

    // Coverage balance shows 80.000 reserved & 20.000 networkRemainingAmount across both hospitals
    const covCheckA = await request(app.getHttpServer())
      .get(`/insurance/coverage-balance/${patA.id}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);
    expect(covCheckA.body).toMatchObject({
      cap: '100.000',
      networkUsedAmount: '0.000',
      networkReservedAmount: '80.000',
      networkRemainingAmount: '20.000',
    });
  });
});
