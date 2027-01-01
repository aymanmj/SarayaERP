import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { Gender, SystemAccountKey } from '@prisma/client';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('OB-Wave 3B: Full MedITEX & IDEAS Suite (Follicle Log, Lab KPIs, Signed Consents, Epidural Billing, CTG Cat-III, Cryo ZPL & Mix-Up Prevention, Auto-Billing Renewal)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;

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
  });

  it('executes full OB-Wave 3B lifecycle end-to-end with Money billing, ZPL straw barcode, mix-up blocking, CTG Cat-III, and signed consents', async () => {
    const obUser = await auth.createTestUser('ob-w3b-doc', 'synthetic', {
      permissions: ['obgyn:view', 'obgyn:manage', 'patients:view'],
    });
    const hospitalId = obUser.user.hospitalId;

    const witnessUser = await auth.createTestUser('ob-w3b-wit', 'synthetic', {
      hospitalId,
      permissions: ['obgyn:view', 'obgyn:manage', 'obgyn:witness'],
    });

    // Seed open current FinancialYear/Period + basic accounts for automated billing
    const yr = new Date().getUTCFullYear();
    const fy = await db.financialYear.create({
      data: {
        hospitalId,
        name: `FY ${yr}`,
        code: `FY-${yr}`,
        startDate: new Date(Date.UTC(yr, 0, 1)),
        endDate: new Date(Date.UTC(yr + 1, 0, 1) - 1),
        status: 'OPEN',
        isCurrent: true,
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

    const revAcc = await db.account.create({
      data: {
        hospitalId,
        code: '400100',
        name: 'إيرادات خدمات طبية',
        type: 'REVENUE',
        isActive: true,
      },
    });
    const arAcc = await db.account.create({
      data: {
        hospitalId,
        code: '120100',
        name: 'ذمم المرضى',
        type: 'ASSET',
        isActive: true,
      },
    });
    await db.systemAccountMapping.createMany({
      data: [
        {
          hospitalId,
          key: SystemAccountKey.REVENUE_OUTPATIENT,
          accountId: revAcc.id,
        },
        {
          hospitalId,
          key: SystemAccountKey.REVENUE_INPATIENT,
          accountId: revAcc.id,
        },
        {
          hospitalId,
          key: SystemAccountKey.RECEIVABLE_PATIENTS,
          accountId: arAcc.id,
        },
      ],
    });

    const svcCat = await db.serviceCategory.create({
      data: { hospitalId, code: 'OB-CAT', name: 'خدمات نساء وولادة' },
    });
    await db.serviceItem.createMany({
      data: [
        {
          hospitalId,
          categoryId: svcCat.id,
          code: 'NVD_PKG',
          name: 'باقة ولادة طبيعية',
          type: 'PROCEDURE',
          defaultPrice: '1500.000',
          isActive: true,
        },
        {
          hospitalId,
          categoryId: svcCat.id,
          code: 'EPIDURAL_PKG',
          name: 'إبرة الظهر (Epidural)',
          type: 'PROCEDURE',
          defaultPrice: '350.000',
          isActive: true,
        },
        {
          hospitalId,
          categoryId: svcCat.id,
          code: 'CRYO_RENEWAL_YEARLY',
          name: 'تجديد تخزين بنك التجميد السنوي',
          type: 'PROCEDURE',
          defaultPrice: '450.000',
          isActive: true,
        },
      ],
    });

    const mother = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OBW3B-F-01',
        fullName: 'أمل سالم محمد',
        gender: Gender.FEMALE,
        dateOfBirth: new Date('1993-04-01T00:00:00.000Z'),
      },
    });

    const draftConsent = await db.consentForm.create({
      data: {
        hospitalId,
        patientId: mother.id,
        formType: 'IVF',
        title: 'موافقة مسودة غير موقعة',
        content: 'نص مسودة',
        status: 'DRAFT',
      },
    });

    const signedConsent = await db.consentForm.create({
      data: {
        hospitalId,
        patientId: mother.id,
        formType: 'IVF',
        title: 'موافقة الولادة والخصوبة الموقّعة',
        content: 'نص موقّع',
        status: 'SIGNED',
        signedAt: new Date(),
        signedByRef: 'Patient',
        signature: 'fixture',
      },
    });

    // 1. Daily follicle log -> automatic peak E2 (3800) OHSS HIGH + Institutional KPIs summary
    const caseRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cases')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ femalePatientId: mother.id, infertilityType: 'UNEXPLAINED' })
      .expect(201);
    const caseId = (caseRes.body as { id: number }).id;

    // DRAFT consent rejected (400)
    await request(app.getHttpServer())
      .post('/obgyn/fertility/cycles')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ fertilityCaseId: caseId, consentFormId: draftConsent.id })
      .expect(400);

    const consent = async (
      formType: import('@prisma/client').ConsentFormType,
    ) =>
      (
        await db.consentForm.create({
          data: {
            hospitalId: hospitalId,
            patientId: mother.id,
            formType,
            title: 'Synthetic consent',
            content: 'Synthetic procedure',
            status: 'SIGNED',
            signedAt: new Date(),
            signedByRef: 'Patient',
            signature: 'fixture',
          },
        })
      ).id;
    const approve = (
      r: { body: unknown },
      token = witnessUser.accessToken,
      barcode = 'STRAW-004',
    ) =>
      request(app.getHttpServer())
        .post(
          '/obgyn/fertility/cryo/requests/' +
            (r.body as { requestId: number }).requestId +
            '/confirm',
        )
        .auth(token, { type: 'bearer' })
        .send({ scannedBarcode: barcode, patientMrn: mother.mrn });
    const cycleRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cycles')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        fertilityCaseId: caseId,
        cycleType: 'ICSI',
        consentFormId: signedConsent.id,
      })
      .expect(201);
    const cycleId = (cycleRes.body as { id: number }).id;

    const updCycle = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cycles/${cycleId}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        eggsRetrieved: 12,
        eggsMatureMII: 10,
        eggsInjected: 10,
        eggsFertilized2PN: 8,
        embryosDay5: 4,
        embryosTransferred: 1,
        clinicalPregnancyConfirmed: true,
        monitoringVersion: 0,
        follicleMonitoringJson: {
          entries: [
            { day: 5, e2PgMl: 950, rightMaxMm: 12, leftMaxMm: 11 },
            { day: 9, e2PgMl: 3800, rightMaxMm: 20, leftMaxMm: 18 },
          ],
        },
      })
      .expect(200);
    expect((updCycle.body as { ohssRiskLevel: string }).ohssRiskLevel).toBe(
      'HIGH',
    );

    const kpiRes = await request(app.getHttpServer())
      .get('/obgyn/fertility/kpis/summary')
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect(kpiRes.body).toMatchObject({
      totalCycles: 1,
      avgMaturationRatePct: 83.3,
      avgFertilizationRatePct: 80,
      avgBlastulationRatePct: 50,
      clinicalPregnancyRatePct: 100,
      highOhssCount: 1,
    });

    const patchLog = (monitoringVersion: number) =>
      request(app.getHttpServer())
        .patch('/obgyn/fertility/cycles/' + cycleId)
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({
          monitoringVersion,
          follicleMonitoringJson: { peakE2PgMl: 500 },
        });
    await patchLog(1).expect(200);
    await patchLog(1).expect(409);
    const concurrent = await Promise.all([patchLog(2), patchLog(2)]);
    expect(concurrent.map((r) => r.status).sort()).toEqual([200, 409]);
    const addDay = (extra: Record<string, unknown>) =>
      request(app.getHttpServer())
        .patch('/obgyn/fertility/cycles/' + cycleId)
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({
          monitoringVersion: 3,
          follicleMonitoringJson: {
            entries: [
              { day: 5, e2PgMl: 950, rightMaxMm: 12, leftMaxMm: 11 },
              { day: 9, e2PgMl: 3800, rightMaxMm: 20, leftMaxMm: 18 },
              { day: 10, ...extra },
            ],
          },
        });
    for (const invalid of [
      { date: '2027-02-30' },
      { foo: 1 },
      { leftFolliclesMm: [-1] },
      { rightFolliclesMm: ['10'] },
    ]) {
      await addDay(invalid).expect(400);
    }
    await addDay({
      date: '2027-01-02',
      leftFolliclesMm: [10, 11],
      rightFolliclesMm: [12.5],
      p4NgMl: null,
    }).expect(200);
    const kept = await db.iVFCycle.findUniqueOrThrow({
      where: { id: cycleId },
    });
    expect(
      (kept.follicleMonitoringJson as { entries: unknown[] }).entries,
    ).toHaveLength(3);
    expect(kept.monitoringVersion).toBe(4);
    expect(
      await db.auditLog.count({
        where: { action: 'IVF_MONITORING_UPDATED', hospitalId },
      }),
    ).toBe(4);
    expect(kept.ohssRiskLevel).toBe('HIGH');
    // 2. CTG Telemetry Category III -> chained alert audit
    const enc = await db.encounter.create({
      data: {
        hospitalId,
        patientId: mother.id,
        type: 'IPD',
        status: 'OPEN',
      },
    });
    const ctgRes = await request(app.getHttpServer())
      .post(`/obgyn/deliveries/ctg/${enc.id}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        baselineFhrBpm: 95,
        variabilityBpm: 0,
        decelerationType: 'LATE',
        deviceSource: 'CTG-SIM',
      })
      .expect(201);
    expect((ctgRes.body as { category: string }).category).toBe('CATEGORY_III');

    // 3. Delivery with DRAFT consent blocked (400), SIGNED + epiduralGiven creates EPIDURAL_PKG charge
    await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        encounterId: enc.id,
        deliveryMethod: 'NVD',
        babyCount: 1,
        consentFormId: draftConsent.id,
        babies: [{ gender: 'FEMALE', birthTime: '2027-01-01T12:00:00.000Z' }],
      })
      .expect(400);

    const finance = await auth.createTestUser('finance-ob', 'synthetic', {
      hospitalId,
      permissions: ['billing:manage', 'consent-forms:manage'],
    });
    const epidural = await db.serviceItem.update({
      where: { code: 'EPIDURAL_PKG' },
      data: { isActive: false },
    });
    const signed = await consent('OB_DELIVERY');
    const birth = await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        encounterId: enc.id,
        deliveryMethod: 'NVD',
        epiduralGiven: true,
        babyCount: 1,
        consentFormId: signed,
        babies: [{ gender: 'FEMALE', birthTime: '2027-01-01T12:00:00.000Z' }],
      })
      .expect(201);

    const deliveryId = (birth.body as { id: number }).id;
    expect(birth.body).toMatchObject({
      billingIssue: 'REVIEW_REQUIRED',
      billingFailure: 'PRICE_NOT_READY',
    });
    const http = request(app.getHttpServer());
    await http
      .put('/consent-forms/' + signed + '/revoke')
      .auth(finance.accessToken, { type: 'bearer' })
      .expect(409);
    expect(
      (await db.consentForm.findUniqueOrThrow({ where: { id: signed } }))
        .status,
    ).toBe('SIGNED');
    const retry = (token = finance.accessToken) =>
      http
        .post('/obgyn/deliveries/' + deliveryId + '/billing/retry')
        .auth(token, { type: 'bearer' });
    await retry(obUser.accessToken).expect(403);
    const review = await http
      .get('/obgyn/deliveries/billing/review')
      .auth(finance.accessToken, { type: 'bearer' })
      .expect(200);
    expect(review.body).toMatchObject({
      items: [{ id: deliveryId, billingAttempts: 1 }],
    });
    await retry().expect(409);
    expect(
      await db.encounterCharge.count({ where: { encounterId: enc.id } }),
    ).toBe(0);
    await db.serviceItem.update({
      where: { id: epidural.id },
      data: { isActive: true },
    });
    await db.serviceItem.update({
      where: { code: 'NVD_PKG' },
      data: { defaultPrice: '1900.0000' },
    });
    const otherSite = await db.hospital.create({
      data: { code: 'EXTERNAL', name: 'External' },
    });
    const outsider = await auth.createTestUser('outside-finance', 'synthetic', {
      hospitalId: otherSite.id,
      permissions: ['billing:manage'],
    });
    await retry(outsider.accessToken).expect(404);
    const existing = await db.encounterCharge.create({
      data: {
        hospitalId,
        encounterId: enc.id,
        serviceItemId: epidural.id,
        quantity: 1,
        unitPrice: '350.0000',
        totalAmount: '350.000',
        sourceType: 'OTHER',
      },
    });
    await retry().expect(409);
    expect(await db.invoice.count({ where: { encounterId: enc.id } })).toBe(0);
    await db.encounterCharge.delete({ where: { id: existing.id } });
    const [paid, repeated] = await Promise.all([
      retry().expect(201),
      retry().expect(201),
    ]);
    expect(repeated.body).toEqual(paid.body);
    expect(await db.invoice.count({ where: { encounterId: enc.id } })).toBe(1);
    expect(
      await db.auditLog.count({
        where: { action: 'OB_BILLING_SETTLED', hospitalId },
      }),
    ).toBe(1);
    expect(
      await db.deliveryAdmission.findUnique({ where: { id: deliveryId } }),
    ).toMatchObject({
      billingAttempts: 4,
      billingIssue: null,
      billingFailure: null,
    });
    const charges = await db.encounterCharge.findMany({
      where: { encounterId: enc.id },
      include: { serviceItem: true },
    });
    expect(charges).toHaveLength(2);
    expect(
      charges
        .find((c) => c.serviceItem.code === 'NVD_PKG')
        ?.totalAmount.toFixed(3),
    ).toBe('1500.000');
    const epiduralCharge = charges.find(
      (c) => c.serviceItem?.code === 'EPIDURAL_PKG',
    );
    expect(epiduralCharge).toBeDefined();
    expect(epiduralCharge?.totalAmount.toFixed(3)).toBe('350.000');

    // 4. CryoBank barcodeCode, ZPL Straw Label, Mix-Up Prevention & Auto-Billing Annual Renewal
    const tankRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/tanks')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ code: 'TANK-3B', name: 'خزان 3B' })
      .expect(201);
    const canRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/canisters')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ tankId: (tankRes.body as { id: number }).id, code: 'CAN-3B' })
      .expect(201);

    const wrongOwner = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OTHER-004',
        gender: 'FEMALE',
        fullName: 'Other patient',
      },
    });
    const startFreeze = (patientId: number, consentFormId: number) =>
      request(app.getHttpServer())
        .post('/obgyn/fertility/cryo/items')
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({
          canisterId: (canRes.body as { id: number }).id,
          patientId,
          ivfCycleId: cycleId,
          itemType: 'EMBRYO_D5',
          witnessUserId: witnessUser.user.id,
          consentFormId,
          scannedBarcode: 'REV-0001',
        });
    const revocable = await consent('CRYO_FREEZE');
    await startFreeze(wrongOwner.id, revocable).expect(400);
    await startFreeze(mother.id, await consent('IVF')).expect(400);
    const toRevoke = await startFreeze(mother.id, revocable).expect(201);
    await db.consentForm.update({
      where: { id: revocable },
      data: { status: 'REVOKED' },
    });
    await approve(toRevoke, witnessUser.accessToken, 'REV-0001').expect(400);
    const freezeReq = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        canisterId: (canRes.body as { id: number }).id,
        patientId: mother.id,
        itemType: 'EMBRYO_D5',
        witnessUserId: witnessUser.user.id,
        ivfCycleId: cycleId,
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_FREEZE'),
      })
      .expect(201);
    await approve(freezeReq, obUser.accessToken).expect(403);
    await approve(freezeReq, witnessUser.accessToken, 'OTHER').expect(400);
    expect(await db.cryoItem.count({ where: { patientId: mother.id } })).toBe(
      0,
    );
    const cryoRes = await approve(freezeReq).expect(201);
    await approve(freezeReq).expect(404);
    const cryoId = (cryoRes.body as { id: number }).id;
    const barcodeCode = (cryoRes.body as { barcodeCode: string }).barcodeCode;
    expect(barcodeCode).toBe('STRAW-004');

    const labelRes = await request(app.getHttpServer())
      .get(`/integration/labels/cryo-straw/${cryoId}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect((labelRes.body as { kind: string; zpl: string }).kind).toBe(
      'CRYO_STRAW',
    );
    expect((labelRes.body as { zpl: string }).zpl).toContain(barcodeCode);

    // Wrong barcode -> blocked (400) + audit CRYO_WITNESS_MISMATCH_BLOCKED
    await request(app.getHttpServer())
      .post(`/obgyn/fertility/cryo/items/${cryoId}/witness-verify`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        scannedBarcode: 'WRONG-BARCODE-999',
        witnessUserId: witnessUser.user.id,
        verificationMode: 'BARCODE_SCAN',
      })
      .expect(400);

    // Matching barcode -> verified (201) + audit CRYO_WITNESS_SCAN_VERIFIED
    const verifyRes = await request(app.getHttpServer())
      .post(`/obgyn/fertility/cryo/items/${cryoId}/witness-verify`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        scannedBarcode: barcodeCode,
        witnessUserId: witnessUser.user.id,
        verificationMode: 'RFID_HARDWARE',
        hardwareReaderId: 'RI-WITNESS-01',
      })
      .expect(201);
    expect((verifyRes.body as { verified: boolean }).verified).toBe(true);

    // Renew 2 years -> auto-issues invoice for 900.000 LYD (450 * 2) via Money
    const renewRes = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoId}/renew`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ renewalYears: 2, requestId: 'annual-2027', expectedCount: 0 })
      .expect(200);
    const renewBody = renewRes.body as {
      renewalCount: number;
      renewalInvoiceId: number | null;
      renewalAmount: string | null;
    };
    expect(renewBody.renewalCount).toBe(1);
    expect(renewBody.renewalAmount).toBe('900.000');
    expect(renewBody.renewalInvoiceId).toBeTruthy();

    const renew = (requestId: string) =>
      request(app.getHttpServer())
        .patch('/obgyn/fertility/cryo/items/' + cryoId + '/renew')
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({ renewalYears: 2, expectedCount: 0, requestId });
    await renew('annual-2027').expect(200);
    await renew('different-ref').expect(409);
    expect(await db.cryoRenewal.count({ where: { itemId: cryoId } })).toBe(1);
    // Concurrent replays have one receipt, one invoice, one increment.
    const raceRenew = () =>
      request(app.getHttpServer())
        .patch('/obgyn/fertility/cryo/items/' + cryoId + '/renew')
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({ renewalYears: 1, expectedCount: 1, requestId: 'race-2027' });
    const [one, two] = await Promise.all([
      raceRenew().expect(200),
      raceRenew().expect(200),
    ]);
    expect((one.body as { renewalInvoiceId: number }).renewalInvoiceId).toBe(
      (two.body as { renewalInvoiceId: number }).renewalInvoiceId,
    );
    expect(await db.cryoRenewal.count({ where: { itemId: cryoId } })).toBe(2);
    const startThaw = (consentFormId: number, scannedBarcode?: string) =>
      request(app.getHttpServer())
        .patch('/obgyn/fertility/cryo/items/' + cryoId + '/thaw')
        .auth(obUser.accessToken, { type: 'bearer' })
        .send({
          consentFormId,
          scannedBarcode,
          witnessUserId: witnessUser.user.id,
        });
    const first = await consent('CRYO_THAW');
    await startThaw(first).expect(400);
    const pending = await startThaw(first, barcodeCode).expect(200);
    const other = await startThaw(
      await consent('CRYO_THAW'),
      barcodeCode,
    ).expect(200);
    const outcomes = await Promise.all([approve(pending), approve(other)]);
    expect(outcomes.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(
      await db.auditLog.count({
        where: { hospitalId, action: 'CRYO_THAW_ITEM', entityId: cryoId },
      }),
    ).toBe(1);
    // Verify all Wave 3B chained audit entries exist
    const audits = await db.auditLog.findMany({
      where: {
        hospitalId,
        action: {
          in: [
            'IVF_HIGH_OHSS_RISK_ALERT',
            'CTG_CATEGORY_III_ALERT',
            'CRYO_WITNESS_MISMATCH_BLOCKED',
            'CRYO_WITNESS_SCAN_VERIFIED',
            'CRYO_STORAGE_RENEWED',
          ],
        },
        hash: { not: null },
      },
      select: { action: true },
    });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'IVF_HIGH_OHSS_RISK_ALERT',
        'CTG_CATEGORY_III_ALERT',
        'CRYO_WITNESS_MISMATCH_BLOCKED',
        'CRYO_WITNESS_SCAN_VERIFIED',
        'CRYO_STORAGE_RENEWED',
      ]),
    );
  });
});
