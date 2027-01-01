import { checkConsent } from '../../src/modules/obgyn/services/ob-consent';
import { deliveryPlan } from '../../src/modules/obgyn/services/delivery-billing.service';
import { ConsentFormsService } from '../../src/modules/clinical/consent-forms/consent-forms.service';
import { syncRbacCatalog } from '../../src/users/rbac-catalog';
import { DeliveryService } from '../../src/modules/obgyn/services/delivery.service';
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

describe('OB-Wave 2: Epic Stork Clinical Suite (ANC CDSS, WHO Partogram, Auto-NICU, PPH Safety Bridge, PNC, ZPL Wristbands)', () => {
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

  it('upgrades a legacy catalog twice without inheriting clinical witness powers through ADMIN', async () => {
    const admin = await auth.createTestUser('upgrade-admin', 'synthetic', {
      roles: ['ADMIN'],
    });
    const hospitalId = admin.user.hospitalId;
    const role = await db.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
    expect(
      await db.permission.findUnique({ where: { code: 'obgyn:witness' } }),
    ).toBeNull();
    await syncRbacCatalog(db);
    const witness = await db.permission.findUniqueOrThrow({
      where: { code: 'obgyn:witness' },
    });
    expect(
      await db.permission.count({
        where: {
          code: {
            in: [
              'obgyn:view',
              'obgyn:manage',
              'consent-forms:view',
              'consent-forms:manage',
            ],
          },
        },
      }),
    ).toBe(4);
    await db.rolePermission.create({
      data: { roleId: role.id, permissionId: witness.id },
    });
    const queue = () =>
      request(app.getHttpServer())
        .get('/obgyn/fertility/cryo/requests')
        .auth(admin.accessToken, { type: 'bearer' });
    await queue().expect(403);
    const delegated = await auth.createTestUser(
      'upgrade-witness',
      'synthetic',
      { hospitalId, permissions: ['obgyn:view', 'obgyn:witness'] },
    );
    await syncRbacCatalog(db);
    await syncRbacCatalog(db);
    expect(
      await db.rolePermission.count({
        where: { roleId: role.id, permissionId: witness.id },
      }),
    ).toBe(0);
    await queue().expect(403);
    const read = () =>
      request(app.getHttpServer())
        .get('/obgyn/fertility/cryo/requests')
        .auth(delegated.accessToken, { type: 'bearer' });
    await read().expect(200);
    await db.rolePermission.deleteMany({ where: { permissionId: witness.id } });
    await read().expect(403);
  });

  it('keeps consumption and revocation mutually exclusive and rejects reuse', async () => {
    const u = await auth.createTestUser('race-consent', 'synthetic');
    const hospitalId = u.user.hospitalId;
    const patient = await db.patient.create({
      data: { hospitalId, gender: 'FEMALE', mrn: 'W41', fullName: 'Synthetic' },
    });
    const create = () =>
      db.consentForm.create({
        data: {
          hospitalId,
          patientId: patient.id,
          formType: 'IVF',
          title: 'fixture',
          content: 'test',
          signedAt: new Date(),
          signature: 'fixture',
          signedByRef: 'Patient',
          status: 'SIGNED',
        },
      });
    const consume = (id: number) =>
      db.$transaction((tx) =>
        checkConsent(tx, hospitalId, patient.id, 'IVF', id),
      );
    const target = await create();
    const attempts = await Promise.allSettled([
      consume(target.id),
      app.get(ConsentFormsService).revoke(hospitalId, target.id),
    ]);
    expect(attempts.filter((t) => t.status === 'fulfilled')).toHaveLength(1);
    const final = await db.consentForm.findUniqueOrThrow({
      where: { id: target.id },
    });
    expect(final.status).toBe(final.usedAt ? 'SIGNED' : 'REVOKED');
    const second = await create();
    await consume(second.id);
    await expect(consume(second.id)).rejects.toMatchObject({ status: 409 });
  });

  it('resolves the original caesarean package and only uses approved local prices', async () => {
    const user = await auth.createTestUser('prices', 'synthetic');
    const hospitalId = user.user.hospitalId;
    const foreign = await db.hospital.create({
      data: { name: 'Foreign', code: 'FOREIGN' },
    });
    const local = 'CS_FIRST_PKG_H' + hospitalId;
    await db.serviceItem.createMany({
      data: [
        {
          hospitalId: foreign.id,
          code: 'CS_FIRST_PKG',
          type: 'PROCEDURE',
          name: 'outside',
          defaultPrice: '123.4000',
        },
        {
          hospitalId,
          code: local,
          type: 'PROCEDURE',
          name: 'local',
          defaultPrice: '145.2000',
          isActive: false,
        },
      ],
    });
    const plan = (prev: number) =>
      deliveryPlan(db, hospitalId, 'CS_ELECTIVE', prev, false);
    expect(await plan(0)).toEqual([{ code: 'CS_FIRST_PKG', price: null }]);
    await db.serviceItem.update({
      where: { code: local },
      data: { isActive: true },
    });
    expect(await plan(0)).toEqual([
      { code: 'CS_FIRST_PKG', price: '145.2000' },
    ]);
    expect(await plan(1)).toEqual([{ code: 'CS_REPEAT_PKG', price: null }]);
  });

  it('executes full Epic Stork clinical lifecycle across ANC CDSS, WHO Partogram, Auto-NICU, PPH safety-sign, PNC, and ZPL wristbands', async () => {
    const obUser = await auth.createTestUser('ob-w2-doc', 'synthetic', {
      permissions: ['obgyn:view', 'obgyn:manage', 'patients:view'],
    });
    const hospitalId = obUser.user.hospitalId;

    const nicu = await db.department.create({
      data: { hospitalId, name: 'Neonatal unit', type: 'NICU' },
    });
    const hospB = await db.hospital.create({
      data: {
        name: 'OB Wave 2 Hospital B',
        code: 'OB-W2-B',
        isActive: true,
      },
    });
    const userB = await auth.createTestUser('ob-w2-doc-b', 'synthetic', {
      hospitalId: hospB.id,
      permissions: ['obgyn:view', 'obgyn:manage'],
    });

    const mother = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OBW2-F-001',
        fullName: 'فاطمة سالم محمد',
        gender: Gender.FEMALE,
        dateOfBirth: new Date('1994-05-10T00:00:00.000Z'),
      },
    });

    const male = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'OBW2-M-001',
        fullName: 'خالد أحمد',
        gender: Gender.MALE,
        dateOfBirth: new Date('1992-01-01T00:00:00.000Z'),
      },
    });

    // 1. ANC care + visit with biometry, preeclampsia, GDM & placenta previa -> auto-escalate HIGH + chained audit
    const careRes = await request(app.getHttpServer())
      .post('/obgyn/anc')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        patientId: mother.id,
        lmpDate: '2026-05-20T00:00:00.000Z',
        gravida: 1,
        para: 0,
        riskLevel: 'LOW',
        bloodGroup: 'A+',
        rhFactor: 'Positive',
      })
      .expect(201);
    const careId = (careRes.body as { id: number }).id;

    const visitRes = await request(app.getHttpServer())
      .post('/obgyn/anc/visits')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        antenatalCareId: careId,
        gestationalWeek: 32,
        bloodPressureSys: 162,
        bloodPressureDia: 112,
        urineProtein: '++',
        fetalHeartRate: 140,
        fetalMovement: true,
        hemoglobin: 10.0,
        bpdMm: 80,
        hcMm: 295,
        acMm: 280,
        flMm: 62,
        afiCm: 3.5,
        placentaPosition: 'PREVIA',
        fastingGlucoseMgDl: 105,
      })
      .expect(201);

    const visitBody = visitRes.body as {
      id: number;
      efwGrams: number;
      cdssEvaluation: {
        highestSeverity: string;
        alerts: Array<{ code: string }>;
      };
    };
    expect(visitBody.efwGrams).toBeGreaterThan(1700);
    expect(visitBody.cdssEvaluation.highestSeverity).toBe('CRITICAL');
    expect(visitBody.cdssEvaluation.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'PREECLAMPSIA',
        'SEVERE_HYPERTENSION',
        'GESTATIONAL_DIABETES',
        'OLIGOHYDRAMNIOS',
        'PLACENTA_PREVIA',
      ]),
    );

    const updatedCare = await db.antenatalCare.findUniqueOrThrow({
      where: { id: careId },
    });
    expect(updatedCare.riskLevel).toBe('HIGH');

    // 2. WHO Labor Partogram: male rejected (400), cross-tenant rejected (404), Action Line + Fetal Distress alert
    const maleEnc = await db.encounter.create({
      data: {
        hospitalId,
        patientId: male.id,
        type: 'IPD',
        status: 'OPEN',
      },
    });
    await request(app.getHttpServer())
      .post(`/obgyn/deliveries/partogram/${maleEnc.id}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ cervicalDilationCm: 4 })
      .expect(400);

    const deliveryEnc = await db.encounter.create({
      data: {
        hospitalId,
        patientId: mother.id,
        type: 'IPD',
        status: 'OPEN',
        admissionDate: new Date('2027-01-01T00:00:00.000Z'),
      },
    });

    await request(app.getHttpServer())
      .get(`/obgyn/deliveries/partogram/${deliveryEnc.id}`)
      .auth(userB.accessToken, { type: 'bearer' })
      .expect(404);

    await request(app.getHttpServer())
      .post(`/obgyn/deliveries/partogram/${deliveryEnc.id}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        cervicalDilationCm: 5,
        fetalHeartRate: 140,
        contractionsPer10Min: 3,
        amnioticFluid: 'CLEAR',
        recordedAt: '2027-01-01T01:00:00.000Z',
      })
      .expect(201);

    const p2Res = await request(app.getHttpServer())
      .post(`/obgyn/deliveries/partogram/${deliveryEnc.id}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        cervicalDilationCm: 5,
        fetalHeartRate: 95,
        contractionsPer10Min: 6,
        amnioticFluid: 'MECONIUM_THICK',
        recordedAt: '2027-01-01T07:00:00.000Z',
      })
      .expect(201);

    const p2Eval = (
      p2Res.body as {
        evaluation: {
          highestSeverity: string;
          alerts: Array<{ code: string }>;
        };
      }
    ).evaluation;
    expect(p2Eval.highestSeverity).toBe('CRITICAL');
    expect(p2Eval.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'LCG_REVIEW_DUE',
        'FETAL_DISTRESS',
        'TACHYSYSTOLE',
      ]),
    );

    // 3. Delivery (CS_EMERGENCY, bloodLoss 1100ml) + twin where Baby #2 is NICU -> PPH flag + auto-ICU encounter
    const delRes = await request(app.getHttpServer())
      .post('/obgyn/deliveries')
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        encounterId: deliveryEnc.id,
        deliveryMethod: 'CS_EMERGENCY',
        bloodLoss: 1100,
        babyCount: 2,
        isPreterm: true,
        consentException: 'Synthetic emergency exception',
        babies: [
          {
            gender: 'FEMALE',
            weight: 2.3,
            birthTime: '2027-01-01T08:00:00.000Z',
            apgarScore1: 8,
            apgarScore5: 9,
            status: 'ALIVE',
          },
          {
            gender: 'MALE',
            weight: 1.8,
            birthTime: '2027-01-01T08:03:00.000Z',
            apgarScore1: 5,
            apgarScore5: 6,
            status: 'NICU',
          },
        ],
      })
      .expect(201);

    const delBody = delRes.body as {
      id: number;
      pphAlertTriggered: boolean;
      babies: Array<{
        status: string;
        nicuEncounterId: number | null;
        generatedPatientId: number;
      }>;
    };
    expect(delBody.pphAlertTriggered).toBe(true);
    const nicuBaby = delBody.babies.find((b) => b.status === 'NICU');
    expect(nicuBaby?.nicuEncounterId).toBeTruthy();

    const nicuEnc = await db.encounter.findUniqueOrThrow({
      where: { id: nicuBaby!.nicuEncounterId! },
    });
    expect(nicuEnc.departmentId).toBe(nicu.id);
    const hist = await db.obstetricHistory.findUniqueOrThrow({
      where: { patientId: mother.id },
    });
    expect(hist.pretermDeliveries).toBe(1);
    expect(hist.lastDeliveryDate?.toISOString()).toBe(
      '2027-01-01T08:03:00.000Z',
    );
    const alert = await db.obSafetyAlert.findFirstOrThrow({
      where: { encounterId: deliveryEnc.id, kind: 'PPH' },
    });
    await request(app.getHttpServer())
      .post('/obgyn/deliveries/alerts/' + alert.id + '/ack')
      .auth(userB.accessToken, { type: 'bearer' })
      .expect(404);
    await request(app.getHttpServer())
      .post('/obgyn/deliveries/alerts/' + alert.id + '/ack')
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(201);
    expect(nicuEnc.type).toBe('ICU');
    expect(nicuEnc.status).toBe('OPEN');
    expect(nicuEnc.patientId).toBe(nicuBaby!.generatedPatientId);

    // 4. OB-GYN safety-sign bridge -> SHA-256 signature + ClinicalIncident + 409 double-sign
    const signRes = await request(app.getHttpServer())
      .post(`/obgyn/deliveries/${delBody.id}/safety-sign`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ notes: 'مراجعة وتفعيل بروتوكول PPH وNICU' })
      .expect(201);

    const signBody = signRes.body as {
      delivery: { deliverySignatureHash: string };
      incident: { incidentNumber: string } | null;
    };
    expect(signBody.delivery.deliverySignatureHash).toHaveLength(64);
    expect(signBody.incident?.incidentNumber).toMatch(/^INC-OB-/);

    await request(app.getHttpServer())
      .post(`/obgyn/deliveries/${delBody.id}/safety-sign`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({ notes: 'محاولة توقيع مكرر' })
      .expect(409);

    // 5. Postnatal Care (PNC) -> Secondary PPH + Sepsis + High EPDS
    const pncRes = await request(app.getHttpServer())
      .post(`/obgyn/deliveries/${delBody.id}/postnatal`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .send({
        bloodPressureSys: 150,
        bloodPressureDia: 95,
        temperatureC: 38.6,
        uterineInvolution: 'BOGGY',
        lochiaStatus: 'HEAVY_CLOTS',
        incisionStatus: 'CLEAN',
        edinburghDepressionScore: 15,
      })
      .expect(201);

    const pncBody = pncRes.body as {
      hemorrhageAlert: boolean;
      sepsisAlert: boolean;
      cdssEvaluation: { alerts: Array<{ code: string }> };
    };
    expect(pncBody.hemorrhageAlert).toBe(true);
    expect(pncBody.sepsisAlert).toBe(true);
    expect(pncBody.cdssEvaluation.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'SECONDARY_PPH',
        'PUERPERAL_SEPSIS',
        'POSTPARTUM_HYPERTENSION',
        'POSTPARTUM_DEPRESSION_RISK',
      ]),
    );

    // 6. Mother & Newborn ZPL wristband endpoints accessible via obgyn:view
    await request(app.getHttpServer())
      .get(`/integration/labels/wristband/${mother.id}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);
    await request(app.getHttpServer())
      .get(`/integration/labels/wristband/${nicuBaby!.generatedPatientId}`)
      .auth(obUser.accessToken, { type: 'bearer' })
      .expect(200);

    // 7. Chained critical audit entries recorded
    const audits = await db.auditLog.findMany({
      where: {
        hospitalId,
        action: {
          in: [
            'ANTENATAL_CRITICAL_CDSS_ALERT',
            'PARTOGRAM_CRITICAL_ALERT',
            'RECORD_DELIVERY_AND_NEWBORNS',
            'DELIVERY_SAFETY_SIGNED',
            'POSTNATAL_CRITICAL_ALERT',
          ],
        },
        hash: { not: null },
      },
      select: { action: true },
    });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'ANTENATAL_CRITICAL_CDSS_ALERT',
        'PARTOGRAM_CRITICAL_ALERT',
        'RECORD_DELIVERY_AND_NEWBORNS',
        'DELIVERY_SAFETY_SIGNED',
        'POSTNATAL_CRITICAL_ALERT',
      ]),
    );
  });

  it('keeps clinical events and escalates unassigned NICU even if billing is unavailable, rejects closed CTG and foreign consent operations', async () => {
    const permissions = [
      'obgyn:manage',
      'obgyn:view',
      'consent-forms:manage',
      'consent-forms:view',
    ];
    const owner = await auth.createTestUser('w4-owner', 'synthetic', {
      permissions,
    });
    const hospitalId = owner.user.hospitalId;
    const other = await db.hospital.create({
      data: { code: 'W4-OTHER', name: 'other' },
    });
    const outsider = await auth.createTestUser('w4-other', 'synthetic', {
      hospitalId: other.id,
      permissions,
    });
    const mother = await db.patient.create({
      data: {
        hospitalId,
        gender: 'FEMALE',
        mrn: 'W4-TEST',
        fullName: 'Synthetic mother',
      },
    });
    const dept = await db.department.create({
      data: { hospitalId, name: 'Adult ICU', type: 'MEDICAL' },
    });
    const visit = await db.encounter.create({
      data: {
        hospitalId,
        patientId: mother.id,
        departmentId: dept.id,
        type: 'IPD',
        status: 'OPEN',
      },
    });
    const http = request(app.getHttpServer());
    const created = await http
      .post('/consent-forms')
      .auth(owner.accessToken, { type: 'bearer' })
      .send({
        patientId: mother.id,
        formType: 'OB_DELIVERY',
        title: 'synthetic',
        content: 'test',
      })
      .expect(201);
    const url = '/consent-forms/' + (created.body as { id: number }).id;
    await http
      .get(url)
      .auth(outsider.accessToken, { type: 'bearer' })
      .expect(404);
    await http
      .put(url + '/sign')
      .auth(outsider.accessToken, { type: 'bearer' })
      .send({ signature: 'fixture', signedByRef: 'Patient' })
      .expect(404);
    await http
      .put(url + '/revoke')
      .auth(outsider.accessToken, { type: 'bearer' })
      .expect(404);
    const formId = (created.body as { id: number }).id;
    const sign = () =>
      http
        .put(url + '/sign')
        .auth(owner.accessToken, { type: 'bearer' })
        .send({ signature: 'fixture', signedByRef: 'Patient' });
    const revoke = () =>
      http.put(url + '/revoke').auth(owner.accessToken, { type: 'bearer' });
    await db.consentForm.update({
      where: { id: formId },
      data: { validUntil: new Date(0) },
    });
    await sign().expect(400);
    await db.consentForm.update({
      where: { id: formId },
      data: { validUntil: null },
    });
    await sign().expect(200);
    await revoke().expect(200);
    await sign().expect(400);
    await revoke().expect(409);
    const create = (extra: Record<string, unknown>) =>
      http
        .post('/obgyn/deliveries')
        .auth(owner.accessToken, { type: 'bearer' })
        .send({
          encounterId: visit.id,
          babyCount: 1,
          deliveryMethod: 'NVD',
          babies: [
            {
              status: 'NICU',
              gender: 'MALE',
              birthTime: new Date().toISOString(),
            },
          ],
          ...extra,
        });
    await create({}).expect(400);
    const emergency = await create({
      consentException: 'Synthetic emergency exception',
    }).expect(201);
    expect(emergency.body).toMatchObject({
      billingIssue: 'REVIEW_REQUIRED',
      babies: [{ nicuEncounterId: null }],
    });
    const alert = await db.obSafetyAlert.findFirstOrThrow({
      where: { hospitalId, encounterId: visit.id, kind: 'NICU_UNASSIGNED' },
    });
    await db.obSafetyAlert.update({
      where: { id: alert.id },
      data: { nextAttempt: new Date(0) },
    });
    await app.get(DeliveryService).dispatchPendingAlerts();
    expect(
      (await db.obSafetyAlert.findUniqueOrThrow({ where: { id: alert.id } }))
        .attempts,
    ).toBe(2);
    const inactive = await auth.createTestUser('no-ob-grant', 'synthetic', {
      hospitalId,
      permissions: ['patients:view'],
    });
    const route = async () => {
      await db.obSafetyAlert.update({
        where: { id: alert.id },
        data: {
          assigneeId: inactive.user.id,
          departmentId: null,
          attempts: 0,
          nextAttempt: new Date(0),
        },
      });
      await app.get(DeliveryService).dispatchPendingAlerts();
      return db.obSafetyAlert.findUniqueOrThrow({ where: { id: alert.id } });
    };
    const fallback = await route();
    expect(fallback.routingStatus).toBe('ESCALATED');
    expect(fallback.recipients).toEqual([owner.user.id]);
    await db.user.update({
      where: { id: owner.user.id },
      data: { isActive: false },
    });
    const missed = await route();
    expect(missed.routingStatus).toBe('UNROUTED');
    expect(missed.recipients).toEqual([]);
    expect(
      await db.auditLog.count({
        where: {
          hospitalId,
          action: 'OB_ALERT_NO_RECIPIENT',
          entityId: alert.id,
        },
      }),
    ).toBe(1);
    await db.user.update({
      where: { id: owner.user.id },
      data: { isActive: true },
    });
    await http
      .get('/obgyn/deliveries/alerts/unrouted')
      .auth(owner.accessToken, { type: 'bearer' })
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: alert.id })]),
        );
      });
    await route();
    const point = () =>
      http
        .post('/obgyn/deliveries/ctg/' + visit.id)
        .auth(owner.accessToken, { type: 'bearer' })
        .send({ baselineFhrBpm: 140, decelerationType: 'NONE' });
    expect((await point().expect(201)).body).toMatchObject({
      category: 'INCOMPLETE',
    });
    await db.encounter.update({
      where: { id: visit.id },
      data: { status: 'CLOSED' },
    });
    await point().expect(400);
  });
});
