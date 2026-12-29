// src/cdss/cdss.service.ts
// =====================================================================
// نظام دعم القرار السريري (Clinical Decision Support System)
// محرك الفحص والتنبيهات الذكي
// =====================================================================

import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TerminologyService } from '../terminology/terminology.service';
import {
  CDSSAlertType,
  CDSSAlertSeverity,
  CDSSAlertStatus,
  DrugInteractionSeverity,
  Gender,
  Prisma,
  TerminologySystem,
} from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';

// ======================== Types ========================

export interface DrugCheckInput {
  productId?: number;
  genericName: string;
  dose?: string;
  route?: string;
}

export interface PrescriptionCheckInput {
  patientId: number;
  encounterId?: number;
  hospitalId: number;
  drugs: DrugCheckInput[];
  userId?: number;
  prescribingDoctorId?: number;
}

export interface CDSSCheckResult {
  passed: boolean;
  alerts: CDSSAlertResult[];
  canProceed: boolean; // هل يمكن المتابعة (لا توجد تنبيهات حرجة)
}

export interface CDSSAlertResult {
  type: CDSSAlertType;
  severity: CDSSAlertSeverity;
  message: string;
  messageAr?: string;
  context?: Record<string, any>;
  requiresOverride: boolean;
}

export interface LabValueCheck {
  testCode: string;
  value: number;
  unit: string;
  patientId: number;
  patientAge?: number;
  patientAgeDays?: number;
  gender?: Gender;
}

export interface VitalValueCheck {
  vitalType: string; // HR, BP_SYS, BP_DIA, TEMP, SPO2, RR
  value: number;
  patientId: number;
  patientAge?: number;
  patientAgeDays?: number;
}

// ======================== Service ========================

const LAB_UNIT_SYNONYMS: Readonly<Record<string, string>> = {
  '10^3/ul': '10^3/ul',
  '10*3/ul': '10^3/ul',
  'x10^3/ul': '10^3/ul',
  '10e3/ul': '10^3/ul',
  'k/ul': '10^3/ul',
  'thou/ul': '10^3/ul',
  '10^6/ul': '10^6/ul',
  '10*6/ul': '10^6/ul',
  'x10^6/ul': '10^6/ul',
  '10e6/ul': '10^6/ul',
  'm/ul': '10^6/ul',
  'mill/ul': '10^6/ul',
  '10^9/l': '10^9/l',
  '10*9/l': '10^9/l',
  'x10^9/l': '10^9/l',
  '10e9/l': '10^9/l',
  '10^12/l': '10^12/l',
  '10*12/l': '10^12/l',
  'x10^12/l': '10^12/l',
  '10e12/l': '10^12/l',
  sec: 's',
  seconds: 's',
  s: 's',
};

/**
 * Normalizes laboratory measurement units from automated analyzers (ASTM / HL7)
 * while strictly preserving clinical scale distinctions (e.g. U vs mU, mg/dL vs mmol/L).
 */
export function normalizeLabUnit(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\u00b5|\u03bc/g, 'u') // micro signs (µ / μ) -> u
    .replace(/\u00d7/g, 'x') // multiplication sign (×) -> x
    .replace(/\u00b2/g, '^2')
    .replace(/\u00b3/g, '^3')
    .replace(/\u2076/g, '^6')
    .replace(/\u2079/g, '^9')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s+/g, '')
    .toLowerCase();
  if (!cleaned) return '';
  return LAB_UNIT_SYNONYMS[cleaned] ?? cleaned;
}

@Injectable()
export class CDSSService {
  private readonly logger = new Logger(CDSSService.name);

  constructor(
    private prisma: PrismaService,
    private terminologyService: TerminologyService,
    private eventEmitter: EventEmitter2,
  ) {}

  // ======================== 1. Drug-Drug Interactions ========================

  /**
   * فحص التفاعلات الدوائية بين قائمة من الأدوية
   * يبحث في قاعدة البيانات عن التفاعلات المعروفة
   */
  async checkDrugInteractions(
    drugGenericNames: string[],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];
    const normalized = drugGenericNames.map((d) => d.toLowerCase().trim());

    // جلب جميع التفاعلات المحتملة
    const interactions = await this.prisma.drugInteraction.findMany({
      where: {
        isActive: true,
        OR: [
          { drugAGeneric: { in: normalized, mode: 'insensitive' } },
          { drugBGeneric: { in: normalized, mode: 'insensitive' } },
        ],
      },
    });

    // فحص كل تفاعل
    for (const interaction of interactions) {
      const drugA = interaction.drugAGeneric.toLowerCase();
      const drugB = interaction.drugBGeneric.toLowerCase();

      // هل كلا الدوائين موجودان في القائمة؟
      const hasA = normalized.some(
        (d) => d.includes(drugA) || drugA.includes(d),
      );
      const hasB = normalized.some(
        (d) => d.includes(drugB) || drugB.includes(d),
      );

      if (hasA && hasB) {
        alerts.push({
          type: CDSSAlertType.DRUG_INTERACTION,
          severity: this.mapInteractionSeverity(interaction.severity),
          message: interaction.description,
          messageAr: interaction.descriptionAr ?? undefined,
          context: {
            drugA: interaction.drugAGeneric,
            drugB: interaction.drugBGeneric,
            recommendation: interaction.recommendation,
            source: interaction.source,
          },
          requiresOverride:
            interaction.severity === DrugInteractionSeverity.CONTRAINDICATED,
        });
      }
    }

