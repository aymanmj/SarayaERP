import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import {
  AccountType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
  SystemAccountKey,
} from '@prisma/client';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { registerAppBodyParsers } from '../src/common/http/body-parsers.config';
import { Money } from '../src/common/utils/money.util';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuthHelper } from './auth-helper';
import { resetDatabase } from './db-reset';

describe('PaymentGateway Isolated Integration (PostgreSQL + Redis)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let authHelper: AuthHelper;

  let hospitalAId: number;
  let hospitalBId: number;
  let adminTokenA: string;
  let cashierTokenA: string;
  let cashierTokenB: string;
  let settlementAccountId: number;
  let receivableAccountId: number;
  let bankAccountId: number;
  let invoiceOneId: number;
  let invoiceTwoId: number;

  const webhookSecret = 'isolated_e2e_sandbox_secret';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
      providers: [AuthHelper],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    registerAppBodyParsers(app);
    app.setGlobalPrefix('api', { exclude: ['iclock/cdata'] });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get<PrismaService>(PrismaService);
    authHelper = new AuthHelper(
      prisma,
      moduleFixture.get<JwtService>(JwtService),
    );

    await resetDatabase(prisma);

    const hospA = await prisma.hospital.create({
      data: { code: 'PG_E2E_A', name: 'Saraya E2E Hospital A', isActive: true },
    });
    const hospB = await prisma.hospital.create({
      data: { code: 'PG_E2E_B', name: 'Saraya E2E Hospital B', isActive: true },
    });
    hospitalAId = hospA.id;
    hospitalBId = hospB.id;

    const adminUser = await authHelper.createTestUser(
      'pg_admin_a',
      'Pass1234!',
      {
        hospitalId: hospitalAId,
        roles: ['ADMIN'],
        permissions: [
          'admin:view',
          'admin:manage',
          'cashier:view',
          'cashier:manage',
        ],
      },
    );
    adminTokenA = adminUser.accessToken;

    const cashierA = await authHelper.createTestUser(
      'pg_cashier_a',
      'Pass1234!',
      {
        hospitalId: hospitalAId,
        roles: ['CASHIER'],
        permissions: ['cashier:view', 'cashier:manage'],
      },
    );
    cashierTokenA = cashierA.accessToken;

    const cashierB = await authHelper.createTestUser(
      'pg_cashier_b',
      'Pass1234!',
      {
        hospitalId: hospitalBId,
        roles: ['CASHIER'],
        permissions: ['cashier:view', 'cashier:manage'],
      },
    );
    cashierTokenB = cashierB.accessToken;

    const now = new Date();
    const currentYear = now.getUTCFullYear();
    const fy = await prisma.financialYear.create({
      data: {
        hospitalId: hospitalAId,
        name: `${currentYear}`,
        code: `FY-${currentYear}`,
        startDate: new Date(Date.UTC(currentYear, 0, 1)),
        endDate: new Date(Date.UTC(currentYear, 11, 31)),
        status: 'OPEN',
        isCurrent: true,
      },
    });
    const monthStart = new Date(Date.UTC(currentYear, now.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(currentYear, now.getUTCMonth() + 1, 0));
    await prisma.financialPeriod.create({
      data: {
        financialYearId: fy.id,
        periodCode: `${now.getUTCMonth() + 1}/${currentYear}`,
        periodIndex: now.getUTCMonth() + 1,
        monthStartDate: monthStart,
        monthEndDate: monthEnd,
        numberOfDays: monthEnd.getUTCDate(),
        isOpen: true,
      },
    });

    const cashMainAcc = await prisma.account.create({
      data: {
        hospitalId: hospitalAId,
        code: '100100',
        name: 'الصندوق الرئيسي',
        type: AccountType.ASSET,
      },
    });
    const bankMainAcc = await prisma.account.create({
      data: {
        hospitalId: hospitalAId,
        code: '101100',
        name: 'الحساب البنكي الرئيسي',
        type: AccountType.ASSET,
      },
    });
    const settlementAcc = await prisma.account.create({
      data: {
        hospitalId: hospitalAId,
        code: '101250',
        name: 'تسوية بوابات الدفع الإلكتروني',
        type: AccountType.ASSET,
      },
    });
    settlementAccountId = settlementAcc.id;

    const arAcc = await prisma.account.create({
      data: {
        hospitalId: hospitalAId,
        code: '120100',
        name: 'ذمم المرضى',
        type: AccountType.ASSET,
      },
    });
    receivableAccountId = arAcc.id;

    const revOutpatientAcc = await prisma.account.create({
      data: {
        hospitalId: hospitalAId,
        code: '401100',
        name: 'إيرادات العيادات الخارجية',
        type: AccountType.REVENUE,
      },
    });

    await prisma.systemAccountMapping.createMany({
      data: [
        {
          hospitalId: hospitalAId,
          key: SystemAccountKey.CASH_MAIN,
          accountId: cashMainAcc.id,
          isActive: true,
        },
        {
          hospitalId: hospitalAId,
          key: SystemAccountKey.BANK_MAIN,
          accountId: bankMainAcc.id,
          isActive: true,
        },
        {
          hospitalId: hospitalAId,
          key: SystemAccountKey.RECEIVABLE_PATIENTS,
          accountId: arAcc.id,
          isActive: true,
        },
        {
          hospitalId: hospitalAId,
          key: SystemAccountKey.REVENUE_OUTPATIENT,
          accountId: revOutpatientAcc.id,
          isActive: true,
        },
      ],
    });

    const currency = await prisma.currency.create({
      data: {
        hospitalId: hospitalAId,
        code: 'LYD',
        nameAr: 'دينار ليبي',
        nameEn: 'Libyan Dinar',
        symbol: 'د.ل',
        decimalPlaces: 3,
        isBase: true,
        createdById: adminUser.user.id,
      },
    });

    const bankAccount = await prisma.bankAccount.create({
      data: {
        hospitalId: hospitalAId,
        accountId: settlementAcc.id,
        currencyId: currency.id,
        bankName: 'مصرف التجارة والتنمية - التحصيل الإلكتروني',
        accountNumber: 'LY-00991122',
        createdById: adminUser.user.id,
      },
    });
    bankAccountId = bankAccount.id;

    const patient = await prisma.patient.create({
      data: {
        hospitalId: hospitalAId,
        mrn: 'MRN-PG-001',
        fullName: 'طارق مفتاح السالم',
        phone: '0915556677',
        dateOfBirth: new Date('1991-05-12T00:00:00Z'),
      },
    });

    const encounter = await prisma.encounter.create({
      data: {
        hospitalId: hospitalAId,
        patientId: patient.id,
        type: 'OPD',
      },
    });

    const inv1 = await prisma.invoice.create({
      data: {
        hospitalId: hospitalAId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '120.000',
        patientShare: '120.000',
        insuranceShare: '0.000',
        paidAmount: '0.000',
        currency: 'LYD',
      },
    });
    invoiceOneId = inv1.id;

    const inv2 = await prisma.invoice.create({
      data: {
        hospitalId: hospitalAId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '80.000',
        patientShare: '80.000',
        insuranceShare: '0.000',
        paidAmount: '0.000',
        currency: 'LYD',
      },
    });
    invoiceTwoId = inv2.id;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('1. Configures SANDBOX_MOCK with encrypted enc:v2 credentials and masked API response', async () => {
    const res = await request(app.getHttpServer())
      .put('/api/payment-gateways/configs/SANDBOX_MOCK')
      .set('Authorization', `Bearer ${adminTokenA}`)
      .send({
        mode: PaymentGatewayMode.SANDBOX,
        isActive: true,
        enabledMethods: ['SANDBOX_OTP', 'SANDBOX_REDIRECT'],
        settlementBankAccountId: bankAccountId,
        credentials: {
          merchantLabel: 'Saraya Isolated E2E',
          webhookSecret,
        },
      })
      .expect(200);

    const configBody = res.body as {
      provider: PaymentGatewayProvider;
      isActive: boolean;
      settlementBankAccountId: number;
    };
    expect(configBody.provider).toBe(PaymentGatewayProvider.SANDBOX_MOCK);
    expect(configBody.isActive).toBe(true);
    expect(configBody.settlementBankAccountId).toBe(bankAccountId);
    expect(JSON.stringify(res.body)).not.toContain(webhookSecret);

    const dbRow = await prisma.tenantPaymentConfig.findUniqueOrThrow({
      where: {
        hospitalId_provider: {
          hospitalId: hospitalAId,
          provider: PaymentGatewayProvider.SANDBOX_MOCK,
        },
      },
    });
    expect(dbRow.encryptedCredentials.startsWith('enc:v2:')).toBe(true);
    expect(dbRow.encryptedCredentials).not.toContain(webhookSecret);
  });

  it('2. Executes OTP 2-step flow (000000 fails, 111111 settles Invoice + Payment + GL onto settlementBankAccount)', async () => {
    const failInit = await request(app.getHttpServer())
      .post('/api/payment-gateways/initiate')
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({
        invoiceId: invoiceOneId,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_OTP',
        amount: 120,
      })
      .expect(201);

    const failInitBody = failInit.body as { id: number };
    const failConfirm = await request(app.getHttpServer())
      .post(`/api/payment-gateways/transactions/${failInitBody.id}/confirm-otp`)
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({ code: '000000' })
      .expect(201);

    const failConfirmBody = failConfirm.body as {
      succeeded: boolean;
      transaction: { status: PaymentTransactionStatus };
    };
    expect(failConfirmBody.succeeded).toBe(false);
    expect(failConfirmBody.transaction.status).toBe(
      PaymentTransactionStatus.FAILED,
    );

    const paymentsAfterFail = await prisma.payment.count({
      where: { invoiceId: invoiceOneId },
    });
    expect(paymentsAfterFail).toBe(0);

    const okInit = await request(app.getHttpServer())
      .post('/api/payment-gateways/initiate')
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({
        invoiceId: invoiceOneId,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_OTP',
        amount: 120,
      })
      .expect(201);

    const okInitBody = okInit.body as { id: number };
    const okConfirm = await request(app.getHttpServer())
      .post(`/api/payment-gateways/transactions/${okInitBody.id}/confirm-otp`)
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({ code: '111111' })
      .expect(201);

    const okConfirmBody = okConfirm.body as {
      succeeded: boolean;
      transaction: { status: PaymentTransactionStatus };
    };
    expect(okConfirmBody.succeeded).toBe(true);
    expect(okConfirmBody.transaction.status).toBe(
      PaymentTransactionStatus.SUCCEEDED,
    );

    const updatedInv = await prisma.invoice.findUniqueOrThrow({
      where: { id: invoiceOneId },
    });
    expect(updatedInv.status).toBe('PAID');
    expect(Money.toDbString(updatedInv.paidAmount)).toBe('120.000');

    const payments = await prisma.payment.findMany({
      where: { invoiceId: invoiceOneId },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0].sessionId).toBeNull();

    const invoiceEntry = await prisma.accountingEntry.findFirstOrThrow({
      where: { postingKey: `invoice:${hospitalAId}:${invoiceOneId}` },
      include: { lines: true },
    });
    expect(invoiceEntry.lines.length).toBeGreaterThanOrEqual(2);

    const entry = await prisma.accountingEntry.findFirstOrThrow({
      where: { postingKey: `payment:${hospitalAId}:${payments[0].id}` },
      include: { lines: true },
    });
    const debitLine = entry.lines.find((l) => Number(l.debit) > 0);
    const creditLine = entry.lines.find((l) => Number(l.credit) > 0);
    expect(debitLine?.accountId).toBe(settlementAccountId);
    expect(creditLine?.accountId).toBe(receivableAccountId);
  });

  it('3. Blocks overpayment exceeding remaining invoice patient share', async () => {
    await request(app.getHttpServer())
      .post('/api/payment-gateways/initiate')
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({
        invoiceId: invoiceTwoId,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_REDIRECT',
        amount: 85,
      })
      .expect(400);
  });

  it('4. Rejects unsigned/forged webhooks (401) and handles concurrent signed webhooks idempotently without duplicate Payment', async () => {
    const redirectInit = await request(app.getHttpServer())
      .post('/api/payment-gateways/initiate')
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({
        invoiceId: invoiceTwoId,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_REDIRECT',
        amount: 80,
      })
      .expect(201);

    const redirectBody = redirectInit.body as {
      id: number;
      providerSessionId: string;
    };
    const txId = Number(redirectBody.id);
    const webhookBody = {
      outcome: 'SUCCEEDED',
      providerSessionId: redirectBody.providerSessionId,
      gatewayReference: `SBX-CONC-${txId}`,
      amount: '80.000',
      currency: 'LYD',
    };
    const raw = JSON.stringify(webhookBody);
    const validSignature = createHmac('sha256', webhookSecret)
      .update(raw)
      .digest('hex');

    await request(app.getHttpServer())
      .post(`/api/webhooks/payments/sandbox_mock/${hospitalAId}`)
      .set('x-sandbox-signature', 'invalid_hmac')
      .send(webhookBody)
      .expect(401);

    const [whRes1, whRes2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/webhooks/payments/sandbox_mock/${hospitalAId}`)
        .set('Content-Type', 'application/json')
        .set('x-sandbox-signature', validSignature)
        .send(raw),
      request(app.getHttpServer())
        .post(`/api/webhooks/payments/sandbox_mock/${hospitalAId}`)
        .set('Content-Type', 'application/json')
        .set('x-sandbox-signature', validSignature)
        .send(raw),
    ]);

    expect(whRes1.status).toBe(200);
    expect(whRes2.status).toBe(200);

    const payments = await prisma.payment.findMany({
      where: { invoiceId: invoiceTwoId },
    });
    expect(payments).toHaveLength(1);
    expect(payments[0].requestKey).toBe(`gateway:${txId}`);

    const entriesCount = await prisma.accountingEntry.count({
      where: { postingKey: `payment:${hospitalAId}:${payments[0].id}` },
    });
    expect(entriesCount).toBe(1);
  });

  it('5. Enforces strict cross-tenant isolation across hospitals', async () => {
    await request(app.getHttpServer())
      .get(`/api/payment-gateways/invoices/${invoiceOneId}/transactions`)
      .set('Authorization', `Bearer ${cashierTokenB}`)
      .expect(404);
  });

  it('6. Persists FAILED/OVERPAYMENT_BLOCKED and chained audit when invoice balance drops before webhook confirmation', async () => {
    const patient = await prisma.patient.findFirstOrThrow({
      where: { hospitalId: hospitalAId },
    });
    const encounter = await prisma.encounter.findFirstOrThrow({
      where: { hospitalId: hospitalAId, patientId: patient.id },
    });
    const insuredInv = await prisma.invoice.create({
      data: {
        hospitalId: hospitalAId,
        patientId: patient.id,
        encounterId: encounter.id,
        status: 'ISSUED',
        totalAmount: '100.000',
        patientShare: '25.000',
        insuranceShare: '75.000',
        paidAmount: '0.000',
        currency: 'LYD',
      },
    });

    const initRes = await request(app.getHttpServer())
      .post('/api/payment-gateways/initiate')
      .set('Authorization', `Bearer ${cashierTokenA}`)
      .send({
        invoiceId: insuredInv.id,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_REDIRECT',
        amount: 25,
      })
      .expect(201);

    const initBody = initRes.body as { id: number; providerSessionId: string };

    // Simulate another payment reducing the remaining patient share before the gateway webhook arrives
    await prisma.invoice.update({
      where: { id: insuredInv.id },
      data: { paidAmount: '10.000', status: 'PARTIALLY_PAID' },
    });

    const webhookBody = {
      outcome: 'SUCCEEDED',
      providerSessionId: initBody.providerSessionId,
      gatewayReference: `SBX-OVP-${initBody.id}`,
      amount: '25.000',
      currency: 'LYD',
    };
    const raw = JSON.stringify(webhookBody);
    const sig = createHmac('sha256', webhookSecret).update(raw).digest('hex');

    await request(app.getHttpServer())
      .post(`/api/webhooks/payments/sandbox_mock/${hospitalAId}`)
      .set('Content-Type', 'application/json')
      .set('x-sandbox-signature', sig)
      .send(raw)
      .expect(400);

    const persistedTx = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: initBody.id },
    });
    expect(persistedTx.status).toBe(PaymentTransactionStatus.FAILED);
    expect(persistedTx.failureCode).toBe('OVERPAYMENT_BLOCKED');
    expect(persistedTx.gatewayReference).toBe(`SBX-OVP-${initBody.id}`);
    expect(persistedTx.paymentId).toBeNull();

    const payments = await prisma.payment.count({
      where: { invoiceId: insuredInv.id },
    });
    expect(payments).toBe(0);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        hospitalId: hospitalAId,
        action: 'PAYMENT_GATEWAY_OVERPAYMENT_BLOCKED',
        entity: 'PaymentTransaction',
        entityId: initBody.id,
      },
    });
    expect(audit.entityId).toBe(initBody.id);
  });

  it('7. Protects already-SUCCEEDED transaction from conflicting amount mismatch webhook', async () => {
    const settledTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: {
        hospitalId: hospitalAId,
        invoiceId: invoiceTwoId,
        status: PaymentTransactionStatus.SUCCEEDED,
      },
    });

    const conflictBody = {
      outcome: 'SUCCEEDED',
      providerSessionId: settledTx.providerSessionId,
      gatewayReference: settledTx.gatewayReference,
      amount: '10.000',
      currency: 'LYD',
    };
    const raw = JSON.stringify(conflictBody);
    const sig = createHmac('sha256', webhookSecret).update(raw).digest('hex');

    await request(app.getHttpServer())
      .post(`/api/webhooks/payments/sandbox_mock/${hospitalAId}`)
      .set('Content-Type', 'application/json')
      .set('x-sandbox-signature', sig)
      .send(raw)
      .expect(400);

    const refreshed = await prisma.paymentTransaction.findUniqueOrThrow({
      where: { id: settledTx.id },
    });
    expect(refreshed.status).toBe(PaymentTransactionStatus.SUCCEEDED);
    expect(refreshed.paymentId).toBe(settledTx.paymentId);
    expect(refreshed.failureCode).toBeNull();

    const conflictAudit = await prisma.auditLog.findFirstOrThrow({
      where: {
        hospitalId: hospitalAId,
        action: 'PAYMENT_GATEWAY_CONFLICTING_WEBHOOK',
        entity: 'PaymentTransaction',
        entityId: settledTx.id,
      },
    });
    expect(conflictAudit.userId).toBeNull();
    expect(conflictAudit.clientName).toBe(PaymentGatewayProvider.SANDBOX_MOCK);
  });
});
