import { ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import * as jwt from 'jsonwebtoken';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import request, { type Response } from 'supertest';
import { AppModule } from '../../src/app.module';
import {
  LicenseService,
  type LicensePayload,
} from '../../src/licensing/license.service';
import { SystemFeature } from '../../src/licensing/enums/system-features.enum';
import {
  clearShadowLedgerModeProvider,
  registerShadowLedgerModeProvider,
} from '../../src/accounting/shadow-ledger';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Money } from '../../src/common/utils/money.util';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';
import { seedFinancialAccounts } from '../financial-fixture';

const MACHINE_ID = 'wp-pkg-6-e2e-machine-id';
const HOSPITAL_NAME = 'Saraya Modular Packaging E2E Hospital';
const STAFF_PASSWORD = 'Synthetic-password-2026';

const CLINIC_MODULES = [
  SystemFeature.RECEPTION,
  SystemFeature.BILLING,
  SystemFeature.LAB,
  SystemFeature.PHARMACY,
];

const MEDICAL_CENTER_MODULES = [
  ...CLINIC_MODULES,
  SystemFeature.RADIOLOGY,
  SystemFeature.INPATIENT_ADT,
  SystemFeature.SURGERY,
  SystemFeature.ACCOUNTS,
  SystemFeature.INVENTORY_PROCUREMENT,
  SystemFeature.HR,
];

const HOSPITAL_MODULES = [
  ...MEDICAL_CENTER_MODULES,
  SystemFeature.ICU,
  SystemFeature.BLOOD_BANK,
  SystemFeature.CDSS_ENGINE,
  SystemFeature.ASSETS,
  SystemFeature.ARCHIVE_DMS,
  SystemFeature.QUALITY,
  SystemFeature.INSURANCE_INTEGRATION,
  SystemFeature.DEVICE_INTEGRATION,
];

const ENTERPRISE_MODULES = Object.values(SystemFeature);

const ALL_TEST_PERMISSIONS = [
  'billing:manage',
  'billing:view',
  'cashier:manage',
  'cashier:view',
  'patients:view',
  'labs:view',
  'pharmacy:view',
  'radiology:view',
  'beds:view',
  'surgery:view',
  'icu:view',
  'blood-bank:view',
  'inventory:view',
  'quality:view',
  'archive:view',
  'integration:manage',
  'financial-years:manage',
  'accounting:manage',
  'admin:view',
  'admin:manage',
  'obgyn:manage',
  'users:manage',
];

function extractCookieHeader(response: Response, cookieName: string): string {
  const cookies: unknown = response.headers['set-cookie'];
  if (!Array.isArray(cookies)) {
    throw new Error(`Missing Set-Cookie header for ${cookieName}`);
  }
  for (const entry of cookies as unknown[]) {
    if (typeof entry === 'string' && entry.startsWith(`${cookieName}=`)) {
      return entry;
    }
  }
  throw new Error(`Cookie ${cookieName} not found in Set-Cookie`);
}

function bodyMessage(response: Response): string | undefined {
  const body = response.body as { message?: unknown };
  return typeof body?.message === 'string' ? body.message : undefined;
}

