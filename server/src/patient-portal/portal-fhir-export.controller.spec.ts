import { BadRequestException } from '@nestjs/common';
import { PortalFhirExportController } from './controllers/portal-fhir-export.controller';
import { FhirService } from '../integration/fhir/fhir.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { PatientJwtPayload } from './interfaces/patient-context.interface';

describe('PortalFhirExportController (HealthKit & Health Connect sync)', () => {
  const mockPrisma = {
    encounter: {
      findFirst: jest.fn(),
    },
    vitalSign: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
  };

  let fhirService: FhirService;
  let controller: PortalFhirExportController;

  const patientUser: PatientJwtPayload = {
    sub: 77,
    mrn: 'MRN-77',
    hospitalId: 3,
    role: 'PATIENT',
    type: 'access',
    aud: 'patient-portal',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    fhirService = new FhirService(mockPrisma as unknown as PrismaService);
    controller = new PortalFhirExportController(fhirService);
  });

  it('syncs Apple HealthKit and Google Health Connect readings with idempotent deduplication and safety tags', async () => {
    mockPrisma.encounter.findFirst.mockResolvedValue({ id: 901 });
    mockPrisma.vitalSign.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 5001 });
    mockPrisma.vitalSign.create.mockResolvedValue({ id: 5002 });

    const result = await controller.syncHealthReadings(patientUser, {
      readings: [
        {
          externalId: 'hk-sample-1',
          source: 'APPLE_HEALTHKIT',
          recordedAt: '2026-12-05T10:00:00.000Z',
          heartRate: 74,
          o2Sat: 98,
          weightKg: 76,
          heightCm: 175,
          deviceName: 'Apple Watch Series 10',
        },
        {
          externalId: 'hc-sample-dup',
          source: 'GOOGLE_HEALTH_CONNECT',
          recordedAt: '2026-12-05T09:00:00.000Z',
          bpSystolic: 122,
          bpDiastolic: 78,
        },
      ],
    });

    expect(result).toEqual({
      syncedCount: 1,
      deduplicatedCount: 1,
      encounterId: 901,
      items: [
        {
          id: 5002,
          externalId: 'hk-sample-1',
          source: 'APPLE_HEALTHKIT',
          status: 'created',
        },
        {
          id: 5001,
          externalId: 'hc-sample-dup',
          source: 'GOOGLE_HEALTH_CONNECT',
          status: 'deduplicated',
        },
      ],
    });

    const createCalls = mockPrisma.vitalSign.create.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(createCalls).toHaveLength(1);
    const createdData = createCalls[0][0].data;
    expect(createdData.requestKey).toBe(
      'health-sync:77:APPLE_HEALTHKIT:hk-sample-1',
    );
    expect(createdData.encounterId).toBe(901);
    expect(createdData.pulse).toBe(74);
    expect(createdData.o2Sat).toBe(98);
    expect(createdData.bmi).toBe(24.82);
    expect(createdData.createdById).toBeNull();
    expect(String(createdData.note)).toContain(
      '[PATIENT_DEVICE:APPLE_HEALTHKIT / Apple Watch Series 10]',
    );
  });

  it('rejects out-of-range physiological readings fail-closed', async () => {
    mockPrisma.encounter.findFirst.mockResolvedValue({ id: 901 });

    await expect(
      controller.syncHealthReadings(patientUser, {
        readings: [
          {
            externalId: 'bad-hr',
            source: 'GOOGLE_HEALTH_CONNECT',
            recordedAt: '2026-12-05T10:00:00.000Z',
            heartRate: 450,
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    expect(mockPrisma.vitalSign.create).not.toHaveBeenCalled();
  });
});
