import {
  calculateHadlock4EfwGrams,
  evaluateAntenatalVisitCdss,
  evaluateCtgCategory,
  evaluatePartogramStatus,
  evaluatePostnatalVisitCdss,
} from './maternal-fetal-cdss.util';

describe('maternal-fetal-cdss.util', () => {
  it('computes Hadlock IV EFW in grams accurately and returns null for missing inputs', () => {
    // Typical ~32w fetus: BPD=80mm, HC=295mm, AC=280mm, FL=62mm (~1900g)
    const efw = calculateHadlock4EfwGrams({
      bpdMm: 80,
      hcMm: 295,
      acMm: 280,
      flMm: 62,
    });
    expect(efw).not.toBeNull();
    expect(efw!).toBeGreaterThan(1700);
    expect(efw!).toBeLessThan(2200);

    expect(
      calculateHadlock4EfwGrams({ bpdMm: 80, hcMm: 295, acMm: 280 }),
    ).toBeNull();
    expect(
      calculateHadlock4EfwGrams({ bpdMm: 0, hcMm: 295, acMm: 280, flMm: 62 }),
    ).toBeNull();
  });

  it('flags preeclampsia, GDM, severe anemia, abnormal FHR, AFI extremes, and placenta previa', () => {
    const res = evaluateAntenatalVisitCdss({
      gestationalWeek: 32,
      bloodPressureSys: 162,
      bloodPressureDia: 112,
      urineProtein: '++',
      fastingGlucoseMgDl: 105,
      hemoglobin: 6.5,
      fetalHeartRate: 95,
      fetalMovement: false,
      bpdMm: 80,
      hcMm: 295,
      acMm: 280,
      flMm: 62,
      afiCm: 3.5,
      placentaPosition: 'PREVIA',
    });

    expect(res.efwGrams).toBeGreaterThan(1700);
    expect(res.highestSeverity).toBe('CRITICAL');
    expect(res.shouldEscalateRiskToHigh).toBe(true);
    const codes = res.alerts.map((a) => a.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'SEVERE_HYPERTENSION',
        'PREECLAMPSIA',
        'GESTATIONAL_DIABETES',
        'SEVERE_ANEMIA',
        'ABNORMAL_FHR',
        'REDUCED_FETAL_MOVEMENT',
        'OLIGOHYDRAMNIOS',
        'PLACENTA_PREVIA',
      ]),
    );
  });

  it('returns no alerts and keeps risk unchanged for a normal ANC visit', () => {
    const res = evaluateAntenatalVisitCdss({
      gestationalWeek: 28,
      bloodPressureSys: 118,
      bloodPressureDia: 74,
      urineProtein: 'Nil',
      urineGlucose: 'Nil',
      hemoglobin: 12.1,
      fetalHeartRate: 142,
      fetalMovement: true,
      afiCm: 14,
      placentaPosition: 'FUNDAL',
    });
    expect(res.alerts).toHaveLength(0);
    expect(res.highestSeverity).toBeNull();
    expect(res.shouldEscalateRiskToHigh).toBe(false);
  });

  it('evaluates WHO LCG thresholds, fetal distress, and tachysystole', () => {
    const base = Date.parse('2027-01-01T08:00:00.000Z');
    const result = evaluatePartogramStatus([
      {
        recordedAt: new Date(base),
        cervicalDilationCm: 4,
        fetalHeartRate: 140,
        contractionsPer10Min: 3,
        amnioticFluid: 'CLEAR',
      },
      {
        recordedAt: new Date(base + 2 * 3600_000),
        cervicalDilationCm: 5,
        fetalHeartRate: 138,
        contractionsPer10Min: 6, // Tachysystole
        amnioticFluid: 'CLEAR',
      },
      {
        recordedAt: new Date(base + 8 * 3600_000),
        cervicalDilationCm: 5,
        fetalHeartRate: 95, // Fetal distress
        contractionsPer10Min: 4,
        amnioticFluid: 'MECONIUM_THICK',
      },
    ]);

    expect(result.activePhaseStartDilationCm).toBe(5);
    expect(result.points[1].reviewDue).toBe(false);
    expect(result.points[2].reviewDue).toBe(true);
    expect(result.highestSeverity).toBe('CRITICAL');
    expect(result.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'LCG_REVIEW_DUE',
        'FETAL_DISTRESS',
        'TACHYSYSTOLE',
      ]),
    );
  });

  it('flags secondary PPH, puerperal sepsis, postpartum hypertension, and high EPDS', () => {
    const res = evaluatePostnatalVisitCdss({
      bloodPressureSys: 150,
      bloodPressureDia: 95,
      temperatureC: 38.6,
      uterineInvolution: 'BOGGY',
      lochiaStatus: 'HEAVY_CLOTS',
      incisionStatus: 'CLEAN',
      edinburghDepressionScore: 15,
    });

    expect(res.hemorrhageAlert).toBe(true);
    expect(res.sepsisAlert).toBe(true);
    expect(res.highestSeverity).toBe('CRITICAL');
    expect(res.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'SECONDARY_PPH',
        'PUERPERAL_SEPSIS',
        'POSTPARTUM_HYPERTENSION',
        'POSTPARTUM_DEPRESSION_RISK',
      ]),
    );
  });

  it('classifies ACOG 3-tier CTG fetal heart rate tracings accurately', () => {
    expect(
      evaluateCtgCategory({
        baselineFhrBpm: 140,
        variabilityBpm: 12,
        decelerationType: 'NONE',
      }).category,
    ).toBe('CATEGORY_I');
    expect(
      evaluateCtgCategory({
        baselineFhrBpm: 155,
        variabilityBpm: 4,
        decelerationType: 'EARLY',
      }).category,
    ).toBe('CATEGORY_II');
    expect(
      evaluateCtgCategory({
        baselineFhrBpm: 95,
        variabilityBpm: 0,
        decelerationType: 'LATE',
      }).category,
    ).toBe('CATEGORY_III');
  });
});

it('never assumes a missing variability or deceleration observation', () => {
  for (const entry of [
    { baselineFhrBpm: 140, decelerationType: 'NONE' },
    { baselineFhrBpm: 140, variabilityBpm: 10 },
  ])
    expect(evaluateCtgCategory(entry).category).toBe('INCOMPLETE');
  for (const [decelerationType, category] of [
    ['PROLONGED', 'CATEGORY_II'],
    ['SINUSOIDAL', 'CATEGORY_III'],
    ['RECURRENT_LATE', 'CATEGORY_III'],
    ['LATE', 'CATEGORY_II'],
  ])
    expect(
      evaluateCtgCategory({
        baselineFhrBpm: 140,
        variabilityBpm: 0,
        decelerationType,
      }).category,
    ).toBe(category);
});
it.each([
  [5, 6],
  [6, 5],
  [7, 3],
  [8, 2.5],
  [9, 2],
])('uses documented plateau at %i cm', (cm, hours) => {
  const point = (ms: number) => ({
    recordedAt: new Date(ms),
    cervicalDilationCm: cm,
  });
  expect(
    evaluatePartogramStatus([
      point(0),
      point(hours * 3600000 - 1),
      point(hours * 3600000),
    ]).points.map((p) => p.reviewDue),
  ).toEqual([false, false, true]);
});