    return alerts;
  }

  // ======================== 2. Drug-Allergy Check (with Cross-Reactivity) ========================

  /**
   * فحص تعارض الأدوية مع حساسيات المريض
   * يستخدم محرك Cross-Reactivity للكشف عن التحسس المتبادل بين أدوية نفس المجموعة
   * مثال: حساسية من Aspirin → تنبيه عند وصف Ibuprofen (كلاهما NSAIDs)
   */
  async checkDrugAllergies(
    patientId: number,
    drugGenericNames: string[],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];

    // جلب حساسيات المريض
    const allergies = await this.prisma.patientAllergy.findMany({
      where: { patientId },
    });

    if (allergies.length === 0) return alerts;

    const normalizedDrugs = drugGenericNames.map((d) => d.toLowerCase().trim());

    // ─── Phase 1: Cross-Reactivity Engine (DB-driven) ───
    // لكل حساسية، نبحث عن مجموعتها (AllergyGroup) ثم نفحص كل أعضاء المجموعة
    const crossReactivityMatched = new Set<string>(); // لتجنب التنبيهات المكررة

    for (const allergy of allergies) {
      const allergen = allergy.allergen.toLowerCase().trim();

      // البحث عن مجموعات الحساسية التي ينتمي إليها المادة المسببة للتحسس
      const allergenGroups = await this.prisma.allergyGroupDrug.findMany({
        where: { drugGeneric: { equals: allergen, mode: 'insensitive' } },
        include: {
          allergyGroup: {
            include: { members: true },
          },
        },
      });

      if (allergenGroups.length > 0) {
        // وجدنا مجموعة — نفحص كل أعضائها ضد الأدوية الموصوفة
        for (const entry of allergenGroups) {
          const groupMembers = entry.allergyGroup.members.map((m) =>
            m.drugGeneric.toLowerCase(),
          );
          const groupName = entry.allergyGroup.name;

          for (const drug of normalizedDrugs) {
            // هل الدواء الموصوف ينتمي لنفس مجموعة الحساسية؟
            const memberMatch = groupMembers.find(
              (m) => drug.includes(m) || m.includes(drug),
            );
            if (memberMatch) {
              const key = `${drug}|${allergen}`;
              if (crossReactivityMatched.has(key)) continue;
              crossReactivityMatched.add(key);

              const isDirect =
                drug.includes(allergen) || allergen.includes(drug);
              alerts.push({
                type: CDSSAlertType.DRUG_ALLERGY,
                severity: isDirect
                  ? this.mapAllergySeverity(allergy.severity)
                  : CDSSAlertSeverity.HIGH,
                message: isDirect
                  ? `Direct allergy match: "${drug}" — patient is allergic to "${allergy.allergen}"`
                  : `Cross-reactivity risk: "${drug}" belongs to ${groupName} group — patient is allergic to "${allergy.allergen}" (same group)`,
                messageAr: isDirect
                  ? `تطابق مباشر: الدواء "${drug}" — المريض لديه حساسية من "${allergy.allergen}"`
                  : `خطر تفاعل متبادل: الدواء "${drug}" ينتمي لمجموعة ${groupName} — المريض لديه حساسية من "${allergy.allergen}" (نفس المجموعة)`,
                context: {
                  drug,
                  allergen: allergy.allergen,
                  severity: allergy.severity,
                  reaction: allergy.reaction,
                  crossReactivityGroup: groupName,
                  isDirect,
                },
                requiresOverride: isDirect && allergy.severity === 'SEVERE',
              });
            }
          }
        }
      }
    }

    // ─── Phase 2: Fallback — Text matching للمواد غير المصنفة بعد ───
    for (const allergy of allergies) {
      const allergen = allergy.allergen.toLowerCase().trim();
      for (const drug of normalizedDrugs) {
        const key = `${drug}|${allergen}`;
        if (crossReactivityMatched.has(key)) continue; // تم التنبيه بالفعل

        if (drug.includes(allergen) || allergen.includes(drug)) {
          crossReactivityMatched.add(key);
          alerts.push({
            type: CDSSAlertType.DRUG_ALLERGY,
            severity: this.mapAllergySeverity(allergy.severity),
            message: `Drug "${drug}" may trigger allergy to "${allergy.allergen}"`,
            messageAr: `الدواء "${drug}" قد يسبب تفاعل تحسسي مع "${allergy.allergen}"`,
            context: {
              drug,
              allergen: allergy.allergen,
              severity: allergy.severity,
              reaction: allergy.reaction,
              isDirect: true,
            },
            requiresOverride: allergy.severity === 'SEVERE',
          });
        }
      }
    }

    return alerts;
  }

  // ======================== 3. Duplicate Therapy Check ========================

  /**
   * فحص تكرار نفس الفئة الدوائية
   * (مثلاً: وصف NSAIDs متعددة)
   */
  async checkDuplicateTherapy(
    patientId: number,
    newDrugGenericNames: string[],
    drugs: DrugCheckInput[] = [],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];

    const atcGroups = new Map<string, string[]>();
    for (const drug of drugs) {
      const concept = await this.resolveDrugTerminology(drug);
      if (!concept || concept.system !== TerminologySystem.ATC) continue;
      const group = concept.code.slice(0, 3).toUpperCase();
      if (!group) continue;
      const list = atcGroups.get(group) || [];
      list.push(drug.genericName);
      atcGroups.set(group, list);
    }

    for (const [group, drugNames] of atcGroups.entries()) {
      if (drugNames.length < 2) continue;
      alerts.push({
        type: CDSSAlertType.DUPLICATE_THERAPY,
        severity: CDSSAlertSeverity.HIGH,
        message: `Potential duplicate therapy in ATC group ${group}: ${drugNames.join(', ')}`,
        messageAr: `احتمال تكرار علاجي ضمن مجموعة ATC ${group}: ${drugNames.join('، ')}`,
        context: { atcGroup: group, drugs: drugNames },
        requiresOverride: false,
      });
    }

    // fallback: فحص بسيط للتكرار في نفس الوصفة
    const duplicates = newDrugGenericNames.filter(
      (drug, index) => newDrugGenericNames.indexOf(drug) !== index,
    );

    for (const dup of duplicates) {
      alerts.push({
        type: CDSSAlertType.DUPLICATE_THERAPY,
        severity: CDSSAlertSeverity.MODERATE,
        message: `Duplicate drug detected: ${dup}`,
        messageAr: `تم اكتشاف تكرار للدواء: ${dup}`,
        context: { drug: dup },
        requiresOverride: false,
      });
    }

    return alerts;
  }

  // ======================== 4. Critical Lab Values ========================

  /**
   * Computes exact age in whole calendar years (UTC) and elapsed days.
   */
  private computePatientAge(
    birth: Date | null | undefined,
    today = new Date(),
  ): { ageYears?: number; ageDays?: number } {
    if (!birth || birth > today) return {};
    let ageYears = today.getUTCFullYear() - birth.getUTCFullYear();
    const birthday = new Date(birth);
    birthday.setUTCFullYear(today.getUTCFullYear());
    birthday.setUTCHours(0, 0, 0, 0);
    if (today < birthday) ageYears--;
    const ageDays = Math.floor(
      (today.getTime() - birth.getTime()) / 86_400_000,
    );
    return {
      ageYears: Math.max(0, ageYears),
      ageDays: Math.max(0, ageDays),
    };
  }

  /**
   * Ordered ageGroup precedence from most specific to least specific fallback.
   * General (ageGroup = null) rules always follow after this list.
   */
  private resolveAgeGroupPrecedence(
    ageYears?: number,
    ageDays?: number,
  ): string[] {
    if (ageDays != null && ageDays >= 0) {
      if (ageDays <= 28) return ['NEONATE', 'INFANT', 'CHILD'];
      if (ageDays < 365) return ['INFANT', 'CHILD'];
      const effectiveYears = ageYears ?? Math.floor(ageDays / 365);
      if (effectiveYears < 18) return ['CHILD'];
      if (effectiveYears >= 65) return ['ELDERLY', 'ADULT'];
      return ['ADULT'];
    }
    if (ageYears != null && ageYears >= 0) {
      if (ageYears === 0) return ['INFANT', 'CHILD'];
      if (ageYears < 18) return ['CHILD'];
      if (ageYears >= 65) return ['ELDERLY', 'ADULT'];
      return ['ADULT'];
    }
    return [];
  }

  /**
   * فحص القيم الحرجة لنتائج المختبر
   */
  async checkLabCriticalValue(
    input: LabValueCheck,
  ): Promise<CDSSAlertResult | null> {
    const rules = await this.prisma.labCriticalValue.findMany({
      where: { labTestCode: input.testCode, isActive: true },
    });
    if (!rules.length) return null;

    const precedence = this.resolveAgeGroupPrecedence(
      input.patientAge,
      input.patientAgeDays,
    );
    const unit = input.unit.trim();
    const normalizedInputUnit = normalizeLabUnit(unit);
    const applicable = rules.filter((rule) => {
      if (
        !normalizedInputUnit ||
        normalizeLabUnit(rule.unit) !== normalizedInputUnit
      ) {
        return false;
      }
      if (rule.gender !== null && rule.gender !== input.gender) return false;
      if (rule.ageGroup === null) return true;
      return precedence.includes(rule.ageGroup.toUpperCase());
    });

    const rankAge = (ageGroup: string | null) =>
      ageGroup === null
        ? precedence.length
        : precedence.indexOf(ageGroup.toUpperCase());
    const rankGender = (gender: Gender | null) => (gender !== null ? 0 : 1);

    // Pareto frontier: keep rules not strictly dominated on (ageRank, genderRank).
    const candidates = applicable.filter(
      (rule) =>
        !applicable.some(
          (other) =>
            rankAge(other.ageGroup) <= rankAge(rule.ageGroup) &&
            rankGender(other.gender) <= rankGender(rule.gender) &&
            (rankAge(other.ageGroup) < rankAge(rule.ageGroup) ||
              rankGender(other.gender) < rankGender(rule.gender)),
        ),
    );
    if (candidates.length !== 1) {
      return {
        type: CDSSAlertType.LAB_CRITICAL,
        severity: CDSSAlertSeverity.HIGH,
        message: `Manual review required for ${input.testCode}: no unique applicable lab rule`,
        messageAr: `يلزم مراجعة نتيجة ${input.testCode} يدويًا لتعذر تحديد قاعدة مطابقة للوحدة وبيانات المريض`,
        context: {
          testCode: input.testCode,
          unit,
          value: input.value,
          reason: candidates.length ? 'AMBIGUOUS_RULE' : 'NO_MATCHING_RULE',
        },
        requiresOverride: false,
      };
    }
    const [rule] = candidates;

    let severity: CDSSAlertSeverity = CDSSAlertSeverity.INFO;
    let message = '';
    let messageAr = '';
    let isPanic = false;

    const value = input.value;

    // فحص القيم الحرجة
    if (rule.panicLow != null && value < Number(rule.panicLow)) {
      severity = CDSSAlertSeverity.CRITICAL;
      message = `PANIC LOW: ${rule.labTestName} = ${value} ${rule.unit} (Critical < ${String(rule.panicLow)})`;
      messageAr = `قيمة حرجة منخفضة جداً: ${rule.labTestName} = ${value} ${rule.unit}`;
      isPanic = true;
    } else if (rule.panicHigh != null && value > Number(rule.panicHigh)) {
      severity = CDSSAlertSeverity.CRITICAL;
      message = `PANIC HIGH: ${rule.labTestName} = ${value} ${rule.unit} (Critical > ${String(rule.panicHigh)})`;
      messageAr = `قيمة حرجة مرتفعة جداً: ${rule.labTestName} = ${value} ${rule.unit}`;
      isPanic = true;
    } else if (rule.criticalLow != null && value < Number(rule.criticalLow)) {
      severity = CDSSAlertSeverity.HIGH;
      message = `Critical LOW: ${rule.labTestName} = ${value} ${rule.unit}`;
      messageAr = `قيمة منخفضة حرجة: ${rule.labTestName} = ${value} ${rule.unit}`;
    } else if (rule.criticalHigh != null && value > Number(rule.criticalHigh)) {
      severity = CDSSAlertSeverity.HIGH;
      message = `Critical HIGH: ${rule.labTestName} = ${value} ${rule.unit}`;
      messageAr = `قيمة مرتفعة حرجة: ${rule.labTestName} = ${value} ${rule.unit}`;
    } else {
      return null; // ضمن الحدود الطبيعية
    }

    return {
      type: CDSSAlertType.LAB_CRITICAL,
      severity,
      message,
      messageAr,
      context: {
        testCode: input.testCode,
        testName: rule.labTestName,
        ruleId: rule.id,
        ageGroup: rule.ageGroup,
        value,
        unit: rule.unit,
        isPanic,
        action: rule.action,
      },
      requiresOverride: isPanic,
    };
  }

  // ======================== 5. Critical Vital Signs ========================

  /**
   * فحص العلامات الحيوية الحرجة
   */
  async checkVitalCriticalValue(
    input: VitalValueCheck,
  ): Promise<CDSSAlertResult | null> {
    const rules = await this.prisma.vitalCriticalValue.findMany({
      where: {
        vitalType: input.vitalType,
        isActive: true,
      },
    });
    if (!rules.length) return null;

    const precedence = this.resolveAgeGroupPrecedence(
      input.patientAge,
      input.patientAgeDays,
    );
    const applicable = rules.filter(
      (rule) =>
        rule.ageGroup === null ||
        precedence.includes(rule.ageGroup.toUpperCase()),
    );
    if (!applicable.length) return null;

    const rankAge = (ageGroup: string | null) =>
      ageGroup === null
        ? precedence.length
        : precedence.indexOf(ageGroup.toUpperCase());
    const minRank = Math.min(...applicable.map((r) => rankAge(r.ageGroup)));
    const candidates = applicable.filter(
      (r) => rankAge(r.ageGroup) === minRank,
    );
    if (candidates.length !== 1) {
      return {
        type: CDSSAlertType.VITAL_CRITICAL,
        severity: CDSSAlertSeverity.HIGH,
        message: `Manual review required for vital ${input.vitalType}: ambiguous vital-sign rule`,
        messageAr: `يلزم مراجعة قياس ${input.vitalType} يدويًا لتعدد القواعد المطبقة للفئة العمرية`,
        context: {
          vitalType: input.vitalType,
          value: input.value,
          reason: 'AMBIGUOUS_RULE',
        },
        requiresOverride: false,
      };
    }
    const [rule] = candidates;

    const value = input.value;
    let severity: CDSSAlertSeverity = CDSSAlertSeverity.INFO;
    let message = '';
    let messageAr = '';

    if (rule.criticalLow != null && value < Number(rule.criticalLow)) {
      severity = CDSSAlertSeverity.CRITICAL;
      message = `Critical LOW ${rule.vitalName}: ${value} ${rule.unit}`;
      messageAr = `${rule.vitalName} منخفض بشكل حرج: ${value} ${rule.unit}`;
    } else if (rule.criticalHigh != null && value > Number(rule.criticalHigh)) {
      severity = CDSSAlertSeverity.CRITICAL;
      message = `Critical HIGH ${rule.vitalName}: ${value} ${rule.unit}`;
      messageAr = `${rule.vitalName} مرتفع بشكل حرج: ${value} ${rule.unit}`;
    } else {
      return null;
    }

    return {
      type: CDSSAlertType.VITAL_CRITICAL,
      severity,
      message,
      messageAr,
      context: {
        vitalType: input.vitalType,
        vitalName: rule.vitalName,
        ruleId: rule.id,
        ageGroup: rule.ageGroup,
        value,
        unit: rule.unit,
        action: rule.action,
      },
      requiresOverride: true,
    };
  }

  // ======================== 6. Renal & Dose Range Checks ========================

  /**
   * حساب وظائف الكلى بناءً على معادلة Cockcroft-Gault
   */
  private calculateEGFR(
    creatinine: number,
    age: number,
    gender: Gender,
    weight: number = 70,
  ): number {
    let crCl = ((140 - age) * weight) / (72 * creatinine);
    if (gender === 'FEMALE') crCl *= 0.85;
    return Math.round(crCl * 10) / 10;
  }

  async checkRenalAdjustment(
    patientId: number,
    drugs: DrugCheckInput[],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];

    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || !patient.dateOfBirth) return alerts;
    const age = new Date().getFullYear() - patient.dateOfBirth.getFullYear();
    const gender = patient.gender || 'MALE';

    // جلب أحدث فحص للكرياتينين (يدعم النتائج متعددة البراميترات والنتائج الأحادية في LabOrder.resultValue)
    const [latestCreaParam, latestCreaOrder] = await Promise.all([
      this.prisma.labOrderResult.findFirst({
        where: {
          labOrder: { order: { encounter: { patientId } } },
          OR: [
            { parameterName: { contains: 'Creatinine', mode: 'insensitive' } },
            {
              parameter: {
                code: { in: ['CREA', 'CREAT', 'SCR', 'CREATININE'] },
              },
            },
          ],
        },
        include: { labOrder: { select: { resultDate: true } } },
        orderBy: { labOrder: { resultDate: 'desc' } },
      }),
      this.prisma.labOrder.findFirst({
        where: {
          resultValue: { not: null },
          order: { encounter: { patientId } },
          test: {
            OR: [
              { code: { in: ['CREA', 'CREAT', 'SCR', 'CREATININE'] } },
              { name: { contains: 'Creatinine', mode: 'insensitive' } },
            ],
          },
        },
        select: { resultValue: true, resultDate: true },
        orderBy: [{ resultDate: 'desc' }, { id: 'desc' }],
      }),
    ]);

    const paramDate = latestCreaParam?.labOrder?.resultDate?.getTime() ?? 0;
    const orderDate = latestCreaOrder?.resultDate?.getTime() ?? 0;
    const rawCreaValue =
      latestCreaParam && (!latestCreaOrder || paramDate >= orderDate)
        ? latestCreaParam.value
        : latestCreaOrder?.resultValue;

    if (!rawCreaValue) return alerts;

    const creaValue = parseFloat(rawCreaValue);
    if (isNaN(creaValue) || creaValue === 0) return alerts;

    // جلب أحدث وزن للمريض لحساب الكلى بدقة
    const latestVital = await this.prisma.vitalSign.findFirst({
      where: { encounter: { patientId } },
      orderBy: { createdAt: 'desc' },
    });
    const weight = latestVital?.weight ? Number(latestVital.weight) : 70;

    const egfr = this.calculateEGFR(creaValue, age, gender, weight);

    for (const drug of drugs) {
      const name = drug.genericName.toLowerCase();
      const concept = await this.resolveDrugTerminology(drug);
      const atcCode =
        concept?.system === TerminologySystem.ATC
          ? concept.code.toUpperCase()
          : null;

      // ─── DB-Driven Renal Rules (KDIGO / FDA guidelines) ───
      const renalRules = await this.prisma.renalDoseRequirement.findMany({
        where: { isActive: true },
        orderBy: { renalClass: 'asc' }, // HIGH قبل MODERATE
      });

      let matchedRule: import('@prisma/client').RenalDoseRequirement | null =
        null;
      for (const rule of renalRules) {
        if (
          rule.atcPrefix &&
          atcCode &&
          atcCode.startsWith(rule.atcPrefix.toUpperCase())
        ) {
          matchedRule = rule;
          break;
        }
        if (rule.drugGeneric) {
          const ruleGeneric = rule.drugGeneric.toLowerCase().trim();
          if (name.includes(ruleGeneric) || ruleGeneric.includes(name)) {
            matchedRule = rule;
            break;
          }
        }
      }

      // ─── Fallback: hardcoded لأدوية معروفة (safety net) ───
      const hardcodedRenalDrugs = [
        {
          match: (n: string, c: string | null) =>
            c?.startsWith('J01') || c?.startsWith('J02'),
          class: 'HIGH',
        },
        {
          match: (n: string, c: string | null) => c?.startsWith('M01'),
          class: 'MODERATE',
        },
        {
          match: (n: string) =>
            [
              'vancomycin',
              'gentamicin',
              'tobramycin',
              'amikacin',
              'colistin',
              'cisplatin',
              'methotrexate',
              'ibuprofen',
              'naproxen',
            ].some((d) => n.includes(d)),
          class: 'HIGH',
        },
        {
          match: (n: string) =>
            ['metformin', 'digoxin', 'lithium', 'atenolol'].some((d) =>
              n.includes(d),
            ),
          class: 'MODERATE',
        },
      ];

      const requiresRenalReview = matchedRule
        ? egfr < matchedRule.minSafeEgfr
        : hardcodedRenalDrugs.some((r) => r.match(name, atcCode));

      if (requiresRenalReview && egfr < 60) {
        const actionText = matchedRule?.action ?? 'MONITOR';
        const actionAr = matchedRule?.actionAr ?? 'مراجعة الجرعة مطلوبة';
        const evidenceSource =
          matchedRule?.evidenceSource ?? 'Clinical Guidelines';

        alerts.push({
          type: CDSSAlertType.RENAL_DOSE_ADJUST,
          severity:
            egfr < 30 ? CDSSAlertSeverity.CRITICAL : CDSSAlertSeverity.HIGH,
          message: `Renal Adjustment Required: eGFR is ${egfr} mL/min/1.73m². Action: ${actionText} for ${drug.genericName}. Evidence: ${evidenceSource}`,
          messageAr: `تعديل الجرعة الكلوي مطلوب: وظائف الكلى eGFR = ${egfr}. ${actionAr} لدواء ${drug.genericName}. المصدر: ${evidenceSource}`,
          context: {
            egfr,
            drug: drug.genericName,
            latestCreatinine: creaValue,
            atcCode,
            action: actionText,
            evidenceSource,
          },
          requiresOverride: egfr < 30,
        });
      }
    }
    return alerts;
  }

  async getPatientChildPughClass(patientId: number): Promise<string | null> {
    const problems = await this.prisma.patientProblem.findMany({
      where: {
        patientId,
        type: { in: ['ACTIVE', 'CHRONIC'] },
      },
    });

    for (const problem of problems) {
      const match = problem.description.match(
        /Child-Pugh\s*(Class\s+)?([A-C])/i,
      );
      if (match) {
        return match[2].toUpperCase(); // returns 'A' | 'B' | 'C'
      }
    }
    return null;
  }

  async checkHepaticAdjustment(
    patientId: number,
    drugs: DrugCheckInput[],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];

    const childPughClass = await this.getPatientChildPughClass(patientId);
    if (!childPughClass) return alerts;

    for (const drug of drugs) {
      const name = drug.genericName.toLowerCase();
      const concept = await this.resolveDrugTerminology(drug);
      const atcCode =
        concept?.system === TerminologySystem.ATC
          ? concept.code.toUpperCase()
          : null;

      // 1. الاستعلام من قاعدة البيانات بقواعد الكبد النشطة
      const hepaticRules = await this.prisma.hepaticDoseRequirement.findMany({
        where: { isActive: true, childPughClass },
      });

      let matchedRule: import('@prisma/client').HepaticDoseRequirement | null =
        null;
      for (const rule of hepaticRules) {
        if (
          rule.atcPrefix &&
          atcCode &&
          atcCode.startsWith(rule.atcPrefix.toUpperCase())
        ) {
          matchedRule = rule;
          break;
        }
        if (rule.drugGeneric) {
          const ruleGeneric = rule.drugGeneric.toLowerCase().trim();
          if (name.includes(ruleGeneric) || ruleGeneric.includes(name)) {
            matchedRule = rule;
            break;
          }
        }
      }

      // 2. Fallback لأدوية شائعة للسلامة
      const isParacetamol =
        name.includes('paracetamol') || name.includes('acetaminophen');

      const requiresHepaticReview = matchedRule
        ? true
        : isParacetamol && childPughClass === 'C';

      if (requiresHepaticReview) {
        const actionText = matchedRule?.action ?? 'AVOID';
        const actionAr =
          matchedRule?.actionAr ?? 'تجنب استخدام الدواء أو قلل الجرعة لأدنى حد';
        const evidenceSource =
          matchedRule?.evidenceSource ?? 'Clinical Practice Guidelines';

        alerts.push({
          type: CDSSAlertType.DRUG_DISEASE,
          severity:
            childPughClass === 'C' || matchedRule?.hepaticClass === 'HIGH'
              ? CDSSAlertSeverity.CRITICAL
              : CDSSAlertSeverity.HIGH,
          message: `Hepatic Adjustment Required: Patient has Child-Pugh Class ${childPughClass}. Action: ${actionText} for ${drug.genericName}. Evidence: ${evidenceSource}`,
          messageAr: `تعديل الجرعة الكبدي مطلوب: المريض مصنف Child-Pugh Class ${childPughClass}. الإجراء: ${actionAr} لدواء ${drug.genericName}. المصدر: ${evidenceSource}`,
          context: {
            childPughClass,
            drug: drug.genericName,
            atcCode,
            action: actionText,
            evidenceSource,
          },
          requiresOverride:
            childPughClass === 'C' || matchedRule?.hepaticClass === 'HIGH',
        });
      }
    }
    return alerts;
  }

  async checkDoseRange(
    patientId: number,
    drugs: DrugCheckInput[],
  ): Promise<CDSSAlertResult[]> {
    const alerts: CDSSAlertResult[] = [];

    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || !patient.dateOfBirth) return alerts;
    const ageInDays = Math.floor(
      (Date.now() - new Date(patient.dateOfBirth).getTime()) /
        (1000 * 60 * 60 * 24),
    );

    // جلب أحدث وزن للمريض لفحص الجرعات بالوزن (mg/kg)
    const latestVital = await this.prisma.vitalSign.findFirst({
      where: { encounter: { patientId } },
      orderBy: { createdAt: 'desc' },
    });
    const weight = latestVital?.weight ? Number(latestVital.weight) : 70;

    // Fetch dose rules for these drugs from DB
    const genericNames = drugs.map((d) => d.genericName.toLowerCase());

    const doseRules = await this.prisma.drugDoseRange.findMany({
      where: {
        drugName: { in: genericNames, mode: 'insensitive' },
      },
    });

    for (const drug of drugs) {
      if (!drug.dose) continue;

      const doseMatch = drug.dose.match(/(\d+(\.\d+)?)/);
      if (!doseMatch) continue;
      const numDose = parseFloat(doseMatch[0]);

      // فلترة القواعد المطبقة بناءً على وزن وعمر المريض
      const rules = doseRules.filter(
        (r) => r.drugName.toLowerCase() === drug.genericName.toLowerCase(),
      );

      const rule = rules.find((r) => {
        if (r.weightMin !== null && weight < r.weightMin) return false;
        if (r.weightMax !== null && weight > r.weightMax) return false;
        if (r.ageMin !== null && ageInDays < r.ageMin) return false;
        if (r.ageMax !== null && ageInDays > r.ageMax) return false;
        return true;
      });

      if (rule) {
        const isPerKg = rule.doseUnit.toLowerCase().includes('/kg');
        const minLimit = isPerKg
          ? rule.minDoseValue * weight
          : rule.minDoseValue;
        const maxLimit = isPerKg
          ? rule.maxDoseValue * weight
          : rule.maxDoseValue;

        if (numDose > maxLimit) {
          alerts.push({
            type: CDSSAlertType.DOSAGE_WARNING,
            severity: CDSSAlertSeverity.CRITICAL,
            message: `Dose exceeds maximum limit! ${numDose}mg given, Max is ${maxLimit}mg (${rule.maxDoseValue} ${rule.doseUnit}) for weight ${weight}kg.`,
            messageAr: `الجرعة تتجاوز الحد الأقصى! الجرعة الموصوفة ${numDose} لدواء ${drug.genericName}. الحد الأقصى: ${maxLimit} ملغ (${rule.maxDoseValue} ${rule.doseUnit}) لوزن ${weight} كجم.`,
            context: {
              drug: drug.genericName,
              inputDose: numDose,
              maxDose: maxLimit,
              weight,
            },
            requiresOverride: true,
          });
        } else if (numDose < minLimit) {
          alerts.push({
            type: CDSSAlertType.DOSAGE_WARNING,
            severity: CDSSAlertSeverity.MODERATE,
            message: `Dose is below minimum recommended limit! ${numDose}mg given, Min is ${minLimit}mg (${rule.minDoseValue} ${rule.doseUnit}) for weight ${weight}kg.`,
            messageAr: `الجرعة أقل من الحد الأدنى الموصى به! الجرعة الموصوفة ${numDose} لدواء ${drug.genericName}. الحد الأدنى: ${minLimit} ملغ (${rule.minDoseValue} ${rule.doseUnit}) لوزن ${weight} كجم.`,
            context: {
              drug: drug.genericName,
              inputDose: numDose,
              minDose: minLimit,
              weight,
            },
            requiresOverride: false,
          });
        }
      }
    }
    return alerts;
  }

  // ======================== 7. Full Prescription Check ========================

  /**
   * تطبيق آلية إخماد التكرار القريب للتنبيهات (Frequency-Based Suppression)
   * إذا تجاوز الطبيب تنبيهاً خلال الـ 24 ساعة الماضية لنفس المريض،
   * يتم إخماد التنبيه تلقائياً ولا يطلب النظام تبريراً إضافياً.
   */
  async applyFrequencySuppression(
    hospitalId: number,
    patientId: number,
    userId: number,
    alerts: CDSSAlertResult[],
    prescribingDoctorId?: number,
  ): Promise<CDSSAlertResult[]> {
    const actorIds = [
      ...new Set(
        [userId, prescribingDoctorId].filter(
          (id): id is number => typeof id === 'number' && id > 0,
        ),
      ),
    ];
    if (actorIds.length === 0) return alerts;

    const last24Hours = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // جلب جميع التنبيهات التي تم تجاوزها لهذا المريض من قبل هذا المستخدم أو الطبيب الواصف في آخر 24 ساعة
    const recentOverrides = await this.prisma.cDSSAlert.findMany({
      where: {
        hospitalId,
        patientId,
        acknowledgedById: { in: actorIds },
        status: CDSSAlertStatus.OVERRIDDEN,
        createdAt: { gte: last24Hours },
      },
    });

    if (recentOverrides.length === 0) return alerts;

    return alerts.map((alert) => {
      // البحث عن تجاوز مسبق متطابق السياق
      const matchedOverride = recentOverrides.find((o) => {
        if (o.alertType !== alert.type) return false;

        const historyContext = o.context
          ? (o.context as Record<string, any>)
          : {};
        const currentContext = alert.context || {};

        if (alert.type === CDSSAlertType.DRUG_INTERACTION) {
          const histA = String(historyContext.drugA || '')
            .toLowerCase()
            .trim();
          const histB = String(historyContext.drugB || '')
            .toLowerCase()
            .trim();
          const currA = String(currentContext.drugA || '')
            .toLowerCase()
            .trim();
          const currB = String(currentContext.drugB || '')
            .toLowerCase()
            .trim();
          return (
            (histA === currA && histB === currB) ||
            (histA === currB && histB === currA)
          );
        }

        if (alert.type === CDSSAlertType.DRUG_ALLERGY) {
          const histDrug = String(historyContext.drug || '')
            .toLowerCase()
            .trim();
          const histAllergen = String(historyContext.allergen || '')
            .toLowerCase()
            .trim();
          const currDrug = String(currentContext.drug || '')
            .toLowerCase()
            .trim();
          const currAllergen = String(currentContext.allergen || '')
            .toLowerCase()
            .trim();
          return histDrug === currDrug && histAllergen === currAllergen;
        }

        if (alert.type === CDSSAlertType.DUPLICATE_THERAPY) {
          if (historyContext.atcGroup && currentContext.atcGroup) {
            return (
              String(historyContext.atcGroup).toLowerCase().trim() ===
              String(currentContext.atcGroup).toLowerCase().trim()
            );
          }
          const histDrug = String(historyContext.drug || '')
            .toLowerCase()
            .trim();
          const currDrug = String(currentContext.drug || '')
            .toLowerCase()
            .trim();
          return histDrug === currDrug;
        }

        if (
          alert.type === CDSSAlertType.RENAL_DOSE_ADJUST ||
          alert.type === CDSSAlertType.DRUG_DISEASE ||
          alert.type === CDSSAlertType.DOSAGE_WARNING
        ) {
          const histDrug = String(historyContext.drug || '')
            .toLowerCase()
            .trim();
          const currDrug = String(currentContext.drug || '')
            .toLowerCase()
            .trim();
          return histDrug === currDrug;
        }

        return false;
      });

      if (matchedOverride) {
        return {
          ...alert,
          requiresOverride: false,
          context: {
            ...alert.context,
            autoSuppressed: true,
            originalOverrideReason: matchedOverride.overrideReason,
            originalOverrideAt: matchedOverride.createdAt,
          },
          message: `${alert.message} (Auto-Suppressed: Overridden on ${matchedOverride.createdAt.toLocaleTimeString()})`,
          messageAr: alert.messageAr
            ? `${alert.messageAr} (تم الإخماد تلقائياً: تم التجاوز مسبقاً في ${matchedOverride.createdAt.toLocaleTimeString()})`
            : undefined,
        };
      }

      return alert;
    });
  }

  /**
   * فحص شامل للوصفة الطبية
   * يجمع كل أنواع الفحوصات في نتيجة واحدة
   */
  async checkPrescription(
    input: PrescriptionCheckInput,
  ): Promise<CDSSCheckResult> {
    const allAlerts: CDSSAlertResult[] = [];
    const genericNames = input.drugs.map((d) => d.genericName);

    // 1. فحص التفاعلات الدوائية (بين أدوية الوصفة الجديدة ومع الأدوية النشطة الحالية للمريض)
    const activePrescriptions = await this.prisma.prescription.findMany({
      where: {
        hospitalId: input.hospitalId,
        patientId: input.patientId,
        status: 'ACTIVE',
      },
      include: {
        items: {
          include: {
            product: { select: { genericName: true, name: true } },
          },
        },
      },
    });
    const activeGenericNames = activePrescriptions.flatMap((p) =>
      p.items
        .map((it) => it.product?.genericName || it.product?.name || '')
        .filter((v) => v.trim().length > 0),
    );
    const normalizedNew = genericNames.map((n) => n.toLowerCase().trim());
    const combinedGenericNames = Array.from(
      new Set([...genericNames, ...activeGenericNames]),
    );
    const rawInteractions =
      await this.checkDrugInteractions(combinedGenericNames);
    const interactions = rawInteractions.filter((alert) => {
      const a = String(alert.context?.drugA || '').toLowerCase();
      const b = String(alert.context?.drugB || '').toLowerCase();
      return normalizedNew.some(
        (d) => d.includes(a) || a.includes(d) || d.includes(b) || b.includes(d),
      );
    });
    allAlerts.push(...interactions);

    // 2. فحص الحساسيات
    const allergies = await this.checkDrugAllergies(
      input.patientId,
      genericNames,
    );
    allAlerts.push(...allergies);

    // 3. فحص التكرار
    const duplicates = await this.checkDuplicateTherapy(
      input.patientId,
      genericNames,
      input.drugs,
    );
    allAlerts.push(...duplicates);

    // 4. الفحص الكلوي لملاءمة الجرعة
    const renalAlerts = await this.checkRenalAdjustment(
      input.patientId,
      input.drugs,
    );
    allAlerts.push(...renalAlerts);

    // 4.5. الفحص الكبدي لملاءمة الجرعة
    const hepaticAlerts = await this.checkHepaticAdjustment(
      input.patientId,
      input.drugs,
    );
    allAlerts.push(...hepaticAlerts);

    // 5. فحص نطاق الجرعات (Dose Range)
    const doseAlerts = await this.checkDoseRange(input.patientId, input.drugs);
    allAlerts.push(...doseAlerts);

    // تطبيق آلية إخماد التكرار القريب
    let finalAlerts = allAlerts;
    if (input.userId || input.prescribingDoctorId) {
      finalAlerts = await this.applyFrequencySuppression(
        input.hospitalId,
        input.patientId,
        input.userId ?? 0,
        allAlerts,
        input.prescribingDoctorId,
      );
    }

    // تصفية الصلاحيات: التنبيهات غير الحرجة لا تمنع الوصفة وتمر تلقائياً
    for (const alert of finalAlerts) {
      if (alert.severity !== CDSSAlertSeverity.CRITICAL) {
        alert.requiresOverride = false;
      }
    }
    // تحديد إمكانية المتابعة
    const hasCritical = finalAlerts.some(
      (a) =>
        a.severity === CDSSAlertSeverity.CRITICAL && !a.context?.autoSuppressed,
    );
    const hasBlocker = finalAlerts.some((a) => a.requiresOverride);

    return {
      passed: finalAlerts.length === 0,
      alerts: finalAlerts,
      canProceed: !hasCritical && !hasBlocker,
    };
  }

  // ======================== 7. Alert Management ========================

  /**
   * حفظ تنبيه في قاعدة البيانات
   */
  async saveAlert(
    hospitalId: number,
    patientId: number,
    alert: CDSSAlertResult,
    encounterId?: number,
    prescriptionId?: number,
  ) {
    return this.prisma.cDSSAlert.create({
      data: {
        hospitalId,
        patientId,
        encounterId,
        prescriptionId,
        alertType: alert.type,
        severity: alert.severity,
        message: alert.message,
        messageAr: alert.messageAr,
        context: alert.context as Prisma.InputJsonValue | undefined,
        status: CDSSAlertStatus.ACTIVE,
      },
    });
  }

  /**
   * جلب تنبيهات المريض النشطة
   */
  async getPatientActiveAlerts(hospitalId: number, patientId: number) {
    return this.prisma.cDSSAlert.findMany({
      where: {
        hospitalId,
        patientId,
        status: CDSSAlertStatus.ACTIVE,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * الاعتراف بالتنبيه
   */
  async acknowledgeAlert(alertId: number, userId: number) {
    return this.prisma.cDSSAlert.update({
      where: { id: alertId },
      data: {
        status: CDSSAlertStatus.ACKNOWLEDGED,
        acknowledgedById: userId,
        acknowledgedAt: new Date(),
      },
    });
  }

  /**
   * تجاوز التنبيه مع سبب
   */
  async overrideAlert(alertId: number, userId: number, reason: string) {
    if (!reason || reason.trim().length < 10) {
      throw new Error('يجب تقديم سبب واضح للتجاوز (10 أحرف على الأقل)');
    }

    const updatedAlert = await this.prisma.cDSSAlert.update({
      where: { id: alertId },
      data: {
        status: CDSSAlertStatus.OVERRIDDEN,
        acknowledgedById: userId,
        acknowledgedAt: new Date(),
        overrideReason: reason,
      },
    });

    if (
      updatedAlert.severity === CDSSAlertSeverity.CRITICAL ||
      updatedAlert.severity === CDSSAlertSeverity.HIGH
    ) {
      this.eventEmitter.emit('clinical.variance.cdss', {
        hospitalId: updatedAlert.hospitalId,
        patientId: updatedAlert.patientId,
        alertId: updatedAlert.id,
        alertType: updatedAlert.alertType,
        severity: updatedAlert.severity,
        acknowledgedById: userId,
        overrideReason: reason,
      });
    }

    return updatedAlert;
  }

  // ======================== 8. Integration Methods ========================

  /**
   * جلب الأدوية الحالية الفعالة للمريض
   * تُستخدم للتحقق من التفاعلات مع أدوية جديدة
   */
  async getPatientCurrentMedications(hospitalId: number, patientId: number) {
    // جلب الوصفات النشطة للمريض
    const activePrescriptions = await this.prisma.prescription.findMany({
      where: {
        hospitalId,
        patientId,
        status: 'ACTIVE',
      },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                genericName: true,
              },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // تحويل إلى قائمة أدوية مميزة
    const medications = activePrescriptions.flatMap((rx) =>
      rx.items.map((item) => ({
        prescriptionId: rx.id,
        productId: item.product.id,
        name: item.product.name,
        genericName: item.product.genericName,
        dose: item.dose,
        frequency: item.frequency,
        route: item.route,
        startDate: rx.createdAt,
      })),
    );

    return {
      count: medications.length,
      medications,
    };
  }

  /**
   * جلب السياق السريري الكامل للمريض
   * يشمل: الأدوية الحالية، الحساسيات، آخر العلامات الحيوية، آخر نتائج المختبر
   */
  async getPatientClinicalContext(hospitalId: number, patientId: number) {
    // 1. بيانات المريض الأساسية والحساسيات
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
      include: {
        allergies: true,
      },
    });

    if (!patient) {
      throw new Error('المريض غير موجود');
    }

    // 2. آخر زيارة نشطة
    const activeEncounter = await this.prisma.encounter.findFirst({
      where: {
        hospitalId,
        patientId,
        status: 'OPEN',
      },
      orderBy: { createdAt: 'desc' },
    });

    // 3. الأدوية الحالية
    const medications = await this.getPatientCurrentMedications(
      hospitalId,
      patientId,
    );

    // 4. آخر العلامات الحيوية
    let latestVitals: {
      temperature: Prisma.Decimal | null;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      pulse: number | null;
      respRate: number | null;
      o2Sat: number | null;
      createdAt: Date;
    } | null = null;
    if (activeEncounter) {
      const vitals = await this.prisma.vitalSign.findFirst({
        where: { encounterId: activeEncounter.id },
        orderBy: { createdAt: 'desc' },
      });
      if (vitals) {
        latestVitals = vitals;
      }
    }

    // 5. آخر نتائج المختبر (آخر 10)
    const recentLabResults = await this.prisma.labOrder.findMany({
      where: {
        order: {
          encounter: {
            patientId,
            hospitalId,
          },
        },
        resultStatus: 'COMPLETED',
      },
      include: {
        test: {
          select: { code: true, name: true },
        },
      },
      orderBy: { resultDate: 'desc' },
      take: 10,
    });

    // 6. التنبيهات النشطة
    const activeAlerts = await this.getPatientActiveAlerts(
      hospitalId,
      patientId,
    );

    return {
      patient: {
        id: patient.id,
        mrn: patient.mrn,
        fullName: patient.fullName,
        dateOfBirth: patient.dateOfBirth,
        gender: patient.gender,
      },
      allergies: patient.allergies.map((a) => ({
        allergen: a.allergen,
        severity: a.severity,
        reaction: a.reaction,
      })),
      activeEncounter: activeEncounter
        ? {
            id: activeEncounter.id,
            type: activeEncounter.type,
            status: activeEncounter.status,
            startDate: activeEncounter.createdAt,
          }
        : null,
      currentMedications: medications.medications,
      latestVitals: latestVitals
        ? {
            temperature: latestVitals.temperature,
            bpSystolic: latestVitals.bpSystolic,
            bpDiastolic: latestVitals.bpDiastolic,
            pulse: latestVitals.pulse,
            respRate: latestVitals.respRate,
            o2Sat: latestVitals.o2Sat,
            recordedAt: latestVitals.createdAt,
          }
        : null,
      recentLabResults: recentLabResults.map((lab) => ({
        testCode: lab.test.code,
        testName: lab.test.name,
        resultValue: lab.resultValue,
        resultUnit: lab.resultUnit,
        referenceRange: lab.referenceRange,
        resultDate: lab.resultDate,
      })),
      activeAlerts: activeAlerts.length,
    };
  }

  /**
   * فحص نتيجة مختبرية وإنشاء تنبيه إذا كانت حرجة
   */
  async checkLabResultAndAlert(input: {
    hospitalId: number;
    patientId: number;
    encounterId?: number;
    testCode: string;
    value: number;
    unit: string;
    patientAge?: number;
    gender?: Gender;
  }): Promise<{ alert: CDSSAlertResult | null; saved: boolean }> {
    const patient = await this.prisma.patient.findFirst({
      where: { id: input.patientId, hospitalId: input.hospitalId },
      select: { dateOfBirth: true, gender: true },
    });
    if (!patient) throw new NotFoundException('المريض غير موجود في المنشأة');
    const { ageYears, ageDays } = this.computePatientAge(patient.dateOfBirth);
    const alert = await this.checkLabCriticalValue({
      testCode: input.testCode,
      value: input.value,
      unit: input.unit,
      patientId: input.patientId,
      patientAge: ageYears,
      patientAgeDays: ageDays,
      gender: patient.gender ?? undefined,
    });

    if (alert) {
      // حفظ التنبيه في قاعدة البيانات
      await this.saveAlert(
        input.hospitalId,
        input.patientId,
        alert,
        input.encounterId,
      );

      this.logger.warn(
        `Lab Critical Alert: ${input.testCode} = ${input.value} for patient ${input.patientId}`,
      );

      return { alert, saved: true };
    }

    return { alert: null, saved: false };
  }

  /**
   * فحص العلامات الحيوية وإنشاء تنبيهات إذا كانت حرجة
   */
  async checkVitalsAndAlert(input: {
    hospitalId: number;
    patientId: number;
    encounterId: number;
    temperature?: number;
    bpSystolic?: number;
    bpDiastolic?: number;
    pulse?: number;
    respRate?: number;
    o2Sat?: number;
  }): Promise<{ alerts: CDSSAlertResult[]; savedCount: number }> {
    const patient = await this.prisma.patient.findFirst({
      where: { id: input.patientId, hospitalId: input.hospitalId },
      select: { dateOfBirth: true },
    });
    if (!patient) throw new NotFoundException('المريض غير موجود في المنشأة');
    const { ageYears, ageDays } = this.computePatientAge(patient.dateOfBirth);

    const alerts: CDSSAlertResult[] = [];
    let savedCount = 0;

    // خريطة العلامات الحيوية وأنواعها
    const vitalChecks: { type: string; value: number | undefined }[] = [
      { type: 'TEMP', value: input.temperature },
      { type: 'BP_SYS', value: input.bpSystolic },
      { type: 'BP_DIA', value: input.bpDiastolic },
      { type: 'HR', value: input.pulse },
      { type: 'RR', value: input.respRate },
      { type: 'SPO2', value: input.o2Sat },
    ];

    for (const check of vitalChecks) {
      if (check.value !== undefined && check.value !== null) {
        const alert = await this.checkVitalCriticalValue({
          vitalType: check.type,
          value: check.value,
          patientId: input.patientId,
          patientAge: ageYears,
          patientAgeDays: ageDays,
        });

        if (alert) {
          alerts.push(alert);

          // حفظ التنبيه
          await this.saveAlert(
            input.hospitalId,
            input.patientId,
            alert,
            input.encounterId,
          );
          savedCount++;

          this.logger.warn(
            `Vital Critical Alert: ${check.type} = ${check.value} for patient ${input.patientId}`,
          );
        }
      }
    }

    return { alerts, savedCount };
  }

  // ======================== Helpers ========================

  private mapInteractionSeverity(
    severity: DrugInteractionSeverity,
  ): CDSSAlertSeverity {
    switch (severity) {
      case DrugInteractionSeverity.CONTRAINDICATED:
        return CDSSAlertSeverity.CRITICAL;
      case DrugInteractionSeverity.SEVERE:
        return CDSSAlertSeverity.HIGH;
      case DrugInteractionSeverity.MODERATE:
        return CDSSAlertSeverity.MODERATE;
      case DrugInteractionSeverity.MILD:
      default:
        return CDSSAlertSeverity.LOW;
    }
  }

  private mapAllergySeverity(severity: string): CDSSAlertSeverity {
    switch (severity.toUpperCase()) {
      case 'SEVERE':
        return CDSSAlertSeverity.CRITICAL;
      case 'MODERATE':
        return CDSSAlertSeverity.HIGH;
      case 'MILD':
      default:
        return CDSSAlertSeverity.MODERATE;
    }
  }

  private async resolveDrugTerminology(drug: DrugCheckInput) {
    if (drug.productId) {
      const product = await this.prisma.product.findUnique({
        where: { id: drug.productId },
        select: {
          rxNormCode: true,
          terminologyConcept: {
            select: { id: true, system: true, code: true, display: true },
          },
        },
      });

      if (product?.terminologyConcept) {
        return product.terminologyConcept;
      }

      if (product?.rxNormCode) {
        const byRxNorm = await this.prisma.terminologyConcept.findFirst({
          where: {
            isActive: true,
            system: TerminologySystem.RXNORM,
            code: product.rxNormCode,
          },
          select: { id: true, system: true, code: true, display: true },
        });
        if (byRxNorm) return byRxNorm;
      }
    }

    if (!drug.genericName?.trim()) return null;
    const atcCandidates = await this.terminologyService.searchConcepts(
      TerminologySystem.ATC,
      drug.genericName.trim(),
      10,
    );
    const exactAtc = atcCandidates.find(
      (entry) =>
        entry.display.toLowerCase() === drug.genericName.trim().toLowerCase(),
    );
    if (exactAtc) return exactAtc;

    const rxNormCandidates = await this.terminologyService.searchConcepts(
      TerminologySystem.RXNORM,
      drug.genericName.trim(),
      10,
    );
    return (
      rxNormCandidates.find(
        (entry) =>
          entry.display.toLowerCase() === drug.genericName.trim().toLowerCase(),
      ) ?? null
    );
  }

  // ======================== Knowledge Base Search ========================

  /**
   * البحث في قاعدة بيانات التفاعلات الدوائية
   */
  async searchDrugInteractions(drugName: string, limit: number = 20) {
    const normalized = drugName.toLowerCase().trim();

    return this.prisma.drugInteraction.findMany({
      where: {
        isActive: true,
        OR: [
          { drugAGeneric: { contains: normalized, mode: 'insensitive' } },
          { drugBGeneric: { contains: normalized, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        drugAGeneric: true,
        drugBGeneric: true,
        severity: true,
        description: true,
        descriptionAr: true,
        recommendation: true,
        source: true,
      },
      orderBy: { severity: 'asc' }, // CONTRAINDICATED أولاً
      take: limit,
    });
  }

  // ======================== Renal Function Assessment ========================

  /**
   * حساب eGFR لمريض بناءً على آخر قيمة كرياتينين
   * يرجع تقييم شامل للوظائف الكلوية مع تصنيف CKD (KDIGO)
   */
  async computePatientEGFR(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });

    if (!patient || !patient.dateOfBirth) {
      return {
        available: false,
        reason: 'بيانات المريض أو تاريخ الميلاد غير متوفرة',
      };
    }

    const age = Math.floor(
      (Date.now() - patient.dateOfBirth.getTime()) /
        (365.25 * 24 * 60 * 60 * 1000),
    );
    const gender = patient.gender || 'MALE';

    // جلب أحدث فحص كرياتينين
    const latestCrea = await this.prisma.labOrderResult.findFirst({
      where: {
        labOrder: { order: { encounter: { patientId, hospitalId } } },
        OR: [
          { parameterName: { contains: 'Creatinine', mode: 'insensitive' } },
          { parameter: { code: 'CREA' } },
        ],
      },
      orderBy: { labOrder: { resultDate: 'desc' } },
      include: {
        labOrder: { select: { resultDate: true } },
      },
    });

    if (!latestCrea) {
      return {
        available: false,
        reason: 'لم يتم العثور على نتائج كرياتينين للمريض',
      };
    }

    const creaValue = parseFloat(latestCrea.value);
    if (isNaN(creaValue) || creaValue === 0) {
      return {
        available: false,
        reason: 'قيمة الكرياتينين غير صالحة للحساب',
      };
    }

    const egfr = this.calculateEGFR(creaValue, age, gender);

    // تصنيف CKD حسب KDIGO
    let ckdStage: string;
    let ckdDescription: string;
    let ckdDescriptionAr: string;
    let riskLevel: 'NORMAL' | 'MILD' | 'MODERATE' | 'HIGH' | 'CRITICAL';

    if (egfr >= 90) {
      ckdStage = 'G1';
      ckdDescription = 'Normal or high kidney function';
      ckdDescriptionAr = 'وظائف كلوية طبيعية أو مرتفعة';
      riskLevel = 'NORMAL';
    } else if (egfr >= 60) {
      ckdStage = 'G2';
      ckdDescription = 'Mildly decreased kidney function';
      ckdDescriptionAr = 'انخفاض طفيف في وظائف الكلى';
      riskLevel = 'MILD';
    } else if (egfr >= 45) {
      ckdStage = 'G3a';
      ckdDescription = 'Mildly to moderately decreased';
      ckdDescriptionAr = 'انخفاض متوسط في وظائف الكلى';
      riskLevel = 'MODERATE';
    } else if (egfr >= 30) {
      ckdStage = 'G3b';
      ckdDescription = 'Moderately to severely decreased';
      ckdDescriptionAr = 'انخفاض متوسط إلى شديد في وظائف الكلى';
      riskLevel = 'HIGH';
    } else if (egfr >= 15) {
      ckdStage = 'G4';
      ckdDescription = 'Severely decreased kidney function';
      ckdDescriptionAr = 'انخفاض شديد في وظائف الكلى';
      riskLevel = 'HIGH';
    } else {
      ckdStage = 'G5';
      ckdDescription = 'Kidney failure — dialysis consideration';
      ckdDescriptionAr = 'فشل كلوي — يتطلب تقييم غسيل كلوي';
      riskLevel = 'CRITICAL';
    }

    return {
      available: true,
      patientId,
      age,
      gender,
      creatinine: {
        value: creaValue,
        unit: 'mg/dL',
        date: latestCrea.labOrder?.resultDate,
      },
      egfr: {
        value: egfr,
        unit: 'mL/min/1.73m²',
        method: 'Cockcroft-Gault',
      },
      ckd: {
        stage: ckdStage,
        description: ckdDescription,
        descriptionAr: ckdDescriptionAr,
        riskLevel,
      },
      recommendations:
        egfr < 60
          ? [
              'مراجعة جرعات الأدوية المطروحة كلوياً',
              'تجنب مضادات الالتهاب غير الستيرويدية (NSAIDs)',
              'مراقبة مستوى البوتاسيوم والفوسفات',
            ]
          : [],
    };
  }
}
