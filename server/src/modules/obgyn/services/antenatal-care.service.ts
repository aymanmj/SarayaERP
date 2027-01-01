import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { NotificationsService } from '../../../notifications/notifications.service';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import { Gender, PregnancyRisk } from '@prisma/client';
import {
  CreateAntenatalCareDto,
  CreateAntenatalVisitDto,
} from '../dto/antenatal-care.dto';
import { Prisma } from '@prisma/client';
import { evaluateAntenatalVisitCdss } from '../utils/maternal-fetal-cdss.util';

interface AntenatalCareWithPatient {
  id: number;
  patientId: number;
  partnerRhFactor: string | null;
  patient?: { fullName: string | null; mrn: string | null } | null;
}

@Injectable()
export class AntenatalCareService {
  private readonly logger = new Logger(AntenatalCareService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  /**
   * تسجيل حمل جديد — حساب EDD تلقائي + بروتوكول Rh الذكي
   */
  async createCare(
    hospitalId: number,
    dto: CreateAntenatalCareDto,
    userId?: number,
  ) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: dto.patientId },
    });

    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريضة غير موجودة.');
    }
    if (patient.gender !== Gender.FEMALE) {
      throw new BadRequestException('متابعة الحمل مخصّصة للمريضات الإناث فقط.');
    }

    // التحقق من عدم وجود حمل نشط
    const activeCare = await this.prisma.antenatalCare.findFirst({
      where: { hospitalId, patientId: dto.patientId, status: 'ACTIVE' },
    });

    if (activeCare) {
      throw new BadRequestException(
        'يوجد سجل حمل نشط لهذه المريضة بالفعل. يجب إغلاقه أولاً.',
      );
    }

    // حساب EDD (LMP + 280 يوم — قاعدة Naegele)
    const lmpDate = new Date(dto.lmpDate);
    const eddDate = new Date(lmpDate);
    eddDate.setDate(eddDate.getDate() + 280);

    // === بروتوكول Rh الذكي ===
    let riskLevel = dto.riskLevel ?? 'LOW';
    const isRhNegative = dto.rhFactor === 'Negative';
    const rhIncompatible = isRhNegative && dto.partnerRhFactor !== 'Negative';

    // رفع مستوى الخطورة تلقائياً إذا الأم Rh-
    if (isRhNegative && riskLevel === 'LOW') {
      riskLevel = 'MEDIUM';
    }

    let committedAudit: Record<string, unknown> | null = null;
    const care = await this.prisma.$transaction(async (tx) => {
      const created = await tx.antenatalCare.create({
        data: {
          hospitalId,
          patientId: dto.patientId,
          doctorId: dto.doctorId,
          lmpDate,
          eddDate,
          gravida: dto.gravida ?? 1,
          para: dto.para ?? 0,
          bloodGroup: dto.bloodGroup,
          rhFactor: dto.rhFactor,
          partnerRhFactor: dto.partnerRhFactor,
          rhIncompatible,
          riskLevel: riskLevel as PregnancyRisk,
          riskFactors: dto.riskFactors,
          notes: dto.notes,
        },
        include: {
          patient: { select: { fullName: true, mrn: true } },
          doctor: { select: { id: true, fullName: true } },
        },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: userId ?? dto.doctorId ?? null,
        action: 'CREATE_ANTENATAL_CARE',
        entity: 'AntenatalCare',
        entityId: created.id,
        details: {
          patientId: dto.patientId,
          lmpDate: lmpDate.toISOString(),
          eddDate: eddDate.toISOString(),
          rhIncompatible,
          riskLevel,
        },
      });
      return created;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    // === تنبيهات Rh ===
    if (isRhNegative && dto.doctorId) {
      await this.sendRhNegativeAlerts(care, hospitalId, dto.doctorId);
    }

    return care;
  }

  /**
   * إرسال تنبيهات Rh عند تسجيل حمل لأم Rh-
   */
  private async sendRhNegativeAlerts(
    care: AntenatalCareWithPatient,
    hospitalId: number,
    doctorId: number,
  ) {
    const patientName = care.patient?.fullName || 'مريضة';

    // تنبيه 1: الأم Rh سالب
    await this.notifications.create(
      hospitalId,
      doctorId,
      '⚠️ تنبيه Rh سالب — خطر عدم التوافق',
      `المريضة ${patientName} (MRN: ${care.patient?.mrn}) — عامل Rh سالب (-). ` +
        `يرجى التحقق من فصيلة دم الزوج وجدولة حقنة Anti-D في الأسبوع 28.`,
      `/obgyn/anc?careId=${care.id}`,
    );

    // تنبيه 2: إذا Rh الزوج غير معروف
    if (!care.partnerRhFactor || care.partnerRhFactor === 'Unknown') {
      await this.notifications.create(
        hospitalId,
        doctorId,
        '🔬 مطلوب: فحص Rh الزوج',
        `المريضة ${patientName} — Rh سالب. يرجى طلب فحص فصيلة دم الزوج لتحديد مستوى الخطر.`,
        `/obgyn/anc?careId=${care.id}`,
      );
    }

    this.logger.log(
      `[Rh Protocol] Alerts sent for patient ${care.patientId}, care #${care.id}`,
    );
  }

  /**
   * تحديث Rh الزوج وإعادة حساب التوافق
   */
  async updatePartnerRh(
    hospitalId: number,
    careId: number,
    partnerRhFactor: string,
    doctorId?: number,
  ) {
    const care = await this.prisma.antenatalCare.findUnique({
      where: { id: careId },
      include: { patient: { select: { fullName: true, mrn: true } } },
    });

    if (!care || care.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الحمل غير موجود.');
    }

    const isMotherNeg = care.rhFactor === 'Negative';
    const rhIncompatible = isMotherNeg && partnerRhFactor !== 'Negative';

    // رفع الخطورة إذا عدم توافق
    let riskLevel = care.riskLevel;
    if (rhIncompatible && riskLevel === 'LOW') {
      riskLevel = 'MEDIUM';
    }
    // خفض الخطورة إذا الزوج سالب (الخطر زال)
    if (
      isMotherNeg &&
      partnerRhFactor === 'Negative' &&
      riskLevel === 'MEDIUM'
    ) {
      riskLevel = 'LOW';
    }

    const updated = await this.prisma.antenatalCare.update({
      where: { id: careId },
      data: {
        partnerRhFactor,
        rhIncompatible,
        riskLevel,
      },
    });

    // إرسال تنبيه حسب النتيجة
    const targetDoctor = doctorId || care.doctorId;
    if (targetDoctor) {
      const patientName = care.patient?.fullName || 'مريضة';
      if (rhIncompatible) {
        await this.notifications.create(
          hospitalId,
          targetDoctor,
          '🔴 عدم توافق Rh مؤكد — بروتوكول Anti-D',
          `الزوج Rh موجب (+) — المريضة ${patientName} تحتاج حقنة Anti-D في الأسبوع 28. ` +
            `يرجى جدولة الحقنة ومتابعة الحالة عن كثب.`,
          `/obgyn/anc?careId=${careId}`,
        );
      } else if (isMotherNeg && partnerRhFactor === 'Negative') {
        await this.notifications.create(
          hospitalId,
          targetDoctor,
          '✅ خطر Rh قد زال',
          `الزوج Rh سالب (-) مثل الأم — المريضة ${patientName}. الجنين سيكون Rh سالب حتماً. لا حاجة لحقنة Anti-D.`,
          `/obgyn/anc?careId=${careId}`,
        );
      }
    }

    return updated;
  }

  /**
   * تسجيل إعطاء حقنة Anti-D (أسبوع 28 أو بعد الولادة)
   */
  async recordAntiD(
    hospitalId: number,
    careId: number,
    type: 'week28' | 'postpartum',
  ) {
    const care = await this.prisma.antenatalCare.findUnique({
      where: { id: careId },
    });
    if (!care || care.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الحمل غير موجود.');
    }

    const data =
      type === 'week28'
        ? { antiDWeek28Given: true }
        : { antiDPostpartumGiven: true };

    return this.prisma.antenatalCare.update({
      where: { id: careId },
      data,
    });
  }

  /**
   * إضافة زيارة متابعة حمل + محرك الإنذار المبكر للأم والجنين + تنبيه Anti-D عند الأسبوع 28
   */
  async addVisit(
    hospitalId: number,
    dto: CreateAntenatalVisitDto,
    userId?: number,
  ) {
    const care = await this.prisma.antenatalCare.findUnique({
      where: { id: dto.antenatalCareId },
      include: { patient: { select: { fullName: true } } },
    });

    if (!care || care.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الحمل غير موجود.');
    }

    if (care.status !== 'ACTIVE') {
      throw new BadRequestException('سجل الحمل مغلق. لا يمكن إضافة زيارات.');
    }

    // حساب أسبوع الحمل تلقائياً
    let gestationalWeek = dto.gestationalWeek;
    if (!gestationalWeek) {
      const diffMs = new Date().getTime() - care.lmpDate.getTime();
      gestationalWeek = Math.floor(diffMs / (1000 * 60 * 60 * 24 * 7));
    }

    // === محرك الإنذار المبكر للأم والجنين (Hadlock IV + Preeclampsia + GDM + Anemia + FHR + AFI + Previa) ===
    const cdssEvaluation = evaluateAntenatalVisitCdss({
      gestationalWeek,
      bloodPressureSys: dto.bloodPressureSys,
      bloodPressureDia: dto.bloodPressureDia,
      urineProtein: dto.urineProtein,
      urineGlucose: dto.urineGlucose,
      hemoglobin: dto.hemoglobin,
      fetalHeartRate: dto.fetalHeartRate,
      fetalMovement: dto.fetalMovement,
      bpdMm: dto.bpdMm,
      hcMm: dto.hcMm,
      acMm: dto.acMm,
      flMm: dto.flMm,
      efwGrams: dto.efwGrams,
      afiCm: dto.afiCm,
      placentaPosition: dto.placentaPosition,
      fastingGlucoseMgDl: dto.fastingGlucoseMgDl,
      ogtt2hMgDl: dto.ogtt2hMgDl,
    });

    let committedAudit: Record<string, unknown> | null = null;
    const visit = await this.prisma.$transaction(async (tx) => {
      const created = await tx.antenatalVisit.create({
        data: {
          antenatalCareId: dto.antenatalCareId,
          gestationalWeek,
          weight: dto.weight,
          bloodPressureSys: dto.bloodPressureSys,
          bloodPressureDia: dto.bloodPressureDia,
          fundalHeight: dto.fundalHeight,
          fetalHeartRate: dto.fetalHeartRate,
          fetalMovement: dto.fetalMovement,
          presentation: dto.presentation,
          edema: dto.edema ?? false,
          urineProtein: dto.urineProtein,
          urineGlucose: dto.urineGlucose,
          hemoglobin: dto.hemoglobin,
          bpdMm: dto.bpdMm,
          hcMm: dto.hcMm,
          acMm: dto.acMm,
          flMm: dto.flMm,
          efwGrams: cdssEvaluation.efwGrams,
          afiCm: dto.afiCm,
          placentaPosition: dto.placentaPosition,
          fastingGlucoseMgDl: dto.fastingGlucoseMgDl,
          ogtt2hMgDl: dto.ogtt2hMgDl,
          cdssAlertsJson:
            cdssEvaluation.alerts as unknown as Prisma.InputJsonValue,
          complaints: dto.complaints,
          notes: dto.notes,
          nextVisitDate: dto.nextVisitDate ? new Date(dto.nextVisitDate) : null,
        },
      });

      if (
        cdssEvaluation.shouldEscalateRiskToHigh &&
        care.riskLevel !== PregnancyRisk.HIGH
      ) {
        await tx.antenatalCare.update({
          where: { id: care.id },
          data: { riskLevel: PregnancyRisk.HIGH },
        });
      }

      if (cdssEvaluation.highestSeverity === 'CRITICAL') {
        committedAudit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId: userId ?? care.doctorId ?? null,
          action: 'ANTENATAL_CRITICAL_CDSS_ALERT',
          entity: 'AntenatalVisit',
          entityId: created.id,
          details: {
            antenatalCareId: care.id,
            patientId: care.patientId,
            gestationalWeek,
            efwGrams: cdssEvaluation.efwGrams,
            alertCodes: cdssEvaluation.alerts.map((a) => a.code),
            highestSeverity: cdssEvaluation.highestSeverity,
          },
        });
      }

      return created;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    const patientName = care.patient?.fullName || 'مريضة';

    // === تنبيهات الإنذار المبكر السريري ===
    if (cdssEvaluation.alerts.length > 0) {
      const topSummary = cdssEvaluation.alerts
        .map((a) => `${a.titleAr}`)
        .join('، ');
      if (care.doctorId) {
        await this.notifications.create(
          hospitalId,
          care.doctorId,
          cdssEvaluation.highestSeverity === 'CRITICAL'
            ? '🚨 إنذار حرج في متابعة الحمل'
            : '⚠️ تنبيه سريري في متابعة الحمل',
          `المريضة ${patientName} (الأسبوع ${gestationalWeek}): ${topSummary}.`,
          `/obgyn/anc?careId=${care.id}`,
        );
      }
      if (
        cdssEvaluation.highestSeverity === 'CRITICAL' &&
        userId &&
        care.doctorId !== userId
      ) {
        await this.notifications.create(
          hospitalId,
          userId,
          'تنبيه حرج في متابعة الحمل',
          'راجع تقييم زيارة الحمل المسجلة الآن',
          '/obgyn/anc?careId=' + care.id,
        );
      }
    }

    // === تنبيه Anti-D في الأسبوع 26-28 ===
    if (
      care.rhIncompatible &&
      !care.antiDWeek28Given &&
      gestationalWeek >= 26 &&
      gestationalWeek <= 30
    ) {
      if (care.doctorId) {
        await this.notifications.create(
          hospitalId,
          care.doctorId,
          '💉 موعد حقنة Anti-D — الأسبوع 28',
          `المريضة ${patientName} في الأسبوع ${gestationalWeek} — Rh غير متوافق. ` +
            `يجب إعطاء حقنة Anti-D الوقائية الآن (الأسبوع 28).`,
          `/obgyn/anc?careId=${care.id}`,
        );
      }
    }

    return { ...visit, cdssEvaluation };
  }

  /**
   * جلب سجلات الحمل لمريضة
   */
  async findByPatient(hospitalId: number, patientId: number) {
    return this.prisma.antenatalCare.findMany({
      where: { hospitalId, patientId },
      include: {
        doctor: { select: { fullName: true } },
        visits: { orderBy: { visitDate: 'desc' } },
        _count: { select: { visits: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * جلب سجل حمل معين مع جميع الزيارات
   */
  async findOne(hospitalId: number, id: number) {
    const care = await this.prisma.antenatalCare.findUnique({
      where: { id },
      include: {
        hospital: {
          select: {
            nameAr: true,
            nameEn: true,
            displayNameAr: true,
            displayNameEn: true,
            addressLine1Ar: true,
            city: true,
            phone: true,
            logoUrl: true,
          },
        },
        patient: {
          select: {
            fullName: true,
            mrn: true,
            dateOfBirth: true,
            nationalId: true,
            phone: true,
          },
        },
        doctor: { select: { fullName: true } },
        visits: { orderBy: { visitDate: 'asc' } },
      },
    });

    if (!care || care.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الحمل غير موجود.');
    }

    const currentWeek = Math.floor(
      (new Date().getTime() - care.lmpDate.getTime()) /
        (1000 * 60 * 60 * 24 * 7),
    );

    return {
      ...care,
      currentGestationalWeek: currentWeek,
      daysToEDD: Math.floor(
        (care.eddDate.getTime() - new Date().getTime()) / (1000 * 60 * 60 * 24),
      ),
    };
  }

  /**
   * إغلاق سجل حمل + تنبيهات Rh للإجهاض
   */
  async updateStatus(
    hospitalId: number,
    id: number,
    status: 'DELIVERED' | 'MISCARRIAGE' | 'ECTOPIC' | 'CANCELLED',
    userId?: number,
  ) {
    const care = await this.prisma.antenatalCare.findUnique({
      where: { id },
      include: { patient: { select: { fullName: true, mrn: true } } },
    });

    if (!care || care.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الحمل غير موجود.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.antenatalCare.update({
        where: { id },
        data: { status },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: userId ?? care.doctorId ?? null,
        action: 'UPDATE_ANTENATAL_STATUS',
        entity: 'AntenatalCare',
        entityId: id,
        details: { previousStatus: care.status, newStatus: status },
      });
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    // === تنبيه Anti-D عند الإجهاض لأم Rh- ===
    if (
      (status === 'MISCARRIAGE' || status === 'ECTOPIC') &&
      care.rhFactor === 'Negative'
    ) {
      const patientName = care.patient?.fullName || 'مريضة';
      // تنبيه الطبيب المعالج
      if (care.doctorId) {
        await this.notifications.create(
          hospitalId,
          care.doctorId,
          '🚨 عاجل: حقنة Anti-D مطلوبة — إجهاض لأم Rh سالب',
          `المريضة ${patientName} (MRN: ${care.patient?.mrn}) — تم تسجيل ${status === 'MISCARRIAGE' ? 'إجهاض' : 'حمل خارج الرحم'}. ` +
            `يجب إعطاء حقنة Anti-D خلال 72 ساعة لحماية الأجنة المستقبلية.`,
          `/obgyn/anc?careId=${id}`,
        );
      }
      // تنبيه لجميع أطباء النساء والولادة
      await this.notifications.notifyRoles(
        hospitalId,
        ['DOCTOR'],
        '⚠️ حالة Rh حرجة — Anti-D مطلوب',
        `المريضة ${patientName} — ${status === 'MISCARRIAGE' ? 'إجهاض' : 'حمل خارج الرحم'} + Rh سالب. حقنة Anti-D خلال 72 ساعة.`,
        `/obgyn/anc?careId=${id}`,
      );
    }

    return updated;
  }

  /**
   * جلب جميع الحوامل النشطات + أعلام Rh
   */
  async findActivePregnancies(hospitalId: number) {
    return this.prisma.antenatalCare.findMany({
      where: { hospitalId, status: 'ACTIVE' },
      include: {
        patient: { select: { id: true, fullName: true, mrn: true } },
        doctor: { select: { fullName: true } },
        _count: { select: { visits: true } },
      },
      orderBy: { eddDate: 'asc' },
    });
  }
}
