import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DeliveryMethod, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { BillingService } from '../../../billing/billing.service';
import { appendChainedAuditInTransaction } from '../../../audit/audit-chain';
import { Money } from '../../../common/utils/money.util';
import { obPrices, type ObCode } from '../utils/ob-services';

function packageCode(method: DeliveryMethod, prev: number): ObCode {
  switch (method) {
    case 'ASSISTED_NVD':
      return 'NVD_ASSIST_PKG';
    case 'CS_EMERGENCY':
      return 'CS_EMERG_PKG';
    case 'CS_ELECTIVE':
      return prev > 0 ? 'CS_REPEAT_PKG' : 'CS_FIRST_PKG';
    case 'VBAC':
      return 'VBAC_PKG';
    case 'NVD':
      return 'NVD_PKG';
  }
}
type PlanLine = { code: ObCode; price: string | null };
export async function deliveryPlan(
  tx: Prisma.TransactionClient,
  hospitalId: number,
  method: DeliveryMethod,
  prev: number,
  epidural: boolean,
) {
  const items = await obPrices(tx, hospitalId);
  const codes: ObCode[] = [packageCode(method, prev)];
  if (epidural) codes.push('EPIDURAL_PKG');
  return codes.map((code) => ({
    code,
    price: items.find((s) => s.code === code)?.price ?? null,
  }));
}

@Injectable()
export class DeliveryBillingService {
  private logger = new Logger(DeliveryBillingService.name);
  constructor(
    private db: PrismaService,
    private billing: BillingService,
  ) {}
  async queue(hospitalId: number) {
    const [items, prices] = await Promise.all([
      this.db.deliveryAdmission.findMany({
        where: {
          encounter: { hospitalId, isDeleted: false },
          billingIssue: { in: ['PENDING', 'REVIEW_REQUIRED'] },
        },
        select: {
          id: true,
          encounterId: true,
          billingIssue: true,
          billingFailure: true,
          billingAttempts: true,
          billingLastAttemptAt: true,
          billingPlan: true,
        },
        orderBy: { id: 'asc' },
      }),
      obPrices(this.db, hospitalId),
    ]);
    return { items, prices };
  }

