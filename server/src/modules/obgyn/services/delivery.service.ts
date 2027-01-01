import {
  Injectable,
  NotFoundException,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import {
  BabyStatus,
  CreateDeliveryDto,
  DeliveryMethod,
} from '../dto/create-delivery.dto';
import { ObstetricHistoryService } from './obstetric-history.service';
import { BillingService } from '../../../billing/billing.service';
import { NotificationsService } from '../../../notifications/notifications.service';
import {
  EncounterStatus,
  ChargeSource,
  EncounterType,
  DeliveryMethod as PrismaDeliveryMethod,
  Gender,
} from '@prisma/client';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import { Money } from '../../../common/utils/money.util';

interface DeliveryChargeContext {
  encounterId: number;
  deliveryMethod: PrismaDeliveryMethod;
  babyCount: number;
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
    private notifications: NotificationsService,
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

    // 2. Get Obstetric History for Pricing Logic & GTPAL
    const history = await this.historyService.findOneByPatientId(
      hospitalId,
      encounter.patientId,
    );

    // 3. Atomic transaction: upgrade encounter to IPD if needed, create delivery + newborn records + GTPAL + chained audit
    let committedAudit: Record<string, unknown> | null = null;
    const isCS = Utils.isCesarean(dto.deliveryMethod);
    const liveBabiesCount = dto.babies.filter(
      (b) => (b.status ?? BabyStatus.ALIVE) !== BabyStatus.STILLBORN,
    ).length;

    const delivery = await this.prisma.$transaction(async (tx) => {
      committedAudit = null;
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
          perinealTear: dto.perinealTear,
          bloodLoss: dto.bloodLoss,
          babyCount: dto.babyCount,
          notes: dto.notes,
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

      // Create Patient Records for Babies (atomically inside transaction)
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

        await tx.babyProfile.update({
          where: { id: babyProfile.id },
          data: { generatedPatientId: newPatient.id },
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
      const lastDeliveryDate = new Date();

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
          generatedBabyPatientIds,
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

      return tx.deliveryAdmission.findUniqueOrThrow({
        where: { id: createdDelivery.id },
        include: { babies: true },
      });
    });
    if (committedAudit) publishCommittedCriticalAudit(committedAudit);

    // 4. Apply Pricing / Charges
    await this.applyDeliveryCharges(
      delivery,
      history,
      encounter.hospitalId,
      userId,
    );

    // 5. === تنبيه Rh بعد الولادة ===
    await this.checkPostDeliveryRhAlert(
      encounter.patientId,
      encounter.hospitalId,
      userId,
    );

    return delivery;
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
    const serviceItem = await this.prisma.serviceItem.findFirst({
      where: { code: serviceCode, hospitalId },
    });

    if (!serviceItem) {
      this.logger.warn(
        `Service Item ${serviceCode} not found. Skipping auto-charge.`,
      );
      return;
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
    await this.prisma.encounterCharge.create({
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

    // 5. Trigger Billing & Accounting
    // Automatically generate invoice and accounting entry
    try {
      await this.billingService.createInvoiceForEncounter(
        delivery.encounterId,
        hospitalId,
        userId,
      );
      this.logger.log(
        `Generated Invoice for Delivery Encounter #${delivery.encounterId}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to generate invoice for key delivery charge`,
        err,
      );
      // We don't throw here to avoid rolling back the delivery record, but we log the error.
    }

    // TODO: Add Epidural charge if applicable (need to add field to DTO first)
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
        babies: true,
        encounter: {
          select: {
            admissionDate: true,
            hospitalId: true,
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

  /**
   * إغلاق متابعة الحمل النشطة عند الولادة + تنبيه Rh بعد الولادة للأمهات سالبات العامل الريزوسي
   */
  private async checkPostDeliveryRhAlert(
    patientId: number,
    hospitalId: number,
    userId: number,
  ) {
    try {
      const activeCare = await this.prisma.antenatalCare.findFirst({
        where: {
          patientId,
          hospitalId,
          status: 'ACTIVE',
        },
        include: { patient: { select: { fullName: true, mrn: true } } },
        orderBy: { id: 'desc' },
      });

      if (!activeCare) return;

      await this.prisma.antenatalCare.update({
        where: { id: activeCare.id },
        data: { status: 'DELIVERED' },
      });

      if (activeCare.rhFactor === 'Negative') {
        const patientName = activeCare.patient?.fullName || 'مريضة';
        const targetDoctor = activeCare.doctorId || userId;

        await this.notifications.create(
          hospitalId,
          targetDoctor,
          '🚨 ولادة لأم Rh سالب — فحص دم المولود مطلوب',
          `تمت ولادة المريضة ${patientName} (MRN: ${activeCare.patient?.mrn}). ` +
            `الأم Rh سالب (-). يرجى فحص فصيلة دم المولود فوراً. ` +
            `إذا كان المولود Rh موجب (+) → يجب إعطاء الأم حقنة Anti-D خلال 72 ساعة.`,
          `/obgyn/anc?careId=${activeCare.id}`,
        );

        this.logger.log(
          `[Rh Post-Delivery] Alert sent for patient ${patientId}`,
        );
      }
    } catch (error) {
      this.logger.error('[Rh Post-Delivery] Error checking Rh alert', error);
    }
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