describe('Modular Packaging 4-Tier Live E2E (WP-PKG-6)', () => {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  let app: NestExpressApplication<Server>;
  let prisma: PrismaService;
  let licenseService: LicenseService;
  let tempLicenseDir: string;
  let tempLicensePath: string;
  let originalLicensePath: string | undefined;
  let originalLicenseBypass: string | undefined;
  let originalLicensePathField: string;
  let originalPublicKeyField: string | null;
  let originalMachineIdField: string;
  let adminToken: string;
  let hospitalId: number;
  let authHelper: AuthHelper;
  let ipCounter = 1;

  const nextIp = () => `198.51.100.${(ipCounter++ % 200) + 1}`;

  const activateTier = (
    plan: string,
    modules: string[],
    maxUsers: number,
    extra: Partial<LicensePayload> = {},
  ) => {
    const payload: LicensePayload = {
      hwId: MACHINE_ID,
      hospitalName: HOSPITAL_NAME,
      hwFingerprint: createHash('sha256')
        .update(`${MACHINE_ID}::${HOSPITAL_NAME}`)
        .digest('hex'),
      expiryDate: '2040-12-31',
      plan,
      maxUsers,
      modules,
      subscriptionState: 'ACTIVE',
      enforcementMode: 'FULL',
      ...extra,
    };
    const token = jwt.sign(payload, keys.privateKey, { algorithm: 'RS256' });
    fs.writeFileSync(tempLicensePath, token, 'utf8');
    return licenseService.getStatus(true);
  };

  const getWithAuth = (url: string, token = adminToken) =>
    request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token}`);

  const expectFeatureBlocked = async (url: string, method: 'GET' | 'POST') => {
    const req =
      method === 'POST'
        ? request(app.getHttpServer()).post(url).send({})
        : request(app.getHttpServer()).get(url);
    const res = await req.set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(403);
    expect(bodyMessage(res)).toBe('FEATURE_NOT_LICENSED');
  };

  const seedBillableEncounter = async (suffix: string) => {
    await seedFinancialAccounts(prisma, hospitalId);
    const patient = await prisma.patient.create({
      data: {
        hospitalId,
        mrn: `WP6-${suffix}`,
        fullName: `Synthetic Patient ${suffix}`,
      },
    });
    const encounter = await prisma.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD' },
    });
    const service = await prisma.serviceItem.create({
      data: {
        hospitalId,
        code: `SRV-${suffix}`,
        name: `Clinic Consultation ${suffix}`,
        type: 'CONSULTATION',
        defaultPrice: 125.5,
      },
    });
    await prisma.encounterCharge.create({
      data: {
        hospitalId,
        encounterId: encounter.id,
        serviceItemId: service.id,
        quantity: 1,
        unitPrice: 125.5,
        totalAmount: 125.5,
        sourceType: 'MANUAL',
      },
    });
    return encounter.id;
  };

  beforeAll(async () => {
    // Restore real LicenseService methods mocked by test/setup-e2e.ts so this
    // suite exercises real RS256 signed licenses, LicenseGuard, Shadow Ledger,
    // and concurrent workstation limits end-to-end.
    const licenseProto = LicenseService.prototype as unknown as Record<
      string,
      unknown
    >;
    for (const methodName of ['getStatus', 'isModuleEnabled']) {
      const candidate = licenseProto[methodName];
      if (jest.isMockFunction(candidate)) {
        candidate.mockRestore();
      }
    }

    originalLicensePath = process.env.LICENSE_PATH;
    originalLicenseBypass = process.env.LICENSE_BYPASS;
    tempLicenseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-wp-pkg-6-'));
    tempLicensePath = path.join(tempLicenseDir, 'saraya.lic');
    process.env.LICENSE_PATH = tempLicensePath;
    process.env.LICENSE_BYPASS = 'false';

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestExpressApplication<Server>>();
    app.set('trust proxy', 'loopback');
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    licenseService = app.get(LicenseService);
    authHelper = new AuthHelper(prisma, app.get(JwtService));

    const internalLicense = licenseService as unknown as {
      licenseFilePath: string;
      _publicKey: string | null;
      _machineId: string;
    };
    originalLicensePathField = internalLicense.licenseFilePath;
    originalPublicKeyField = internalLicense._publicKey;
    originalMachineIdField = internalLicense._machineId;
    internalLicense.licenseFilePath = tempLicensePath;
    internalLicense._publicKey = keys.publicKey;
    internalLicense._machineId = MACHINE_ID;
    registerShadowLedgerModeProvider(() =>
      licenseService.isShadowLedgerEnabled(),
    );
  });

  afterAll(async () => {
    clearShadowLedgerModeProvider();
    if (licenseService) {
      const internalLicense = licenseService as unknown as {
        licenseFilePath: string;
        _publicKey: string | null;
        _machineId: string;
      };
      internalLicense.licenseFilePath = originalLicensePathField;
      internalLicense._publicKey = originalPublicKeyField;
      internalLicense._machineId = originalMachineIdField;
      licenseService.getStatus(true);
    }
    if (originalLicensePath === undefined) delete process.env.LICENSE_PATH;
    else process.env.LICENSE_PATH = originalLicensePath;
    if (originalLicenseBypass === undefined) delete process.env.LICENSE_BYPASS;
    else process.env.LICENSE_BYPASS = originalLicenseBypass;

    if (app) await app.close();
    if (
      tempLicenseDir &&
      path.dirname(path.resolve(tempLicenseDir)) ===
        path.resolve(os.tmpdir()) &&
      path.basename(tempLicenseDir).startsWith('saraya-wp-pkg-6-')
    ) {
      fs.rmSync(tempLicenseDir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    const admin = await authHelper.createTestUser('wp6-admin', STAFF_PASSWORD, {
      roles: ['ADMIN'],
      permissions: ALL_TEST_PERMISSIONS,
    });
    adminToken = admin.accessToken;
    hospitalId = admin.user.hospitalId;
  });

  it('enforces CLINIC edition gating and auto-manages Shadow Ledger for invoicing and cash payments', async () => {
    activateTier('CLINIC', CLINIC_MODULES, 10, { offlineMode: true });

    const statusRes = await request(app.getHttpServer())
      .get('/license/status')
      .expect(200);
    expect(statusRes.body).toMatchObject({
      isValid: true,
      plan: 'CLINIC',
      maxWorkstations: 10,
      offlineMode: true,
    });
    expect(licenseService.isShadowLedgerEnabled()).toBe(true);

    // Unlicensed endpoints are blocked with FEATURE_NOT_LICENSED
    const blockedGetRoutes = [
      '/financial-years',
      '/accounting/accounts',
      '/beds/summary',
      '/radiology/catalog',
      '/surgery/cases',
      '/warehouses',
      '/icu/dashboard/stats',
      '/blood-bank/inventory',
      '/quality/dashboard',
      '/archive/stats',
      '/integration/devices',
      '/payment-gateways/configs',
    ];
    for (const route of blockedGetRoutes) {
      await expectFeatureBlocked(route, 'GET');
    }
    await expectFeatureBlocked('/obgyn/anc', 'POST');

    // Licensed clinic routes succeed
    for (const route of ['/patients', '/lab/catalog', '/pharmacy/catalog']) {
      await getWithAuth(route).expect(200);
    }

    // Shadow Ledger: zero pre-seeded FinancialYear/FinancialPeriod rows
    const encounterId = await seedBillableEncounter('CLINIC-1');
    expect(await prisma.financialYear.count({ where: { hospitalId } })).toBe(0);
    expect(
      await prisma.financialPeriod.count({
        where: { financialYear: { hospitalId } },
      }),
    ).toBe(0);

    const invoiceRes = await request(app.getHttpServer())
      .post(`/billing/encounters/${encounterId}/invoices`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(201);
    const invoiceId = (invoiceRes.body as { id: number }).id;

    await request(app.getHttpServer())
      .post(`/cashier/invoices/${invoiceId}/payments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        amount: 125.5,
        method: 'CASH',
        requestId: randomUUID(),
      })
      .expect(201);

    const currentYear = new Date().getUTCFullYear();
    const years = await prisma.financialYear.findMany({
      where: { hospitalId },
      include: { periods: true },
    });
    expect(years).toHaveLength(1);
    expect(years[0].code).toBe(`FY-${currentYear}`);
    expect(years[0].status).toBe('OPEN');
    expect(years[0].periods).toHaveLength(12);
    expect(years[0].periods.every((p) => p.isOpen)).toBe(true);

    const entries = await prisma.accountingEntry.findMany({
      where: { hospitalId },
      include: { lines: true },
    });
    expect(entries.length).toBeGreaterThanOrEqual(1);
    for (const entry of entries) {
      const debitSum = Money.sumPosted(
        ...entry.lines.map((line) => line.debit.toString()),
      );
      const creditSum = Money.sumPosted(
        ...entry.lines.map((line) => line.credit.toString()),
      );
      expect(debitSum.toFixed(3)).toBe(creditSum.toFixed(3));
      expect(debitSum.gt(0)).toBe(true);
    }
  });

  it('enforces live concurrent maxWorkstations (+2 burst buffer) while keeping staff accounts unlimited', async () => {
    activateTier('CLINIC', CLINIC_MODULES, 2, { offlineMode: true });

    // Unlimited individual staff account creation even when maxUsers=2
    const nurseRole = await prisma.role.upsert({
      where: { name: 'NURSE' },
      update: {},
      create: { name: 'NURSE', description: 'Synthetic Nurse Role' },
    });
    expect(nurseRole.name).toBe('NURSE');

    const createdUsernames: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const username = `wp6-nurse-${i}`;
      await request(app.getHttpServer())
        .post('/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          fullName: `Synthetic Nurse ${i}`,
          username,
          password: STAFF_PASSWORD,
          roles: ['NURSE'],
        })
        .expect(201);
      createdUsernames.push(username);
    }
    expect(createdUsernames).toHaveLength(3);

    const loginWithWs = (username: string, wsId: string) =>
      request(app.getHttpServer())
        .post('/auth/login')
        .set('X-Forwarded-For', nextIp())
        .set('X-Workstation-Id', wsId)
        .send({ username, password: STAFF_PASSWORD });

    // limit = 2, burstLimit = 4 => 4 distinct regular staff workstations allowed
    const firstLogin = await loginWithWs('wp6-nurse-1', 'ws-e2e-0001').expect(
      200,
    );
    expect(extractCookieHeader(firstLogin, 'SarayaWorkstation')).toContain(
      'ws-e2e-0001',
    );
    const nurseToken = (firstLogin.body as { accessToken: string }).accessToken;

    await loginWithWs('wp6-nurse-2', 'ws-e2e-0002').expect(200);
    await loginWithWs('wp6-nurse-3', 'ws-e2e-0003').expect(200);
    await loginWithWs('wp6-nurse-1', 'ws-e2e-0004').expect(200);

    const ws1Session = await prisma.staffSession.findFirstOrThrow({
      where: { workstationId: 'ws-e2e-0001', revokedAt: null },
    });
    expect(ws1Session.lastSeenAt).toBeInstanceOf(Date);

    // Re-login on same workstation ws-e2e-0002 does NOT consume a 5th slot and supersedes prior session
    const ws2Before = await prisma.staffSession.findFirstOrThrow({
      where: { workstationId: 'ws-e2e-0002', revokedAt: null },
    });
    await loginWithWs('wp6-nurse-2', 'ws-e2e-0002').expect(200);
    const ws2AfterOld = await prisma.staffSession.findUniqueOrThrow({
      where: { id: ws2Before.id },
    });
    expect(ws2AfterOld.revokedAt).toBeInstanceOf(Date);

    // 5th distinct workstation for regular staff is blocked
    await loginWithWs('wp6-nurse-3', 'ws-e2e-0005').expect(403);

    // ADMIN login is always exempt
    await loginWithWs('wp6-admin', 'ws-admin-0001').expect(200);

    // Workstations admin endpoints reject non-admin callers
    await getWithAuth('/auth/workstations', nurseToken).expect(403);

    // Admin sees 4 distinct non-admin active workstations and limit metadata
    const listRes = await getWithAuth('/auth/workstations').expect(200);
    const listBody = listRes.body as {
      activeCount: number;
      limit: number;
      burstLimit: number;
      items: { sessionId: string; workstationId: string | null }[];
    };
    expect(listBody.activeCount).toBe(4);
    expect(listBody.limit).toBe(2);
    expect(listBody.burstLimit).toBe(4);

    // Revoking one workstation session frees a slot for ws-e2e-0005
    await request(app.getHttpServer())
      .delete(`/auth/workstations/${ws1Session.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(204);

    await loginWithWs('wp6-nurse-3', 'ws-e2e-0005').expect(200);
  });

  it('enforces MEDICAL_CENTER edition gating and keeps accounting fail-closed when ACCOUNTS is licensed', async () => {
    activateTier('MEDICAL_CENTER', MEDICAL_CENTER_MODULES, 25);
    expect(licenseService.isShadowLedgerEnabled()).toBe(false);

    for (const route of [
      '/financial-years',
      '/beds/summary',
      '/radiology/catalog',
      '/surgery/cases',
      '/warehouses',
    ]) {
      await getWithAuth(route).expect(200);
    }

    for (const route of [
      '/icu/dashboard/stats',
      '/blood-bank/inventory',
      '/quality/dashboard',
      '/archive/stats',
      '/integration/devices',
      '/payment-gateways/configs',
    ]) {
      await expectFeatureBlocked(route, 'GET');
    }

    // Fail-closed accounting: zero FinancialYear rows with ACCOUNTS licensed must reject invoicing
    const encounterId = await seedBillableEncounter('MC-1');
    expect(await prisma.financialYear.count({ where: { hospitalId } })).toBe(0);
    await request(app.getHttpServer())
      .post(`/billing/encounters/${encounterId}/invoices`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(400);
    expect(await prisma.financialYear.count({ where: { hospitalId } })).toBe(0);
  });

  it('enforces HOSPITAL edition gating while blocking ENTERPRISE/Add-On modules', async () => {
    activateTier('HOSPITAL', HOSPITAL_MODULES, 60);

    for (const route of [
      '/icu/dashboard/stats',
      '/blood-bank/inventory',
      '/quality/dashboard',
      '/archive/stats',
      '/integration/devices',
    ]) {
      await getWithAuth(route).expect(200);
    }

    await expectFeatureBlocked('/payment-gateways/configs', 'GET');
    await expectFeatureBlocked('/obgyn/anc', 'POST');
  });

  it('allows all 24 features under ENTERPRISE edition', async () => {
    activateTier('ENTERPRISE', ENTERPRISE_MODULES, 500);

    await getWithAuth('/payment-gateways/configs').expect(200);
    const obgynRes = await request(app.getHttpServer())
      .post('/obgyn/anc')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(obgynRes.status).not.toBe(403);
    expect(bodyMessage(obgynRes)).not.toBe('FEATURE_NOT_LICENSED');
  });
});
