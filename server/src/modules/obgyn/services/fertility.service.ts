import { obPrices } from '../utils/ob-services';
import { validateFollicleEntry } from '../dto/follicle-monitoring.dto';
import { witnessAssignment } from '../../../auth/ob-witness';
import { checkConsent } from './ob-consent';
import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  ChargeSource,
  CycleType,
  EmbryoStatus,
  EncounterStatus,
  EncounterType,
  FertilityCaseStatus,
  Gender,
  InfertilityType,
  PregnancyResult,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

import { BillingService } from '../../../billing/billing.service';
import { Money } from '../../../common/utils/money.util';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import {
  aggregateLabKpis,
  computeIvfCycleKpis,
  evaluateCryoExpiryStatus,
  evaluateOhssRisk,
  extractPeakE2FromFollicleLog,
} from '../utils/fertility-ivf.util';
import {
  CreateFertilityCaseDto,
  CreateIVFCycleDto,
  UpdateIVFCycleDto,
  CreateEmbryoDto,
  CreateFertilityMedicationDto,
  CreateSemenAnalysisDto,
  CreateAndrologyVisitDto,
  CreateCryoTankDto,
  CreateCryoCanisterDto,
  RenewCryoStorageDto,
  VerifyCryoWitnessEventDto,
  CreateHormoneTestDto,
  CreateAndrologySurgeryDto,
  CreateAndrologyMedicationDto,
  CreateAndrologyInvestigationDto,
} from '../dto/fertility.dto';

@Injectable()
export class FertilityService {
  constructor(
    private prisma: PrismaService,

    private billingService: BillingService,
  ) {}

  async getSignedConsentsForPatient(hospitalId: number, patientId: number) {
    return this.prisma.consentForm.findMany({
      where: {
        hospitalId,
        patientId,
        isDeleted: false,
        status: 'SIGNED',
        usedAt: null,
        OR: [{ validUntil: null }, { validUntil: { gt: new Date() } }],
      },
      select: {
        id: true,
        encounterId: true,
        formType: true,
        title: true,
        signedAt: true,
        signedByRef: true,
      },
      orderBy: { signedAt: 'desc' },
      take: 30,
    });
  }

  async getLabKpisSummary(hospitalId: number) {
    const cycles = await this.prisma.iVFCycle.findMany({
      where: { fertilityCase: { hospitalId } },
      select: {
        eggsRetrieved: true,
        eggsMatureMII: true,
        eggsInjected: true,
        eggsFertilized2PN: true,
        embryosDay5: true,
        embryosTransferred: true,
        embryosFrozen: true,
        pregnancyResult: true,
        clinicalPregnancyConfirmed: true,
        ohssRiskLevel: true,
      },
    });
    return aggregateLabKpis(cycles);
  }

  private async assertDistinctWitness(
    hospitalId: number,
    performerUserId: number,
    witnessUserId: number,
  ) {
    if (witnessUserId === performerUserId) {
      throw new BadRequestException(
        'يجب أن يكون الشاهد الثاني موظفًا مختلفًا عن المنفّذ (رقابة 4 عيون).',
      );
    }
    const witness = await this.prisma.user.findFirst({
      where: {
        id: witnessUserId,
        userRoles: witnessAssignment,
        hospitalId,
        isActive: true,
        isDeleted: false,
      },
      select: { id: true, fullName: true },
    });
    if (!witness) {
      throw new NotFoundException(
        'الشاهد الثاني غير موجود أو غير نشط في هذه المؤسسة.',
      );
    }
    return witness;
  }

  async listDistinctWitnessCandidates(
    hospitalId: number,
    excludeUserId: number,
  ) {
    return this.prisma.user.findMany({
      where: {
        hospitalId,
        isActive: true,
        isDeleted: false,
        id: { not: excludeUserId },
        userRoles: witnessAssignment,
      },
      select: { id: true, fullName: true, username: true },
      orderBy: { fullName: 'asc' },
      take: 200,
    });
  }

