import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDischargeSummaryDto } from './dto/discharge-summary.dto';

@Injectable()
export class DischargeSummaryService {
  constructor(private readonly prisma: PrismaService) {}

  private mapDeliveryProcedureName(method: string): string {
    switch (method) {
      case 'CS_ELECTIVE':
        return 'Elective Caesarean Section (ولادة قيصرية مجدولة)';
      case 'CS_EMERGENCY':
        return 'Emergency Caesarean Section (ولادة قيصرية طارئة)';
      case 'NVD':
        return 'Normal Vaginal Delivery (ولادة طبيعية)';
      case 'ASSISTED_VACUUM':
        return 'Vacuum-Assisted Delivery (ولادة بالشفط)';
      case 'ASSISTED_FORCEPS':
        return 'Forceps-Assisted Delivery (ولادة بالملقط)';
      default:
        return `Delivery Procedure (${method})`;
    }
  }

  /**
   * يجلب بيانات ملخص الخروج، وإذا لم يكن موجوداً، يقوم بإنشاء "مسودة" افتراضية
   * بناءً على بيانات الدخول والتشخيصات لتسهيل عمل الطبيب.
   */
  async getOrCreateDraft(admissionId: number, hospitalId: number) {
    const existing = await this.prisma.dischargeSummary.findFirst({
      where: { admissionId, hospitalId },
      include: {
        createdBy: { select: { fullName: true } },
      },
    });

    const admission = await this.prisma.admission.findUnique({
      where: { id: admissionId, hospitalId },
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            mrn: true,
            gender: true,
            dateOfBirth: true,
          },
        },
        primaryPhysician: { select: { id: true, fullName: true } },
        admittingDoctor: { select: { id: true, fullName: true } },
        ward: { select: { name: true } },
        department: { select: { name: true } },
        encounter: {
          include: {
            encounterDiagnoses: {
              include: { diagnosisCode: true },
            },
            prescriptions: {
              include: {
                items: { include: { product: true } },
              },
            },
            surgeryCases: {
              orderBy: { scheduledStart: 'asc' },
            },
            deliveryAdmission: {
              include: { babies: true },
            },
          },
        },
      },
    });

    if (!admission) throw new NotFoundException('حالة التنويم غير موجودة');

    const defaultConsultant =
      admission.primaryPhysician?.fullName ||
      admission.admittingDoctor?.fullName ||
      null;
    const defaultDoctor =
      admission.admittingDoctor?.fullName ||
      admission.primaryPhysician?.fullName ||
      null;

    if (existing) {
      return {
        ...existing,
        consultantName: existing.consultantName || defaultConsultant,
        doctorName: existing.createdBy?.fullName || defaultDoctor,
        patient: admission.patient ?? null,
        wardName: admission.ward?.name ?? null,
        departmentName: admission.department?.name ?? null,
      };
    }

    // استخراج التشخيصات لتكون بصياغة نصية مؤقتة
    const diagnosesArray = (admission.encounter?.encounterDiagnoses ?? []).map(
      (d) =>
        d.diagnosisCode
          ? `${d.diagnosisCode.code} - ${d.diagnosisCode.nameEn}`
          : d.note || '',
    );
    const initialDiagnoses = diagnosesArray.filter(Boolean).join('\n');

    // افتراض بعض الأدوية كمسودة
    const medsArray = (admission.encounter?.prescriptions ?? []).flatMap((p) =>
      p.items.map((i) => {
        const med = i as {
          dose?: string | null;
          dosage?: string | null;
          frequency?: string | null;
          duration?: string | null;
        };
        const doseStr = String(med.dose || med.dosage || '').trim();
        const freqStr = String(med.frequency || '').trim();
        const durStr = String(med.duration || '').trim();
        const details = [doseStr, freqStr, durStr ? `for ${durStr}` : '']
          .filter(Boolean)
          .join(' ');
        return [i.product?.name ?? 'Unknown', details]
          .filter(Boolean)
          .join(' - ');
      }),
    );

    const procedureList: Array<{ name: string; date: string; notes: string }> =
      (admission.encounter?.surgeryCases ?? []).map((sc) => ({
        name: sc.surgeryName,
        date: (sc.actualStart || sc.scheduledStart).toISOString(),
        notes: sc.postOpDiagnosis || sc.surgeonNotes || '',
      }));

    const delivery = admission.encounter?.deliveryAdmission;
    if (delivery) {
      const babySummary = (delivery.babies ?? [])
        .map((b) => {
          const wt = b.weight ? `${b.weight.toString()} kg` : '';
          return [b.gender, wt, b.status].filter(Boolean).join(' / ');
        })
        .filter(Boolean)
        .join(' | ');
      procedureList.push({
        name: this.mapDeliveryProcedureName(String(delivery.deliveryMethod)),
        date: (
          delivery.deliverySignedAt ||
          delivery.babies?.[0]?.birthTime ||
          admission.actualAdmissionDate
        ).toISOString(),
        notes: [delivery.notes, babySummary].filter(Boolean).join(' — '),
      });
    }

    return {
      isDraft: true,
      admissionId: admission.id,
      encounterId: admission.encounterId,
      hospitalId: admission.hospitalId,
      admissionDate: admission.actualAdmissionDate,
      dischargeDate: admission.dischargeDate || new Date(),
      lengthOfStay: admission.dischargeDate
        ? Math.ceil(
            (new Date(admission.dischargeDate).getTime() -
              new Date(admission.actualAdmissionDate).getTime()) /
              (1000 * 3600 * 24),
          )
        : Math.ceil(
            (new Date().getTime() -
              new Date(admission.actualAdmissionDate).getTime()) /
              (1000 * 3600 * 24),
          ),
      admissionDiagnosis: initialDiagnoses || 'لم يتم تسجيل تشخيص',
      dischargeDiagnosis: initialDiagnoses || '',
      consultantName: defaultConsultant || '',
      doctorName: defaultDoctor,
      sickLeave: '',
      hospitalCourse: '',
      proceduresPerformed: procedureList,
      consultations: [],
      dischargeMedications: medsArray.map((m) => ({ text: m })),
      patient: admission.patient ?? null,
      wardName: admission.ward?.name ?? null,
      departmentName: admission.department?.name ?? null,
    };
  }

  async saveSummary(userId: number, dto: CreateDischargeSummaryDto) {
    // التأكد من عدم التكرار
    const existing = await this.prisma.dischargeSummary.findFirst({
      where: { admissionId: dto.admissionId, hospitalId: dto.hospitalId },
    });

    const admission = await this.prisma.admission.findFirst({
      where: {
        id: dto.admissionId,
        hospitalId: dto.hospitalId,
      },
    });

    if (!admission) throw new NotFoundException('حالة التنويم غير موجودة');
    if (admission.encounterId !== dto.encounterId) {
      throw new BadRequestException('رقم الزيارة لا يطابق سجل التنويم المحدد');
    }

    // انتقاء حقول DischargeSummary الصالحة فقط لضمان عدم تسرب حقول عرض إضافية لـ Prisma
    const persistableFields = {
      admissionDiagnosis: dto.admissionDiagnosis,
      dischargeDiagnosis: dto.dischargeDiagnosis,
      consultantName: dto.consultantName,
      hospitalCourse: dto.hospitalCourse,
      significantFindings: dto.significantFindings,
      proceduresPerformed: dto.proceduresPerformed as
        | Prisma.InputJsonValue
        | undefined,
      consultations: dto.consultations as Prisma.InputJsonValue | undefined,
      dischargeMedications: dto.dischargeMedications as
        | Prisma.InputJsonValue
        | undefined,
      followUpInstructions: dto.followUpInstructions,
      followUpDoctor: dto.followUpDoctor,
      sickLeave: dto.sickLeave,
      activityRestrictions: dto.activityRestrictions,
      dietInstructions: dto.dietInstructions,
      patientEducation: dto.patientEducation,
      warningSignsToWatch: dto.warningSignsToWatch,
    };

    // Convert followUpDate from 'YYYY-MM-DD' string to full DateTime for Prisma
    const dateFields: Record<string, any> = {};
    if (dto.followUpDate) {
      dateFields.followUpDate = new Date(dto.followUpDate + 'T00:00:00.000Z');
    }

    const computedFields = {
      admissionDate: admission.actualAdmissionDate,
      dischargeDate: admission.dischargeDate || new Date(),
      lengthOfStay: Math.ceil(
        (new Date(admission.dischargeDate || new Date()).getTime() -
          new Date(admission.actualAdmissionDate).getTime()) /
          (1000 * 3600 * 24),
      ),
    };

    if (existing) {
      if (existing.completedAt)
        throw new BadRequestException(
          'لا يمكن تعديل ملخص الخروج بعد توثيقه (Sign off)',
        );

      return this.prisma.dischargeSummary.update({
        where: { id: existing.id },
        data: {
          ...persistableFields,
          ...dateFields,
          ...computedFields,
        },
      });
    }

    if (!userId) {
      throw new BadRequestException(
        'لم يتم التعرف على المستخدم. يرجى تسجيل الدخول مرة أخرى.',
      );
    }

    return this.prisma.dischargeSummary.create({
      data: {
        ...persistableFields,
        ...dateFields,
        ...computedFields,
        admission: { connect: { id: dto.admissionId } },
        encounter: { connect: { id: dto.encounterId } },
        hospital: { connect: { id: dto.hospitalId } },
        createdBy: { connect: { id: userId } },
      },
    });
  }

  async signOff(summaryId: number, hospitalId: number) {
    const existing = await this.prisma.dischargeSummary.findFirst({
      where: { id: summaryId, hospitalId },
    });

    if (!existing) throw new NotFoundException('ملخص الخروج غير موجود');
    if (existing.completedAt)
      throw new BadRequestException('الملخص معتمد مسبقاً');

    return this.prisma.dischargeSummary.update({
      where: { id: summaryId },
      data: {
        completedAt: new Date(),
      },
    });
  }
}
