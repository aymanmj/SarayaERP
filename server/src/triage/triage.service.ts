// src/triage/triage.service.ts

import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { EncounterStatus, EncounterType, TriageLevel } from '@prisma/client';
import { VitalsRecordedEvent } from '../vitals/events/vitals-recorded.event';

const TRIAGE_PRIORITY: Record<string, number> = {
  RESUSCITATION: 1,
  EMERGENT: 2,
  URGENT: 3,
  LESS_URGENT: 4,
  NON_URGENT: 5,
};

@Injectable()
export class TriageService {
  constructor(
    private prisma: PrismaService,
    @Optional() private eventEmitter?: EventEmitter2,
  ) {}

  // جلب قائمة انتظار الطوارئ (المرضى الذين لم يتم فرزهم أو بانتظار الطبيب)
  async getWaitingList(hospitalId: number) {
    const encounters = await this.prisma.encounter.findMany({
      where: {
        hospitalId,
        type: 'ER', // طوارئ فقط
        status: 'OPEN',
        // يمكن إضافة شرط: لم يراه الطبيب بعد (لا توجد زيارات Visits)
      },
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            mrn: true,
            dateOfBirth: true,
            gender: true,
          },
        },
        _count: { select: { triageAssessments: true } },
      },
      orderBy: [{ createdAt: 'asc' }],
    });

    // ترتيب حسب شدة الفرز (ESI 1..5 ثم غير المفروز) ثم الأقدم وصلاً
    return encounters.sort((a, b) => {
      const rankA = a.triageLevel ? (TRIAGE_PRIORITY[a.triageLevel] ?? 6) : 6;
      const rankB = b.triageLevel ? (TRIAGE_PRIORITY[b.triageLevel] ?? 6) : 6;
      if (rankA !== rankB) return rankA - rankB;
      return a.createdAt.getTime() - b.createdAt.getTime();
    });
  }

  // إجراء تقييم فرز
  async createAssessment(data: {
    hospitalId: number;
    encounterId: number;
    userId: number;
    level: TriageLevel;
    chiefComplaint: string;
    vitals: {
      temperature?: number;
      heartRate?: number;
      respRate?: number;
      bpSystolic?: number;
      bpDiastolic?: number;
      o2Sat?: number;
      painScore?: number;
    };
    notes?: string;
  }) {
    const {
      hospitalId,
      encounterId,
      userId,
      level,
      chiefComplaint,
      vitals,
      notes,
    } = data;

    const { assessment, vitalSign, patientId } = await this.prisma.$transaction(
      async (tx) => {
        const encounter = await tx.encounter.findFirst({
          where: { id: encounterId, hospitalId, isDeleted: false },
          select: { id: true, patientId: true, status: true, type: true },
        });
        if (!encounter) {
          throw new NotFoundException('الحالة غير موجودة في هذه المنشأة');
        }
        if (encounter.type !== EncounterType.ER) {
          throw new BadRequestException('تقييم الفرز مخصص لحالات الطوارئ فقط');
        }
        if (encounter.status !== EncounterStatus.OPEN) {
          throw new BadRequestException(
            'لا يمكن تسجيل فرز لحالة مغلقة أو ملغاة',
          );
        }

        // 1. إنشاء سجل التقييم
        const createdAssessment = await tx.triageAssessment.create({
          data: {
            hospitalId,
            encounterId,
            assessedById: userId,
            level,
            chiefComplaint,
            temperature: vitals.temperature,
            heartRate: vitals.heartRate,
            respRate: vitals.respRate,
            bpSystolic: vitals.bpSystolic,
            bpDiastolic: vitals.bpDiastolic,
            o2Sat: vitals.o2Sat,
            painScore: vitals.painScore,
            notes,
          },
        });

        // 2. تحديث الحالة الرئيسية (Encounter) بآخر مستوى فرز
        await tx.encounter.update({
          where: { id: encounterId },
          data: {
            triageLevel: level,
            chiefComplaint: chiefComplaint, // تحديث الشكوى الرئيسية أيضاً
          },
        });

        // 3. إنشاء سجل علامات حيوية VitalSign ليبقى في ملف المريض ويطلق تنبيهات EWS
        const createdVital = await tx.vitalSign.create({
          data: {
            encounterId,
            createdById: userId,
            temperature: vitals.temperature,
            pulse: vitals.heartRate,
            respRate: vitals.respRate,
            bpSystolic: vitals.bpSystolic,
            bpDiastolic: vitals.bpDiastolic,
            o2Sat: vitals.o2Sat,
            note: `Triage Assessment (${level})`,
          },
        });

        return {
          assessment: createdAssessment,
          vitalSign: createdVital,
          patientId: encounter.patientId,
        };
      },
    );

    if (this.eventEmitter) {
      const event: VitalsRecordedEvent = {
        vitalSignId: vitalSign.id,
        hospitalId,
        encounterId,
        patientId,
        vitals: {
          temperature: vitals.temperature,
          bpSystolic: vitals.bpSystolic,
          bpDiastolic: vitals.bpDiastolic,
          pulse: vitals.heartRate,
          respRate: vitals.respRate,
          o2Sat: vitals.o2Sat,
        },
        recordedAt: vitalSign.createdAt,
      };
      this.eventEmitter.emit('vitals.recorded', event);
    }

    return assessment;
  }
  // اقتراح مستوى الفرز بناءً على العلامات الحيوية (Smart Logic)
  suggestTriageLevel(vitals: {
    heartRate?: number;
    respRate?: number;
    o2Sat?: number;
    painScore?: number;
    consciousness?: string; // Alert, Voice, Pain, Unresponsive (AVPU)
  }): TriageLevel {
    // 1. Level 1: Resuscitation (أحمر) - خطر فوري على الحياة
    if (
      (vitals.o2Sat && vitals.o2Sat < 90) ||
      (vitals.heartRate && vitals.heartRate > 140) ||
      (vitals.respRate && vitals.respRate > 30) ||
      vitals.consciousness === 'Unresponsive'
    ) {
      return 'RESUSCITATION';
    }

    // 2. Level 2: Emergent (برتقالي) - حالة طارئة جداً
    if (
      (vitals.o2Sat && vitals.o2Sat < 95) ||
      (vitals.heartRate && vitals.heartRate > 120) ||
      (vitals.painScore && vitals.painScore >= 7) ||
      vitals.consciousness === 'Pain'
    ) {
      return 'EMERGENT';
    }

    // 3. Level 3: Urgent (أصفر) - مستقرة حالياً لكن تحتاج رعاية
    if (
      (vitals.heartRate && vitals.heartRate > 100) ||
      (vitals.painScore && vitals.painScore >= 4)
    ) {
      return 'URGENT';
    }

    // 4. Level 4: Less Urgent (أخضر)
    return 'LESS_URGENT';
  }
}
