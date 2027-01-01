import { checkConsent } from './ob-consent';
import { Interval } from '@nestjs/schedule';
import {
  Injectable,
  NotFoundException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  BabyStatus,
  CreateCtgPointDto,
  CreateDeliveryDto,
  CreatePartogramEntryDto,
  CreatePostnatalVisitDto,
  DeliveryMethod,
} from '../dto/create-delivery.dto';
import { ObstetricHistoryService } from './obstetric-history.service';
import { BillingService } from '../../../billing/billing.service';

import {
  EncounterStatus,
  ChargeSource,
  EncounterType,
  DeliveryMethod as PrismaDeliveryMethod,
  Gender,
  Prisma,
} from '@prisma/client';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import { Money } from '../../../common/utils/money.util';
import { evaluateDeliverySafety } from '../../../surgery/surgical-safety.util';
import {
  evaluateCtgCategory,
  evaluatePartogramStatus,
  evaluatePostnatalVisitCdss,
} from '../utils/maternal-fetal-cdss.util';

interface DeliveryChargeContext {
  encounterId: number;
  deliveryMethod: PrismaDeliveryMethod;
  babyCount: number;
  epiduralGiven?: boolean;
}

interface ObstetricHistorySummary {
  prevCSCount: number;
}

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private prisma: PrismaService,
    private historyService: ObstetricHistoryService,
    private billingService: BillingService,
  ) {}

  async create(hospitalId: number, dto: CreateDeliveryDto, userId: number) {
    // 1. Validate Encounter within Hospital
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: dto.encounterId, hospitalId, isDeleted: false },
      include: { patient: true },
    });

    if (!encounter) {
      throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة');
    }
    if (encounter.patient.gender !== Gender.FEMALE) {
      throw new BadRequestException('تسجيل الولادة مخصّص للمريضات الإناث فقط.');
    }
    if (
      encounter.status === EncounterStatus.CLOSED ||
      encounter.status === EncounterStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'لا يمكن تسجيل ولادة لزيارة مغلقة أو ملغاة',
      );
    }
    if (!Array.isArray(dto.babies) || dto.babies.length !== dto.babyCount) {
      throw new BadRequestException(
        'عدد بطاقات المواليد يجب أن يطابق عدد المواليد (babyCount).',
      );
    }

    if (!dto.consentFormId && (dto.consentException?.trim().length ?? 0) < 10)
      throw new BadRequestException(
        'يلزم إرفاق موافقة الولادة أو توثيق سبب استثناء طارئ',
      );
    if (dto.consentFormId && dto.consentException)
      throw new BadRequestException('اختر الموافقة أو الاستثناء');
    // 2. Get Obstetric History for Pricing Logic & GTPAL
    const history = await this.historyService.findOneByPatientId(
      hospitalId,
      encounter.patientId,
    );

    // 3. Atomic transaction: upgrade encounter to IPD if needed, create delivery + newborn records + Auto-NICU + PPH flag + GTPAL + chained audit
    let committedAudit: Record<string, unknown> | null = null;
    const isCS = Utils.isCesarean(dto.deliveryMethod);
    const liveBabiesCount = dto.babies.filter(
      (b) => (b.status ?? BabyStatus.ALIVE) !== BabyStatus.STILLBORN,
    ).length;

    const safetyEval = evaluateDeliverySafety({
      deliveryMethod: dto.deliveryMethod as PrismaDeliveryMethod,
      bloodLossMl: dto.bloodLoss ?? null,
      babies: dto.babies.map((b) => ({
        apgarScore1: b.apgarScore1 ?? null,
        apgarScore5: b.apgarScore5 ?? null,
        status: b.status ?? BabyStatus.ALIVE,
      })),
    });

    const nicuEncounterIds: number[] = [];

    const delivery = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
      nicuEncounterIds.length = 0;
      await tx.$queryRaw`SELECT id FROM "Patient" WHERE id=${encounter.patientId} FOR UPDATE`;
      if (dto.consentFormId)
        await checkConsent(
          tx,
          hospitalId,
          encounter.patientId,
          'OB_DELIVERY',
          dto.consentFormId,
          encounter.id,
        );

      const existingDelivery = await tx.deliveryAdmission.findUnique({
        where: { encounterId: dto.encounterId },
      });

      if (existingDelivery) {
        throw new BadRequestException(
          'تم تسجيل ولادة لهذه الزيارة مسبقاً. يرجى تعديل السجل الموجود بدلاً من إنشاء جديد.',
        );
      }

      if (encounter.type !== EncounterType.IPD) {
        let deptId = encounter.departmentId;
        if (!deptId && encounter.doctorId) {
          const doc = await tx.user.findUnique({
            where: { id: encounter.doctorId },
            select: { departmentId: true },
          });
          if (doc?.departmentId) deptId = doc.departmentId;
        }

        await tx.encounter.update({
          where: { id: dto.encounterId },
          data: {
            type: EncounterType.IPD,
            ...(deptId ? { departmentId: deptId } : {}),
          },
        });
      }

      const createdDelivery = await tx.deliveryAdmission.create({
        data: {
          encounterId: dto.encounterId,
          deliveryMethod: dto.deliveryMethod,
          inductionMethod: dto.inductionMethod,
          placentaDelivery: dto.placentaDelivery,
          episiotomy: dto.episiotomy,
          epiduralGiven: dto.epiduralGiven ?? false,
          perinealTear: dto.perinealTear,
          bloodLoss: dto.bloodLoss,
          babyCount: dto.babyCount,
          notes: dto.notes,
          pphAlertTriggered: safetyEval.pphTriggered,
          billingIssue: 'PENDING',
          consentFormId: dto.consentFormId ?? null,
          consentException: dto.consentException?.trim(),
          babies: {
            create: dto.babies.map((baby) => ({
              gender: baby.gender,
              weight: baby.weight,
              length: baby.length,
              headCircumference: baby.headCircumference,
              birthTime: baby.birthTime,
              apgarScore1: baby.apgarScore1,
              apgarScore5: baby.apgarScore5,
              apgarScore10: baby.apgarScore10,
              status: baby.status || 'ALIVE',
              vitaminKGiven: baby.vitaminKGiven ?? false,
              bcgVaccineGiven: baby.bcgVaccineGiven ?? false,
              notes: baby.notes,
            })),
          },
        },
        include: { babies: true },
      });

      // Locate NICU / ICU department once if any newborn requires NICU
      const needsNicu = createdDelivery.babies.some((b) => b.status === 'NICU');
      const nicuUnits = needsNicu
        ? await tx.department.findMany({
            where: {
              hospitalId,
              isDeleted: false,
              isActive: true,
              type: 'NICU',
            },
            select: { id: true },
            take: 2,
          })
        : [];
      const nicuDept = nicuUnits.length === 1 ? nicuUnits[0] : null;

      // Create Patient Records for Babies (and auto-NICU ICU encounters when status === 'NICU')
      const generatedBabyPatientIds: number[] = [];
      for (let i = 0; i < createdDelivery.babies.length; i++) {
        const babyProfile = createdDelivery.babies[i];
        const babyIndex = createdDelivery.babyCount > 1 ? ` (${i + 1})` : '';
        const babyName = `مولود ${encounter.patient.fullName}${babyIndex}`;

        const now = new Date();
        const dateStr = `${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
        const safeMrn = `NB-${encounter.hospitalId}-${dateStr}-${createdDelivery.id}-${i + 1}`;
        const isStillborn = babyProfile.status === 'STILLBORN';

        const newPatient = await tx.patient.create({
          data: {
            hospitalId: encounter.hospitalId,
            fullName: babyName,
            gender: babyProfile.gender,
            dateOfBirth: babyProfile.birthTime,
            mrn: safeMrn,
            motherId: encounter.patientId,
            isDeceased: isStillborn,
            isActive: !isStillborn,
            ...(isStillborn
              ? {
                  dateOfDeath: babyProfile.birthTime,
                  causeOfDeath: 'Stillbirth (إملاص)',
                  deathRecordedAt: now,
                  deathRecordedById: userId,
                }
              : {}),
          },
        });
        generatedBabyPatientIds.push(newPatient.id);

        let nicuEncounterId: number | null = null;
        if (babyProfile.status === 'NICU' && nicuDept) {
          const nicuEnc = await tx.encounter.create({
            data: {
              hospitalId: encounter.hospitalId,
              patientId: newPatient.id,
              type: EncounterType.ICU,
              status: EncounterStatus.OPEN,
              admissionDate: now,
              departmentId: nicuDept.id,
              chiefComplaint:
                'قبول عناية مركزة لحديثي الولادة (NICU) — تحويل تلقائي من غرفة الولادة',
            },
            select: { id: true },
          });
          nicuEncounterId = nicuEnc.id;
          nicuEncounterIds.push(nicuEnc.id);
        }

        await tx.babyProfile.update({
          where: { id: babyProfile.id },
          data: {
            generatedPatientId: newPatient.id,
            ...(nicuEncounterId ? { nicuEncounterId } : {}),
          },
        });
      }

      // ACOG / GTPAL Atomic Upsert: Para counts delivery events (+1), Living counts live babies
      const existingHistory = await tx.obstetricHistory.findUnique({
        where: { patientId: encounter.patientId },
      });
      const newPara = (existingHistory?.para ?? 0) + 1;
      const newTerm =
        (existingHistory?.termDeliveries ?? 0) + (dto.isPreterm ? 0 : 1);
      const newPreterm =
        (existingHistory?.pretermDeliveries ?? 0) + (dto.isPreterm ? 1 : 0);
      const newLiving =
        (existingHistory?.livingChildren ?? 0) + liveBabiesCount;
      const newAbortion = existingHistory?.abortion ?? 0;
      const newGravida = Math.max(
        existingHistory?.gravida ?? 0,
        newPara + newAbortion,
      );
      const newPrevCS = (existingHistory?.prevCSCount ?? 0) + (isCS ? 1 : 0);
      const lastDeliveryDate = new Date(
        Math.max(
          existingHistory?.lastDeliveryDate?.getTime() ?? 0,
          ...createdDelivery.babies.map((b) => b.birthTime.getTime()),
        ),
      );

      await tx.obstetricHistory.upsert({
        where: { patientId: encounter.patientId },
        update: {
          gravida: newGravida,
          para: newPara,
          termDeliveries: newTerm,
          pretermDeliveries: newPreterm,
          livingChildren: newLiving,
          prevCSCount: newPrevCS,
          lastDeliveryDate,
        },
        create: {
          patientId: encounter.patientId,
          gravida: newGravida,
          para: newPara,
          termDeliveries: newTerm,
          pretermDeliveries: newPreterm,
          abortion: newAbortion,
          livingChildren: newLiving,
          prevCSCount: newPrevCS,
          lastDeliveryDate,
        },
      });

      committedAudit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'RECORD_DELIVERY_AND_NEWBORNS',
        entity: 'DeliveryAdmission',
        entityId: createdDelivery.id,
        details: {
          encounterId: dto.encounterId,
          motherPatientId: encounter.patientId,
          deliveryMethod: dto.deliveryMethod,
          babyCount: dto.babyCount,
          liveBabiesCount,
          isPreterm: Boolean(dto.isPreterm),
          bloodLoss: dto.bloodLoss ?? null,
          pphAlertTriggered: safetyEval.pphTriggered,
          consentFormId: dto.consentFormId ?? null,
          emergencyException: Boolean(dto.consentException),
          generatedBabyPatientIds,
          nicuEncounterIds,
          gtpal: {
            gravida: newGravida,
            para: newPara,
            termDeliveries: newTerm,
            pretermDeliveries: newPreterm,
            abortion: newAbortion,
            livingChildren: newLiving,
          },
        },
      });

      const care = await tx.antenatalCare.findFirst({
        where: { hospitalId, patientId: encounter.patientId, status: 'ACTIVE' },
        orderBy: { id: 'desc' },
      });
      if (care)
        await tx.antenatalCare.update({
          where: { id: care.id },
          data: { status: 'DELIVERED' },
        });
      const kinds = [
        ...(care?.rhFactor === 'Negative' ? ['Rh'] : []),
        ...(safetyEval.pphTriggered ? ['PPH'] : []),
        ...(needsNicu && !nicuDept
          ? ['NICU_UNASSIGNED']
          : needsNicu || safetyEval.neonatalAlertTriggered
            ? ['NICU']
            : []),
        ...(dto.consentException ? ['EMERGENCY_CONSENT'] : []),
      ];
      for (const kind of kinds)
        await tx.obSafetyAlert.create({
          data: {
            hospitalId,
            encounterId: encounter.id,
            kind,
            assigneeId: encounter.doctorId ?? care?.doctorId ?? userId,
            departmentId:
              kind === 'NICU'
                ? (nicuDept?.id ?? encounter.departmentId)
                : encounter.departmentId,
          },
        });
      return tx.deliveryAdmission.findUniqueOrThrow({
        where: { id: createdDelivery.id },
        include: {
          babies: {
            include: {
              generatedPatient: {
                select: { id: true, mrn: true, fullName: true },
              },
            },
          },
        },
      });
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    await this.dispatchPendingAlerts();
    try {
      await this.applyDeliveryCharges(delivery, history, hospitalId, userId);
      delivery.billingIssue = null;
    } catch {
      this.logger.error('Delivery billing pending: ' + delivery.id);
      delivery.billingIssue = 'REVIEW_REQUIRED';
      await this.prisma.deliveryAdmission.update({
        where: { id: delivery.id },
        data: { billingIssue: delivery.billingIssue },
      });
    }
    return {
      ...delivery,
      safetyEvaluation: safetyEval,
    };
  }

  private async applyDeliveryCharges(
    delivery: DeliveryChargeContext,
    history: ObstetricHistorySummary | null,
    hospitalId: number,
    userId: number,
  ) {
    // 1. Determine Service Code based on Method & History
    let serviceCode = 'NVD_PKG'; // Default

    switch (delivery.deliveryMethod) {
      case PrismaDeliveryMethod.NVD:
        serviceCode = 'NVD_PKG';
        break;
      case PrismaDeliveryMethod.ASSISTED_NVD:
        serviceCode = 'NVD_ASSIST_PKG';
        break;
      case PrismaDeliveryMethod.CS_EMERGENCY:
        serviceCode = 'CS_EMERG_PKG';
        break;
      case PrismaDeliveryMethod.VBAC:
        serviceCode = 'VBAC_PKG';
        break;
      case PrismaDeliveryMethod.CS_ELECTIVE:
        // Check history for Previous CS
        if (history && history.prevCSCount > 0) {
          serviceCode = 'CS_REPEAT_PKG';
        } else {
          serviceCode = 'CS_FIRST_PKG';
        }
        break;
    }

    this.logger.log(
      `Determined Delivery Package: ${serviceCode} for Method: ${delivery.deliveryMethod}, PrevCS: ${history?.prevCSCount}`,
    );

    // 2. Find Service Item
    const invoice = await this.prisma.$transaction(
      async (tx) => {
        const serviceItem = await tx.serviceItem.findFirst({
          where: { code: serviceCode, hospitalId, isActive: true },
        });

        if (!serviceItem) {
          this.logger.warn(
            `Service Item ${serviceCode} not found. Skipping auto-charge.`,
          );
          throw new BadRequestException('خدمة الولادة غير معرفة');
        }

        // Use defaultPrice as basePrice via Money
        const basePriceDec = Money.decimal(serviceItem.defaultPrice);
        let finalPriceDec = basePriceDec;

        // 3. Apply Multipliers / Rules
        // Rule: Multiple Birth (Twins/Triplets) -> 50% extra per additional baby
        if (delivery.babyCount > 1) {
          const extraBabies = delivery.babyCount - 1;
          const surchargeDec = Money.roundDecimal(
            basePriceDec.mul('0.5').mul(extraBabies),
          );
          finalPriceDec = Money.addDecimal(basePriceDec, surchargeDec);
          this.logger.log(
            `Applied Multiple Birth Surcharge: +${Money.toDbString(surchargeDec)} for ${extraBabies} extra babies`,
          );
        }

        // 4. Create Encounter Charge
        await tx.encounterCharge.create({
          data: {
            hospitalId,
            encounterId: delivery.encounterId,
            serviceItemId: serviceItem.id,
            quantity: 1,
            sourceType: ChargeSource.OTHER,
            unitPrice: Money.toUnitDbString(finalPriceDec),
            totalAmount: Money.toDbString(finalPriceDec),
            performerId: userId,
          },
        });

        // Optional Epidural anesthesia charge (exact Money precision)
        if (delivery.epiduralGiven) {
          const epiduralItem = await tx.serviceItem.findFirst({
            where: { code: 'EPIDURAL_PKG', hospitalId, isActive: true },
          });
          if (!epiduralItem)
            throw new BadRequestException('خدمة التخدير غير معرفة');
          if (epiduralItem) {
            const epiPrice = Money.roundDecimal(
              Money.decimal(epiduralItem.defaultPrice),
            );
            await tx.encounterCharge.create({
              data: {
                hospitalId,
                encounterId: delivery.encounterId,
                serviceItemId: epiduralItem.id,
                quantity: 1,
                sourceType: ChargeSource.OTHER,
                unitPrice: Money.toUnitDbString(epiPrice),
                totalAmount: Money.toDbString(epiPrice),
                performerId: userId,
              },
            });
          }
        }

        const posted = await this.billingService.issueInTransaction(
          tx,
          delivery.encounterId,
          hospitalId,
          userId,
        );
        await tx.deliveryAdmission.update({
          where: { encounterId: delivery.encounterId },
          data: { billingIssue: null },
        });
        return posted;
      },
      { timeout: 25000 },
    );
    try {
      this.billingService.publishIssued(invoice, hospitalId, userId);
    } catch {
      this.logger.error('Invoice event failed after posting #' + invoice.id);
    }
  }

  async findById(hospitalId: number, deliveryId: number) {
    const delivery = await this.prisma.deliveryAdmission.findFirst({
      where: {
        id: deliveryId,
        encounter: { hospitalId, isDeleted: false },
      },
      include: {
        babies: {
          include: {
            generatedPatient: {
              select: { id: true, mrn: true, fullName: true },
            },
          },
        },
        deliverySignedBy: { select: { id: true, fullName: true } },
        postnatalVisits: { orderBy: { visitDate: 'desc' } },
        encounter: {
          select: {
            id: true,
            admissionDate: true,
            hospitalId: true,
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
                id: true,
                fullName: true,
                mrn: true,
                nationalId: true,
                dateOfBirth: true,
              },
            },
            admission: { select: { actualAdmissionDate: true } },
          },
        },
      },
    });
    if (!delivery) {
      throw new NotFoundException('ملف الولادة غير موجود في هذه المؤسسة.');
    }
    return delivery;
  }

  async findAllByPatient(hospitalId: number, patientId: number) {
    return this.prisma.deliveryAdmission.findMany({
      where: {
        encounter: {
          hospitalId,
          patientId,
          isDeleted: false,
        },
      },
      include: {
        babies: {
          include: {
            generatedPatient: {
              select: { id: true, mrn: true, fullName: true },
            },
          },
        },
        deliverySignedBy: { select: { id: true, fullName: true } },
        postnatalVisits: { orderBy: { visitDate: 'desc' } },
        encounter: {
          select: {
            id: true,
            admissionDate: true,
            hospitalId: true,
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
                id: true,
                fullName: true,
                mrn: true,
                nationalId: true,
                dateOfBirth: true,
              },
            },
            admission: {
              select: {
                actualAdmissionDate: true,
              },
            },
          },
        },
      },
      orderBy: {
        encounter: {
          admissionDate: 'desc',
        },
      },
    });
  }

  // ==========================================
  // WHO Labor Partogram (مخطط المخاض)
  // ==========================================

  async getPartogram(hospitalId: number, encounterId: number) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, hospitalId, isDeleted: false },
      include: {
        patient: { select: { id: true, fullName: true, gender: true } },
      },
    });
    if (!encounter) {
      throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة.');
    }
    const entries = await this.prisma.partogramEntry.findMany({
      where: { hospitalId, encounterId },
      include: { recordedBy: { select: { id: true, fullName: true } } },
      orderBy: { recordedAt: 'asc' },
    });
    return evaluatePartogramStatus(
      entries.map((e) => ({
        ...e,
        cervicalDilationCm: Number(e.cervicalDilationCm),
        maternalTempC: e.maternalTempC != null ? Number(e.maternalTempC) : null,
        oxytocinMuPerMin:
          e.oxytocinMuPerMin != null ? Number(e.oxytocinMuPerMin) : null,
      })),
    );
  }

  async addPartogramEntry(
    hospitalId: number,
    encounterId: number,
    dto: CreatePartogramEntryDto,
    userId: number,
  ) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, hospitalId, isDeleted: false },
      include: {
        patient: {
          select: { id: true, fullName: true, mrn: true, gender: true },
        },
      },
    });
    if (!encounter) {
      throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة.');
    }
    if (encounter.patient.gender !== Gender.FEMALE) {
      throw new BadRequestException('مخطط المخاض مخصّص للمريضات الإناث فقط.');
    }
    if (
      encounter.status === EncounterStatus.CLOSED ||
      encounter.status === EncounterStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'لا يمكن إضافة قراءة لمخطط المخاض لزيارة مغلقة أو ملغاة.',
      );
    }

    const recordedAt = dto.recordedAt ? new Date(dto.recordedAt) : new Date();
    let committedAudit: Record<string, unknown> | null = null;

    const result = await this.prisma.$transaction(async (tx) => {
      const created = await tx.partogramEntry.create({
        data: {
          hospitalId,
          encounterId,
          recordedAt,
          recordedById: userId,
          cervicalDilationCm: dto.cervicalDilationCm,
          fetalStation: dto.fetalStation,
          fetalHeartRate: dto.fetalHeartRate,
          contractionsPer10Min: dto.contractionsPer10Min,
          contractionDurationSec: dto.contractionDurationSec,
          amnioticFluid: dto.amnioticFluid,
          molding: dto.molding,
          maternalBpSys: dto.maternalBpSys,
          maternalBpDia: dto.maternalBpDia,
          maternalPulse: dto.maternalPulse,
          maternalTempC: dto.maternalTempC,
          oxytocinMuPerMin: dto.oxytocinMuPerMin,
          notes: dto.notes,
        },
      });

      const allEntries = await tx.partogramEntry.findMany({
        where: { hospitalId, encounterId },
        orderBy: { recordedAt: 'asc' },
      });

      const evaluation = evaluatePartogramStatus(
        allEntries.map((e) => ({
          ...e,
          cervicalDilationCm: Number(e.cervicalDilationCm),
          maternalTempC:
            e.maternalTempC != null ? Number(e.maternalTempC) : null,
          oxytocinMuPerMin:
            e.oxytocinMuPerMin != null ? Number(e.oxytocinMuPerMin) : null,
        })),
      );

      if (evaluation.highestSeverity === 'CRITICAL') {
        committedAudit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          action: 'PARTOGRAM_CRITICAL_ALERT',
          entity: 'PartogramEntry',
          entityId: created.id,
          details: {
            encounterId,
            patientId: encounter.patientId,
            cervicalDilationCm: dto.cervicalDilationCm,
            fetalHeartRate: dto.fetalHeartRate ?? null,
            amnioticFluid: dto.amnioticFluid ?? null,
            alertCodes: evaluation.alerts.map((a) => a.code),
          },
        });
      }

      if (['HIGH', 'CRITICAL'].includes(evaluation.highestSeverity ?? ''))
        await tx.obSafetyAlert.create({
          data: {
            hospitalId,
            encounterId,
            kind: 'LABOUR',
            departmentId: encounter.departmentId,
            assigneeId: encounter.doctorId ?? userId,
          },
        });
      return { entry: created, evaluation };
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    if (
      result.evaluation.highestSeverity === 'CRITICAL' ||
      result.evaluation.highestSeverity === 'HIGH'
    ) {
      await this.dispatchPendingAlerts();
    }

    return result;
  }

  // ==========================================
  // Postnatal Care — متابعة النفاس (PNC)
  // ==========================================

  async getPostnatalVisits(hospitalId: number, deliveryId: number) {
    const delivery = await this.prisma.deliveryAdmission.findFirst({
      where: {
        id: deliveryId,
        encounter: { hospitalId, isDeleted: false },
      },
      select: { id: true },
    });
    if (!delivery) {
      throw new NotFoundException('ملف الولادة غير موجود في هذه المؤسسة.');
    }
    return this.prisma.postnatalVisit.findMany({
      where: { hospitalId, deliveryAdmissionId: deliveryId },
      include: { recordedBy: { select: { id: true, fullName: true } } },
      orderBy: { visitDate: 'desc' },
    });
  }

  async addPostnatalVisit(
    hospitalId: number,
    deliveryId: number,
    dto: CreatePostnatalVisitDto,
    userId: number,
  ) {
    const delivery = await this.prisma.deliveryAdmission.findFirst({
      where: {
        id: deliveryId,
        encounter: { hospitalId, isDeleted: false },
      },
      include: {
        babies: { orderBy: { birthTime: 'asc' }, take: 1 },
        encounter: {
          include: {
            patient: { select: { id: true, fullName: true, mrn: true } },
          },
        },
      },
    });
    if (!delivery) {
      throw new NotFoundException('ملف الولادة غير موجود في هذه المؤسسة.');
    }

    const visitDate = dto.visitDate ? new Date(dto.visitDate) : new Date();
    const refBirthDate =
      delivery.babies[0]?.birthTime ??
      delivery.encounter.admissionDate ??
      new Date();
    const daysPostpartum = Math.max(
      0,
      Math.floor(
        (visitDate.getTime() - new Date(refBirthDate).getTime()) /
          (1000 * 60 * 60 * 24),
      ),
    );

    const cdssEvaluation = evaluatePostnatalVisitCdss({
      bloodPressureSys: dto.bloodPressureSys,
      bloodPressureDia: dto.bloodPressureDia,
      temperatureC: dto.temperatureC,
      pulse: dto.pulse,
      uterineInvolution: dto.uterineInvolution,
      lochiaStatus: dto.lochiaStatus,
      incisionStatus: dto.incisionStatus,
      edinburghDepressionScore: dto.edinburghDepressionScore,
    });

    let committedAudit: Record<string, unknown> | null = null;
    const visit = await this.prisma.$transaction(async (tx) => {
      const created = await tx.postnatalVisit.create({
        data: {
          hospitalId,
          deliveryAdmissionId: deliveryId,
          visitDate,
          daysPostpartum,
          recordedById: userId,
          bloodPressureSys: dto.bloodPressureSys,
          bloodPressureDia: dto.bloodPressureDia,
          temperatureC: dto.temperatureC,
          pulse: dto.pulse,
          uterineInvolution: dto.uterineInvolution,
          lochiaStatus: dto.lochiaStatus,
          incisionStatus: dto.incisionStatus,
          breastfeedingStatus: dto.breastfeedingStatus,
          edinburghDepressionScore: dto.edinburghDepressionScore,
          hemorrhageAlert: cdssEvaluation.hemorrhageAlert,
          sepsisAlert: cdssEvaluation.sepsisAlert,
          cdssAlertsJson:
            cdssEvaluation.alerts as unknown as Prisma.InputJsonValue,
          notes: dto.notes,
        },
        include: { recordedBy: { select: { id: true, fullName: true } } },
      });

      if (['HIGH', 'CRITICAL'].includes(cdssEvaluation.highestSeverity ?? ''))
        await tx.obSafetyAlert.create({
          data: {
            hospitalId,
            encounterId: delivery.encounterId,
            kind: 'POSTNATAL',
            departmentId: delivery.encounter.departmentId,
            assigneeId: delivery.encounter.doctorId ?? userId,
          },
        });
      if (cdssEvaluation.highestSeverity === 'CRITICAL') {
        committedAudit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          action: 'POSTNATAL_CRITICAL_ALERT',
          entity: 'PostnatalVisit',
          entityId: created.id,
          details: {
            deliveryAdmissionId: deliveryId,
            patientId: delivery.encounter.patientId,
            daysPostpartum,
            hemorrhageAlert: cdssEvaluation.hemorrhageAlert,
            sepsisAlert: cdssEvaluation.sepsisAlert,
            alertCodes: cdssEvaluation.alerts.map((a) => a.code),
          },
        });
      }

      return created;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    if (
      cdssEvaluation.highestSeverity === 'CRITICAL' ||
      cdssEvaluation.highestSeverity === 'HIGH'
    ) {
      await this.dispatchPendingAlerts();
    }

    return { ...visit, cdssEvaluation };
  }

  // ==========================================
  // CTG Telemetry (ACOG Category I/II/III)
  // ==========================================

  async getCtgTelemetry(hospitalId: number, encounterId: number) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, hospitalId, isDeleted: false },
      select: { id: true },
    });
    if (!encounter) {
      throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة.');
    }
    return this.prisma.ctgTelemetryPoint.findMany({
      where: { hospitalId, encounterId },
      orderBy: { recordedAt: 'asc' },
    });
  }

  async addCtgPoint(
    hospitalId: number,
    encounterId: number,
    dto: CreateCtgPointDto,
    userId: number,
  ) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, hospitalId, isDeleted: false },
      include: {
        patient: {
          select: { id: true, fullName: true, mrn: true, gender: true },
        },
      },
    });
    if (!encounter) {
      throw new NotFoundException('الزيارة غير موجودة في هذه المؤسسة.');
    }
    if (encounter.patient.gender !== Gender.FEMALE) {
      throw new BadRequestException(
        'تخطيط الجنين (CTG) مخصّص للمريضات الإناث فقط.',
      );
    }

    if (encounter.status === 'CLOSED' || encounter.status === 'CANCELLED')
      throw new BadRequestException('الزيارة مغلقة أو ملغاة');
    const evaluation = evaluateCtgCategory({
      baselineFhrBpm: dto.baselineFhrBpm,
      variabilityBpm: dto.variabilityBpm,
      decelerationType: dto.decelerationType,
    });
    const recordedAt = dto.recordedAt ? new Date(dto.recordedAt) : new Date();

    let committedAudit: Record<string, unknown> | null = null;
    const point = await this.prisma.$transaction(async (tx) => {
      const created = await tx.ctgTelemetryPoint.create({
        data: {
          hospitalId,
          encounterId,
          recordedAt,
          baselineFhrBpm: dto.baselineFhrBpm,
          variabilityBpm: dto.variabilityBpm,
          accelerations: dto.accelerations,
          decelerationType: dto.decelerationType ?? 'UNKNOWN',
          uterineTocometry: dto.uterineTocometry,
          deviceSource: dto.deviceSource ?? 'MANUAL',
          category: evaluation.category,
          recordedById: userId,
        },
      });
      if (evaluation.category === 'CATEGORY_III') {
        await tx.obSafetyAlert.create({
          data: {
            hospitalId,
            encounterId,
            kind: 'CTG_III',
            assigneeId: encounter.doctorId ?? userId,
            departmentId: encounter.departmentId,
          },
        });
        committedAudit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId,
          action: 'CTG_CATEGORY_III_ALERT',
          entity: 'CtgTelemetryPoint',
          entityId: created.id,
          details: {
            encounterId,
            patientId: encounter.patientId,
            baselineFhrBpm: dto.baselineFhrBpm,
            variabilityBpm: dto.variabilityBpm ?? null,
            decelerationType: dto.decelerationType ?? 'UNKNOWN',
            deviceSource: dto.deviceSource ?? 'MANUAL',
          },
        });
      }
      return created;
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    if (evaluation.category === 'CATEGORY_III')
      await this.dispatchPendingAlerts();
    return { ...point, evaluation };
  }

  // Durable in-app alerts. The worker also recovers alerts after process restart.
  @Interval(30000)
  async dispatchPendingAlerts() {
    try {
      const pending = await this.prisma.obSafetyAlert.findMany({
        where: { acknowledgedAt: null, nextAttempt: { lte: new Date() } },
        orderBy: { nextAttempt: 'asc' },
        take: 100,
      });
      for (const alert of pending) {
        try {
          await this.prisma.$transaction(async (tx) => {
            const escalated = alert.attempts > 0;
            const claim = await tx.obSafetyAlert.updateMany({
              where: {
                id: alert.id,
                acknowledgedAt: null,
                attempts: alert.attempts,
              },
              data: {
                attempts: { increment: 1 },
                nextAttempt: new Date(
                  Date.now() + (escalated ? 300000 : 60000),
                ),
              },
            });
            if (!claim.count) return;
            const users = await tx.user.findMany({
              where: {
                hospitalId: alert.hospitalId,
                userRoles: {
                  some: {
                    role: {
                      rolePermissions: {
                        some: {
                          permission: {
                            code: { in: ['obgyn:view', 'obgyn:manage'] },
                          },
                        },
                      },
                    },
                  },
                },
                isDeleted: false,
                isActive: true,
                OR: [
                  { id: alert.assigneeId },
                  ...(alert.departmentId
                    ? [
                        {
                          departmentId: alert.departmentId,
                          userRoles: {
                            some: {
                              role: { name: { in: ['DOCTOR', 'NURSE'] } },
                            },
                          },
                        },
                      ]
                    : []),
                  ...(escalated
                    ? [
                        {
                          userRoles: {
                            some: {
                              role: {
                                rolePermissions: {
                                  some: {
                                    permission: { code: 'obgyn:manage' },
                                  },
                                },
                              },
                            },
                          },
                        },
                      ]
                    : []),
                ],
              },
              select: { id: true },
            });
            const recipients = users.map((u) => u.id);
            if (!recipients.length) return;
            await tx.notification.createMany({
              data: recipients.map((userId) => ({
                userId,
                hospitalId: alert.hospitalId,
                title:
                  (escalated ? 'تصعيد تنبيه الولادة ' : 'تنبيه الولادة ') +
                  alert.kind,
                message:
                  'مراجعة عاجلة للزيارة #' +
                  alert.encounterId +
                  ' وتأكيد الاستلام',
                link: '/obgyn/deliveries/new?encounterId=' + alert.encounterId,
              })),
            });
            await tx.obSafetyAlert.update({
              where: { id: alert.id },
              data: { recipients },
            });
          });
        } catch {
          this.logger.error('OB notification retry pending ' + alert.id);
        }
      }
    } catch {
      this.logger.error('OB notification queue unavailable');
    }
  }

  alerts(hospitalId: number, userId: number, encounterId: number) {
    return this.prisma.obSafetyAlert.findMany({
      where: {
        hospitalId,
        encounterId,
        acknowledgedAt: null,
        recipients: { has: userId },
      },
      select: { id: true, kind: true, createdAt: true, attempts: true },
    });
  }

  async acknowledge(hospitalId: number, userId: number, id: number) {
    return this.prisma.$transaction(async (tx) => {
      const changed = await tx.obSafetyAlert.updateMany({
        where: {
          id,
          hospitalId,
          acknowledgedAt: null,
          recipients: { has: userId },
        },
        data: { acknowledgedAt: new Date(), acknowledgedBy: userId },
      });
      if (!changed.count) throw new NotFoundException();
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'OB_ALERT_ACK',
        entity: 'ObSafetyAlert',
        entityId: id,
        details: { userId },
      });
      return { acknowledged: true };
    });
  }
}

class Utils {
  static isCesarean(method: DeliveryMethod): boolean {
    // VBAC هي ولادة طبيعية بعد قيصرية — ليست قيصرية!
    return (
      method === DeliveryMethod.CS_ELECTIVE ||
      method === DeliveryMethod.CS_EMERGENCY
    );
  }
}