  private async assertHospitalPatientGender(
    hospitalId: number,
    patientId: number,
    expectedGender: Gender,
    notFoundMsg: string,
    wrongGenderMsg: string,
  ) {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      select: { id: true, gender: true, fullName: true, mrn: true },
    });
    if (!patient) {
      throw new NotFoundException(notFoundMsg);
    }
    if (patient.gender !== expectedGender) {
      throw new BadRequestException(wrongGenderMsg);
    }
    return patient;
  }

  private async assertHospitalLinks(
    hospitalId: number,
    links: {
      fertilityCaseId?: number | null;
      encounterId?: number | null;
      ivfCycleId?: number | null;
    },
  ) {
    if (links.fertilityCaseId) {
      const fc = await this.prisma.fertilityCase.findFirst({
        where: { id: links.fertilityCaseId, hospitalId },
        select: { id: true },
      });
      if (!fc) {
        throw new NotFoundException('ملف العقم غير موجود في هذه المؤسسة.');
      }
    }
    if (links.encounterId) {
      const enc = await this.prisma.encounter.findFirst({
        where: { id: links.encounterId, hospitalId, isDeleted: false },
        select: { id: true },
      });
      if (!enc) {
        throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة.');
      }
    }
    if (links.ivfCycleId) {
      const cyc = await this.prisma.iVFCycle.findFirst({
        where: {
          id: links.ivfCycleId,
          fertilityCase: { hospitalId },
        },
        select: { id: true },
      });
      if (!cyc) {
        throw new NotFoundException(
          'دورة الحقن المجهري غير موجودة في هذه المؤسسة.',
        );
      }
    }
  }

  // ===================== Fertility Case (Couple-Centric) =====================

  async createCase(hospitalId: number, dto: CreateFertilityCaseDto) {
    // Validate female patient (must exist in hospital and be FEMALE)
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.femalePatientId,
      Gender.FEMALE,
      'المريضة (الزوجة) غير موجودة.',
      'حقل الزوجة في ملف العقم مخصّص للمريضات الإناث فقط.',
    );

    // Validate male patient if provided (must exist in hospital, be MALE, and differ from wife)
    if (dto.malePatientId) {
      if (dto.malePatientId === dto.femalePatientId) {
        throw new BadRequestException(
          'لا يمكن تسجيل نفس المريض كزوج وزوجة في ملف العقم.',
        );
      }
      await this.assertHospitalPatientGender(
        hospitalId,
        dto.malePatientId,
        Gender.MALE,
        'المريض (الزوج) غير موجود.',
        'حقل الزوج في ملف العقم مخصّص للمرضى الذكور فقط.',
      );
    }

    return this.prisma.fertilityCase.create({
      data: {
        hospitalId,
        femalePatientId: dto.femalePatientId,
        malePatientId: dto.malePatientId,
        infertilityType:
          (dto.infertilityType as InfertilityType) ??
          InfertilityType.UNEXPLAINED,
        diagnosis: dto.diagnosis,
        durationYears: dto.durationYears,
        previousTreatments: dto.previousTreatments,
        amhLevel: dto.amhLevel,
        fshLevel: dto.fshLevel,
        lhLevel: dto.lhLevel,
        notes: dto.notes,
      },
      include: {
        femalePatient: { select: { id: true, fullName: true, mrn: true } },
        malePatient: { select: { id: true, fullName: true, mrn: true } },
      },
    });
  }

  async findCasesByPatient(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('المريض غير موجود في هذه المؤسسة.');
    }
    return this.prisma.fertilityCase.findMany({
      where: {
        hospitalId,
        OR: [{ femalePatientId: patientId }, { malePatientId: patientId }],
      },
      include: {
        femalePatient: { select: { id: true, fullName: true, mrn: true } },
        malePatient: { select: { id: true, fullName: true, mrn: true } },
        _count: { select: { cycles: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findCase(hospitalId: number, id: number) {
    const fc = await this.prisma.fertilityCase.findUnique({
      where: { id },
      include: {
        hospital: {
          select: {
            displayNameAr: true,
            nameAr: true,
            nameEn: true,
            addressLine1Ar: true,
            city: true,
            phone: true,
          },
        },
        femalePatient: {
          select: {
            id: true,
            fullName: true,
            mrn: true,
            dateOfBirth: true,
            gender: true,
          },
        },
        malePatient: {
          select: {
            id: true,
            fullName: true,
            mrn: true,
            dateOfBirth: true,
            gender: true,
          },
        },
        cycles: {
          include: {
            embryos: { orderBy: { embryoNumber: 'asc' } },
            medications: { orderBy: { startDate: 'asc' } },
            cryoItems: true,
          },
          orderBy: { cycleNumber: 'desc' },
        },
        semenAnalyses: { orderBy: { sampleDate: 'desc' } },
        andrologyVisits: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!fc || fc.hospitalId !== hospitalId) {
      throw new NotFoundException('ملف العقم غير موجود.');
    }
    return {
      ...fc,
      cycles: fc.cycles.map((c) => ({
        ...c,
        kpis: computeIvfCycleKpis({
          eggsRetrieved: c.eggsRetrieved,
          eggsMatureMII: c.eggsMatureMII,
          eggsInjected: c.eggsInjected,
          eggsFertilized2PN: c.eggsFertilized2PN,
          embryosDay5: c.embryosDay5,
        }),
      })),
    };
  }

  async findActiveCases(hospitalId: number) {
    return this.prisma.fertilityCase.findMany({
      where: { hospitalId, status: 'ACTIVE' },
      include: {
        femalePatient: { select: { id: true, fullName: true, mrn: true } },
        malePatient: { select: { id: true, fullName: true, mrn: true } },
        _count: { select: { cycles: true, semenAnalyses: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async updateCaseStatus(hospitalId: number, id: number, status: string) {
    const fc = await this.prisma.fertilityCase.findUnique({ where: { id } });
    if (!fc || fc.hospitalId !== hospitalId) {
      throw new NotFoundException('ملف العقم غير موجود.');
    }
    return this.prisma.fertilityCase.update({
      where: { id },
      data: { status: status as FertilityCaseStatus },
    });
  }

  async linkMalePatient(
    hospitalId: number,
    caseId: number,
    malePatientId: number,
  ) {
    const fc = await this.prisma.fertilityCase.findUnique({
      where: { id: caseId },
    });
    if (!fc || fc.hospitalId !== hospitalId) {
      throw new NotFoundException('ملف العقم غير موجود.');
    }
    if (malePatientId === fc.femalePatientId) {
      throw new BadRequestException(
        'لا يمكن تسجيل نفس المريض كزوج وزوجة في ملف العقم.',
      );
    }
    await this.assertHospitalPatientGender(
      hospitalId,
      malePatientId,
      Gender.MALE,
      'المريض (الزوج) غير موجود.',
      'حقل الزوج في ملف العقم مخصّص للمرضى الذكور فقط.',
    );
    return this.prisma.fertilityCase.update({
      where: { id: caseId },
      data: { malePatientId },
      include: {
        femalePatient: { select: { id: true, fullName: true, mrn: true } },
        malePatient: { select: { id: true, fullName: true, mrn: true } },
      },
    });
  }

  // ===================== IVF Cycle =====================

  async createCycle(
    hospitalId: number,
    dto: CreateIVFCycleDto,
    userId: number,
  ) {
    const fc = await this.prisma.fertilityCase.findUnique({
      where: { id: dto.fertilityCaseId },
    });
    if (!fc || fc.hospitalId !== hospitalId) {
      throw new NotFoundException('ملف العقم غير موجود.');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "FertilityCase" WHERE id=${fc.id} FOR UPDATE`;
      await checkConsent(
        tx,
        hospitalId,
        fc.femalePatientId,
        'IVF',
        dto.consentFormId,
      );
      const lastCycle = await tx.iVFCycle.findFirst({
        where: { fertilityCaseId: fc.id },
        orderBy: { cycleNumber: 'desc' },
      });
      const created = await tx.iVFCycle.create({
        data: {
          fertilityCaseId: dto.fertilityCaseId,
          cycleNumber: (lastCycle?.cycleNumber ?? 0) + 1,
          cycleType: (dto.cycleType as CycleType) ?? CycleType.ICSI,
          protocol: dto.protocol,
          startDate: dto.startDate ? new Date(dto.startDate) : undefined,
          notes: dto.notes,
          consentFormId: dto.consentFormId ?? null,
        },
      });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'IVF_CYCLE_CREATED',
        entity: 'IVFCycle',
        entityId: created.id,
        details: { consentFormId: dto.consentFormId, caseId: fc.id },
      });
      return created;
    });
  }

  async updateCycle(
    hospitalId: number,
    cycleId: number,
    dto: UpdateIVFCycleDto,
    userId?: number,
  ) {
    const cycle = await this.prisma.iVFCycle.findUnique({
      where: { id: cycleId },
      include: {
        fertilityCase: {
          include: { femalePatient: { select: { fullName: true, mrn: true } } },
        },
      },
    });
    if (!cycle || cycle.fertilityCase.hospitalId !== hospitalId) {
      throw new NotFoundException('الدورة غير موجودة.');
    }

    const {
      pregnancyResult,
      eggRetrievalDate,
      transferDate,
      betaHCGDate,
      triggerDate,
      follicleMonitoringJson,
      ohssRiskLevel,
      monitoringVersion,
      consentFormId,
      ...rest
    } = dto;

    if (consentFormId !== undefined || ohssRiskLevel !== undefined)
      throw new BadRequestException(
        'لا يمكن تعديل الموافقة أو تجاوز نتيجة تقييم الخطر',
      );
    const saved = cycle.follicleMonitoringJson as {
      entries?: unknown[];
    } | null;
    let merged = cycle.follicleMonitoringJson;
    if (follicleMonitoringJson !== undefined) {
      if (
        !follicleMonitoringJson ||
        typeof follicleMonitoringJson !== 'object' ||
        Array.isArray(follicleMonitoringJson) ||
        !Number.isInteger(monitoringVersion) ||
        !Object.keys(follicleMonitoringJson).length ||
        Object.keys(follicleMonitoringJson).some(
          (key) => !['entries', 'peakE2PgMl'].includes(key),
        )
      )
        throw new BadRequestException(
          'صيغة سجل المتابعة أو رقم النسخة غير صالح',
        );
      if (monitoringVersion !== cycle.monitoringVersion)
        throw new ConflictException('تغير سجل المتابعة، أعد التحميل');
      const { entries, peakE2PgMl } = follicleMonitoringJson;
      const old = saved?.entries ?? [];
      if (entries !== undefined) {
        if (!Array.isArray(entries) || entries.length <= old.length)
          throw new BadRequestException('لا يمكن حذف قراءات سابقة');
        const days = new Set<number>();
        for (const entry of entries as unknown[]) {
          validateFollicleEntry(entry);
          if (days.has(entry.day)) throw new BadRequestException('يوم مكرر');
          days.add(entry.day);
        }
        const normalize = (v: unknown) =>
          JSON.stringify(Object.entries(v as Record<string, unknown>).sort());
        if (
          old.some(
            (x) =>
              !(entries as unknown[]).some(
                (y) => normalize(x) === normalize(y),
              ),
          )
        )
          throw new BadRequestException('تم تغيير قراءة سابقة');
      }
      if (
        peakE2PgMl !== undefined &&
        (typeof peakE2PgMl !== 'number' ||
          !Number.isFinite(peakE2PgMl) ||
          peakE2PgMl < 0)
      )
        throw new BadRequestException('قيمة E2 غير صحيحة');
      const prior = extractPeakE2FromFollicleLog(saved);
      const peak = Math.max(
        prior ?? 0,
        extractPeakE2FromFollicleLog(follicleMonitoringJson) ?? 0,
      );
      merged = {
        entries: (entries ?? old) as Prisma.JsonArray,
        peakE2PgMl: peak,
      };
    }
    for (const name of [
      'eggsRetrieved',
      'eggsMatureMII',
      'eggsInjected',
      'eggsFertilized2PN',
      'embryosDay5',
      'embryosFrozen',
      'embryosTransferred',
    ] as const) {
      const value = dto[name];
      if (value !== undefined && (value === null || value < 0))
        throw new BadRequestException('قيم المختبر يجب أن تكون غير سالبة');
    }
    const effectiveEggs = dto.eggsRetrieved ?? cycle.eggsRetrieved;
    const peakE2 = extractPeakE2FromFollicleLog(merged);
    const ohssEval = evaluateOhssRisk({
      eggsRetrieved: effectiveEggs,
      peakE2PgMl: peakE2,
    });
    const effectiveOhssRisk = ohssEval.riskLevel;

    const data: Prisma.IVFCycleUpdateManyMutationInput = {
      ...rest,
      ohssRiskLevel: effectiveOhssRisk,
      ...(follicleMonitoringJson !== undefined
        ? {
            follicleMonitoringJson: merged as Prisma.InputJsonValue,
            monitoringVersion: { increment: 1 },
          }
        : {}),
      ...(pregnancyResult !== undefined
        ? { pregnancyResult: pregnancyResult as PregnancyResult }
        : {}),
      ...(eggRetrievalDate
        ? { eggRetrievalDate: new Date(eggRetrievalDate) }
        : {}),
      ...(triggerDate ? { triggerDate: new Date(triggerDate) } : {}),
      ...(transferDate ? { transferDate: new Date(transferDate) } : {}),
      ...(betaHCGDate ? { betaHCGDate: new Date(betaHCGDate) } : {}),
    };

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.iVFCycle.updateMany({
        where: {
          id: cycleId,
          monitoringVersion: cycle.monitoringVersion,
          fertilityCase: { hospitalId },
        },
        data,
      });
      if (!changed.count)
        throw new ConflictException('تغير سجل الدورة، أعد التحميل');
      const row = await tx.iVFCycle.findUniqueOrThrow({
        where: { id: cycleId },
        include: {
          embryos: { orderBy: { embryoNumber: 'asc' } },
          medications: { orderBy: { startDate: 'asc' } },
          cryoItems: true,
        },
      });
      if (follicleMonitoringJson !== undefined)
        await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId: userId ?? null,
          entity: 'IVFCycle',
          entityId: cycleId,
          action: 'IVF_MONITORING_UPDATED',
          details: {
            monitoringVersion: row.monitoringVersion,
            peakE2,
            entries: (merged as { entries: unknown[] }).entries.length,
          },
        });
      if (effectiveOhssRisk === 'HIGH') {
        if (userId)
          await tx.notification.create({
            data: {
              hospitalId,
              userId,
              title: 'مراجعة عاجلة لخطر OHSS',
              message: 'يلزم تقييم دورة الإخصاب رقم ' + cycle.cycleNumber,
              link: '/obgyn/fertility?caseId=' + cycle.fertilityCaseId,
            },
          });
        committedAudit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId: userId ?? null,
          action: 'IVF_HIGH_OHSS_RISK_ALERT',
          entity: 'IVFCycle',
          entityId: cycleId,
          details: {
            fertilityCaseId: cycle.fertilityCaseId,
            eggsRetrieved: effectiveEggs ?? null,
            peakE2PgMl: peakE2,
            ohssRiskLevel: effectiveOhssRisk,
          },
        });
      }
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    return {
      ...updated,
      kpis: computeIvfCycleKpis({
        eggsRetrieved: updated.eggsRetrieved,
        eggsMatureMII: updated.eggsMatureMII,
        eggsInjected: updated.eggsInjected,
        eggsFertilized2PN: updated.eggsFertilized2PN,
        embryosDay5: updated.embryosDay5,
      }),
      ohssEvaluation: ohssEval,
    };
  }

  async getCycle(hospitalId: number, cycleId: number) {
    const cycle = await this.prisma.iVFCycle.findUnique({
      where: { id: cycleId },
      include: {
        fertilityCase: {
          include: {
            hospital: {
              select: {
                displayNameAr: true,
                nameAr: true,
                nameEn: true,
                addressLine1Ar: true,
                city: true,
                phone: true,
              },
            },
            femalePatient: { select: { fullName: true, mrn: true } },
            malePatient: { select: { fullName: true, mrn: true } },
          },
        },
        embryos: { orderBy: { embryoNumber: 'asc' } },
        medications: { orderBy: { startDate: 'asc' } },
        cryoItems: true,
      },
    });
    if (!cycle || cycle.fertilityCase.hospitalId !== hospitalId) {
      throw new NotFoundException('الدورة غير موجودة.');
    }
    return {
      ...cycle,
      kpis: computeIvfCycleKpis({
        eggsRetrieved: cycle.eggsRetrieved,
        eggsMatureMII: cycle.eggsMatureMII,
        eggsInjected: cycle.eggsInjected,
        eggsFertilized2PN: cycle.eggsFertilized2PN,
        embryosDay5: cycle.embryosDay5,
      }),
    };
  }

  // ===================== Embryos =====================

  async addEmbryo(hospitalId: number, dto: CreateEmbryoDto) {
    const cycle = await this.prisma.iVFCycle.findUnique({
      where: { id: dto.ivfCycleId },
      include: { fertilityCase: true },
    });
    if (!cycle || cycle.fertilityCase.hospitalId !== hospitalId) {
      throw new NotFoundException('الدورة غير موجودة.');
    }

    return this.prisma.embryoRecord.create({
      data: {
        ivfCycleId: dto.ivfCycleId,
        embryoNumber: dto.embryoNumber,
        day: dto.day,
        grade: dto.grade,
        gardnerGrade: dto.gardnerGrade,
        pgtResult: dto.pgtResult,
        biopsyDone: dto.biopsyDone ?? false,
        cryoItemId: dto.cryoItemId,
        fragmentation: dto.fragmentation,
        status: (dto.status as EmbryoStatus) ?? EmbryoStatus.DEVELOPING,
        notes: dto.notes,
      },
    });
  }

  async updateEmbryoStatus(
    hospitalId: number,
    embryoId: number,
    status: string,
    userId?: number,
  ) {
    const embryo = await this.prisma.embryoRecord.findUnique({
      where: { id: embryoId },
      include: { ivfCycle: { include: { fertilityCase: true } } },
    });
    if (!embryo || embryo.ivfCycle.fertilityCase.hospitalId !== hospitalId) {
      throw new NotFoundException('سجل الجنين غير موجود.');
    }

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.embryoRecord.update({
        where: { id: embryoId },
        data: { status: status as EmbryoStatus },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: userId ?? null,
        action: 'UPDATE_EMBRYO_STATUS',
        entity: 'EmbryoRecord',
        entityId: embryoId,
        details: {
          ivfCycleId: embryo.ivfCycleId,
          previousStatus: embryo.status,
          newStatus: status,
        },
      });
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
  }

  // ===================== Medications =====================

  async addMedication(hospitalId: number, dto: CreateFertilityMedicationDto) {
    const cycle = await this.prisma.iVFCycle.findUnique({
      where: { id: dto.ivfCycleId },
      include: { fertilityCase: true },
    });
    if (!cycle || cycle.fertilityCase.hospitalId !== hospitalId) {
      throw new NotFoundException('الدورة غير موجودة.');
    }

    return this.prisma.fertilityMedication.create({
      data: {
        ivfCycleId: dto.ivfCycleId,
        medicationName: dto.medicationName,
        dose: dto.dose,
        route: dto.route,
        startDate: new Date(dto.startDate),
        endDate: dto.endDate ? new Date(dto.endDate) : undefined,
        durationDays: dto.durationDays,
        notes: dto.notes,
      },
    });
  }

  // ===================== Semen Analysis (أمراض الذكورة) =====================

  private calculateWHOClassification(
    dto: CreateSemenAnalysisDto,
  ): string | null {
    if (!dto.countMilPerMl) return null;

    const count = dto.countMilPerMl;
    const motilityPR = dto.progressivePR ?? 0;
    const morphologyNormal = dto.normalForms ?? 0;

    if (count === 0) return 'AZOOSPERMIA';

    const isOligo = count < 16;
    const isAstheno = motilityPR < 30;
    const isTerato = morphologyNormal < 4;

    if (isOligo && isAstheno && isTerato)
      return 'OAT (Oligoasthenoteratozoospermia)';
    if (isOligo && isAstheno) return 'Oligoasthenozoospermia';
    if (isOligo && isTerato) return 'Oligoteratozoospermia';
    if (isAstheno && isTerato) return 'Asthenoteratozoospermia';
    if (isOligo) return 'Oligozoospermia';
    if (isAstheno) return 'Asthenozoospermia';
    if (isTerato) return 'Teratozoospermia';

    return 'NORMOZOOSPERMIA';
  }

  async createSemenAnalysis(hospitalId: number, dto: CreateSemenAnalysisDto) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'تحليل السائل المنوي مخصّص للمرضى الذكور فقط.',
    );
    await this.assertHospitalLinks(hospitalId, {
      fertilityCaseId: dto.fertilityCaseId,
    });

    const totalMotility =
      (dto.progressivePR || 0) + (dto.nonProgressiveNP || 0);
    const autoClassification = this.calculateWHOClassification(dto);

    return this.prisma.semenAnalysis.create({
      data: {
        patientId: dto.patientId,
        fertilityCaseId: dto.fertilityCaseId,
        sampleDate: dto.sampleDate ? new Date(dto.sampleDate) : new Date(),
        abstinenceDays: dto.abstinenceDays,
        collectionMethod: dto.collectionMethod,
        collectionTime: dto.collectionTime
          ? new Date(dto.collectionTime)
          : null,
        analysisTime: dto.analysisTime ? new Date(dto.analysisTime) : null,
        volumeMl: dto.volumeMl,
        ph: dto.ph,
        appearance: dto.appearance,
        color: dto.color,
        viscosity: dto.viscosity,
        liquefaction: dto.liquefaction,
        liquefactionMinutes: dto.liquefactionMinutes,
        countMilPerMl: dto.countMilPerMl,
        totalCountMil: dto.totalCountMil,
        progressivePR: dto.progressivePR,
        nonProgressiveNP: dto.nonProgressiveNP,
        immotileIM: dto.immotileIM,
        totalMotility: totalMotility > 0 ? totalMotility : undefined,
        normalForms: dto.normalForms,
        headDefects: dto.headDefects,
        midpieceDefects: dto.midpieceDefects,
        tailDefects: dto.tailDefects,
        vitality: dto.vitality,
        wbcCount: dto.wbcCount,
        roundCells: dto.roundCells,
        agglutination: dto.agglutination,
        marTestIgG: dto.marTestIgG,
        marTestIgA: dto.marTestIgA,
        dnaFragmentation: dto.dnaFragmentation,
        dfiMethod: dto.dfiMethod,
        conclusion: dto.conclusion,
        doctorNotes: dto.doctorNotes,
        autoClassification,
      },
      include: {
        patient: { select: { id: true, fullName: true, mrn: true } },
      },
    });
  }

  async getSemenAnalyses(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.semenAnalysis.findMany({
      where: { patientId },
      orderBy: { sampleDate: 'desc' },
    });
  }

  // ===================== Andrology Visit =====================

  async createAndrologyVisit(hospitalId: number, dto: CreateAndrologyVisitDto) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'زيارة أمراض الذكورة مخصّصة للمرضى الذكور فقط.',
    );
    await this.assertHospitalLinks(hospitalId, {
      fertilityCaseId: dto.fertilityCaseId,
      encounterId: dto.encounterId,
    });

    return this.prisma.andrologyVisit.create({
      data: {
        patientId: dto.patientId,
        encounterId: dto.encounterId,
        fertilityCaseId: dto.fertilityCaseId,
        chiefComplaint: dto.chiefComplaint,
        infertilityMonths: dto.infertilityMonths,
        previousPregnancies: dto.previousPregnancies,
        coitalFrequency: dto.coitalFrequency,
        erectileDisfunc: dto.erectileDisfunc ?? false,
        ejaculatoryDisfunc: dto.ejaculatoryDisfunc ?? false,
        retrogradeEjac: dto.retrogradeEjac ?? false,
        libidoLevel: dto.libidoLevel,
        prematureEjac: dto.prematureEjac ?? false,
        smokingHabit: dto.smokingHabit,
        alcoholUse: dto.alcoholUse,
        occupationalExposure: dto.occupationalExposure,
        bmi: dto.bmi,
        cryptorchidismHistory: dto.cryptorchidismHistory ?? false,
        orchitisHistory: dto.orchitisHistory ?? false,
        inguinalSurgery: dto.inguinalSurgery ?? false,
        chemotherapy: dto.chemotherapy ?? false,
        radiationExposure: dto.radiationExposure ?? false,
        currentMedications: dto.currentMedications,
        surgicalHistory: dto.surgicalHistory,
        medicalConditions: dto.medicalConditions,
        varicoceleGrade: dto.varicoceleGrade,
        varicoceleRight: dto.varicoceleRight,
        varicoceleLeft: dto.varicoceleLeft,
        testicularVolR: dto.testicularVolR,
        testicularVolL: dto.testicularVolL,
        testisConsistency: dto.testisConsistency,
        epididymalFindings: dto.epididymalFindings,
        vasPresence: dto.vasPresence,
        penileExam: dto.penileExam,
        gynecomastia: dto.gynecomastia ?? false,
        bodyHairPattern: dto.bodyHairPattern,
        fshLevel: dto.fshLevel,
        lhLevel: dto.lhLevel,
        testosterone: dto.testosterone,
        prolactin: dto.prolactin,
        diagnosis: dto.diagnosis,
        treatmentPlan: dto.treatmentPlan,
        followUpDate: dto.followUpDate ? new Date(dto.followUpDate) : null,
        referralNotes: dto.referralNotes,
      },
      include: {
        patient: { select: { id: true, fullName: true, mrn: true } },
      },
    });
  }

  async getAndrologyVisits(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.andrologyVisit.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  // ===================== Hormone Tests =====================

  async createHormoneTest(hospitalId: number, dto: CreateHormoneTestDto) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'فحوصات هرمونات الذكورة مخصّصة للمرضى الذكور فقط.',
    );
    return this.prisma.hormoneTest.create({
      data: {
        patientId: dto.patientId,
        testDate: dto.testDate ? new Date(dto.testDate) : new Date(),
        fsh: dto.fsh,
        lh: dto.lh,
        totalTestosterone: dto.totalTestosterone,
        freeTestosterone: dto.freeTestosterone,
        estradiol: dto.estradiol,
        prolactin: dto.prolactin,
        tsh: dto.tsh,
        inhibinB: dto.inhibinB,
        shbg: dto.shbg,
        amhMale: dto.amhMale,
        notes: dto.notes,
      },
    });
  }

  async getHormoneTests(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.hormoneTest.findMany({
      where: { patientId },
      orderBy: { testDate: 'desc' },
    });
  }

  // ===================== Andrology Surgery =====================

  async createAndrologySurgery(
    hospitalId: number,
    dto: CreateAndrologySurgeryDto,
  ) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'جراحات الذكورة مخصّصة للمرضى الذكور فقط.',
    );
    await this.assertHospitalLinks(hospitalId, {
      encounterId: dto.encounterId,
    });
    return this.prisma.andrologySurgery.create({
      data: {
        patientId: dto.patientId,
        encounterId: dto.encounterId,
        surgeryDate: dto.surgeryDate ? new Date(dto.surgeryDate) : new Date(),
        procedure: dto.procedure,
        technique: dto.technique,
        surgeonName: dto.surgeonName,
        findings: dto.findings,
        outcome: dto.outcome,
        complications: dto.complications,
        spermRetrieved: dto.spermRetrieved ?? false,
        notes: dto.notes,
      },
    });
  }

  async getAndrologySurgeries(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.andrologySurgery.findMany({
      where: { patientId },
      orderBy: { surgeryDate: 'desc' },
    });
  }

  // ===================== Andrology Medication =====================

  async createAndrologyMedication(
    hospitalId: number,
    dto: CreateAndrologyMedicationDto,
  ) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'أدوية أمراض الذكورة مخصّصة للمرضى الذكور فقط.',
    );
    return this.prisma.andrologyMedication.create({
      data: {
        patientId: dto.patientId,
        medication: dto.medication,
        category: dto.category,
        dose: dto.dose,
        frequency: dto.frequency,
        startDate: dto.startDate ? new Date(dto.startDate) : new Date(),
        endDate: dto.endDate ? new Date(dto.endDate) : null,
        response: dto.response,
        sideEffects: dto.sideEffects,
        notes: dto.notes,
      },
    });
  }

  async getAndrologyMedications(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.andrologyMedication.findMany({
      where: { patientId },
      orderBy: { startDate: 'desc' },
    });
  }

  // ===================== Andrology Investigations =====================

  async createAndrologyInvestigation(
    hospitalId: number,
    dto: CreateAndrologyInvestigationDto,
  ) {
    await this.assertHospitalPatientGender(
      hospitalId,
      dto.patientId,
      Gender.MALE,
      'المريض غير موجود.',
      'استقصاءات أمراض الذكورة مخصّصة للمرضى الذكور فقط.',
    );
    return this.prisma.andrologyInvestigation.create({
      data: {
        patientId: dto.patientId,
        investigationDate: dto.investigationDate
          ? new Date(dto.investigationDate)
          : new Date(),
        type: dto.type,
        facilityName: dto.facilityName,
        findings: dto.findings,
        interpretation: dto.interpretation,
        normalRange: dto.normalRange,
        attachmentUrl: dto.attachmentUrl,
        notes: dto.notes,
      },
    });
  }

  async getAndrologyInvestigations(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient || patient.hospitalId !== hospitalId) {
      throw new NotFoundException('المريض غير موجود.');
    }
    return this.prisma.andrologyInvestigation.findMany({
      where: { patientId },
      orderBy: { investigationDate: 'desc' },
    });
  }

  // ===================== Cryo Bank =====================

  async createCryoTank(hospitalId: number, dto: CreateCryoTankDto) {
    return this.prisma.cryoTank.create({
      data: {
        hospitalId,
        code: dto.code,
        name: dto.name,
        location: dto.location,
      },
    });
  }

  async getCryoTanks(hospitalId: number) {
    const tanks = await this.prisma.cryoTank.findMany({
      where: { hospitalId },
      include: {
        canisters: {
          include: {
            _count: { select: { items: true } },
            items: {
              include: {
                patient: { select: { id: true, fullName: true, mrn: true } },
                frozenBy: { select: { id: true, fullName: true } },
                freezeWitness: { select: { id: true, fullName: true } },
                thawWitness: { select: { id: true, fullName: true } },
                discardWitness: { select: { id: true, fullName: true } },
              },
              orderBy: { freezeDate: 'desc' },
            },
          },
          orderBy: { code: 'asc' },
        },
      },
      orderBy: { code: 'asc' },
    });

    const now = new Date();
    return tanks.map((tank) => ({
      ...tank,
      canisters: tank.canisters.map((can) => ({
        ...can,
        items: can.items.map((item) => ({
          ...item,
          expiryInfo: evaluateCryoExpiryStatus(item.storageExpiresAt, now),
        })),
      })),
    }));
  }

  async addCryoCanister(hospitalId: number, dto: CreateCryoCanisterDto) {
    const tank = await this.prisma.cryoTank.findUnique({
      where: { id: dto.tankId },
    });
    if (!tank || tank.hospitalId !== hospitalId) {
      throw new NotFoundException('التانك غير موجود.');
    }
    return this.prisma.cryoCanister.create({
      data: { tankId: dto.tankId, code: dto.code },
    });
  }

  async getCryoItemsByPatient(hospitalId: number, patientId: number) {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('المريض غير موجود في هذه المؤسسة.');
    }
    const items = await this.prisma.cryoItem.findMany({
      where: {
        patientId,
        canister: { tank: { hospitalId } },
      },
      include: {
        canister: { include: { tank: { select: { code: true, name: true } } } },
        freezeWitness: { select: { id: true, fullName: true } },
        thawWitness: { select: { id: true, fullName: true } },
        discardWitness: { select: { id: true, fullName: true } },
      },
      orderBy: { freezeDate: 'desc' },
    });
    const now = new Date();
    return items.map((item) => ({
      ...item,
      expiryInfo: evaluateCryoExpiryStatus(item.storageExpiresAt, now),
    }));
  }

  async verifyCryoWitnessScan(
    hospitalId: number,
    itemId: number,
    dto: VerifyCryoWitnessEventDto,
    userId: number,
  ) {
    const item = await this.prisma.cryoItem.findUnique({
      where: { id: itemId },
      include: { canister: { include: { tank: true } } },
    });
    if (!item || item.canister.tank.hospitalId !== hospitalId) {
      throw new NotFoundException('العنصر المجمد غير موجود.');
    }
    await this.assertDistinctWitness(hospitalId, userId, dto.witnessUserId);
    const expectedBarcode = item.barcodeCode || `CRYO-${hospitalId}-${item.id}`;
    const mode = dto.verificationMode ?? 'BARCODE_SCAN';

    if (dto.scannedBarcode.trim() !== expectedBarcode) {
      const mismatchAudit = await this.prisma.$transaction((tx) =>
        appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          action: 'CRYO_WITNESS_MISMATCH_BLOCKED',
          entity: 'CryoItem',
          entityId: itemId,
          details: {
            expectedBarcode,
            scannedBarcode: dto.scannedBarcode.trim(),
            verificationMode: mode,
            hardwareReaderId: dto.hardwareReaderId ?? null,
            witnessUserId: dto.witnessUserId,
          },
        }),
      );
      publishCommittedCriticalAudit(mismatchAudit);
      throw new BadRequestException(
        'عدم تطابق باركود/RFID العيّنة — تم تسجيل محاولة خلط وإيقافها أمنيًا.',
      );
    }

    const okAudit = await this.prisma.$transaction(async (tx) => {
      // A device preflight cannot alter custody or authorize a transition.
      return appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CRYO_WITNESS_SCAN_VERIFIED',
        entity: 'CryoItem',
        entityId: itemId,
        details: {
          barcodeCode: expectedBarcode,
          verificationMode: mode,
          hardwareReaderId: dto.hardwareReaderId ?? null,
          witnessUserId: dto.witnessUserId,
        },
      });
    });
    publishCommittedCriticalAudit(okAudit);
    return {
      verified: true,
      custodyAuthorized: false,
      barcodeCode: expectedBarcode,
      verificationMode: mode,
      witnessUserId: dto.witnessUserId,
    };
  }

  async renewCryoStorage(
    hospitalId: number,
    itemId: number,
    dto: RenewCryoStorageDto,
    userId: number,
  ) {
    if (dto.generateInvoice === false)
      throw new BadRequestException('التجديد يتطلب فاتورة');
    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "CryoItem" WHERE id=${itemId} FOR UPDATE`;
        const item = await tx.cryoItem.findFirst({
          where: { id: itemId, canister: { tank: { hospitalId } } },
        });
        if (!item) throw new NotFoundException();
        const prior = await tx.cryoRenewal.findUnique({
          where: {
            hospitalId_requestId: { hospitalId, requestId: dto.requestId },
          },
        });
        if (prior) {
          if (prior.itemId !== itemId || prior.years !== dto.renewalYears)
            throw new ConflictException('طلب مختلف بنفس المرجع');
          return { row: item, invoice: null, audit: null, receipt: prior };
        }
        if (item.status !== 'FROZEN' || item.renewalCount !== dto.expectedCount)
          throw new ConflictException('تغيرت حالة العينة، حدّث الصفحة');
        const service = (await obPrices(tx, hospitalId)).find(
          (s) => s.code === 'CRYO_RENEWAL_YEARLY',
        );
        if (!service?.id || !service.price)
          throw new BadRequestException('اضبط سعر تجديد التخزين أولاً');
        const now = new Date();
        const expiresAt = new Date(
          Math.max(item.storageExpiresAt?.getTime() ?? 0, now.getTime()),
        );
        expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + dto.renewalYears);
        const amount = Money.toDbString(
          Money.roundDecimal(
            Money.decimal(service.price).mul(dto.renewalYears),
          ),
        );
        const enc = await tx.encounter.create({
          data: {
            hospitalId,
            patientId: item.patientId,
            type: EncounterType.OPD,
            status: EncounterStatus.OPEN,
            chiefComplaint: 'تجديد تخزين عينة #' + itemId,
          },
        });
        await tx.encounterCharge.create({
          data: {
            hospitalId,
            encounterId: enc.id,
            serviceItemId: service.id,
            quantity: dto.renewalYears,
            sourceType: ChargeSource.OTHER,
            unitPrice: Money.toUnitDbString(service.price),
            totalAmount: amount,
            performerId: userId,
          },
        });
        const invoice = await this.billingService.issueInTransaction(
          tx,
          enc.id,
          hospitalId,
          userId,
        );
        const receipt = await tx.cryoRenewal.create({
          data: {
            hospitalId,
            itemId,
            requestId: dto.requestId,
            years: dto.renewalYears,
            amount: invoice.totalAmount,
            expiresAt,
            invoiceId: invoice.id,
          },
        });
        const row = await tx.cryoItem.update({
          where: { id: itemId },
          data: {
            storageExpiresAt: expiresAt,
            renewalCount: { increment: 1 },
            lastRenewedAt: now,
            lastRenewedById: userId,
            lastRenewalInvoiceId: invoice.id,
            lastRenewalAmount: receipt.amount,
            consentReference: dto.consentReference,
          },
        });
        const audit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          action: 'CRYO_STORAGE_RENEWED',
          entity: 'CryoItem',
          entityId: itemId,
          details: {
            requestId: dto.requestId,
            invoiceId: invoice.id,
            amount: Money.toDbString(receipt.amount),
            expiresAt: expiresAt.toISOString(),
            renewalYears: dto.renewalYears,
          },
        });
        return { row, invoice, audit, receipt };
      },
      { timeout: 25000 },
    );
    if (result.audit) publishCommittedCriticalAudit(result.audit);
    if (result.invoice)
      this.billingService.publishIssued(result.invoice, hospitalId, userId);
    return {
      ...result.row,
      renewalInvoiceId: result.receipt.invoiceId,
      renewalAmount: Money.toDbString(result.receipt.amount),
      expiryInfo: evaluateCryoExpiryStatus(result.row.storageExpiresAt),
    };
  }

  async getExpiringCryoItems(hospitalId: number, withinDays = 60) {
    const now = new Date();
    const horizon = new Date(now.getTime() + withinDays * 86_400_000);
    const items = await this.prisma.cryoItem.findMany({
      where: {
        status: 'FROZEN',
        storageExpiresAt: { lte: horizon },
        canister: { tank: { hospitalId } },
      },
      include: {
        patient: { select: { id: true, fullName: true, mrn: true } },
        canister: { include: { tank: { select: { code: true, name: true } } } },
        freezeWitness: { select: { id: true, fullName: true } },
      },
      orderBy: { storageExpiresAt: 'asc' },
    });

    return items.map((item) => ({
      ...item,
      expiryInfo: evaluateCryoExpiryStatus(item.storageExpiresAt, now),
    }));
  }
}
