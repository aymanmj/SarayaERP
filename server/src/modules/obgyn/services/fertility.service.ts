import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import {
  ChargeSource,
  CryoItemType,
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
import { NotificationsService } from '../../../notifications/notifications.service';
import { BillingService } from '../../../billing/billing.service';
import { Money } from '../../../common/utils/money.util';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import {
  aggregateLabKpis,
  computeCryoWitnessHash,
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
  CreateCryoItemDto,
  ThawCryoItemDto,
  DiscardCryoItemDto,
  RenewCryoStorageDto,
  VerifyCryoWitnessEventDto,
  CreateHormoneTestDto,
  CreateAndrologySurgeryDto,
  CreateAndrologyMedicationDto,
  CreateAndrologyInvestigationDto,
} from '../dto/fertility.dto';

@Injectable()
export class FertilityService {
  private readonly logger = new Logger(FertilityService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private billingService: BillingService,
  ) {}

  private async assertSignedConsent(
    hospitalId: number,
    allowedPatientIds: number[],
    consentFormId: number,
  ) {
    const consent = await this.prisma.consentForm.findFirst({
      where: {
        id: consentFormId,
        hospitalId,
        isDeleted: false,
      },
      select: { id: true, status: true, patientId: true },
    });
    if (
      !consent ||
      consent.status !== 'SIGNED' ||
      !allowedPatientIds.includes(consent.patientId)
    ) {
      throw new BadRequestException(
        'يجب أن تكون الموافقة المستنيرة موقّعة (SIGNED) ومرتبطة بأحد الزوجين في المؤسسة.',
      );
    }
    return consent;
  }

  async getSignedConsentsForPatient(hospitalId: number, patientId: number) {
    return this.prisma.consentForm.findMany({
      where: {
        hospitalId,
        patientId,
        isDeleted: false,
        status: 'SIGNED',
      },
      select: {
        id: true,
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

  async createCycle(hospitalId: number, dto: CreateIVFCycleDto) {
    const fc = await this.prisma.fertilityCase.findUnique({
      where: { id: dto.fertilityCaseId },
    });
    if (!fc || fc.hospitalId !== hospitalId) {
      throw new NotFoundException('ملف العقم غير موجود.');
    }

    const lastCycle = await this.prisma.iVFCycle.findFirst({
      where: { fertilityCaseId: dto.fertilityCaseId },
      orderBy: { cycleNumber: 'desc' },
    });

    if (dto.consentFormId) {
      const allowed = [fc.femalePatientId];
      if (fc.malePatientId) allowed.push(fc.malePatientId);
      await this.assertSignedConsent(hospitalId, allowed, dto.consentFormId);
    }

    return this.prisma.iVFCycle.create({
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
      ...rest
    } = dto;

    if (dto.consentFormId) {
      const allowed = [cycle.fertilityCase.femalePatientId];
      if (cycle.fertilityCase.malePatientId) {
        allowed.push(cycle.fertilityCase.malePatientId);
      }
      await this.assertSignedConsent(hospitalId, allowed, dto.consentFormId);
    }

    const effectiveEggs = dto.eggsRetrieved ?? cycle.eggsRetrieved;
    const peakE2 = extractPeakE2FromFollicleLog(
      follicleMonitoringJson ?? cycle.follicleMonitoringJson,
    );
    const ohssEval = evaluateOhssRisk({
      eggsRetrieved: effectiveEggs,
      peakE2PgMl: peakE2,
    });
    const effectiveOhssRisk = ohssRiskLevel ?? ohssEval.riskLevel;

    const data: Prisma.IVFCycleUpdateInput = {
      ...rest,
      ohssRiskLevel: effectiveOhssRisk,
      ...(follicleMonitoringJson !== undefined
        ? {
            follicleMonitoringJson:
              follicleMonitoringJson as Prisma.InputJsonValue,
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
      const row = await tx.iVFCycle.update({
        where: { id: cycleId },
        data,
        include: {
          embryos: { orderBy: { embryoNumber: 'asc' } },
          medications: { orderBy: { startDate: 'asc' } },
          cryoItems: true,
        },
      });
      if (effectiveOhssRisk === 'HIGH') {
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

    if (effectiveOhssRisk === 'HIGH') {
      await this.notifications.notifyRoles(
        hospitalId,
        ['DOCTOR'],
        '🚨 تنبيه فرط تنشيط المبيض (OHSS مرتفع)',
        `المريضة ${cycle.fertilityCase.femalePatient?.fullName ?? ''} (دورة #${cycle.cycleNumber}): ${ohssEval.recommendationAr}`,
        `/obgyn/fertility?caseId=${cycle.fertilityCaseId}`,
      );
    }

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

  async addCryoItem(
    hospitalId: number,
    dto: CreateCryoItemDto,
    userId: number,
  ) {
    const canister = await this.prisma.cryoCanister.findUnique({
      where: { id: dto.canisterId },
      include: { tank: true },
    });
    if (!canister || canister.tank.hospitalId !== hospitalId) {
      throw new NotFoundException('الحاوية غير موجودة.');
    }

    const patient = await this.prisma.patient.findFirst({
      where: { id: dto.patientId, hospitalId, isDeleted: false },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('المريض غير موجود في هذه المؤسسة.');
    }
    await this.assertHospitalLinks(hospitalId, {
      ivfCycleId: dto.ivfCycleId,
    });
    await this.assertDistinctWitness(hospitalId, userId, dto.witnessUserId);
    if (dto.consentFormId) {
      await this.assertSignedConsent(
        hospitalId,
        [dto.patientId],
        dto.consentFormId,
      );
    }

    const freezeDate = dto.freezeDate ? new Date(dto.freezeDate) : new Date();
    const defaultExpiry = new Date(freezeDate);
    defaultExpiry.setUTCFullYear(defaultExpiry.getUTCFullYear() + 1);
    const storageExpiresAt = dto.storageExpiresAt
      ? new Date(dto.storageExpiresAt)
      : defaultExpiry;
    const timestampIso = new Date().toISOString();

    let committedAudit: Record<string, unknown> | null = null;
    const item = await this.prisma.$transaction(async (tx) => {
      const created = await tx.cryoItem.create({
        data: {
          canisterId: dto.canisterId,
          patientId: dto.patientId,
          itemType: dto.itemType as CryoItemType,
          freezeDate,
          storageExpiresAt,
          caneCode: dto.caneCode,
          gobletColor: dto.gobletColor,
          visotubeColor: dto.visotubeColor,
          strawCount: dto.strawCount ?? 1,
          description: dto.description,
          ivfCycleId: dto.ivfCycleId,
          frozenById: userId,
          freezeWitnessId: dto.witnessUserId,
          consentReference: dto.consentReference,
          consentFormId: dto.consentFormId ?? null,
          witnessVerificationMode:
            dto.witnessVerificationMode ?? 'MANUAL_4_EYES',
        },
        include: {
          patient: { select: { id: true, fullName: true, mrn: true } },
          canister: {
            include: { tank: { select: { code: true, name: true } } },
          },
          freezeWitness: { select: { id: true, fullName: true } },
        },
      });
      const barcodeCode = `CRYO-${hospitalId}-${created.id}`;
      const witnessSignatureHash = computeCryoWitnessHash({
        hospitalId,
        itemId: created.id,
        action: 'FREEZE',
        patientId: dto.patientId,
        canisterId: dto.canisterId,
        performerUserId: userId,
        witnessUserId: dto.witnessUserId,
        timestampIso,
      });
      const signed = await tx.cryoItem.update({
        where: { id: created.id },
        data: { witnessSignatureHash, barcodeCode },
        include: {
          patient: { select: { id: true, fullName: true, mrn: true } },
          canister: {
            include: { tank: { select: { code: true, name: true } } },
          },
          freezeWitness: { select: { id: true, fullName: true } },
        },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CRYO_FREEZE_ITEM',
        entity: 'CryoItem',
        entityId: created.id,
        details: {
          canisterId: dto.canisterId,
          tankCode: created.canister.tank.code,
          patientId: dto.patientId,
          itemType: dto.itemType,
          strawCount: dto.strawCount ?? 1,
          ivfCycleId: dto.ivfCycleId ?? null,
          witnessUserId: dto.witnessUserId,
          witnessSignatureHash,
          storageExpiresAt: storageExpiresAt.toISOString(),
        },
      });
      return signed;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return item;
  }

  async thawCryoItem(
    hospitalId: number,
    itemId: number,
    dto: ThawCryoItemDto,
    userId: number,
  ) {
    const item = await this.prisma.cryoItem.findUnique({
      where: { id: itemId },
      include: { canister: { include: { tank: true } } },
    });
    if (!item || item.canister.tank.hospitalId !== hospitalId) {
      throw new NotFoundException('العنصر المجمد غير موجود.');
    }
    if (item.status !== 'FROZEN') {
      throw new BadRequestException('هذا العنصر ليس مجمداً حالياً.');
    }
    await this.assertDistinctWitness(hospitalId, userId, dto.witnessUserId);
    const expectedBarcode = item.barcodeCode || `CRYO-${hospitalId}-${item.id}`;
    if (
      dto.scannedBarcode !== undefined ||
      dto.witnessVerificationMode === 'BARCODE_SCAN' ||
      dto.witnessVerificationMode === 'RFID_HARDWARE'
    ) {
      if (dto.scannedBarcode?.trim() !== expectedBarcode) {
        const mismatchAudit = await this.prisma.$transaction((tx) =>
          appendChainedAuditInTransaction(tx, {
            hospitalId,
            userId,
            action: 'CRYO_WITNESS_MISMATCH_BLOCKED',
            entity: 'CryoItem',
            entityId: itemId,
            details: {
              operation: 'THAW',
              expectedBarcode,
              scannedBarcode: dto.scannedBarcode ?? null,
              witnessUserId: dto.witnessUserId,
            },
          }),
        );
        publishCommittedCriticalAudit(mismatchAudit);
        throw new BadRequestException(
          'عدم تطابق باركود/RFID العيّنة! تم إيقاف الإذابة فورًا لمنع خلط العينات.',
        );
      }
    }
    const thawDate = dto.thawDate ? new Date(dto.thawDate) : new Date();
    const witnessSignatureHash = computeCryoWitnessHash({
      hospitalId,
      itemId,
      action: 'THAW',
      patientId: item.patientId,
      canisterId: item.canisterId,
      performerUserId: userId,
      witnessUserId: dto.witnessUserId,
      timestampIso: thawDate.toISOString(),
    });

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.cryoItem.update({
        where: { id: itemId },
        data: {
          status: 'THAWED',
          thawDate,
          thawedById: userId,
          thawWitnessId: dto.witnessUserId,
          witnessSignatureHash,
        },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CRYO_THAW_ITEM',
        entity: 'CryoItem',
        entityId: itemId,
        details: {
          patientId: item.patientId,
          itemType: item.itemType,
          thawDate: row.thawDate?.toISOString() ?? null,
          witnessUserId: dto.witnessUserId,
          witnessSignatureHash,
        },
      });
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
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

  async discardCryoItem(
    hospitalId: number,
    itemId: number,
    dto: DiscardCryoItemDto,
    userId: number,
  ) {
    const item = await this.prisma.cryoItem.findUnique({
      where: { id: itemId },
      include: { canister: { include: { tank: true } } },
    });
    if (!item || item.canister.tank.hospitalId !== hospitalId) {
      throw new NotFoundException('العنصر المجمد غير موجود.');
    }
    if (item.status === 'DISCARDED') {
      throw new BadRequestException('تم إتلاف هذا العنصر مسبقًا.');
    }
    await this.assertDistinctWitness(hospitalId, userId, dto.witnessUserId);
    if (dto.consentFormId) {
      await this.assertSignedConsent(
        hospitalId,
        [item.patientId],
        dto.consentFormId,
      );
    }
    const expectedBarcode = item.barcodeCode || `CRYO-${hospitalId}-${item.id}`;
    if (
      dto.scannedBarcode !== undefined ||
      dto.witnessVerificationMode === 'BARCODE_SCAN' ||
      dto.witnessVerificationMode === 'RFID_HARDWARE'
    ) {
      if (dto.scannedBarcode?.trim() !== expectedBarcode) {
        const mismatchAudit = await this.prisma.$transaction((tx) =>
          appendChainedAuditInTransaction(tx, {
            hospitalId,
            userId,
            action: 'CRYO_WITNESS_MISMATCH_BLOCKED',
            entity: 'CryoItem',
            entityId: itemId,
            details: {
              operation: 'DISCARD',
              expectedBarcode,
              scannedBarcode: dto.scannedBarcode ?? null,
              witnessUserId: dto.witnessUserId,
            },
          }),
        );
        publishCommittedCriticalAudit(mismatchAudit);
        throw new BadRequestException(
          'عدم تطابق باركود/RFID العيّنة! تم إيقاف الإتلاف فورًا لمنع خلط العينات.',
        );
      }
    }
    const discardedAt = new Date();
    const witnessSignatureHash = computeCryoWitnessHash({
      hospitalId,
      itemId,
      action: 'DISCARD',
      patientId: item.patientId,
      canisterId: item.canisterId,
      performerUserId: userId,
      witnessUserId: dto.witnessUserId,
      timestampIso: discardedAt.toISOString(),
    });

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.cryoItem.update({
        where: { id: itemId },
        data: {
          status: 'DISCARDED',
          discardedById: userId,
          discardWitnessId: dto.witnessUserId,
          discardedAt,
          discardReason: dto.discardReason.trim(),
          witnessSignatureHash,
        },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CRYO_DISCARD_ITEM',
        entity: 'CryoItem',
        entityId: itemId,
        details: {
          patientId: item.patientId,
          itemType: item.itemType,
          previousStatus: item.status,
          witnessUserId: dto.witnessUserId,
          discardReason: dto.discardReason.trim(),
          witnessSignatureHash,
        },
      });
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return updated;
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
      await tx.cryoItem.update({
        where: { id: itemId },
        data: { witnessVerificationMode: mode },
      });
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
    const item = await this.prisma.cryoItem.findUnique({
      where: { id: itemId },
      include: { canister: { include: { tank: true } } },
    });
    if (!item || item.canister.tank.hospitalId !== hospitalId) {
      throw new NotFoundException('العنصر المجمد غير موجود.');
    }
    if (item.status !== 'FROZEN') {
      throw new BadRequestException(
        'يمكن تجديد مدة التخزين للعناصر المجمّدة حاليًا فقط.',
      );
    }

    const now = new Date();
    const baseDate =
      item.storageExpiresAt && item.storageExpiresAt > now
        ? new Date(item.storageExpiresAt)
        : new Date(now);
    const nextExpiry = new Date(baseDate);
    nextExpiry.setUTCFullYear(nextExpiry.getUTCFullYear() + dto.renewalYears);

    // Optional automated annual storage billing using Money library
    let renewalInvoiceId: number | null = null;
    let renewalAmountStr: string | null = null;
    if (dto.generateInvoice !== false) {
      const serviceItem = await this.prisma.serviceItem.findFirst({
        where: { code: 'CRYO_RENEWAL_YEARLY', hospitalId, isActive: true },
      });
      if (serviceItem) {
        try {
          const totalDec = Money.roundDecimal(
            Money.decimal(serviceItem.defaultPrice).mul(dto.renewalYears),
          );
          const unitDec = Money.roundDecimal(
            Money.decimal(serviceItem.defaultPrice),
          );
          const adminEnc = await this.prisma.encounter.create({
            data: {
              hospitalId,
              patientId: item.patientId,
              type: EncounterType.OPD,
              status: EncounterStatus.OPEN,
              chiefComplaint: `تجديد تخزين بنك التجميد (${dto.renewalYears} سنة) — عيّنة #${item.id}`,
            },
            select: { id: true },
          });
          await this.prisma.encounterCharge.create({
            data: {
              hospitalId,
              encounterId: adminEnc.id,
              serviceItemId: serviceItem.id,
              quantity: dto.renewalYears,
              sourceType: ChargeSource.OTHER,
              unitPrice: Money.toUnitDbString(unitDec),
              totalAmount: Money.toDbString(totalDec),
              performerId: userId,
            },
          });
          const invRes = await this.billingService.createInvoiceForEncounter(
            adminEnc.id,
            hospitalId,
            userId,
          );
          renewalInvoiceId =
            (invRes as { id?: number; invoice?: { id?: number } })?.id ??
            (invRes as { invoice?: { id?: number } })?.invoice?.id ??
            null;
          renewalAmountStr = Money.toDbString(totalDec);
        } catch (err) {
          this.logger.warn(
            `Cryo renewal billing skipped for item #${itemId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    let committedAudit: Record<string, unknown> | null = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.cryoItem.update({
        where: { id: itemId },
        data: {
          storageExpiresAt: nextExpiry,
          renewalCount: { increment: 1 },
          lastRenewedAt: now,
          lastRenewedById: userId,
          ...(dto.consentReference
            ? { consentReference: dto.consentReference }
            : {}),
          ...(renewalInvoiceId
            ? { lastRenewalInvoiceId: renewalInvoiceId }
            : {}),
          ...(renewalAmountStr ? { lastRenewalAmount: renewalAmountStr } : {}),
        },
      });
      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'CRYO_STORAGE_RENEWED',
        entity: 'CryoItem',
        entityId: itemId,
        details: {
          patientId: item.patientId,
          renewalYears: dto.renewalYears,
          previousExpiresAt: item.storageExpiresAt?.toISOString() ?? null,
          newExpiresAt: nextExpiry.toISOString(),
          renewalCount: row.renewalCount,
          renewalInvoiceId,
          renewalAmount: renewalAmountStr,
        },
      });
      return row;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);
    return {
      ...updated,
      renewalInvoiceId,
      renewalAmount: renewalAmountStr,
      expiryInfo: evaluateCryoExpiryStatus(updated.storageExpiresAt, now),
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
