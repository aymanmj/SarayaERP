import { Test, TestingModule } from '@nestjs/testing';
import { DischargeSummaryService } from './discharge-summary.service';
import { PrismaService } from '../prisma/prisma.service';
import { createPrismaMock } from '../test-utils';

describe('DischargeSummaryService', () => {
  let service: DischargeSummaryService;
  let prisma: ReturnType<typeof createPrismaMock> & {
    dischargeSummary: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    admission: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
    };
  };

  beforeEach(async () => {
    prisma = {
      ...createPrismaMock(),
      dischargeSummary: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      admission: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DischargeSummaryService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<DischargeSummaryService>(DischargeSummaryService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('auto-populates surgery and delivery procedures plus consultantName in draft', async () => {
    prisma.dischargeSummary.findFirst.mockResolvedValue(null);
    prisma.admission.findUnique.mockResolvedValue({
      id: 1421,
      hospitalId: 1,
      encounterId: 88,
      actualAdmissionDate: new Date('2026-05-29T08:00:00Z'),
      dischargeDate: new Date('2026-05-31T10:00:00Z'),
      patient: {
        id: 10,
        fullName: 'أمل ضو الصويعي',
        mrn: '1421',
        gender: 'FEMALE',
        dateOfBirth: new Date('1998-01-01T00:00:00Z'),
      },
      primaryPhysician: { id: 5, fullName: 'د. سلمى المسلاتي' },
      admittingDoctor: { id: 6, fullName: 'د. سناء جبوع' },
      ward: { name: 'جناح النساء والولادة' },
      department: { name: 'النساء والتوليد' },
      encounter: {
        encounterDiagnoses: [],
        prescriptions: [],
        surgeryCases: [
          {
            surgeryName: 'Caesarean Section P1',
            scheduledStart: new Date('2026-05-29T12:00:00Z'),
            actualStart: new Date('2026-05-29T12:15:00Z'),
            postOpDiagnosis: 'Post CS stable',
            surgeonNotes: '',
          },
        ],
        deliveryAdmission: {
          deliveryMethod: 'CS_ELECTIVE',
          deliverySignedAt: new Date('2026-05-29T12:45:00Z'),
          notes: 'Delivered alive baby boy',
          babies: [{ gender: 'MALE', weight: '2.710', status: 'ALIVE' }],
        },
      },
    } as never);

    const draft = (await service.getOrCreateDraft(1421, 1)) as {
      isDraft?: boolean;
      consultantName?: string | null;
      doctorName?: string | null;
      proceduresPerformed?: Array<{
        name: string;
        date: string;
        notes: string;
      }>;
    };

    expect(draft.isDraft).toBe(true);
    expect(draft.consultantName).toBe('د. سلمى المسلاتي');
    expect(draft.doctorName).toBe('د. سناء جبوع');
    expect(draft.proceduresPerformed).toHaveLength(2);
    expect(draft.proceduresPerformed?.[0].name).toBe('Caesarean Section P1');
    expect(draft.proceduresPerformed?.[1].name).toContain(
      'Elective Caesarean Section',
    );
  });

  it('persists consultantName and sickLeave when saving discharge summary', async () => {
    prisma.dischargeSummary.findFirst.mockResolvedValue(null);
    prisma.admission.findFirst.mockResolvedValue({
      id: 1421,
      hospitalId: 1,
      encounterId: 88,
      actualAdmissionDate: new Date('2026-05-29T08:00:00Z'),
      dischargeDate: new Date('2026-05-31T10:00:00Z'),
    } as never);
    prisma.dischargeSummary.create.mockImplementation(
      (args: { data: Record<string, unknown> }) =>
        Promise.resolve({ id: 9, ...args.data }),
    );

    const saved = (await service.saveSummary(6, {
      admissionId: 1421,
      encounterId: 88,
      hospitalId: 1,
      admissionDiagnosis: 'P4+0 POST CS',
      dischargeDiagnosis: 'Stable post CS',
      hospitalCourse: 'Uncomplicated post-op recovery',
      consultantName: 'د. سلمى المسلاتي',
      sickLeave: 'تُمنح المريضة راحة طبية لمدة أسبوعين',
      followUpDoctor: 'د. سعاد درويش',
      proceduresPerformed: [
        {
          name: 'Caesarean Section P1',
          date: '2026-05-29',
          notes: 'Under spinal anesthesia',
        },
      ],
    })) as { consultantName?: string | null };

    const createCalls = prisma.dischargeSummary.create.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(createCalls).toHaveLength(1);
    expect(createCalls[0][0].data.consultantName).toBe('د. سلمى المسلاتي');
    expect(createCalls[0][0].data.sickLeave).toBe(
      'تُمنح المريضة راحة طبية لمدة أسبوعين',
    );
    expect(createCalls[0][0].data.followUpDoctor).toBe('د. سعاد درويش');
    expect(saved.consultantName).toBe('د. سلمى المسلاتي');
  });
});
