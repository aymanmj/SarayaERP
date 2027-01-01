export type ObCdssSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export interface ObCdssAlert {
  code: string;
  severity: ObCdssSeverity;
  titleAr: string;
  messageAr: string;
}

export interface HadlockBiometryInput {
  bpdMm?: number | null;
  hcMm?: number | null;
  acMm?: number | null;
  flMm?: number | null;
}

export interface AntenatalVisitCdssInput extends HadlockBiometryInput {
  gestationalWeek?: number | null;
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  urineProtein?: string | null;
  urineGlucose?: string | null;
  hemoglobin?: number | null;
  fetalHeartRate?: number | null;
  fetalMovement?: boolean | null;
  efwGrams?: number | null;
  afiCm?: number | null;
  placentaPosition?: string | null;
  fastingGlucoseMgDl?: number | null;
  ogtt2hMgDl?: number | null;
}

export interface AntenatalVisitCdssResult {
  efwGrams: number | null;
  alerts: ObCdssAlert[];
  highestSeverity: ObCdssSeverity | null;
  shouldEscalateRiskToHigh: boolean;
}

export interface PartogramPointInput {
  id?: number;
  recordedAt: Date | string;
  cervicalDilationCm: number;
  fetalStation?: number | null;
  fetalHeartRate?: number | null;
  contractionsPer10Min?: number | null;
  contractionDurationSec?: number | null;
  amnioticFluid?: string | null;
  molding?: string | null;
  maternalBpSys?: number | null;
  maternalBpDia?: number | null;
  maternalPulse?: number | null;
  maternalTempC?: number | null;
  oxytocinMuPerMin?: number | null;
  notes?: string | null;
}

export interface PartogramEvaluatedPoint extends PartogramPointInput {
  recordedAtIso: string;
  hoursFromActiveStart: number | null;
  alertLineCm: number | null;
  actionLineCm: number | null;
  crossedAlertLine: boolean;
  crossedActionLine: boolean;
}

export interface PartogramEvaluationResult {
  activePhaseStartIso: string | null;
  activePhaseStartDilationCm: number | null;
  points: PartogramEvaluatedPoint[];
  alerts: ObCdssAlert[];
  highestSeverity: ObCdssSeverity | null;
}

export interface PostnatalVisitCdssInput {
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  temperatureC?: number | null;
  pulse?: number | null;
  uterineInvolution?: string | null;
  lochiaStatus?: string | null;
  incisionStatus?: string | null;
  edinburghDepressionScore?: number | null;
}

export interface PostnatalVisitCdssResult {
  hemorrhageAlert: boolean;
  sepsisAlert: boolean;
  alerts: ObCdssAlert[];
  highestSeverity: ObCdssSeverity | null;
}

