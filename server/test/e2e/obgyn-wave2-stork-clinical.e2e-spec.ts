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

  it('executes full Epic Stork clinical lifecycle across ANC CDSS, WHO Partogram, Auto-NICU, PPH safety-sign, PNC, and ZPL wristbands', async () => {
    const obUser = await auth.createTestUser('ob-w2-doc', 'synthetic', {
      permissions: ['obgyn:view', 'obgyn:manage', 'patients:view'],
    });
    const hospitalId = obUser.user.hospitalId;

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
        cervicalDilationCm: 4,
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
        'CROSSED_ACTION_LINE',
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
});
