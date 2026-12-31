import { Test, TestingModule } from '@nestjs/testing';
import { CDSSService, DrugCheckInput } from './cdss.service';
import { PrismaService } from '../prisma/prisma.service';
import { TerminologyService } from '../terminology/terminology.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CDSSAlertType, CDSSAlertSeverity } from '@prisma/client';

type CDSSServiceInternals = {
  calculateEGFR: (
    creatinine: number,
    age: number,
    gender: string,
    weightKg?: number,
  ) => number;
};

describe('CDSSService', () => {
  let cdssService: CDSSService;

  // Mock Prisma Service
  const mockPrismaService = {
    patient: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    labCriticalValue: { findMany: jest.fn() },
    vitalCriticalValue: { findMany: jest.fn() },
    labOrderResult: {
      findFirst: jest.fn(),
    },
    labOrder: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    prescription: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    terminologyConcept: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
    },
    cDSSRule: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
    },
    drugDoseRange: {
      findMany: jest.fn(),
    },
    patientAllergy: {
      findMany: jest.fn(),
    },
    allergyGroupDrug: {
      findMany: jest.fn(),
    },
    renalDoseRequirement: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    patientProblem: {
      findMany: jest.fn(),
    },
    hepaticDoseRequirement: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    vitalSign: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    cDSSAlert: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    },
    drugInteraction: {
      findMany: jest.fn(),
    },
  };

  describe('lab rule selection', () => {
    const input = {
      patientId: 1,
      hospitalId: 4,
      testCode: 'TEST',
      value: 10,
      unit: 'U',
    };
    const general = {
      id: 1,
      criticalHigh: 20,
      unit: 'U',
      ageGroup: null,
      gender: null,
    };
    const child = { ...general, id: 2, ageGroup: 'CHILD', criticalHigh: 9 };

    it('uses the hospital record and selects the most specific rule', async () => {
      mockPrismaService.patient.findFirst.mockResolvedValue({
        dateOfBirth: new Date(),
        gender: 'FEMALE',
      });
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        general,
        child,
        { ...child, id: 3, gender: 'FEMALE' },
      ]);
      const result = await cdssService.checkLabResultAndAlert({
        ...input,
        patientAge: 42,
        gender: 'MALE',
      });
      expect(result).toMatchObject({
        saved: true,
        alert: { context: { ruleId: 3 } },
      });
      expect(mockPrismaService.patient.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 1, hospitalId: 4 } }),
      );
    });

    it('falls back to a general rule at the adult boundary and with missing age', async () => {
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        child,
        general,
      ]);
      expect(await cdssService.checkLabCriticalValue(input)).toBeNull();
      expect(
        await cdssService.checkLabCriticalValue({ ...input, patientAge: 18 }),
      ).toBeNull();
      expect(
        await cdssService.checkLabCriticalValue({ ...input, patientAge: 17 }),
      ).toMatchObject({ context: { ruleId: 2 } });
    });

    it('flags a unit mismatch or ambiguous rules for manual review', async () => {
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        general,
        general,
      ]);
      expect(
        await cdssService.checkLabCriticalValue({ ...input, unit: 'mU' }),
      ).toMatchObject({ context: { reason: 'NO_MATCHING_RULE' } });
      expect(await cdssService.checkLabCriticalValue(input)).toMatchObject({
        context: { reason: 'AMBIGUOUS_RULE' },
      });
    });

    it('normalizes ASTM/HL7 unit case and standard synonyms without conflating different clinical scales', async () => {
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        {
          ...general,
          id: 21,
          labTestName: 'Glucose',
          unit: 'mg/dL',
          criticalHigh: 250,
          panicHigh: 400,
        },
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'GLU',
          value: 280,
          unit: 'mg/dl',
        }),
      ).toMatchObject({ context: { ruleId: 21 } });
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'GLU',
          value: 280,
          unit: 'mmol/L',
        }),
      ).toMatchObject({ context: { reason: 'NO_MATCHING_RULE' } });

      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        {
          ...general,
          id: 22,
          labTestName: 'Potassium',
          unit: 'mmol/L',
          criticalHigh: 5.5,
          panicHigh: 6.5,
        },
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'K',
          value: 6.1,
          unit: 'mmol/l',
        }),
      ).toMatchObject({ context: { ruleId: 22 } });

      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        {
          ...general,
          id: 23,
          labTestName: 'T4',
          unit: 'µg/dL',
          criticalHigh: 12,
        },
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'T4',
          value: 15,
          unit: 'ug/dl',
        }),
      ).toMatchObject({ context: { ruleId: 23 } });

      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        {
          ...general,
          id: 24,
          labTestName: 'WBC',
          unit: '10^3/µL',
          criticalHigh: 15,
        },
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'WBC',
          value: 20,
          unit: 'K/uL',
        }),
      ).toMatchObject({ context: { ruleId: 24 } });
      expect(
        await cdssService.checkLabCriticalValue({
          patientId: 1,
          testCode: 'WBC',
          value: 20,
          unit: '10*3/uL',
        }),
      ).toMatchObject({ context: { ruleId: 24 } });
    });

    it('prioritizes NEONATE -> INFANT -> CHILD and ELDERLY -> ADULT for lab critical rules', async () => {
      const neonateRule = {
        ...general,
        id: 10,
        ageGroup: 'NEONATE',
        criticalHigh: 15,
      };
      const infantRule = {
        ...general,
        id: 11,
        ageGroup: 'INFANT',
        criticalHigh: 12,
      };
      const adultRule = {
        ...general,
        id: 12,
        ageGroup: 'ADULT',
        criticalHigh: 18,
      };
      const elderlyRule = {
        ...general,
        id: 13,
        ageGroup: 'ELDERLY',
        criticalHigh: 9,
      };

      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        general,
        child,
        infantRule,
        neonateRule,
      ]);
      // 10-day-old neonate prefers NEONATE rule (criticalHigh=15 -> value 10 is normal -> null)
      expect(
        await cdssService.checkLabCriticalValue({
          ...input,
          patientAge: 0,
          patientAgeDays: 10,
        }),
      ).toBeNull();
      // 120-day-old infant chooses INFANT rule (criticalHigh=12 -> value 13 alerts with ruleId 11)
      expect(
        await cdssService.checkLabCriticalValue({
          ...input,
          patientAge: 0,
          patientAgeDays: 120,
          value: 13,
        }),
      ).toMatchObject({ context: { ruleId: 11, ageGroup: 'INFANT' } });

      // Falls back to CHILD when NEONATE/INFANT rules do not exist
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        general,
        child,
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          ...input,
          patientAge: 0,
          patientAgeDays: 10,
        }),
      ).toMatchObject({ context: { ruleId: 2, ageGroup: 'CHILD' } });

      // Elderly (>=65) chooses ELDERLY over ADULT
      mockPrismaService.labCriticalValue.findMany.mockResolvedValue([
        general,
        adultRule,
        elderlyRule,
      ]);
      expect(
        await cdssService.checkLabCriticalValue({
          ...input,
          patientAge: 72,
        }),
      ).toMatchObject({ context: { ruleId: 13, ageGroup: 'ELDERLY' } });
    });
  });

  describe('vital sign age-group safety', () => {
    const adultHr = {
      id: 20,
      vitalType: 'HR',
      vitalName: 'Heart Rate',
      criticalLow: 40,
      criticalHigh: 130,
      unit: 'bpm',
      ageGroup: 'ADULT',
      action: 'Notify physician',
      isActive: true,
    };
    const neonateHr = {
      ...adultHr,
      id: 21,
      criticalLow: 90,
      criticalHigh: 180,
      ageGroup: 'NEONATE',
    };
    const tempLowZero = {
      id: 22,
      vitalType: 'TEMP',
      vitalName: 'Temperature',
      criticalLow: 0,
      criticalHigh: 40,
      unit: 'C',
      ageGroup: null,
      action: 'Warming protocol',
      isActive: true,
    };

    it('applies age-specific HR thresholds for neonate vs adult and honors criticalLow=0', async () => {
      mockPrismaService.vitalCriticalValue.findMany.mockResolvedValue([
        adultHr,
        neonateHr,
      ]);

      // HR 150 is normal for a 5-day-old neonate, critical for an adult
      expect(
        await cdssService.checkVitalCriticalValue({
          vitalType: 'HR',
          value: 150,
          patientId: 1,
          patientAge: 0,
          patientAgeDays: 5,
        }),
      ).toBeNull();

      expect(
        await cdssService.checkVitalCriticalValue({
          vitalType: 'HR',
          value: 150,
          patientId: 1,
          patientAge: 35,
        }),
      ).toMatchObject({
        type: CDSSAlertType.VITAL_CRITICAL,
        context: { ruleId: 20, ageGroup: 'ADULT' },
      });

      mockPrismaService.vitalCriticalValue.findMany.mockResolvedValue([
        tempLowZero,
      ]);
      expect(
        await cdssService.checkVitalCriticalValue({
          vitalType: 'TEMP',
          value: -0.5,
          patientId: 1,
        }),
      ).toMatchObject({
        type: CDSSAlertType.VITAL_CRITICAL,
        context: { ruleId: 22 },
      });
    });

    it('scopes checkVitalsAndAlert to hospitalId and computes patient age', async () => {
      mockPrismaService.patient.findFirst.mockResolvedValueOnce(null);
      await expect(
        cdssService.checkVitalsAndAlert({
          hospitalId: 7,
          patientId: 99,
          encounterId: 5,
          pulse: 150,
        }),
      ).rejects.toThrow('المريض غير موجود في المؤسسة');

      mockPrismaService.patient.findFirst.mockResolvedValueOnce({
        dateOfBirth: new Date('1985-01-01T00:00:00.000Z'),
      });
      mockPrismaService.vitalCriticalValue.findMany.mockResolvedValue([
        adultHr,
        neonateHr,
      ]);
      const res = await cdssService.checkVitalsAndAlert({
        hospitalId: 7,
        patientId: 1,
        encounterId: 5,
        pulse: 150,
      });
      expect(res.savedCount).toBe(1);
      expect(res.alerts[0].context).toMatchObject({
        ruleId: 20,
        ageGroup: 'ADULT',
      });
    });
  });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CDSSService,
        {
          provide: PrismaService,
          useValue: mockPrismaService,
        },
        {
          provide: TerminologyService,
          useValue: {
            searchConcepts: jest.fn().mockResolvedValue([]),
            getConceptBySystemAndCode: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: EventEmitter2,
          useValue: { emit: jest.fn() },
        },
      ],
    }).compile();

    cdssService = module.get<CDSSService>(CDSSService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(cdssService).toBeDefined();
  });

  describe('checkDrugAllergies', () => {
    it('should generate a SEVERE alert for a direct allergy match', async () => {
      mockPrismaService.patientAllergy.findMany.mockResolvedValue([
        { allergen: 'Aspirin', severity: 'SEVERE', reaction: 'Anaphylaxis' },
      ]);
      mockPrismaService.allergyGroupDrug.findMany.mockResolvedValue([]);

      const alerts = await cdssService.checkDrugAllergies(1, ['Aspirin']);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBe(1);
      expect(alerts[0].type).toEqual(CDSSAlertType.DRUG_ALLERGY);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.CRITICAL); // mapped from SEVERE
      expect(alerts[0].message).toContain('may trigger allergy to');
      expect(alerts[0].requiresOverride).toBe(true);
    });

    it('should generate a HIGH alert for cross-reactivity (e.g., Aspirin -> Ibuprofen)', async () => {
      // Patient is allergic to Aspirin
      mockPrismaService.patientAllergy.findMany.mockResolvedValue([
        { allergen: 'Aspirin', severity: 'SEVERE', reaction: 'Anaphylaxis' },
      ]);
      // AllergyGroup members setup
      mockPrismaService.allergyGroupDrug.findMany.mockResolvedValue([
        {
          drugGeneric: 'aspirin',
          allergyGroup: {
            name: 'NSAIDs',
            members: [{ drugGeneric: 'aspirin' }, { drugGeneric: 'ibuprofen' }],
          },
        },
      ]);

      const alerts = await cdssService.checkDrugAllergies(1, [
        'Ibuprofen 400mg',
      ]);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBe(1);
      expect(alerts[0].type).toEqual(CDSSAlertType.DRUG_ALLERGY);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.HIGH); // Cross-reactivity is HIGH
      expect(alerts[0].message).toContain('Cross-reactivity risk');
      expect(alerts[0].context!.crossReactivityGroup).toEqual('NSAIDs');
      expect(alerts[0].requiresOverride).toBe(false); // Only direct severe requires override in current mapping
    });

    it('should not generate an alert if there is no cross-reactivity or direct match', async () => {
      mockPrismaService.patientAllergy.findMany.mockResolvedValue([
        { allergen: 'Aspirin', severity: 'SEVERE', reaction: 'Anaphylaxis' },
      ]);
      mockPrismaService.allergyGroupDrug.findMany.mockResolvedValue([
        {
          drugGeneric: 'aspirin',
          allergyGroup: {
            name: 'NSAIDs',
            members: [{ drugGeneric: 'aspirin' }],
          },
        },
      ]);

      const alerts = await cdssService.checkDrugAllergies(1, [
        'Amoxicillin 500mg',
      ]);

      expect(alerts.length).toBe(0);
    });
  });

  describe('calculateEGFR & checkRenalAdjustment', () => {
    it('should correctly calculate eGFR using Cockcroft-Gault formula for a male', () => {
      // (140 - 50) * 70 / (72 * 1.5) = 90 * 70 / 108 = 58.33 => 58.3
      // Public access to private method for testing purpose
      const egfr = (
        cdssService as unknown as CDSSServiceInternals
      ).calculateEGFR(1.5, 50, 'MALE', 70);
      expect(egfr).toBe(58.3);
    });

    it('should correctly calculate eGFR for a female (multiplied by 0.85)', () => {
      // 58.33 * 0.85 = 49.58 => 49.6
      const egfr = (
        cdssService as unknown as CDSSServiceInternals
      ).calculateEGFR(1.5, 50, 'FEMALE', 70);
      expect(egfr).toBe(49.6);
    });

    it('should generate a High Renal Dose Adjustment alert when eGFR is between 30 and 60 for Vancomycin', async () => {
      // Setup mock patient (Age 50, Male, Weight ignored in mock returns 70 default)
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 50, 0, 1)),
        gender: 'MALE',
      });

      // Setup mock latest creatinine (Value: 1.5mg/dL => eGFR 58.3)
      mockPrismaService.labOrderResult.findFirst.mockResolvedValue({
        value: '1.5',
      });

      // Setup terminology concept mock (No Terminology system mapping for simplicity, relies on lowercase check)
      mockPrismaService.terminologyConcept.findUnique.mockResolvedValue(null);

      const drugs: DrugCheckInput[] = [
        {
          genericName: 'Vancomycin hydrochloride',
          dose: '1000mg',
          route: 'IV',
        },
      ];

      const alerts = await cdssService.checkRenalAdjustment(1, drugs);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBeGreaterThan(0);
      expect(alerts[0].type).toEqual(CDSSAlertType.RENAL_DOSE_ADJUST);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.HIGH);
      expect(alerts[0].requiresOverride).toBe(false); // Only critical requires override
    });

    it('should generate a CRITICAL Renal Dose alert when eGFR is below 30', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 50, 0, 1)),
        gender: 'MALE',
      });

      // Creatinine 3.0 => eGFR 29.17
      mockPrismaService.labOrderResult.findFirst.mockResolvedValue({
        value: '3.0',
      });
      mockPrismaService.terminologyConcept.findUnique.mockResolvedValue(null);

      const drugs: DrugCheckInput[] = [
        { genericName: 'Gentamicin 80mg', dose: '80mg', route: 'IV' },
      ];

      const alerts = await cdssService.checkRenalAdjustment(1, drugs);

      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.CRITICAL);
      expect(alerts[0].requiresOverride).toBe(true);
    });
  });

  describe('checkDoseRange', () => {
    it('should generate a CRITICAL alert when Paracetamol dose exceeds 1000mg per dose', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 30, 0, 1)),
      });

      mockPrismaService.drugDoseRange.findMany.mockResolvedValue([
        {
          drugName: 'paracetamol iv',
          maxDoseValue: 1000,
          minDoseValue: 500,
          doseUnit: 'mg',
        },
      ]);

      const drugs: DrugCheckInput[] = [
        { genericName: 'Paracetamol IV', dose: '1500mg', route: 'IV' },
      ];

      const alerts = await cdssService.checkDoseRange(1, drugs);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBeGreaterThan(0);
      expect(alerts[0].type).toEqual(CDSSAlertType.DOSAGE_WARNING);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.CRITICAL);
      expect(alerts[0].message).toContain('Dose exceeds maximum limit');
      expect(alerts[0].requiresOverride).toBe(true);
    });

    it('should NOT generate an alert when Paracetamol dose is safe (1000mg)', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 30, 0, 1)),
      });

      mockPrismaService.drugDoseRange.findMany.mockResolvedValue([
        {
          drugName: 'paracetamol iv',
          maxDoseValue: 1000,
          minDoseValue: 500,
          doseUnit: 'mg',
        },
      ]);

      const drugs: DrugCheckInput[] = [
        { genericName: 'Paracetamol IV', dose: '1000mg', route: 'IV' },
      ];

      const alerts = await cdssService.checkDoseRange(1, drugs);
      expect(alerts.length).toBe(0);
    });
  });

  // ============================================
  // computePatientEGFR — Standalone Renal Assessment
  // ============================================
  describe('computePatientEGFR', () => {
    it('should compute eGFR and return CKD staging for a male patient', async () => {
      // Patient: Male, age 50, creatinine 1.5
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 50, 0, 1)),
        gender: 'MALE',
      });

      mockPrismaService.labOrderResult.findFirst.mockResolvedValue({
        value: '1.5',
        labOrder: { resultDate: new Date() },
      });

      const result = await cdssService.computePatientEGFR(1, 1);

      expect(result).toBeDefined();
      expect(result.egfr!.value).toBe(58.3); // Cockcroft-Gault
      expect(result.ckd!.stage).toBe('G3a'); // 45-59 = G3a
      expect(result.ckd!.description).toContain(
        'Mildly to moderately decreased',
      );
    });

    it('should compute eGFR for a female patient (0.85 multiplier)', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 2,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 50, 0, 1)),
        gender: 'FEMALE',
      });

      mockPrismaService.labOrderResult.findFirst.mockResolvedValue({
        value: '1.5',
        labOrder: { resultDate: new Date() },
      });

      const result = await cdssService.computePatientEGFR(1, 2);

      expect(result).toBeDefined();
      expect(result.egfr!.value).toBe(49.6); // 58.3 * 0.85
      expect(result.ckd!.stage).toBe('G3a'); // 45-59 = G3a (49.6 is in this range)
    });

    it('should classify Stage G5 (Kidney Failure) for eGFR < 15', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 3,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 70, 0, 1)),
        gender: 'MALE',
      });

      // Very high creatinine
      mockPrismaService.labOrderResult.findFirst.mockResolvedValue({
        value: '8.0',
        labOrder: { resultDate: new Date() },
      });

      const result = await cdssService.computePatientEGFR(1, 3);

      expect(result).toBeDefined();
      expect(result.egfr!.value).toBeLessThan(15);
      expect(result.ckd!.stage).toBe('G5');
      expect(result.ckd!.description).toContain('Kidney failure');
    });

    it('should return available:false when patient has no creatinine results', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 4,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 40, 0, 1)),
        gender: 'MALE',
      });

      mockPrismaService.labOrderResult.findFirst.mockResolvedValue(null);

      const result = await cdssService.computePatientEGFR(1, 4);
      expect(result.available).toBe(false);
      expect(result.reason).toBeDefined();
    });
  });

  // ============================================
  // searchDrugInteractions — Knowledge Base Search
  // ============================================
  describe('searchDrugInteractions', () => {
    beforeEach(() => {
      mockPrismaService.drugInteraction.findMany = jest.fn();
    });

    it('should search drug interactions by generic name', async () => {
      mockPrismaService.drugInteraction.findMany.mockResolvedValue([
        {
          id: 1,
          drugAGeneric: 'warfarin',
          drugBGeneric: 'aspirin',
          severity: 'CRITICAL',
          description: 'Greatly increased risk of major bleeding',
          recommendation: 'Avoid combination',
        },
      ]);

      const results = await cdssService.searchDrugInteractions('warfarin');

      expect(results).toHaveLength(1);
      expect(results[0].severity).toBe('CRITICAL');
      expect(results[0].drugAGeneric).toBe('warfarin');
    });

    it('should return empty array when no interactions found', async () => {
      mockPrismaService.drugInteraction.findMany.mockResolvedValue([]);

      const results = await cdssService.searchDrugInteractions('vitamin_c');
      expect(results).toHaveLength(0);
    });
  });

  describe('checkHepaticAdjustment & getPatientChildPughClass', () => {
    it('should extract Child-Pugh class A, B, or C from patient active problems', async () => {
      mockPrismaService.patientProblem.findMany.mockResolvedValue([
        { description: 'Liver Cirrhosis Child-Pugh Class B', type: 'ACTIVE' },
      ]);

      const childPughClass = await cdssService.getPatientChildPughClass(1);
      expect(childPughClass).toBe('B');
    });

    it('should generate a CRITICAL Hepatic Dose alert when Child-Pugh Class is C and Paracetamol is prescribed (fallback check)', async () => {
      mockPrismaService.patientProblem.findMany.mockResolvedValue([
        { description: 'Severe hepatic failure, Child-Pugh C', type: 'ACTIVE' },
      ]);
      mockPrismaService.hepaticDoseRequirement.findMany.mockResolvedValue([]);
      mockPrismaService.terminologyConcept.findUnique.mockResolvedValue(null);

      const drugs: DrugCheckInput[] = [
        { genericName: 'Paracetamol 500mg', dose: '500mg', route: 'Oral' },
      ];

      const alerts = await cdssService.checkHepaticAdjustment(1, drugs);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBe(1);
      expect(alerts[0].type).toEqual(CDSSAlertType.DRUG_DISEASE);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.CRITICAL);
      expect(alerts[0].requiresOverride).toBe(true);
      expect(alerts[0].message).toContain('Child-Pugh Class C');
    });

    it('should generate a HIGH/CRITICAL alert based on hepatic rule from database', async () => {
      mockPrismaService.patientProblem.findMany.mockResolvedValue([
        {
          description: 'Hepatic impairment Child-Pugh Class A',
          type: 'ACTIVE',
        },
      ]);

      mockPrismaService.hepaticDoseRequirement.findMany.mockResolvedValue([
        {
          id: 1,
          drugGeneric: 'methotrexate',
          childPughClass: 'A',
          hepaticClass: 'HIGH',
          minSafeChildPugh: 'A',
          action: 'AVOID',
          actionAr: 'تجنب استخدام الميثوتريكسيت',
          evidenceSource: 'FDA Label',
          isActive: true,
        },
      ]);
      mockPrismaService.terminologyConcept.findUnique.mockResolvedValue(null);

      const drugs: DrugCheckInput[] = [
        { genericName: 'Methotrexate 2.5mg', dose: '2.5mg', route: 'Oral' },
      ];

      const alerts = await cdssService.checkHepaticAdjustment(1, drugs);

      expect(alerts).toBeDefined();
      expect(alerts.length).toBe(1);
      expect(alerts[0].type).toEqual(CDSSAlertType.DRUG_DISEASE);
      expect(alerts[0].severity).toEqual(CDSSAlertSeverity.CRITICAL);
      expect(alerts[0].requiresOverride).toBe(true);
      expect(alerts[0].context!.action).toBe('AVOID');
    });
  });

  describe('checkPrescription with frequency-based suppression', () => {
    it('should suppress a warning if it was overridden within the last 24 hours', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 30, 0, 1)),
        gender: 'MALE',
      });
      mockPrismaService.labOrderResult.findFirst.mockResolvedValue(null);
      mockPrismaService.patientAllergy.findMany.mockResolvedValue([
        { allergen: 'Aspirin', severity: 'SEVERE', reaction: 'Anaphylaxis' },
      ]);
      mockPrismaService.allergyGroupDrug.findMany.mockResolvedValue([]);

      mockPrismaService.cDSSAlert.findMany.mockResolvedValue([
        {
          id: 101,
          alertType: 'DRUG_ALLERGY',
          status: 'OVERRIDDEN',
          createdAt: new Date(),
          overrideReason: 'Patient tolerated it before with antihistamines',
          context: {
            drug: 'aspirin',
            allergen: 'Aspirin',
          },
        },
      ]);

      const checkInput = {
        patientId: 1,
        hospitalId: 1,
        drugs: [{ genericName: 'Aspirin', dose: '100mg' }],
        userId: 2,
      };

      const result = await cdssService.checkPrescription(checkInput);

      expect(result.alerts).toHaveLength(1);
      expect(result.alerts[0].requiresOverride).toBe(false);
      expect(result.alerts[0].context!.autoSuppressed).toBe(true);
      expect(result.alerts[0].context!.originalOverrideReason).toContain(
        'Patient tolerated it before',
      );
      expect(result.canProceed).toBe(true);
    });

    it('should not suppress warning if overridden by another doctor or for another patient', async () => {
      mockPrismaService.patient.findUnique.mockResolvedValue({
        id: 1,
        dateOfBirth: new Date(Date.UTC(new Date().getUTCFullYear() - 30, 0, 1)),
        gender: 'MALE',
      });
      mockPrismaService.labOrderResult.findFirst.mockResolvedValue(null);
      mockPrismaService.patientAllergy.findMany.mockResolvedValue([
        { allergen: 'Aspirin', severity: 'SEVERE', reaction: 'Anaphylaxis' },
      ]);
      mockPrismaService.allergyGroupDrug.findMany.mockResolvedValue([]);

      mockPrismaService.cDSSAlert.findMany.mockResolvedValue([]);

      const checkInput = {
        patientId: 1,
        hospitalId: 1,
        drugs: [{ genericName: 'Aspirin', dose: '100mg' }],
        userId: 2,
      };

      const result = await cdssService.checkPrescription(checkInput);

      expect(result.alerts).toHaveLength(1);
      expect(result.alerts[0].requiresOverride).toBe(true);
      expect(result.canProceed).toBe(false);
    });
  });
});