const SEVERITY_RANK: Record<ObCdssSeverity, number> = {
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

function computeHighestSeverity(alerts: ObCdssAlert[]): ObCdssSeverity | null {
  let highest: ObCdssSeverity | null = null;
  for (const alert of alerts) {
    if (!highest || SEVERITY_RANK[alert.severity] > SEVERITY_RANK[highest]) {
      highest = alert.severity;
    }
  }
  return highest;
}

function isPositiveProteinuria(value?: string | null): boolean {
  if (!value) return false;
  const norm = value.trim().toUpperCase();
  return norm === '+' || norm === '++' || norm === '+++';
}

function isHighUrineGlucose(value?: string | null): boolean {
  if (!value) return false;
  const norm = value.trim().toUpperCase();
  return norm === '++' || norm === '+++';
}

/**
 * Hadlock IV (1985) Estimated Fetal Weight (grams) from BPD, HC, AC, FL (input in mm, converted to cm).
 * Formula: log10(EFW) = 1.3596 - 0.00386*AC*FL + 0.0064*HC + 0.00061*BPD*AC + 0.0424*AC + 0.174*FL
 */
export function calculateHadlock4EfwGrams(
  input: HadlockBiometryInput,
): number | null {
  const { bpdMm, hcMm, acMm, flMm } = input;
  if (
    bpdMm == null ||
    hcMm == null ||
    acMm == null ||
    flMm == null ||
    !Number.isFinite(bpdMm) ||
    !Number.isFinite(hcMm) ||
    !Number.isFinite(acMm) ||
    !Number.isFinite(flMm) ||
    bpdMm <= 0 ||
    hcMm <= 0 ||
    acMm <= 0 ||
    flMm <= 0
  ) {
    return null;
  }

  const bpd = bpdMm / 10;
  const hc = hcMm / 10;
  const ac = acMm / 10;
  const fl = flMm / 10;

  const log10Efw =
    1.3596 -
    0.00386 * ac * fl +
    0.0064 * hc +
    0.00061 * bpd * ac +
    0.0424 * ac +
    0.174 * fl;

  const efw = Math.pow(10, log10Efw);
  if (!Number.isFinite(efw) || efw <= 0) return null;
  return Math.round(efw);
}

/**
 * Deterministic Maternal-Fetal CDSS engine for Antenatal Care visits.
 */
export function evaluateAntenatalVisitCdss(
  input: AntenatalVisitCdssInput,
): AntenatalVisitCdssResult {
  const alerts: ObCdssAlert[] = [];
  const ga = input.gestationalWeek ?? null;
  const bpSys = input.bloodPressureSys ?? null;
  const bpDia = input.bloodPressureDia ?? null;

  const computedEfw =
    input.efwGrams != null && Number.isFinite(input.efwGrams)
      ? Math.round(input.efwGrams)
      : calculateHadlock4EfwGrams(input);

  // 1. Hypertensive Disorders of Pregnancy (ACOG)
  const hasSevereBp =
    (bpSys != null && bpSys >= 160) || (bpDia != null && bpDia >= 110);
  const hasElevatedBp =
    (bpSys != null && bpSys >= 140) || (bpDia != null && bpDia >= 90);
  const hasProteinuria = isPositiveProteinuria(input.urineProtein);

  if (hasSevereBp) {
    alerts.push({
      code: 'SEVERE_HYPERTENSION',
      severity: 'CRITICAL',
      titleAr: 'ارتفاع شديد في ضغط الدم',
      messageAr: `ضغط الدم المسجّل (${bpSys ?? '—'}/${bpDia ?? '—'}) ≥ 160/110 مم زئبق — يتطلب تقييمًا إسعافيًا فوريًا وبروتوكول تسمم الحمل الشديد.`,
    });
  }
  if (hasElevatedBp && hasProteinuria && (ga ?? 20) >= 20) {
    alerts.push({
      code: 'PREECLAMPSIA',
      severity: 'CRITICAL',
      titleAr: 'اشتباه تسمم الحمل (Preeclampsia)',
      messageAr: `ضغط دم مرتفع (${bpSys ?? '—'}/${bpDia ?? '—'}) مع بيلة بروتينية (${input.urineProtein}) بعد الأسبوع 20 — يتطلب متابعة حرجة وتحاليل وظائف الكلى والكبد والصفائح.`,
    });
  } else if (hasElevatedBp && !hasSevereBp && (ga ?? 20) >= 20) {
    alerts.push({
      code: 'GESTATIONAL_HYPERTENSION',
      severity: 'HIGH',
      titleAr: 'ارتفاع ضغط الدم الحملي',
      messageAr: `ضغط الدم المسجّل (${bpSys ?? '—'}/${bpDia ?? '—'}) ≥ 140/90 مم زئبق بعد الأسبوع 20 دون بيلة بروتينية.`,
    });
  }

  // 2. Gestational Diabetes Mellitus (IADPSG / WHO)
  const fasting = input.fastingGlucoseMgDl ?? null;
  const ogtt2h = input.ogtt2hMgDl ?? null;
  if (
    (fasting != null && fasting >= 92) ||
    (ogtt2h != null && ogtt2h >= 153) ||
    isHighUrineGlucose(input.urineGlucose)
  ) {
    alerts.push({
      code: 'GESTATIONAL_DIABETES',
      severity: 'HIGH',
      titleAr: 'اشتباه سكري الحمل (GDM)',
      messageAr: `مؤشر سكر مرتفع (صائم: ${fasting ?? '—'} mg/dL، بعد ساعتين: ${ogtt2h ?? '—'} mg/dL، سكر البول: ${input.urineGlucose ?? '—'}) — يُنصح بتأكيد اختبار OGTT وخطة تغذية/إنسولين.`,
    });
  }

  // 3. Maternal Anemia
  if (input.hemoglobin != null) {
    if (input.hemoglobin < 7.0) {
      alerts.push({
        code: 'SEVERE_ANEMIA',
        severity: 'CRITICAL',
        titleAr: 'فقر دم شديد للأم',
        messageAr: `الهيموجلوبين (${input.hemoglobin} g/dL) أقل من 7.0 — يتطلب تقييمًا عاجلًا واحتمال نقل دم.`,
      });
    } else if (input.hemoglobin < 10.5) {
      alerts.push({
        code: 'MATERNAL_ANEMIA',
        severity: 'MEDIUM',
        titleAr: 'فقر دم أثناء الحمل',
        messageAr: `الهيموجلوبين (${input.hemoglobin} g/dL) أقل من 10.5 — يُنصح بمكملات الحديد والمتابعة المخبرية.`,
      });
    }
  }

  // 4. Fetal Heart Rate & Fetal Movement
  if (
    input.fetalHeartRate != null &&
    (input.fetalHeartRate < 110 || input.fetalHeartRate > 160)
  ) {
    alerts.push({
      code: 'ABNORMAL_FHR',
      severity: 'CRITICAL',
      titleAr: 'اضطراب نبض الجنين (FHR)',
      messageAr: `نبض الجنين المسجّل (${input.fetalHeartRate} نبضة/دقيقة) خارج النطاق الطبيعي (110–160) — يتطلب تخطيط CTG عاجل.`,
    });
  }
  if (input.fetalMovement === false && (ga ?? 24) >= 24) {
    alerts.push({
      code: 'REDUCED_FETAL_MOVEMENT',
      severity: 'CRITICAL',
      titleAr: 'انخفاض أو غياب حركة الجنين',
      messageAr:
        'سُجّل عدم وجود حركة جنين بعد الأسبوع 24 — يجب التحقق الفوري بالسونار وCTG.',
    });
  }

  // 5. Amniotic Fluid Index (AFI)
  if (input.afiCm != null) {
    if (input.afiCm < 5) {
      alerts.push({
        code: 'OLIGOHYDRAMNIOS',
        severity: 'HIGH',
        titleAr: 'قلة السائل الأمنيوسي (Oligohydramnios)',
        messageAr: `مؤشر السائل الأمنيوسي (${input.afiCm} سم) أقل من 5 سم — يستدعي تقييم سلامة الجنين ودوبلر الحبل السري.`,
      });
    } else if (input.afiCm > 25) {
      alerts.push({
        code: 'POLYHYDRAMNIOS',
        severity: 'HIGH',
        titleAr: 'كثرة السائل الأمنيوسي (Polyhydramnios)',
        messageAr: `مؤشر السائل الأمنيوسي (${input.afiCm} سم) أعلى من 25 سم — يستدعي فحص سكري الحمل وتشوهات الجنين.`,
      });
    }
  }

  // 6. Placenta Previa (>= 28w)
  if (
    input.placentaPosition?.trim().toUpperCase() === 'PREVIA' &&
    (ga ?? 28) >= 28
  ) {
    alerts.push({
      code: 'PLACENTA_PREVIA',
      severity: 'CRITICAL',
      titleAr: 'مشيمة متقدمة (Placenta Previa)',
      messageAr:
        'تأكيد مشيمة متقدمة بعد الأسبوع 28 — يُحظر الفحص المهبلي وتُخطّط الولادة القيصرية مع تأمين وحدات دم.',
    });
  }

  const highestSeverity = computeHighestSeverity(alerts);
  const shouldEscalateRiskToHigh =
    highestSeverity === 'CRITICAL' || highestSeverity === 'HIGH';

  return {
    efwGrams: computedEfw,
    alerts,
    highestSeverity,
    shouldEscalateRiskToHigh,
  };
}

/**
 * WHO Labor Partogram evaluator: Alert line (1 cm/hr from active phase >= 4cm)
 * and Action line (4 hours to the right of the Alert line).
 */
export function evaluatePartogramStatus(
  entries: PartogramPointInput[],
): PartogramEvaluationResult {
  const sorted = [...entries].sort(
    (a, b) =>
      new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime(),
  );

  const activeStartIdx = sorted.findIndex((e) => e.cervicalDilationCm >= 4);
  const activeStart = activeStartIdx >= 0 ? sorted[activeStartIdx] : null;
  const activeStartMs = activeStart
    ? new Date(activeStart.recordedAt).getTime()
    : null;
  const activeStartDilation = activeStart
    ? activeStart.cervicalDilationCm
    : null;

  let anyCrossedAlert = false;
  let anyCrossedAction = false;
  let fetalDistress = false;
  let tachysystole = false;

  const points: PartogramEvaluatedPoint[] = sorted.map((entry) => {
    const tMs = new Date(entry.recordedAt).getTime();
    const recordedAtIso = new Date(tMs).toISOString();

    let hoursFromActiveStart: number | null = null;
    let alertLineCm: number | null = null;
    let actionLineCm: number | null = null;
    let crossedAlertLine = false;
    let crossedActionLine = false;

    if (
      activeStartMs !== null &&
      activeStartDilation !== null &&
      tMs >= activeStartMs
    ) {
      hoursFromActiveStart = Number(
        ((tMs - activeStartMs) / (1000 * 60 * 60)).toFixed(2),
      );
      alertLineCm = Number(
        Math.min(10, activeStartDilation + hoursFromActiveStart).toFixed(2),
      );
      actionLineCm = Number(
        Math.min(
          10,
          activeStartDilation + Math.max(0, hoursFromActiveStart - 4),
        ).toFixed(2),
      );

      // Alert/action only meaningfully fire before full dilation (10 cm)
      if (entry.cervicalDilationCm < 10) {
        if (
          hoursFromActiveStart >= 4 &&
          entry.cervicalDilationCm < actionLineCm
        ) {
          crossedActionLine = true;
          crossedAlertLine = true;
          anyCrossedAction = true;
          anyCrossedAlert = true;
        } else if (entry.cervicalDilationCm < alertLineCm) {
          crossedAlertLine = true;
          anyCrossedAlert = true;
        }
      }
    }

    if (
      (entry.fetalHeartRate != null &&
        (entry.fetalHeartRate < 110 || entry.fetalHeartRate > 160)) ||
      entry.amnioticFluid?.trim().toUpperCase() === 'MECONIUM_THICK'
    ) {
      fetalDistress = true;
    }

    if (entry.contractionsPer10Min != null && entry.contractionsPer10Min > 5) {
      tachysystole = true;
    }

    return {
      ...entry,
      recordedAtIso,
      hoursFromActiveStart,
      alertLineCm,
      actionLineCm,
      crossedAlertLine,
      crossedActionLine,
    };
  });

  const alerts: ObCdssAlert[] = [];
  if (anyCrossedAction) {
    alerts.push({
      code: 'CROSSED_ACTION_LINE',
      severity: 'CRITICAL',
      titleAr: 'تجاوز خط الإجراء (WHO Action Line)',
      messageAr:
        'تقدّم المخاض أبطأ من المتوقع وتجاوز خط الإجراء (+4 ساعات) — يتطلب مراجعة استشاري عاجلة وتقييم الولادة القيصرية.',
    });
  } else if (anyCrossedAlert) {
    alerts.push({
      code: 'CROSSED_ALERT_LINE',
      severity: 'HIGH',
      titleAr: 'تجاوز خط التنبيه (WHO Alert Line)',
      messageAr:
        'توسّع عنق الرحم أقل من خط التنبيه القياسي (1 سم/ساعة) — يُنصح بإعادة التقييم السريري وتكثيف المراقبة.',
    });
  }
  if (fetalDistress) {
    alerts.push({
      code: 'FETAL_DISTRESS',
      severity: 'CRITICAL',
      titleAr: 'مؤشر ضائقة جنينية',
      messageAr:
        'سُجّل اضطراب في نبض الجنين أو سائل أمنيوسي عكر سميك (Meconium Thick) — يتطلب تدخلًا عاجلًا.',
    });
  }
  if (tachysystole) {
    alerts.push({
      code: 'TACHYSYSTOLE',
      severity: 'HIGH',
      titleAr: 'فرط تقلصات الرحم (Tachysystole)',
      messageAr:
        'أكثر من 5 انقباضات خلال 10 دقائق — يُراجع إيقاف أو تقليل الأوكسيتوسين فورًا.',
    });
  }

  return {
    activePhaseStartIso: activeStart
      ? new Date(activeStart.recordedAt).toISOString()
      : null,
    activePhaseStartDilationCm: activeStartDilation,
    points,
    alerts,
    highestSeverity: computeHighestSeverity(alerts),
  };
}

/**
 * Deterministic Postnatal Care (PNC) CDSS evaluator.
 */
export function evaluatePostnatalVisitCdss(
  input: PostnatalVisitCdssInput,
): PostnatalVisitCdssResult {
  const alerts: ObCdssAlert[] = [];
  let hemorrhageAlert = false;
  let sepsisAlert = false;

  const inv = input.uterineInvolution?.trim().toUpperCase();
  const lochia = input.lochiaStatus?.trim().toUpperCase();
  const incision = input.incisionStatus?.trim().toUpperCase();

  // 1. Secondary Postpartum Hemorrhage (PPH)
  if (inv === 'BOGGY' || lochia === 'HEAVY_CLOTS') {
    hemorrhageAlert = true;
    alerts.push({
      code: 'SECONDARY_PPH',
      severity: 'CRITICAL',
      titleAr: 'اشتباه نزيف نفاسي ثانوي (Secondary PPH)',
      messageAr:
        'رُصد ارتخاء رحمي (Boggy) أو نزف غزير مصحوب بجلطات — يتطلب تقييمًا إسعافيًا فوريًا وبروتوكول النزيف.',
    });
  }

  // 2. Puerperal Sepsis
  if (
    (input.temperatureC != null && input.temperatureC >= 38.0) ||
    lochia === 'FOUL_SMELLING' ||
    incision === 'DISCHARGE' ||
    incision === 'DEHISCENCE'
  ) {
    sepsisAlert = true;
    alerts.push({
      code: 'PUERPERAL_SEPSIS',
      severity: 'CRITICAL',
      titleAr: 'اشتباه إنتان نفاسي (Puerperal Sepsis)',
      messageAr: `مؤشر عدوى بعد الولادة (الحرارة: ${input.temperatureC ?? '—'}°م، الإفرازات: ${lochia ?? '—'}، الجرح: ${incision ?? '—'}) — يستدعي مزارع ومضادات حيوية وريدية عاجلة.`,
    });
  }

  // 3. Postpartum Hypertension
  const bpSys = input.bloodPressureSys ?? null;
  const bpDia = input.bloodPressureDia ?? null;
  if ((bpSys != null && bpSys >= 160) || (bpDia != null && bpDia >= 110)) {
    alerts.push({
      code: 'POSTPARTUM_HYPERTENSION',
      severity: 'CRITICAL',
      titleAr: 'ارتفاع ضغط دم شديد بعد الولادة',
      messageAr: `ضغط الدم (${bpSys ?? '—'}/${bpDia ?? '—'}) ≥ 160/110 مم زئبق — خطر تسمم حمل نفاسي.`,
    });
  } else if (
    (bpSys != null && bpSys >= 140) ||
    (bpDia != null && bpDia >= 90)
  ) {
    alerts.push({
      code: 'POSTPARTUM_HYPERTENSION',
      severity: 'HIGH',
      titleAr: 'ارتفاع ضغط الدم بعد الولادة',
      messageAr: `ضغط الدم (${bpSys ?? '—'}/${bpDia ?? '—'}) ≥ 140/90 مم زئبق — يتطلب مراقبة ومتابعة علاجية.`,
    });
  }

  // 4. Edinburgh Postnatal Depression Scale (EPDS)
  if (
    input.edinburghDepressionScore != null &&
    input.edinburghDepressionScore >= 13
  ) {
    alerts.push({
      code: 'POSTPARTUM_DEPRESSION_RISK',
      severity: 'HIGH',
      titleAr: 'ارتفاع خطر اكتئاب ما بعد الولادة (EPDS)',
      messageAr: `درجة مقياس إدنبرة (${input.edinburghDepressionScore}/30) ≥ 13 — يُنصح بالإحالة لدعم نفسي متخصص.`,
    });
  }

  return {
    hemorrhageAlert,
    sepsisAlert,
    alerts,
    highestSeverity: computeHighestSeverity(alerts),
  };
}

export type CtgCategory = 'CATEGORY_I' | 'CATEGORY_II' | 'CATEGORY_III';

export interface CtgEvaluationInput {
  baselineFhrBpm: number;
  variabilityBpm?: number | null;
  decelerationType?: string | null;
}

export interface CtgEvaluationResult {
  category: CtgCategory;
  severity: ObCdssSeverity | null;
  summaryAr: string;
}

/**
 * ACOG 3-tier Fetal Heart Rate / CTG tracing interpretation.
 */
export function evaluateCtgCategory(
  input: CtgEvaluationInput,
): CtgEvaluationResult {
  const fhr = input.baselineFhrBpm;
  const varBpm = input.variabilityBpm ?? null;
  const decel = (input.decelerationType || 'NONE').trim().toUpperCase();

  const absentVariability = varBpm !== null && varBpm === 0;
  const moderateVariability = varBpm === null || (varBpm >= 6 && varBpm <= 25);
  const badDecel =
    decel === 'LATE' || decel === 'VARIABLE' || decel === 'PROLONGED';

  if (
    fhr < 100 ||
    decel === 'PROLONGED' ||
    (absentVariability && (badDecel || fhr < 110))
  ) {
    return {
      category: 'CATEGORY_III',
      severity: 'CRITICAL',
      summaryAr:
        'تخطيط CTG من الفئة الثالثة (Category III — حرج): يستدعي تدخلًا فوريًا وتقييم الولادة القيصرية الطارئة.',
    };
  }

  if (fhr >= 110 && fhr <= 160 && moderateVariability && !badDecel) {
    return {
      category: 'CATEGORY_I',
      severity: null,
      summaryAr: 'تخطيط CTG طبيعي (Category I — مطمئن).',
    };
  }

  return {
    category: 'CATEGORY_II',
    severity: 'HIGH',
    summaryAr:
      'تخطيط CTG غير حاسم (Category II): يتطلب مراقبة لصيقة وإعادة تقييم متكررة.',
  };
}
