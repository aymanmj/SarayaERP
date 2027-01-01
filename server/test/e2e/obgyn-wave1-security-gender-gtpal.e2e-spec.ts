// server/test/e2e/obgyn-wave1-security-gender-gtpal.e2e-spec.ts
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import { Gender } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';

describe('OB-Wave 1: Multi-Tenant IDOR Closure, Gender Guards, GTPAL Twin Math, CryoTank Uniqueness & Forensic Audit', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;
  let auth: AuthHelper;

  let hospitalA: number;
  let tokenA: string;
  let doctorAId: number;
  let witnessAId: number;
  let witnessToken: string;

  let hospitalB: number;
  let tokenB: string;

  let femaleAId: number;
  let maleAId: number;
  let femaleBId: number;
  let maleBId: number;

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

    const perms = [
      'patients:view',
      'patients:manage',
      'encounters:view',
      'encounters:manage',
      'obgyn:view',
      'obgyn:manage',
    ];

    const userA = await auth.createTestUser('ob-doc-a', 'synthetic', {
      permissions: perms,
    });
    hospitalA = userA.user.hospitalId;
    doctorAId = userA.user.id;
    tokenA = userA.accessToken;

    const witnessA = await auth.createTestUser('ob-witness-a', 'synthetic', {
      hospitalId: hospitalA,
      permissions: [...perms, 'obgyn:witness'],
    });
    witnessAId = witnessA.user.id;
    witnessToken = witnessA.accessToken;

    const hospB = await db.hospital.create({
      data: { code: 'OB-HOSP-B', name: 'مستشفى ب الاختباري' },
    });
    const userB = await auth.createTestUser('ob-doc-b', 'synthetic', {
      hospitalId: hospB.id,
      permissions: perms,
    });
    hospitalB = userB.user.hospitalId;
    tokenB = userB.accessToken;
    expect(hospitalB).not.toBe(hospitalA);

    const femaleA = await db.patient.create({
      data: {
        hospitalId: hospitalA,
        mrn: 'OB-FA-1',
        fullName: 'فاطمة سالم',
        gender: Gender.FEMALE,
        dateOfBirth: new Date('1994-03-10T00:00:00.000Z'),
      },
    });
    femaleAId = femaleA.id;

    const maleA = await db.patient.create({
      data: {
        hospitalId: hospitalA,
        mrn: 'OB-MA-1',
        fullName: 'خالد سالم',
        gender: Gender.MALE,
        dateOfBirth: new Date('1990-07-15T00:00:00.000Z'),
      },
    });
    maleAId = maleA.id;

    const femaleB = await db.patient.create({
      data: {
        hospitalId: hospitalB,
        mrn: 'OB-FB-1',
        fullName: 'مريم علي',
        gender: Gender.FEMALE,
        dateOfBirth: new Date('1995-05-01T00:00:00.000Z'),
      },
    });
    femaleBId = femaleB.id;

    const maleB = await db.patient.create({
      data: {
        hospitalId: hospitalB,
        mrn: 'OB-MB-1',
        fullName: 'عمر علي',
        gender: Gender.MALE,
        dateOfBirth: new Date('1989-11-20T00:00:00.000Z'),
      },
    });
    maleBId = maleB.id;
  });

  it('enforces gender filters, blocks cross-tenant IDOR, allows per-hospital CryoTank codes, validates GTPAL twins, and writes chained audits', async () => {
    // 1. Patients & Encounters gender filters
    const femaleListRes = await request(app.getHttpServer())
      .get('/patients?gender=FEMALE')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(
      (femaleListRes.body as { items: Array<{ id: number; gender: string }> })
        .items,
    ).toEqual([expect.objectContaining({ id: femaleAId, gender: 'FEMALE' })]);

    const maleListRes = await request(app.getHttpServer())
      .get('/patients?gender=MALE')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(
      (maleListRes.body as { items: Array<{ id: number; gender: string }> })
        .items,
    ).toEqual([expect.objectContaining({ id: maleAId, gender: 'MALE' })]);

    await request(app.getHttpServer())
      .get('/patients?gender=UNKNOWN')
      .auth(tokenA, { type: 'bearer' })
      .expect(400);

    const femaleEnc = await db.encounter.create({
      data: {
        hospitalId: hospitalA,
        patientId: femaleAId,
        doctorId: doctorAId,
        type: 'OPD',
        status: 'OPEN',
      },
    });
    const maleEnc = await db.encounter.create({
      data: {
        hospitalId: hospitalA,
        patientId: maleAId,
        doctorId: doctorAId,
        type: 'OPD',
        status: 'OPEN',
      },
    });

    const encFemaleRes = await request(app.getHttpServer())
      .get('/encounters?status=OPEN&patientGender=FEMALE')
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(
      (encFemaleRes.body as { items: Array<{ id: number }> }).items.map(
        (e) => e.id,
      ),
    ).toEqual([femaleEnc.id]);

    await request(app.getHttpServer())
      .get('/encounters?patientGender=INVALID')
      .auth(tokenA, { type: 'bearer' })
      .expect(400);

    // 2. Strict Gender Guards (400) across ANC, Delivery, ObstetricHistory, IVF, Andrology
    await request(app.getHttpServer())
      .post('/obgyn/anc')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: maleAId, lmpDate: '2026-06-01' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/history')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: maleAId, gravida: 1, para: 0, abortion: 0 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(tokenA, { type: 'bearer' })
      .send({
        encounterId: maleEnc.id,
        deliveryMethod: 'NVD',
        babyCount: 1,
        babies: [{ gender: 'FEMALE', birthTime: '2026-12-30T10:00:00.000Z' }],
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/cases')
      .auth(tokenA, { type: 'bearer' })
      .send({ femalePatientId: maleAId, malePatientId: maleAId })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/cases')
      .auth(tokenA, { type: 'bearer' })
      .send({ femalePatientId: femaleAId, malePatientId: femaleAId })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/semen-analysis')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: femaleAId, countMilPerMl: 20 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/andrology')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: femaleAId, chiefComplaint: 'Invalid test' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/hormone-tests')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: femaleAId, fsh: 5 })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/fertility/andrology/surgeries')
      .auth(tokenA, { type: 'bearer' })
      .send({ patientId: femaleAId, procedure: 'TESE' })
      .expect(400);

    // 3. Valid Couple Fertility Case + CryoTank per-hospital code uniqueness + IDOR closure (404)
    const caseARes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cases')
      .auth(tokenA, { type: 'bearer' })
      .send({
        femalePatientId: femaleAId,
        malePatientId: maleAId,
        infertilityType: 'UNEXPLAINED',
      })
      .expect(201);
    const caseAId = (caseARes.body as { id: number }).id;

    const consent = async (
      formType: import('@prisma/client').ConsentFormType,
    ) =>
      (
        await db.consentForm.create({
          data: {
            hospitalId: hospitalA,
            patientId: femaleAId,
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
      token = witnessToken,
      barcode = 'STRAW-004',
    ) =>
      request(app.getHttpServer())
        .post(
          '/obgyn/fertility/cryo/requests/' +
            (r.body as { requestId: number }).requestId +
            '/confirm',
        )
        .auth(token, { type: 'bearer' })
        .send({ scannedBarcode: barcode, patientMrn: 'OB-FA-1' });
    const cycleARes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cycles')
      .auth(tokenA, { type: 'bearer' })
      .send({
        consentFormId: await consent('IVF'),
        fertilityCaseId: caseAId,
        cycleType: 'ICSI',
      })
      .expect(201);
    const cycleAId = (cycleARes.body as { id: number }).id;

    // Hospital A & B BOTH create TANK-01 (no global collision)
    const tankARes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/tanks')
      .auth(tokenA, { type: 'bearer' })
      .send({ code: 'TANK-01', name: 'خزان النيتروجين أ' })
      .expect(201);
    const tankAId = (tankARes.body as { id: number }).id;

    await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/tanks')
      .auth(tokenB, { type: 'bearer' })
      .send({ code: 'TANK-01', name: 'خزان النيتروجين ب' })
      .expect(201);

    const canARes = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/canisters')
      .auth(tokenA, { type: 'bearer' })
      .send({ tankId: tankAId, code: 'CAN-1' })
      .expect(201);
    const canAId = (canARes.body as { id: number }).id;

    // Cross-tenant IDOR checks from Hospital B against Hospital A (must return 404)
    await request(app.getHttpServer())
      .get(`/obgyn/history/${femaleAId}`)
      .auth(tokenB, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .put(`/obgyn/history/patient/${femaleAId}`)
      .auth(tokenB, { type: 'bearer' })
      .send({ gravida: 99 })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/obgyn/fertility/cases/patient/${femaleAId}`)
      .auth(tokenB, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .get(`/obgyn/fertility/cryo/patient/${femaleAId}`)
      .auth(tokenB, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(tokenA, { type: 'bearer' })
      .send({
        canisterId: canAId,
        patientId: femaleBId,
        itemType: 'EMBRYO_D5',
        witnessUserId: witnessAId,
      })
      .expect(404);
    await request(app.getHttpServer())
      .post('/obgyn/fertility/semen-analysis')
      .auth(tokenB, { type: 'bearer' })
      .send({
        patientId: maleBId,
        fertilityCaseId: caseAId,
        countMilPerMl: 30,
      })
      .expect(404);
    await request(app.getHttpServer())
      .post('/obgyn/fertility/andrology')
      .auth(tokenB, { type: 'bearer' })
      .send({
        patientId: maleBId,
        encounterId: femaleEnc.id,
        chiefComplaint: 'Cross-tenant link attempt',
      })
      .expect(404);

    // 4. CryoBank freeze -> thaw -> discard (4-eyes Dual Witness) + chained AuditLog
    const freezeReq = await request(app.getHttpServer())
      .post('/obgyn/fertility/cryo/items')
      .auth(tokenA, { type: 'bearer' })
      .send({
        canisterId: canAId,
        patientId: femaleAId,
        itemType: 'EMBRYO_D5',
        ivfCycleId: cycleAId,
        strawCount: 2,
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_FREEZE'),
        witnessUserId: witnessAId,
      })
      .expect(201);
    const cryoRes = await approve(freezeReq).expect(201);
    const cryoId = (cryoRes.body as { id: number }).id;

    const thawReq = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoId}/thaw`)
      .auth(tokenA, { type: 'bearer' })
      .send({
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_THAW'),
        witnessUserId: witnessAId,
      })
      .expect(200);
    await approve(thawReq).expect(201);
    const discardReq = await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoId}/discard`)
      .auth(tokenA, { type: 'bearer' })
      .send({
        scannedBarcode: 'STRAW-004',
        consentFormId: await consent('CRYO_DISCARD'),
        witnessUserId: witnessAId,
        discardReason: 'موافقة موثّقة من الزوجين للإتلاف',
      })
      .expect(200);
    await approve(discardReq).expect(201);
    await request(app.getHttpServer())
      .patch(`/obgyn/fertility/cryo/items/${cryoId}/discard`)
      .auth(tokenA, { type: 'bearer' })
      .send({
        witnessUserId: witnessAId,
        discardReason: 'محاولة إتلاف مزدوج',
      })
      .expect(400);

    // 5. Twin live birth GTPAL (G1 P1 T1 P0 A0 L2, NOT P2!) + mismatch guard + AuditLog
    await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(tokenA, { type: 'bearer' })
      .send({
        encounterId: femaleEnc.id,
        deliveryMethod: 'NVD',
        babyCount: 2,
        babies: [{ gender: 'FEMALE', birthTime: '2026-12-30T10:00:00.000Z' }],
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(tokenA, { type: 'bearer' })
      .send({
        encounterId: femaleEnc.id,
        deliveryMethod: 'NVD',
        babyCount: 2,
        isPreterm: false,
        consentFormId: await consent('OB_DELIVERY'),
        bloodLoss: 300,
        babies: [
          {
            gender: 'FEMALE',
            status: 'ALIVE',
            weight: 2.8,
            birthTime: '2026-12-30T10:00:00.000Z',
          },
          {
            gender: 'MALE',
            status: 'ALIVE',
            weight: 2.9,
            birthTime: '2026-12-30T10:06:00.000Z',
          },
        ],
      })
      .expect(201);

    const histAfter = await request(app.getHttpServer())
      .get(`/obgyn/history/${femaleAId}`)
      .auth(tokenA, { type: 'bearer' })
      .expect(200);
    expect(histAfter.body).toMatchObject({
      gravida: 1,
      para: 1,
      termDeliveries: 1,
      pretermDeliveries: 0,
      abortion: 0,
      livingChildren: 2,
      prevCSCount: 0,
    });

    const newborns = await db.patient.findMany({
      where: { hospitalId: hospitalA, motherId: femaleAId },
    });
    expect(newborns).toHaveLength(2);

    const chainedActions = (
      await db.auditLog.findMany({
        where: {
          hospitalId: hospitalA,
          action: {
            in: [
              'CRYO_FREEZE_ITEM',
              'CRYO_THAW_ITEM',
              'CRYO_DISCARD_ITEM',
              'RECORD_DELIVERY_AND_NEWBORNS',
            ],
          },
          hash: { not: null },
        },
        select: { action: true },
      })
    ).map((r) => r.action);
    expect(chainedActions).toEqual(
      expect.arrayContaining([
        'CRYO_FREEZE_ITEM',
        'CRYO_THAW_ITEM',
        'CRYO_DISCARD_ITEM',
        'RECORD_DELIVERY_AND_NEWBORNS',
      ]),
    );
  });
});
