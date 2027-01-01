import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { Server } from 'node:http';
import { JwtService } from '@nestjs/jwt';
import {
  BedStatus,
  EncounterStatus,
  EncounterType,
  Gender,
  ServiceType,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/prisma/prisma.service';
import { AuthHelper } from '../auth-helper';
import { resetDatabase } from '../db-reset';
import { responseBody } from '../http-response';
import { seedFinancialAccounts } from '../financial-fixture';

interface TriageWaitingItem {
  id: number;
  triageLevel: string | null;
}

interface LabCreatedItem {
  id: number;
  order: { paymentStatus: string };
}

interface RadCreatedItem {
  id: number;
  order: { paymentStatus: string };
}

interface PrescriptionCreatedRes {
  id: number;
  status: string;
  prepaidInvoiceId: number | null;
}

interface IcuStatsRes {
  beds: {
    total: number;
    occupied: number;
    available: number;
    cleaning: number;
  };
}

interface DeliveryCreatedRes {
  id: number;
  babies: Array<{ id: number; status: string; generatedPatientId: number }>;
}

describe('Wave 2 End-to-End Clinical Continuity Journeys (PostgreSQL + Redis)', () => {
  let app: INestApplication<Server>;
  let db: PrismaService;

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
  });

  it('completes Journey 1 & 2: ER triage ordering/null vitals, zero-prepay ER STAT orders, surgical candidacy, ER->IPD admission, and Doctor CDSS override -> Pharmacist verify -> dispense', async () => {
    const auth = new AuthHelper(db, app.get(JwtService));
    const server = app.getHttpServer();

    const doctor = await auth.createTestUser('w2-doctor', 'Pass123!', {
      isDoctor: true,
      roles: ['DOCTOR'],
      permissions: [
        'triage:view',
        'triage:manage',
        'encounters:view',
        'encounters:manage',
        'labs:view',
        'labs:manage',
        'radiology:view',
        'radiology:manage',
        'pharmacy:view',
        'pharmacy:manage',
        'admission:manage',
      ],
    });
    const hospitalId = doctor.user.hospitalId;

    const pharmacist = await auth.createTestUser('w2-pharm', 'Pass123!', {
      hospitalId,
      roles: ['PHARMACIST'],
      permissions: ['pharmacy:view', 'pharmacy:manage'],
    });

    await seedFinancialAccounts(db, hospitalId);
    for (const key of [
      'INVENTORY_DRUGS',
      'COGS_DRUGS',
      'INVENTORY_GAIN',
      'INVENTORY_LOSS',
    ] as const) {
      const account = await db.account.create({
        data: {
          hospitalId,
          code: key,
          name: key,
          type:
            key === 'INVENTORY_GAIN'
              ? 'REVENUE'
              : key === 'COGS_DRUGS' || key === 'INVENTORY_LOSS'
                ? 'EXPENSE'
                : 'ASSET',
        },
      });
      await db.systemAccountMapping.create({
        data: { hospitalId, key, accountId: account.id },
      });
    }

    const year = new Date().getUTCFullYear();
    const fy = await db.financialYear.create({
      data: {
        hospitalId,
        code: `W2-FY-${year}`,
        name: String(year),
        startDate: new Date(`${year}-01-01`),
        endDate: new Date(`${year}-12-31`),
        status: 'OPEN',
        isCurrent: true,
      },
    });
    await db.financialPeriod.create({
      data: {
        financialYearId: fy.id,
        periodCode: 'W2-P1',
        periodIndex: 1,
        monthStartDate: new Date(`${year}-01-01`),
        monthEndDate: new Date(`${year}-12-31`),
        numberOfDays: 365,
        isOpen: true,
      },
    });

    const dept = await db.department.create({
      data: { hospitalId, name: 'قسم الطوارئ والإيواء', isActive: true },
    });
    const ward = await db.ward.create({
      data: { hospitalId, name: 'General Ward', type: 'GENERAL' },
    });
    const room = await db.room.create({
      data: { hospitalId, wardId: ward.id, roomNumber: 'G-101' },
    });
    const bed = await db.bed.create({
      data: {
        hospitalId,
        wardId: ward.id,
        roomId: room.id,
        bedNumber: 'G-B1',
        status: BedStatus.AVAILABLE,
      },
    });

    const pLessUrgent = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'W2-ER-1',
        fullName: 'Minor Injury ER Patient',
        gender: Gender.MALE,
      },
    });
    const pCrit = await db.patient.create({
      data: {
        hospitalId,
        mrn: 'W2-ER-2',
        fullName: 'Critical Chest Pain Patient',
        gender: Gender.MALE,
      },
    });
    await db.patientAllergy.create({
      data: {
        patientId: pCrit.id,
        allergen: 'Amoxicillin',
        severity: 'SEVERE',
        reaction: 'Anaphylaxis',
      },
    });

    const encLessUrgent = await db.encounter.create({
      data: {
        hospitalId,
        patientId: pLessUrgent.id,
        departmentId: dept.id,
        doctorId: doctor.user.id,
        type: EncounterType.ER,
        status: EncounterStatus.OPEN,
      },
    });
    const encCrit = await db.encounter.create({
      data: {
        hospitalId,
        patientId: pCrit.id,
        departmentId: dept.id,
        doctorId: doctor.user.id,
        type: EncounterType.ER,
        status: EncounterStatus.OPEN,
      },
    });

    // Assess LESS_URGENT first, RESUSCITATION second without temperature/BP
    await request(server)
      .post('/triage/assess')
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        encounterId: encLessUrgent.id,
        level: 'LESS_URGENT',
        chiefComplaint: 'Mild ankle sprain',
        vitals: { heartRate: 78 },
      })
      .expect(201);

    await request(server)
      .post('/triage/assess')
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        encounterId: encCrit.id,
        level: 'RESUSCITATION',
        chiefComplaint: 'Severe chest pain',
        vitals: { heartRate: 148, o2Sat: 86 },
      })
      .expect(201);

    // Waiting list must order RESUSCITATION before LESS_URGENT
    const waitRes = await request(server)
      .get('/triage/waiting')
      .auth(doctor.accessToken, { type: 'bearer' })
      .expect(200);
    const waiting = responseBody<TriageWaitingItem[]>(waitRes);
    expect(waiting.map((w) => w.id)).toEqual([encCrit.id, encLessUrgent.id]);

    // Unentered vitals remain null rather than synthetic zero
    const triageVital = await db.vitalSign.findFirstOrThrow({
      where: { encounterId: encCrit.id },
    });
    expect(triageVital.temperature).toBeNull();
    expect(triageVital.bpSystolic).toBeNull();

    // ER encounter appears only when includeEr=true
    const ipdOnlyRes = await request(server)
      .get('/encounters/list/active-inpatients')
      .auth(doctor.accessToken, { type: 'bearer' })
      .expect(200);
    expect(responseBody<Array<{ id: number }>>(ipdOnlyRes)).toHaveLength(0);

    const surgicalCandRes = await request(server)
      .get('/encounters/list/active-inpatients?includeEr=true')
      .auth(doctor.accessToken, { type: 'bearer' })
      .expect(200);
    expect(
      responseBody<Array<{ id: number }>>(surgicalCandRes).map((e) => e.id),
    ).toContain(encCrit.id);

    // Seed Lab, Radiology, and Pharmacy services & warehouse stock
    const labSvc = await db.serviceItem.create({
      data: {
        hospitalId,
        code: 'LAB-TROP',
        name: 'Troponin I',
        type: ServiceType.LAB,
        defaultPrice: '45.000',
        isActive: true,
        isDeleted: false,
      },
    });
    const labTest = await db.labTest.create({
      data: {
        hospitalId,
        code: 'TROP-STAT',
        name: 'STAT Troponin',
        serviceItemId: labSvc.id,
        isActive: true,
      },
    });

    const radSvc = await db.serviceItem.create({
      data: {
        hospitalId,
        code: 'RAD-CXR',
        name: 'Portable Chest X-Ray',
        type: ServiceType.RADIOLOGY,
        defaultPrice: '30.000',
        isActive: true,
        isDeleted: false,
      },
    });
    const radStudy = await db.radiologyStudy.create({
      data: {
        hospitalId,
        code: 'DX-CXR',
        name: 'Chest X-Ray AP',
        modality: 'DX',
        serviceItemId: radSvc.id,
        isActive: true,
      },
    });

    await db.serviceItem.create({
      data: {
        hospitalId,
        code: 'PHARMACY-DRUGS',
        name: 'Dispensed Medications',
        type: ServiceType.PHARMACY,
        defaultPrice: '0.000',
        isActive: true,
        isDeleted: false,
        isBillable: true,
      },
    });
    const warehouse = await db.warehouse.create({
      data: { hospitalId, name: 'Main Pharmacy Store' },
    });
    await db.pharmacyWarehousePolicy.create({
      data: {
        hospitalId,
        warehouseId: warehouse.id,
        updatedById: pharmacist.user.id,
      },
    });
    const drug = await db.product.create({
      data: {
        hospitalId,
        code: 'AMOX-500',
        name: 'Amoxicillin',
        genericName: 'Amoxicillin',
        type: 'DRUG',
        stockOnHand: 10,
        sellPrice: '5.500',
        costPrice: '3.000',
      },
    });
    await db.productStock.create({
      data: {
        hospitalId,
        warehouseId: warehouse.id,
        productId: drug.id,
        quantity: 10,
        batchNumber: 'B-W2-1',
        expiryDate: new Date(Date.now() + 180 * 86_400_000),
      },
    });

    // Zero-prepayment STAT Lab & Radiology on ER encounter
    await request(server)
      .post(`/lab/encounters/${encCrit.id}/orders`)
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        doctorId: doctor.user.id,
        testIds: [labTest.id],
        notes: 'STAT ER',
      })
      .expect(201);
    const listedLabs = responseBody<LabCreatedItem[]>(
      await request(server)
        .get(`/lab/encounters/${encCrit.id}/orders`)
        .auth(doctor.accessToken, { type: 'bearer' })
        .expect(200),
    );
    expect(listedLabs[0].order.paymentStatus).toBe('WAIVED');

    await request(server)
      .post(`/radiology/encounters/${encCrit.id}/orders`)
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        doctorId: doctor.user.id,
        studyIds: [radStudy.id],
        notes: 'STAT portable',
      })
      .expect(201);
    const listedRads = responseBody<RadCreatedItem[]>(
      await request(server)
        .get(`/radiology/encounters/${encCrit.id}/orders`)
        .auth(doctor.accessToken, { type: 'bearer' })
        .expect(200),
    );
    expect(listedRads[0].order.paymentStatus).toBe('WAIVED');

    // Doctor prescribes triggering allergy override -> Pharmacist verifies without deadlock -> dispenses
    const prescRes = await request(server)
      .post(`/pharmacy/encounters/${encCrit.id}/prescriptions`)
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        doctorId: doctor.user.id,
        overrideSafety: true,
        overrideReason: 'Benefit outweighs risk under close ER monitoring',
        items: [
          {
            drugItemId: drug.id,
            dose: '500mg',
            route: 'ORAL',
            frequency: 'BID',
            durationDays: 5,
            quantity: 2,
          },
        ],
      })
      .expect(201);
    const presc = responseBody<PrescriptionCreatedRes>(prescRes);
    expect(presc.status).toBe('ACTIVE');
    expect(presc.prepaidInvoiceId).toBeNull();

    // Pharmacist verifies overridden prescription without secondary override loop
    await request(server)
      .post(`/pharmacy/prescriptions/${presc.id}/verify`)
      .auth(pharmacist.accessToken, { type: 'bearer' })
      .send({})
      .expect(201);

    await request(server)
      .post(`/pharmacy/prescriptions/${presc.id}/dispense`)
      .auth(pharmacist.accessToken, { type: 'bearer' })
      .send({ notes: 'ER STAT dispense' })
      .expect(201);

    // Legacy PATCH /encounters/:id/admit is blocked cleanly
    await request(server)
      .patch(`/encounters/${encCrit.id}/admit`)
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({ departmentId: dept.id })
      .expect(400);

    // Unified POST /admissions upgrades ER encounter to IPD & sets admissionDate preserving ER charges
    await request(server)
      .post('/admissions')
      .auth(doctor.accessToken, { type: 'bearer' })
      .send({
        patientId: pCrit.id,
        encounterId: encCrit.id,
        departmentId: dept.id,
        bedId: bed.id,
        admissionType: 'EMERGENCY',
        priority: 'CRITICAL',
        admissionReason: 'ACS observation admission',
        admittingDoctorId: doctor.user.id,
        primaryPhysicianId: doctor.user.id,
      })
      .expect(201);

    const upgradedEnc = await db.encounter.findUniqueOrThrow({
      where: { id: encCrit.id },
      include: { charges: true },
    });
    expect(upgradedEnc.type).toBe('IPD');
    expect(upgradedEnc.admissionDate).not.toBeNull();
    expect(upgradedEnc.charges.length).toBeGreaterThanOrEqual(3);
  });

  it('completes Journey 3: ICU cleaning stats, OB/GYN Rh+ ANC closure + STILLBORN flag, recordDeath cleanup, Blood Bank cancelCrossmatch, cross-tenant IDOR 404, and AI Privacy Fail-Closed 403', async () => {
    const auth = new AuthHelper(db, app.get(JwtService));
    const server = app.getHttpServer();

    const clinicianA = await auth.createTestUser('w2-clin-a', 'Pass123!', {
      isDoctor: true,
      permissions: [
        'icu:view',
        'obgyn:view',
        'obgyn:manage',
        'patients:view',
        'patients:death:record',
        'blood-bank:view',
        'blood-bank:inventory:manage',
        'blood-bank:crossmatch:manage',
        'diagnosis:view',
        'clinical:ai-coding',
      ],
    });
    const hospA = clinicianA.user.hospitalId;

    const hospB = await db.hospital.create({
      data: { name: 'Foreign Hospital B', code: `W2-HOSP-B-${Date.now()}` },
    });
    const clinicianB = await auth.createTestUser('w2-clin-b', 'Pass123!', {
      hospitalId: hospB.id,
      permissions: ['diagnosis:view', 'icu:view'],
    });

    // 1. ICU dashboard stats count CLEANING bed accurately and exclude from available
    const icuWard = await db.ward.create({
      data: { hospitalId: hospA, name: 'Main ICU', type: 'ICU' },
    });
    const icuRoom = await db.room.create({
      data: { hospitalId: hospA, wardId: icuWard.id, roomNumber: 'ICU-R1' },
    });
    await db.bed.create({
      data: {
        hospitalId: hospA,
        wardId: icuWard.id,
        roomId: icuRoom.id,
        bedNumber: 'ICU-1',
        status: BedStatus.AVAILABLE,
      },
    });
    const cleaningBed = await db.bed.create({
      data: {
        hospitalId: hospA,
        wardId: icuWard.id,
        roomId: icuRoom.id,
        bedNumber: 'ICU-2',
        status: BedStatus.CLEANING,
      },
    });

    const icuStatsRes = await request(server)
      .get('/icu/dashboard/stats')
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .expect(200);
    const icuStats = responseBody<IcuStatsRes>(icuStatsRes);
    expect(icuStats.beds).toEqual({
      total: 2,
      occupied: 0,
      available: 1,
      cleaning: 1,
    });

    // 2. OB/GYN Rh+ active AntenatalCare transitions to DELIVERED & STILLBORN baby marked deceased
    const mother = await db.patient.create({
      data: {
        hospitalId: hospA,
        mrn: 'W2-MOM-1',
        fullName: 'Fatima Mother',
        gender: Gender.FEMALE,
      },
    });
    const anc = await db.antenatalCare.create({
      data: {
        hospitalId: hospA,
        patientId: mother.id,
        doctorId: clinicianA.user.id,
        lmpDate: new Date(Date.now() - 260 * 86_400_000),
        eddDate: new Date(Date.now() + 20 * 86_400_000),
        rhFactor: 'Positive',
        status: 'ACTIVE',
      },
    });
    const obEncounter = await db.encounter.create({
      data: {
        hospitalId: hospA,
        patientId: mother.id,
        doctorId: clinicianA.user.id,
        type: EncounterType.IPD,
        status: EncounterStatus.OPEN,
      },
    });

    const deliveryRes = await request(server)
      .post('/obgyn/deliveries')
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({
        consentException: 'Emergency documentation fixture',
        encounterId: obEncounter.id,
        deliveryMethod: 'NVD',
        babyCount: 2,
        babies: [
          {
            gender: 'FEMALE',
            birthTime: new Date().toISOString(),
            status: 'ALIVE',
            weight: 3.1,
          },
          {
            gender: 'MALE',
            birthTime: new Date().toISOString(),
            status: 'STILLBORN',
            weight: 1.9,
          },
        ],
      })
      .expect(201);
    const delivery = responseBody<DeliveryCreatedRes>(deliveryRes);

    const closedAnc = await db.antenatalCare.findUniqueOrThrow({
      where: { id: anc.id },
    });
    expect(closedAnc.status).toBe('DELIVERED');

    const stillbornProfile = delivery.babies.find(
      (b) => b.status === 'STILLBORN',
    );
    expect(stillbornProfile).toBeDefined();
    const stillbornPatient = await db.patient.findUniqueOrThrow({
      where: { id: stillbornProfile!.generatedPatientId },
    });
    expect(stillbornPatient.isDeceased).toBe(true);
    expect(stillbornPatient.isActive).toBe(false);

    // 3. Blood Bank cancelCrossmatch releases unit back to AVAILABLE
    const donorCollectedAt = new Date(Date.now() - 86_400_000).toISOString();
    const donorExpiresAt = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const unitRes = await request(server)
      .post('/blood-bank/units')
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({
        unitNumber: 'W2-BB-UNIT-1',
        componentType: 'PRBC',
        bloodGroup: 'O-',
        volumeMl: 350,
        collectedAt: donorCollectedAt,
        expiresAt: donorExpiresAt,
      })
      .expect(201);
    const unitId = responseBody<{ id: number }>(unitRes).id;

    await request(server)
      .post(`/blood-bank/units/${unitId}/screen`)
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({
        screeningStatus: 'CLEARED',
        screeningReportReference: 'SERO-W2-01',
      })
      .expect(201);

    const cmRes = await request(server)
      .post('/blood-bank/crossmatches')
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({
        patientId: mother.id,
        encounterId: obEncounter.id,
        bloodUnitId: unitId,
        patientBloodGroup: 'A+',
        antibodyScreen: 'NEGATIVE',
        crossmatchResult: 'COMPATIBLE',
        crossmatchReportReference: 'XM-W2-01',
      })
      .expect(201);
    const crossmatchId = responseBody<{ id: number }>(cmRes).id;

    expect(
      (await db.bloodUnit.findUniqueOrThrow({ where: { id: unitId } })).status,
    ).toBe('CROSSMATCHED');

    await request(server)
      .post(`/blood-bank/crossmatches/${crossmatchId}/cancel`)
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({ reason: 'Surgery postponed' })
      .expect(201);

    expect(
      (
        await db.bloodCrossmatch.findUniqueOrThrow({
          where: { id: crossmatchId },
        })
      ).status,
    ).toBe('RELEASED');
    expect(
      (await db.bloodUnit.findUniqueOrThrow({ where: { id: unitId } })).status,
    ).toBe('AVAILABLE');

    // 4. recordDeath closes active admission (EXPIRED), closes encounter, and sets bed to CLEANING
    const dept = await db.department.create({
      data: { hospitalId: hospA, name: 'Adult ICU Dept', isActive: true },
    });
    const expiringPatient = await db.patient.create({
      data: {
        hospitalId: hospA,
        mrn: 'W2-DEATH-1',
        fullName: 'Deceased Case Patient',
        gender: Gender.MALE,
      },
    });
    const deathEnc = await db.encounter.create({
      data: {
        hospitalId: hospA,
        patientId: expiringPatient.id,
        departmentId: dept.id,
        doctorId: clinicianA.user.id,
        type: EncounterType.IPD,
        status: EncounterStatus.OPEN,
      },
    });
    const occupiedBed = await db.bed.create({
      data: {
        hospitalId: hospA,
        wardId: icuWard.id,
        roomId: icuRoom.id,
        bedNumber: 'ICU-3',
        status: BedStatus.OCCUPIED,
      },
    });
    await db.bedAssignment.create({
      data: {
        hospitalId: hospA,
        encounterId: deathEnc.id,
        bedId: occupiedBed.id,
        from: new Date(),
      },
    });
    const activeAdm = await db.admission.create({
      data: {
        hospitalId: hospA,
        patientId: expiringPatient.id,
        encounterId: deathEnc.id,
        departmentId: dept.id,
        bedId: occupiedBed.id,
        wardId: icuWard.id,
        roomId: icuRoom.id,
        admittingDoctorId: clinicianA.user.id,
        primaryPhysicianId: clinicianA.user.id,
        admissionType: 'EMERGENCY',
        admissionStatus: 'ADMITTED',
        priority: 'CRITICAL',
        admissionReason: 'Septic shock',
        actualAdmissionDate: new Date(),
        createdBy: clinicianA.user.id,
      },
    });

    await request(server)
      .post(`/patients/governance/${expiringPatient.id}/death`)
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({
        dateOfDeath: new Date().toISOString(),
        causeOfDeath: 'Refractory septic shock',
        deathCertificateNumber: 'DC-W2-001',
      })
      .expect(201);

    const closedAdm = await db.admission.findUniqueOrThrow({
      where: { id: activeAdm.id },
    });
    expect(closedAdm.admissionStatus).toBe('DISCHARGED');
    expect(closedAdm.dischargeDisposition).toBe('EXPIRED');
    expect(
      (await db.encounter.findUniqueOrThrow({ where: { id: deathEnc.id } }))
        .status,
    ).toBe('CLOSED');
    expect(
      (await db.bed.findUniqueOrThrow({ where: { id: occupiedBed.id } }))
        .status,
    ).toBe(BedStatus.CLEANING);
    expect(cleaningBed.id).toBeGreaterThan(0);

    // 5. Cross-Tenant IDOR isolation -> 404 from Hospital B
    await request(server)
      .get(`/diagnosis/encounter/${obEncounter.id}`)
      .auth(clinicianB.accessToken, { type: 'bearer' })
      .expect(404);

    await request(server)
      .get(`/icu/encounters/${obEncounter.id}/equipment`)
      .auth(clinicianB.accessToken, { type: 'bearer' })
      .expect(404);

    // 6. AI Clinical Assistant Fail-Closed -> 403 when disabled
    await request(server)
      .post('/clinical/ai-coding/suggest')
      .auth(clinicianA.accessToken, { type: 'bearer' })
      .send({ clinicalNote: 'Patient presents with acute bronchitis' })
      .expect(403);
  });
});
