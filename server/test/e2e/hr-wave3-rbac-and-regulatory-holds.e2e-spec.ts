// server/test/e2e/hr-wave3-rbac-and-regulatory-holds.e2e-spec.ts
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import { StaffCategory, SystemAccountKey } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Money } from '../../src/common/utils/money.util';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('Enterprise RBAC 2.0 & HR-Wave 3 (Catalog Auto-Sync, Custom Roles, Absence Gate, Regulatory Holds, Release Hold & CLOSED)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;
  let hospitalId: number;
  let adminUserId: number;
  let adminToken: string;
  let hrToken: string;
  let financeToken: string;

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

    const admin = await auth.createTestUser('w3-admin', 'synthetic', {
      roles: ['ADMIN'],
      permissions: ['users:view', 'users:manage', 'hr:view', 'payroll:view'],
    });
    hospitalId = admin.user.hospitalId;
    adminUserId = admin.user.id;
    adminToken = admin.accessToken;

    const hr = await auth.createTestUser('w3-hr', 'synthetic', {
      hospitalId,
      permissions: [
        'hr:view',
        'hr:manage',
        'payroll:view',
        'payroll:prepare',
        'attendance:manage',
      ],
    });
    hrToken = hr.accessToken;

    const finance = await auth.createTestUser('w3-finance', 'synthetic', {
      hospitalId,
      permissions: [
        'hr:view',
        'payroll:view',
        'payroll:approve',
        'payroll:disburse',
        'payroll:reverse',
        'payroll:hold:release',
        'payroll:close',
      ],
    });
    financeToken = finance.accessToken;

    await db.user.updateMany({
      where: { hospitalId },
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
        name: 'مصروف الرواتب',
        type: 'EXPENSE',
      },
      {
        key: SystemAccountKey.EMPLOYER_SOCIAL_SECURITY_EXPENSE,
        code: '500160',
        name: 'ضمان جهة العمل',
        type: 'EXPENSE',
      },
      {
        key: SystemAccountKey.SALARIES_PAYABLE,
        code: '200300',
        name: 'رواتب مستحقة',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.SOCIAL_SECURITY_PAYABLE,
        code: '200360',
        name: 'التزامات الضمان',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.SOLIDARITY_FUND_PAYABLE,
        code: '200380',
        name: 'صندوق التضامن',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.PAYROLL_TAX_PAYABLE,
        code: '200370',
        name: 'ضريبة المرتبات',
        type: 'LIABILITY',
      },
      {
        key: SystemAccountKey.EMPLOYEE_DEDUCTIONS_PAYABLE,
        code: '200350',
        name: 'استقطاعات',
        type: 'LIABILITY',
      },
    ];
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
      await db.systemAccountMapping.create({
        data: { hospitalId, key: d.key, accountId: acc.id, isActive: true },
      });
    }
  });

  it('syncs RBAC 2.0 catalog, manages custom roles safely, enforces absence gate & medical credential holds, releases hold on renewal, and closes payroll', async () => {
    // 1. RBAC 2.0 catalog sync (creates FINANCE_MANAGER, HR_MANAGER, HR_OFFICER, AUDITOR & strips payroll:manage from HR)
    const hrRole = await db.role.upsert({
      where: { name: 'HR' },
      update: {},
      create: { name: 'HR', isSystem: true },
    });
    const legacyManage = await db.permission.upsert({
      where: { code: 'payroll:manage' },
      update: {},
      create: { code: 'payroll:manage', description: 'Legacy' },
    });
    await db.rolePermission.upsert({
      where: {
        roleId_permissionId: {
          roleId: hrRole.id,
          permissionId: legacyManage.id,
        },
      },
      update: {},
      create: { roleId: hrRole.id, permissionId: legacyManage.id },
    });

    const syncRes = await request(app.getHttpServer())
      .post('/users/roles/sync-catalog')
      .auth(adminToken, { type: 'bearer' })
      .expect(201);
    expect(
      (syncRes.body as { rolesSynced: number }).rolesSynced,
    ).toBeGreaterThanOrEqual(6);

    const hrRoleAfter = await db.role.findUniqueOrThrow({
      where: { name: 'HR' },
      include: { rolePermissions: { include: { permission: true } } },
    });
    expect(
      hrRoleAfter.rolePermissions.some(
        (rp) => rp.permission.code === 'payroll:manage',
      ),
    ).toBe(false);
    expect(
      hrRoleAfter.rolePermissions.some(
        (rp) => rp.permission.code === 'payroll:prepare',
      ),
    ).toBe(true);

    const fmRole = await db.role.findUnique({
      where: { name: 'FINANCE_MANAGER' },
    });
    expect(fmRole).toBeTruthy();

    // 2. Non-admin with ONLY users:manage cannot mutate roles (403); hospital ADMIN can create, update, and delete custom role
    const nonAdmin = await auth.createTestUser('w3-nonadmin', 'synthetic', {
      hospitalId,
      permissions: ['users:manage'],
    });
    await request(app.getHttpServer())
      .post('/users/roles/sync-catalog')
      .auth(nonAdmin.accessToken, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .post('/users/roles')
      .auth(nonAdmin.accessToken, { type: 'bearer' })
      .send({ name: 'FORBIDDEN_ROLE', description: 'ممنوع' })
      .expect(403);

    const customRes = await request(app.getHttpServer())
      .post('/users/roles')
      .auth(adminToken, { type: 'bearer' })
      .send({ name: 'PAYROLL_REVIEWER', description: 'مدقق رواتب' })
      .expect(201);
    const customRoleId = (customRes.body as { id: number }).id;

    const pView = await db.permission.findUniqueOrThrow({
      where: { code: 'payroll:view' },
    });
    await request(app.getHttpServer())
      .patch(`/users/roles/${customRoleId}/permissions`)
      .auth(nonAdmin.accessToken, { type: 'bearer' })
      .send({ permissionIds: [pView.id] })
      .expect(403);
    await request(app.getHttpServer())
      .delete(`/users/roles/${customRoleId}`)
      .auth(nonAdmin.accessToken, { type: 'bearer' })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/users/roles/${customRoleId}/permissions`)
      .auth(adminToken, { type: 'bearer' })
      .send({ permissionIds: [pView.id] })
      .expect(200);

    await request(app.getHttpServer())
      .delete(`/users/roles/${hrRole.id}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(400);

    await request(app.getHttpServer())
      .delete(`/users/roles/${customRoleId}`)
      .auth(adminToken, { type: 'bearer' })
      .expect(200);

    // 3. Configure Statutory Policy with BOTH enforceUnresolvedAbsenceGate & enforceRegulatoryHolds enabled
    await request(app.getHttpServer())
      .put('/payroll/statutory-policy')
      .auth(financeToken, { type: 'bearer' })
      .send({
        name: 'سياسة السرايا الرقابية',
        effectiveFrom: '2025-07-01',
        employeeSocialSecurityRate: '0',
        employerSocialSecurityRate: '0',
        solidarityEnabled: false,
        taxEnabled: false,
        enforceFourEyesApproval: true,
        enforceUnresolvedAbsenceGate: true,
        enforceRegulatoryHolds: true,
      })
      .expect(200);

    // Create 1 admin staff (no hold) and 1 nurse (MEDICAL/NURSING -> requires license + health cert)
    const adminStaff = await db.employee.create({
      data: {
        hospitalId,
        employeeNo: 'EMP-ADM-W3',
        firstNameAr: 'أحمد',
        lastNameAr: 'المدني',
        fullName: 'أحمد المدني',
        staffCategory: StaffCategory.ADMINISTRATIVE,
        hireDate: new Date('2025-01-01T00:00:00.000Z'),
        basicSalary: '1000.000',
        isActive: true,
      },
    });
    const nurseStaff = await db.employee.create({
      data: {
        hospitalId,
        employeeNo: 'EMP-NRS-W3',
        firstNameAr: 'فاطمة',
        lastNameAr: 'الترهوني',
        fullName: 'فاطمة الترهوني',
        staffCategory: StaffCategory.NURSING,
        hireDate: new Date('2025-01-01T00:00:00.000Z'),
        basicSalary: '2000.000',
        isActive: true,
      },
    });

    // Unresolved ABSENT record blocks payroll generation (400)
    const absentRec = await db.attendanceRecord.create({
      data: {
        hospitalId,
        employeeId: adminStaff.id,
        date: new Date('2026-11-05T00:00:00.000Z'),
        status: 'ABSENT',
      },
    });
    await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(hrToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(400);

    // Classify absence as AUTHORIZED -> generation now succeeds
    await db.attendanceRecord.update({
      where: { id: absentRec.id },
      data: { absenceAuthorization: 'AUTHORIZED' },
    });

    // Give nurse EXPIRED practice license & valid health cert -> nurse slip must be HOLD
    const expiredLic = await db.staffCredential.create({
      data: {
        hospitalId,
        employeeId: nurseStaff.id,
        staffCategory: 'ALLIED_HEALTH',
        credentialType: 'PRACTICE_LICENSE',
        title: 'إذن مزاولة تمريض',
        licenseNumber: 'LIC-NRS-01',
        issuingAuthority: 'وزارة الصحة',
        issueDate: new Date('2024-01-01T00:00:00.000Z'),
        expiryDate: new Date('2026-10-01T00:00:00.000Z'),
        status: 'ACTIVE',
        verifiedById: adminUserId,
        verifiedAt: new Date('2024-01-02T00:00:00.000Z'),
        createdById: adminUserId,
      },
    });
    await db.staffCredential.create({
      data: {
        hospitalId,
        employeeId: nurseStaff.id,
        staffCategory: 'ALLIED_HEALTH',
        credentialType: 'HEALTH_CERTIFICATE',
        title: 'شهادة صحية',
        licenseNumber: 'HLT-NRS-01',
        issuingAuthority: 'المركز الصحي',
        issueDate: new Date('2026-01-01T00:00:00.000Z'),
        expiryDate: new Date('2028-01-01T00:00:00.000Z'),
        status: 'ACTIVE',
        verifiedById: adminUserId,
        verifiedAt: new Date('2026-01-02T00:00:00.000Z'),
        createdById: adminUserId,
      },
    });

    const genRes = await request(app.getHttpServer())
      .post('/payroll/generate')
      .auth(hrToken, { type: 'bearer' })
      .send({ month: 11, year: 2026 })
      .expect(201);
    const runId = (genRes.body as { id: number }).id;

    // Verify policy snapshot persisted
    const runRow = await db.payrollRun.findUniqueOrThrow({
      where: { id: runId },
    });
    expect(
      (runRow.policySnapshotJson as { enforceRegulatoryHolds: boolean })
        .enforceRegulatoryHolds,
    ).toBe(true);

    const adminSlip = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: runId, employeeId: adminStaff.id },
    });
    const nurseSlip = await db.payrollSlip.findFirstOrThrow({
      where: { payrollRunId: runId, employeeId: nurseStaff.id },
    });
    expect(adminSlip.isHold).toBe(false);
    expect(nurseSlip.isHold).toBe(true);

    // Submit & Finance approve
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/submit`)
      .auth(hrToken, { type: 'bearer' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/approve`)
      .auth(financeToken, { type: 'bearer' })
      .expect(201);

    // Bank export excludes held nurse slip
    const bankJson = await request(app.getHttpServer())
      .get(`/payroll/${runId}/bank-export?format=json`)
      .auth(financeToken, { type: 'bearer' })
      .expect(200);
    expect(bankJson.body).toMatchObject({
      count: 1,
      totalNet: '1000.000',
      runTotalNet: '3000.000',
      rows: [{ netSalary: '1000.000' }],
    });

    // Partial disbursement pays ONLY unheld admin slip (1000.000, NOT 3000.000)
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/disburse`)
      .auth(financeToken, { type: 'bearer' })
      .send({ paymentMethod: 'BANK', paymentReference: 'PARTIAL-W3' })
      .expect(201);

    const paidRun = await db.payrollRun.findUniqueOrThrow({
      where: { id: runId },
    });
    expect(Money.toDbString(paidRun.bankDisbursedAmount)).toBe('1000.000');

    // Closing blocked while nurse slip is still held (400)
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/close`)
      .auth(financeToken, { type: 'bearer' })
      .expect(400);

    // Release hold blocked before license renewal (400)
    await request(app.getHttpServer())
      .post(`/payroll/${runId}/slips/${nurseSlip.id}/release-hold`)
      .auth(financeToken, { type: 'bearer' })
      .send({ paymentMethod: 'BANK' })
      .expect(400);

    // Renew nurse practice license -> release hold succeeds & posts individual disbursement GL
    await db.staffCredential.update({
      where: { id: expiredLic.id },
      data: { expiryDate: new Date('2028-12-31T00:00:00.000Z') },
    });
    const relRes = await request(app.getHttpServer())
      .post(`/payroll/${runId}/slips/${nurseSlip.id}/release-hold`)
      .auth(financeToken, { type: 'bearer' })
      .send({ paymentMethod: 'BANK' })
      .expect(201);
    expect((relRes.body as { isHold: boolean; isPaid: boolean }).isHold).toBe(
      false,
    );
    expect((relRes.body as { isPaid: boolean }).isPaid).toBe(true);

    // A separate release posting must not be included again in the original bank file.
    const originalBatch = await request(app.getHttpServer())
      .get(`/payroll/${runId}/bank-export?format=json`)
      .auth(financeToken, { type: 'bearer' })
      .expect(200);
    expect(originalBatch.body).toMatchObject({
      count: 1,
      totalNet: '1000.000',
      rows: [{ netSalary: '1000.000' }],
    });

    // Now closing succeeds (PAID -> CLOSED)
    const closeRes = await request(app.getHttpServer())
      .post(`/payroll/${runId}/close`)
      .auth(financeToken, { type: 'bearer' })
      .expect(201);
    expect((closeRes.body as { status: string }).status).toBe('CLOSED');

    // Employee self-service (/hr/my/payslips & detail) MUST keep returning CLOSED payslips
    const selfUser = await auth.createTestUser('w3-self-emp', 'synthetic', {
      hospitalId,
      permissions: ['hr:self:view'],
    });
    await db.employee.update({
      where: { id: adminStaff.id },
      data: { userId: selfUser.user.id },
    });
    const mySlipsRes = await request(app.getHttpServer())
      .get('/hr/my/payslips')
      .auth(selfUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect(
      (mySlipsRes.body as Array<{ id: number; status: string }>).some(
        (s) => s.id === adminSlip.id && s.status === 'CLOSED',
      ),
    ).toBe(true);
    const mySlipDetailRes = await request(app.getHttpServer())
      .get(`/hr/my/payslips/${adminSlip.id}`)
      .auth(selfUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect(
      (mySlipDetailRes.body as { payrollRun: { status: string } }).payrollRun
        .status,
    ).toBe('CLOSED');
  });
});
