import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { Gender } from '@prisma/client';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('OB-Wave 3: MedITEX IVF Lab KPIs, OHSS Alert, Gardner/PGT & Dual-Witness CryoBank', () => {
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

  it('computes ESHRE KPIs, triggers OHSS alert, enforces 4-eyes Dual-Witness CryoBank, handles annual expiry renewal, and writes chained audits', async () => {
    const obUser = await auth.createTestUser('ob-w3-lead', 'synthetic', {
      permissions: ['obgyn:view', 'obgyn:manage', 'patients:view'],
    });
    const hospitalId = obUser.user.hospitalId;

    const witnessUser = await auth.createTestUser(
      'ob-w3-witness',
      'synthetic',
      {
        hospitalId,
        permissions: ['obgyn:view', 'obgyn:manage', 'obgyn:witness'],
      },
    );

    const hospB = await db.hospital.create({
      data: { name: 'OB Wave 3 Hospital B', code: 'OB-W3-B', isActive: true },
    });
    const userB = await auth.createTestUser('ob-w3-other', 'synthetic', {
      hospitalId: hospB.id,
      permissions: ['obgyn:view', 'obgyn:manage'],
    });

    const wife = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OBW3-F-001',
        fullName: 'ليلى سالم',
        gender: Gender.FEMALE,
        dateOfBirth: new Date('1993-02-01T00:00:00.000Z'),
      },
    });
    const husband = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OBW3-M-001',
        fullName: 'عمر علي',
        gender: Gender.MALE,
        dateOfBirth: new Date('1990-08-01T00:00:00.000Z'),
      },
    });

    // 1. Create Fertility Case + Cycle
    const caseRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cases')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        femalePatientId: wife.id,
        malePatientId: husband.id,
        infertilityType: 'COMBINED',
      })
      .expect(201);
    const caseId = (caseRes.body as { id: number }).id;

    const consent = async (
      formType: import('@prisma/client').ConsentFormType,
    ) =>
      (
        await db.consentForm.create({
          data: {
            hospitalId: hospitalId,
            patientId: wife.id,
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
        .send({ scannedBarcode: barcode, patientMrn: wife.mrn });
    const cycleRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cycles')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        consentFormId: await consent('IVF'),
        fertilityCaseId: caseId,
        cycleType: 'ICSI',
        protocol: 'Antagonist',
      })
      .expect(201);
    const cycleId = (cycleRes.body as { id: number }).id;

    // 2. Update IVF Cycle -> auto OHSS HIGH + ESHRE KPIs
    const updRes = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cycles/${cycleId}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        stimulationDays: 10,
        triggerDrug: 'Decapeptyl',
        eggsRetrieved: 18,
        eggsMatureMII: 15,
        eggsInjected: 15,
        eggsFertilized2PN: 12,
        embryosDay5: 6,
      })
      .expect(200);

    const updBody = updRes.body as {
      ohssRiskLevel: string;
      kpis: {
        maturationRatePct: number;
        fertilizationRatePct: number;
        blastulationRatePct: number;
      };
    };
    expect(updBody.ohssRiskLevel).toBe('HIGH');
    expect(updBody.kpis).toEqual({
      maturationRatePct: 83.3,
      fertilizationRatePct: 80,
      blastulationRatePct: 50,
    });

    // 3. Add Embryo with Gardner 4AA + PGT EUPLOID + Medication
    await request(app.getHttpServer())
      .post('/obgyn/fertility/embryos')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        ivfCycleId: cycleId,
        embryoNumber: 1,
        day: 5,
        grade: '4AA',
        gardnerGrade: '4AA',
        pgtResult: 'EUPLOID',
        biopsyDone: true,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/medications')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        ivfCycleId: cycleId,
        medicationName: 'Gonal-F',
        dose: '225 IU',
        route: 'SC',
        startDate: '2027-01-01T00:00:00.000Z',
        durationDays: 10,
      })
      .expect(201);

    // 4. CryoBank Dual-Witness checks
    const witnessesRes = await request(app.getHttpServer())
      .get('/obgyn/fertility/staff/witnesses')
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect(
      (witnessesRes.body as Array<{ id: number }>).map((w) => w.id),
    ).toContain(witnessUser.user.id);
    expect(
      (witnessesRes.body as Array<{ id: number }>).map((w) => w.id),
    ).not.toContain(obUser.user.id);

    const tankRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/tanks')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ code: 'TANK-W3', name: 'خزان الأجنة الرئيسي' })
      .expect(201);
    const canRes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/canisters')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ tankId: (tankRes.body as { id: number }).id, code: 'CAN-W3' })
      .expect(201);
    const canId = (canRes.body as { id: number }).id;

    // Self-witness rejected (400)
    await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        canisterId: canId,
        patientId: wife.id,
        itemType: 'EMBRYO_D5',
        witnessUserId: obUser.user.id,
      })
      .expect(400);

    // Cross-hospital witness rejected (404)
    await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        canisterId: canId,
        patientId: wife.id,
        itemType: 'EMBRYO_D5',
        witnessUserId: userB.user.id,
      })
      .expect(404);

    // Distinct same-hospital witness succeeds with SHA-256 hash & expiry in 10 days
    const soonExpiry = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const freezeReq = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        canisterId: canId,
        patientId: wife.id,
        itemType: 'EMBRYO_D5',
        ivfCycleId: cycleId,
        strawCount: 2,
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_FREEZE'),
        witnessUserId: witnessUser.user.id,
        storageExpiresAt: soonExpiry,
        consentReference: 'CNS-2027-01',
      })
      .expect(201);
    const cryoRes = await approve(freezeReq).expect(201);
    const cryoBody = cryoRes.body as {
      id: number;
      witnessSignatureHash: string;
    };
    expect(cryoBody.witnessSignatureHash).toHaveLength(64);

    // 5. Expiring alert & annual renewal
    const expRes = await request(app.getHttpServer())
      .get('/obgyn/fertility/cryo/expiring?withinDays=30')
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);
    expect((expRes.body as Array<{ id: number }>).map((x) => x.id)).toContain(
      cryoBody.id,
    );

    // No configured price: fail closed, preserve expiry and counter.
    await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoBody.id}/renew`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ renewalYears: 2, requestId: 'no-price-test', expectedCount: 0 })
      .expect(400);
    expect(
      (await db.cryoItem.findUniqueOrThrow({ where: { id: cryoBody.id } }))
        .renewalCount,
    ).toBe(0);
    // 6. Thaw & Discard with mandatory 4-eyes & reason
    const thawReq = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoBody.id}/thaw`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_THAW'),
        witnessUserId: witnessUser.user.id,
      })
      .expect(200);
    await approve(thawReq).expect(201);

    // Missing discardReason rejected (400)
    await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoBody.id}/discard`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ witnessUserId: witnessUser.user.id })
      .expect(400);

    const discardReq = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoBody.id}/discard`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_DISCARD'),
        witnessUserId: witnessUser.user.id,
        discardReason: 'موافقة موثّقة من الزوجين بعد الترجيع',
      })
      .expect(200);
    await approve(discardReq).expect(201);

    // Double discard rejected (400)
    await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoBody.id}/discard`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        witnessUserId: witnessUser.user.id,
        discardReason: 'محاولة إتلاف مزدوج',
      })
      .expect(400);

    // 7. Chained critical audit entries recorded
    const audits = await db.auditLog.findMany({
      where: {
        hospitalId,
        action: {
          in: [
            'IVF_HIGH_OHSS_RISK_ALERT',
            'CRYO_FREEZE_ITEM',

            'CRYO_THAW_ITEM',
            'CRYO_DISCARD_ITEM',
          ],
        },
        hash: { not: null },
      },
      select: { action: true },
    });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'IVF_HIGH_OHSS_RISK_ALERT',
        'CRYO_FREEZE_ITEM',

        'CRYO_THAW_ITEM',
        'CRYO_DISCARD_ITEM',
      ]),
    );
  });
});
