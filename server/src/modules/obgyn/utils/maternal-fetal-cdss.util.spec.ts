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

  it('evaluates WHO partogram Alert/Action lines, fetal distress, and tachysystole', () => {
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
        cervicalDilationCm: 5, // Alert line = 6
        fetalHeartRate: 138,
        contractionsPer10Min: 6, // Tachysystole
        amnioticFluid: 'CLEAR',
      },
      {
        recordedAt: new Date(base + 6 * 3600_000),
        cervicalDilationCm: 5.5, // Action line = 6 (crossed!)
        fetalHeartRate: 95, // Fetal distress
        contractionsPer10Min: 4,
        amnioticFluid: 'MECONIUM_THICK',
      },
    ]);

    expect(result.activePhaseStartDilationCm).toBe(4);
    expect(result.points[1].crossedAlertLine).toBe(true);
    expect(result.points[1].crossedActionLine).toBe(false);
    expect(result.points[2].crossedActionLine).toBe(true);
    expect(result.highestSeverity).toBe('CRITICAL');
    expect(result.alerts.map((a) => a.code)).toEqual(
      expect.arrayContaining([
        'CROSSED_ACTION_LINE',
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
