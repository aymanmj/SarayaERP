import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { resetDatabase } from './db-reset';
import { JwtService } from '@nestjs/jwt';
import { FhirService } from '../src/integration/fhir/fhir.service';
import { AuthHelper } from './auth-helper';

describe('FHIR & SMART App Launch (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const getServer = () => app.getHttpServer() as Parameters<typeof request>[0];

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();

    prisma = app.get<PrismaService>(PrismaService);
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
  });

  afterAll(async () => {
    await app.close();
  });

  it('exports a withdrawn prescription with cancelled status', async () => {
    const { user } = await new AuthHelper(
      prisma,
      app.get(JwtService),
    ).createTestUser();
    const { hospitalId } = user;
    const patient = await prisma.patient.create({
      data: {
        hospitalId,
        fullName: 'Synthetic cancelled prescription',
        mrn: 'FHIR-RX',
      },
    });
    const encounter = await prisma.encounter.create({
      data: { hospitalId, patientId: patient.id, type: 'OPD' },
    });
    const prescription = await prisma.prescription.create({
      data: {
        hospitalId,
        patientId: patient.id,
        encounterId: encounter.id,
        doctorId: user.id,
        status: 'CANCELLED',
      },
    });
    expect(
      await app
        .get(FhirService)
        .getMedicationRequest(prescription.id, patient.id),
    ).toMatchObject({ resourceType: 'MedicationRequest', status: 'cancelled' });
  });

  describe('SMART on FHIR Discovery', () => {
    it('should return SMART configuration from .well-known endpoint', async () => {
      const response = await request(getServer())
        .get('/fhir/.well-known/smart-configuration')
        .expect(200);

      const body = response.body as {
        authorization_endpoint: string;
        token_endpoint: string;
        token_endpoint_auth_methods_supported: string[];
        grant_types_supported: string[];
        code_challenge_methods_supported: string[];
        capabilities: string[];
      };

      expect(body.authorization_endpoint).toMatch(/\/fhir\/oauth\/consent$/);
      expect(body.token_endpoint).toMatch(/\/fhir\/oauth\/token$/);
      expect(body.token_endpoint_auth_methods_supported).toEqual([
        'client_secret_post',
        'none',
      ]);
      expect(body.grant_types_supported).toEqual([
        'client_credentials',
        'authorization_code',
        'refresh_token',
      ]);
      expect(body.code_challenge_methods_supported).toEqual(['S256']);
      expect(body.capabilities).toEqual(
        expect.arrayContaining([
          'launch-standalone',
          'client-public',
          'client-confidential-symmetric',
          'context-standalone-patient',
          'permission-patient',
          'permission-offline',
          'permission-user',
        ]),
      );
    });

    it('keeps legacy GET /fhir/oauth/authorize fail-closed', async () => {
      await request(getServer())
        .get('/fhir/oauth/authorize')
        .query({
          response_type: 'code',
          client_id: 'ext-app-client',
          scope: 'patient/*.read',
          redirect_uri: 'https://app.example.org/callback',
          state: 'test-state',
        })
        .expect(401);
    });

    it('rejects unauthenticated POST /fhir/oauth/consent without patient JWT', async () => {
      await request(getServer())
        .post('/fhir/oauth/consent')
        .send({
          client_id: 'saraya-patient-mobile',
          redirect_uri: 'saraya://oauth/callback',
          scope: 'patient/*.read',
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          code_challenge_method: 'S256',
        })
        .expect(401);
    });

    it('should return basic Capability Statement', async () => {
      const response = await request(getServer())
        .get('/fhir/metadata')
        .expect(200);

      const body = response.body as {
        resourceType: string;
        status: string;
      };
      expect(body.resourceType).toEqual('CapabilityStatement');
      expect(body.status).toEqual('active');
    });
  });

  describe('Patient Context Isolation (Authorization)', () => {
    it('should reject unauthenticated access to clinical data', async () => {
      return request(getServer()).get('/fhir/Patient/1').expect(401); // Requires Bearer token
    });

    it('should block access if patient context does not match requested resource', async () => {
      // 1. Create two test patients
      const org = await prisma.organization.create({
        data: { code: 'TEST-ORG', name: 'Test Org', type: 'HOSPITAL' },
      });
      const hospital = await prisma.hospital.create({
        data: {
          code: 'TEST-HOSP',
          name: 'Test Hospital',
          organizationId: org.id,
        },
      });
      const patientA = await prisma.patient.create({
        data: {
          hospitalId: hospital.id,
          fullName: 'John Doe',
          mrn: 'MRN00A',
        },
      });
      const patientB = await prisma.patient.create({
        data: {
          hospitalId: hospital.id,
          fullName: 'Jane Smith',
          mrn: 'MRN00B',
        },
      });

      // 2. Generate a token scoped explicitly for Patient A
      // Using fhirAuthService logic directly or mocking. We can bypass by using the actual endpoint.
      // But we need a valid client and code. To simplify E2E, we can directly generate a token using JwtService
      // with the SMART payload structure format our Guard expects.

      const jwtService = app.get(JwtService);
      const tokenForPatientA = jwtService.sign(
        {
          sub: 'ext-app-client',
          aud: 'saraya-fhir',
          patient: patientA.id.toString(),
          hospitalId: hospital.id,
          scope: 'patient/Patient.read',
        },
        { secret: process.env.JWT_SECRET },
      );

      // 3. Request data for Patient A (Should succeed)
      await request(getServer())
        .get(`/fhir/Patient/${patientA.id}`)
        .set('Authorization', `Bearer ${tokenForPatientA}`)
        .expect(200);

      // 4. Request data for Patient B with Patient A's token (Should be Forbidden!)
      const response = await request(getServer())
        .get(`/fhir/Patient/${patientB.id}`)
        .set('Authorization', `Bearer ${tokenForPatientA}`)
        .expect(403);

      const errorBody = response.body as { message: string };
      expect(errorBody.message).toContain('Access denied');
      expect(errorBody.message).toContain('prohibits cross-patient access');
    });
  });
});
