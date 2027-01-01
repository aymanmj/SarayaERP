import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../../../audit/siem.logger';
import { computeCryoWitnessHash } from '../utils/fertility-ivf.util';
import { checkConsent } from './ob-consent';
import {
  ConfirmCustodyDto,
  CreateCryoItemDto,
  ThawCryoItemDto,
  DiscardCryoItemDto,
} from '../dto/fertility.dto';
type Action = 'FREEZE' | 'THAW' | 'DISCARD';
type Input = CreateCryoItemDto | ThawCryoItemDto | DiscardCryoItemDto;

@Injectable()
export class CustodyService {
  constructor(private db: PrismaService) {}
  private async validate(
    tx: Prisma.TransactionClient,
    hospitalId: number,
    performerId: number,
    action: Action,
    dto: Input,
    itemId?: number,
  ) {
    if (performerId === dto.witnessUserId)
      throw new BadRequestException('يلزم شاهد مستقل');
    const users = await tx.user.count({
      where: {
        hospitalId,
        isActive: true,
        isDeleted: false,
        OR: [
          {
            id: performerId,
            userRoles: {
              some: {
                role: {
                  rolePermissions: {
                    some: { permission: { code: 'obgyn:manage' } },
                  },
                },
              },
            },
          },
          {
            id: dto.witnessUserId,
            userRoles: {
              some: {
                role: {
                  rolePermissions: {
                    some: { permission: { code: 'obgyn:witness' } },
                  },
                },
              },
            },
          },
        ],
      },
    });
    if (users !== 2)
      throw new NotFoundException('يلزم منفذ وشاهد مخولان في المؤسسة');
    const item =
      itemId != null
        ? await tx.cryoItem.findFirst({
            where: { id: itemId, canister: { tank: { hospitalId } } },
          })
        : null;
    if (action !== 'FREEZE' && !item) throw new NotFoundException();
    if (
      item &&
      item.status !== 'FROZEN' &&
      !(item.status === 'THAWED' && action === 'DISCARD')
    )
      throw new BadRequestException('حالة العينة لا تسمح بالإجراء');
    const source = dto as CreateCryoItemDto;
    const patientId = item?.patientId ?? source.patientId;
    const patient = await tx.patient.findFirst({
      where: { id: patientId, hospitalId, isDeleted: false },
      select: { mrn: true },
    });
    if (!patient) throw new NotFoundException('المريض غير موجود');
    if (
      !item &&
      !(await tx.cryoCanister.findFirst({
        where: { id: source.canisterId, tank: { hospitalId } },
      }))
    )
      throw new NotFoundException('الحاوية غير موجودة');
    const cycleId = item?.ivfCycleId ?? source.ivfCycleId;
    const type = item?.itemType ?? source.itemType;
    if (type.startsWith('EMBRYO') && !cycleId)
      throw new BadRequestException('رقم دورة الأجنة مطلوب');
    if (cycleId != null) {
      const cycle = await tx.iVFCycle.findFirst({
        where: { id: cycleId, fertilityCase: { hospitalId } },
        include: { fertilityCase: true },
      });
      if (!cycle) throw new NotFoundException();
      const fc = cycle.fertilityCase;
      if (
        type === 'SPERM' || type === 'TESTICULAR_TISSUE'
          ? patientId !== fc.malePatientId
          : patientId !== fc.femalePatientId
      )
        throw new BadRequestException('العينة لا تخص صاحب الدورة');
    }
    if (
      action === 'FREEZE' &&
      source.storageExpiresAt &&
      new Date(source.storageExpiresAt) <=
        new Date(source.freezeDate ?? Date.now())
    )
      throw new BadRequestException('انتهاء التخزين يجب أن يلي التجميد');
    const barcode = dto.scannedBarcode?.trim();
    if (
      !barcode ||
      !/^[A-Za-z0-9_-]{4,36}$/.test(barcode) ||
      (item &&
        barcode !== (item.barcodeCode || `CRYO-${hospitalId}-${item.id}`))
    )
      throw new BadRequestException('يلزم مسح باركود العينة المطابق');
    if (
      action === 'DISCARD' &&
      (dto as DiscardCryoItemDto).discardReason.trim().length < 5
    )
      throw new BadRequestException('سبب الإتلاف مطلوب');
    return { item, patientId, mrn: patient.mrn, barcode };
  }
  async request(
    hospitalId: number,
    performerId: number,
    action: Action,
    dto: Input,
    itemId?: number,
  ) {
    return this.db.$transaction(async (tx) => {
      const { item, patientId, barcode } = await this.validate(
        tx,
        hospitalId,
        performerId,
        action,
        dto,
        itemId,
      );
      await checkConsent(
        tx,
        hospitalId,
        patientId,
        `CRYO_${action}`,
        dto.consentFormId,
        undefined,
        false,
      );
      const r = await tx.cryoRequest.create({
        data: {
          hospitalId,
          performerId,
          witnessId: dto.witnessUserId,
          patientId,
          action,
          itemId,
          version: item?.custodyVersion ?? 0,
          barcode,
          consentId: dto.consentFormId!,
          expiresAt: new Date(Date.now() + 900000),
          payload: JSON.parse(JSON.stringify(dto)) as Prisma.InputJsonValue,
        },
      });
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: performerId,
        action: 'CRYO_REQUESTED',
        entity: 'CryoRequest',
        entityId: r.id,
        details: {
          action,
          itemId,
          patientId,
          witnessId: r.witnessId,
          consentId: r.consentId,
        },
      });
      return {
        requestId: r.id,
        status: 'PENDING_WITNESS',
        expiresAt: r.expiresAt,
      };
    });
  }
  private open(hospitalId: number, witnessId: number) {
    return {
      hospitalId,
      witnessId,
      confirmedAt: null,
      rejectedAt: null,
      expiresAt: { gt: new Date() },
    };
  }
  async pending(hospitalId: number, witnessId: number) {
    const rows = await this.db.cryoRequest.findMany({
      where: this.open(hospitalId, witnessId),
      orderBy: { id: 'asc' },
    });
    return rows.map((r) => {
      const { discardReason, canisterId, itemType, ivfCycleId, strawCount } =
        r.payload as Record<string, unknown>;
      return {
        id: r.id,
        action: r.action,
        itemId: r.itemId,
        patientId: r.patientId,
        performerId: r.performerId,
        consentId: r.consentId,
        expiresAt: r.expiresAt,
        discardReason,
        canisterId,
        itemType,
        ivfCycleId,
        strawCount,
      };
    });
  }
  async reject(hospitalId: number, witnessId: number, id: number) {
    return this.db.$transaction(async (tx) => {
      const rejected = await tx.cryoRequest.updateMany({
        where: { ...this.open(hospitalId, witnessId), id },
        data: { rejectedAt: new Date() },
      });
      if (!rejected.count) throw new ConflictException();
      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: witnessId,
        action: 'CRYO_REJECTED',
        entity: 'CryoRequest',
        entityId: id,
        details: { witnessId },
      });
      return { rejected: true };
    });
  }
  async confirm(
    hospitalId: number,
    witnessId: number,
    id: number,
    scan: ConfirmCustodyDto,
  ) {
    const result = await this.db.$transaction(async (tx) => {
      const req = await tx.cryoRequest.findFirst({
        where: { ...this.open(hospitalId, witnessId), id },
      });
      if (!req) throw new NotFoundException('الطلب غير متاح أو انتهت صلاحيته');
      const { performerId, consentId } = req;
      const action = req.action as Action;
      const dto = req.payload as unknown as CreateCryoItemDto &
        ThawCryoItemDto &
        DiscardCryoItemDto;
      const { item, patientId, mrn, barcode } = await this.validate(
        tx,
        hospitalId,
        performerId,
        action,
        dto,
        req.itemId ?? undefined,
      );
      if (
        patientId !== req.patientId ||
        barcode !== req.barcode ||
        req.version !== (item?.custodyVersion ?? 0)
      )
        throw new ConflictException('تغيرت بيانات العينة');
      if (
        scan.scannedBarcode.trim() !== barcode ||
        scan.patientMrn.trim() !== mrn
      ) {
        const audit = await appendChainedAuditInTransaction(tx, {
          hospitalId,
          userId: witnessId,
          action: 'CRYO_WITNESS_MISMATCH_BLOCKED',
          entity: 'CryoRequest',
          entityId: id,
          details: { action, performerId },
        });
        return { row: null, audit };
      }
      const now = new Date();
      const claim = await tx.cryoRequest.updateMany({
        where: { id, ...this.open(hospitalId, witnessId) },
        data: { confirmedAt: now },
      });
      if (!claim.count) throw new ConflictException();
      await checkConsent(
        tx,
        hospitalId,
        patientId,
        `CRYO_${action}`,
        consentId,
      );
      if (action === 'FREEZE') {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(27007, hashtext(${barcode}))`;
        if (await tx.cryoItem.findUnique({ where: { barcodeCode: barcode } }))
          throw new ConflictException('باركود مستخدم');
      }
      const freezeDate = dto.freezeDate ? new Date(dto.freezeDate) : now;
      const expiration = new Date(freezeDate);
      expiration.setUTCFullYear(expiration.getUTCFullYear() + 1);
      const current =
        item ??
        (await tx.cryoItem.create({
          data: {
            patientId,
            canisterId: dto.canisterId,
            ivfCycleId: dto.ivfCycleId,
            itemType: dto.itemType,
            freezeDate,
            storageExpiresAt: dto.storageExpiresAt
              ? new Date(dto.storageExpiresAt)
              : expiration,
            caneCode: dto.caneCode,
            gobletColor: dto.gobletColor,
            visotubeColor: dto.visotubeColor,
            description: dto.description,
            strawCount: dto.strawCount ?? 1,
            frozenById: performerId,
            freezeWitnessId: witnessId,
            barcodeCode: barcode,
            consentReference: dto.consentReference,
            consentFormId: consentId,
          },
        }));
      const witnessSignatureHash = computeCryoWitnessHash({
        hospitalId,
        itemId: current.id,
        patientId,
        action,
        canisterId: current.canisterId,
        performerUserId: performerId,
        witnessUserId: witnessId,
        timestampIso: now.toISOString(),
      });
      const changed = await tx.cryoItem.updateMany({
        where: {
          id: current.id,
          custodyVersion: req.version,
          status: current.status,
        },
        data: {
          witnessSignatureHash,
          witnessVerificationMode: 'BARCODE_SCAN',
          custodyVersion: { increment: 1 },
          ...(action === 'THAW'
            ? {
                status: 'THAWED',
                thawedById: performerId,
                thawWitnessId: witnessId,
                thawDate: dto.thawDate ? new Date(dto.thawDate) : now,
              }
            : action === 'DISCARD'
              ? {
                  status: 'DISCARDED',
                  discardedById: performerId,
                  discardWitnessId: witnessId,
                  discardReason: dto.discardReason.trim(),
                  discardedAt: now,
                }
              : {}),
        },
      });
      if (!changed.count) throw new ConflictException('تغيرت حالة العينة');
      if (!item)
        await tx.cryoRequest.update({
          where: { id },
          data: { itemId: current.id },
        });
      const audit = await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId: witnessId,
        action: `CRYO_${action}_ITEM`,
        entity: 'CryoItem',
        entityId: current.id,
        details: {
          requestId: id,
          performerId,
          witnessId,
          patientId,
          consentId,
          witnessSignatureHash,
        },
      });
      return {
        row: await tx.cryoItem.findUniqueOrThrow({ where: { id: current.id } }),
        audit,
      };
    });
    publishCommittedCriticalAudit(result.audit);
    if (!result.row)
      throw new BadRequestException('عدم تطابق العينة أو المريض');
    return result.row;
  }
}
