import {
  aggregateLabKpis,
  computeCryoWitnessHash,
  computeIvfCycleKpis,
  evaluateCryoExpiryStatus,
  evaluateOhssRisk,
  extractPeakE2FromFollicleLog,
} from './fertility-ivf.util';

describe('fertility-ivf.util', () => {
  it('calculates ESHRE Vienna Consensus KPI percentages safely', () => {
    const kpis = computeIvfCycleKpis({
      eggsRetrieved: 18,
      eggsMatureMII: 15,
      eggsInjected: 15,
      eggsFertilized2PN: 12,
      embryosDay5: 6,
    });
    expect(kpis).toEqual({
      maturationRatePct: 83.3,
      fertilizationRatePct: 80,
      blastulationRatePct: 50,
    });

    expect(
      computeIvfCycleKpis({
        eggsRetrieved: 0,
        eggsMatureMII: 0,
        eggsInjected: null,
        eggsFertilized2PN: null,
        embryosDay5: 0,
      }),
    ).toEqual({
      maturationRatePct: null,
      fertilizationRatePct: null,
      blastulationRatePct: null,
    });
  });

  it('stratifies OHSS risk thresholds accurately', () => {
    expect(evaluateOhssRisk({ eggsRetrieved: 18 }).riskLevel).toBe('HIGH');
    expect(evaluateOhssRisk({ peakE2PgMl: 3600 }).riskLevel).toBe('HIGH');
    expect(evaluateOhssRisk({ eggsRetrieved: 13 }).riskLevel).toBe('MODERATE');
    expect(evaluateOhssRisk({ peakE2PgMl: 2700 }).riskLevel).toBe('MODERATE');
    expect(
      evaluateOhssRisk({ eggsRetrieved: 8, peakE2PgMl: 1500 }).riskLevel,
    ).toBe('LOW');
  });

  it('produces deterministic SHA-256 dual-witness hashes that change on any field tamper', () => {
    const base = {
      hospitalId: 1,
      itemId: 42,
      action: 'FREEZE' as const,
      patientId: 10,
      canisterId: 3,
      performerUserId: 7,
      witnessUserId: 8,
      timestampIso: '2027-01-01T10:00:00.000Z',
    };
    const h1 = computeCryoWitnessHash(base);
    const h2 = computeCryoWitnessHash(base);
    const h3 = computeCryoWitnessHash({ ...base, witnessUserId: 9 });
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('classifies cryo storage expiry status accurately', () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    expect(evaluateCryoExpiryStatus(null, now)).toEqual({
      status: 'UNSET',
      daysRemaining: null,
    });
    expect(
      evaluateCryoExpiryStatus('2026-12-20T00:00:00.000Z', now).status,
    ).toBe('EXPIRED');
    expect(evaluateCryoExpiryStatus('2027-01-11T00:00:00.000Z', now)).toEqual({
      status: 'EXPIRING_SOON',
      daysRemaining: 10,
    });
    expect(
      evaluateCryoExpiryStatus('2028-01-01T00:00:00.000Z', now).status,
    ).toBe('ACTIVE');
  });

  it('extracts peak E2 from daily follicle logs and aggregates ESHRE institutional lab KPIs', () => {
    expect(
      extractPeakE2FromFollicleLog({
        entries: [
          { day: 5, e2PgMl: 1200 },
          { day: 9, e2PgMl: 3800 },
          { day: 10, e2PgMl: 3600 },
        ],
      }),
    ).toBe(3800);

    const summary = aggregateLabKpis([
      {
        eggsRetrieved: 18,
        eggsMatureMII: 15,
        eggsInjected: 15,
        eggsFertilized2PN: 12,
        embryosDay5: 6,
        embryosTransferred: 1,
        clinicalPregnancyConfirmed: true,
        ohssRiskLevel: 'HIGH',
      },
      {
        eggsRetrieved: 10,
        eggsMatureMII: 8,
        eggsInjected: 8,
        eggsFertilized2PN: 6,
        embryosDay5: 3,
        embryosTransferred: 0,
        embryosFrozen: 3,
        ohssRiskLevel: 'LOW',
      },
    ]);

    expect(summary.totalCycles).toBe(2);
    expect(summary.avgMaturationRatePct).toBe(82.1);
    expect(summary.avgFertilizationRatePct).toBe(78.3);
    expect(summary.avgBlastulationRatePct).toBe(50);
    expect(summary.clinicalPregnancyRatePct).toBe(100);
    expect(summary.freezeAllRatePct).toBe(50);
    expect(summary.highOhssCount).toBe(1);
    expect(summary.benchmarks).toEqual({
      maturationMet: true,
      fertilizationMet: true,
      blastulationMet: true,
    });
  });
});

it('uses matched day-five denominators and excludes pending outcomes without hiding OHSS', () => {
  const summary = aggregateLabKpis([
    {
      eggsInjected: 10,
      eggsFertilized2PN: 10,
      embryosTransferred: 1,
      pregnancyResult: 'PENDING',
      clinicalPregnancyConfirmed: false,
      ohssRiskLevel: 'HIGH',
    },
    {
      eggsFertilized2PN: 6,
      embryosDay5: 3,
      embryosTransferred: 1,
      clinicalPregnancyConfirmed: true,
    },
  ]);
  expect(summary).toMatchObject({
    avgBlastulationRatePct: 50,
    clinicalPregnancyRatePct: 100,
    highOhssCount: 1,
  });
});