  async settle(
    hospitalId: number,
    id: number,
    userId: number,
    manual: boolean,
  ) {
    let failure = 'POSTING_FAILED';
    let attempted = false;
    try {
      const result = await this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT d.id FROM "DeliveryAdmission" d JOIN "Encounter" e ON d."encounterId"=e.id WHERE d.id=${id} AND e."hospitalId"=${hospitalId} FOR UPDATE OF d`;
          const row = await tx.deliveryAdmission.findFirst({
            where: { id, encounter: { hospitalId, isDeleted: false } },
          });
          if (!row) throw new NotFoundException();
          if (row.billingInvoiceId)
            return { invoice: null, invoiceId: row.billingInvoiceId };
          if (!row.billingIssue)
            throw new ConflictException('لا توجد تسوية معلقة');
          if (!manual && row.billingIssue !== 'PENDING')
            throw new ConflictException();
          attempted = true;
          const plan = row.billingPlan as PlanLine[] | null;
          if (!Array.isArray(plan) || !plan.length) {
            failure = 'LEGACY_REVIEW';
            throw new ConflictException(
              'يلزم التحقق اليدوي من أساس التسعير السابق',
            );
          }
          const prices = await obPrices(tx, hospitalId);
          const lines = plan.map((line) => {
            const service = prices.find((s) => s.code === line.code);
            if (!service?.id || !service.price) {
              failure = 'PRICE_NOT_READY';
              throw new ConflictException('خدمة غير مفعّلة أو تحتاج تسعيرًا');
            }
            const base = Money.decimal(line.price ?? service.price);
            const surcharge =
              line.code !== 'EPIDURAL_PKG' && row.babyCount > 1
                ? Money.roundDecimal(base.mul('0.5').mul(row.babyCount - 1))
                : Money.decimal(0);
            return {
              code: line.code,
              serviceItemId: service.id,
              amount: Money.toDbString(base.plus(surcharge)),
            };
          });
          const encounterId = row.encounterId;
          const duplicate = await tx.encounterCharge.findFirst({
            where: {
              hospitalId,
              encounterId,
              serviceItemId: { in: lines.map((l) => l.serviceItemId) },
            },
            select: { id: true },
          });
          if (duplicate) {
            failure = 'EXISTING_CHARGE';
            throw new ConflictException(
              'يوجد رسم سابق، يلزم التحقق من الفاتورة قبل التسوية',
            );
          }
          const chargeIds: number[] = [];
          for (const line of lines) {
            const charge = await tx.encounterCharge.create({
              data: {
                hospitalId,
                encounterId,
                serviceItemId: line.serviceItemId,
                sourceType: 'OTHER',
                quantity: 1,
                unitPrice: Money.toUnitDbString(line.amount),
                totalAmount: line.amount,
                performerId: userId,
              },
            });
            chargeIds.push(charge.id);
          }
          const invoice = await this.billing.issueInTransaction(
            tx,
            encounterId,
            hospitalId,
            userId,
            { chargeIds },
          );
          if (
            (await tx.encounterCharge.count({
              where: {
                hospitalId,
                invoiceId: invoice.id,
                id: { in: chargeIds },
              },
            })) !== chargeIds.length
          )
            throw new ConflictException('لم تكتمل فوترة رسوم الولادة');
          await tx.deliveryAdmission.update({
            where: { id },
            data: {
              billingInvoiceId: invoice.id,
              billingIssue: null,
              billingFailure: null,
              billingAttempts: { increment: 1 },
              billingLastAttemptAt: new Date(),
            },
          });
          await appendChainedAuditInTransaction(tx, {
            hospitalId,
            userId,
            entity: 'DeliveryAdmission',
            entityId: id,
            action: 'OB_BILLING_SETTLED',
            details: { manual, invoiceId: invoice.id, lines },
          });
          return { invoice, invoiceId: invoice.id };
        },
        { timeout: 25000 },
      );
      if (result.invoice) {
        try {
          this.billing.publishIssued(result.invoice, hospitalId, userId);
        } catch {
          this.logger.error(
            'Delivery invoice event failed ' + result.invoiceId,
          );
        }
      }
      return { billingInvoiceId: result.invoiceId, billingIssue: null };
    } catch (error) {
      if (!attempted) throw error;
      const recorded = await this.db.$transaction(async (tx) => {
        const changed = await tx.deliveryAdmission.updateMany({
          where: {
            id,
            encounter: { hospitalId },
            billingInvoiceId: null,
            billingIssue: { not: null },
          },
          data: {
            billingIssue: 'REVIEW_REQUIRED',
            billingFailure: failure,
            billingAttempts: { increment: 1 },
            billingLastAttemptAt: new Date(),
          },
        });
        if (changed.count)
          await appendChainedAuditInTransaction(tx, {
            hospitalId,
            userId,
            entity: 'DeliveryAdmission',
            entityId: id,
            action: 'OB_BILLING_REVIEW_REQUIRED',
            details: { manual, failure },
          });
        return changed.count;
      });
      if (!recorded) {
        const settled = await this.db.deliveryAdmission.findFirst({
          where: { id, encounter: { hospitalId } },
          select: { billingInvoiceId: true },
        });
        if (settled?.billingInvoiceId)
          return { ...settled, billingIssue: null };
      }
      this.logger.warn('Delivery billing review ' + id + ' ' + failure);
      if (manual)
        throw new ConflictException({
          message: 'تعذر إتمام التسوية، راجع حالة الفوترة',
          reason: failure,
        });
      return {
        billingIssue: 'REVIEW_REQUIRED',
        billingInvoiceId: null,
        billingFailure: failure,
      };
    }
  }
}
