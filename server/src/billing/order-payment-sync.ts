import { ChargeSource, PaymentStatus, Prisma } from '@prisma/client';

/**
 * Synchronizes connected Lab and Radiology orders to PAID once their invoice settles.
 */
export async function markRelatedOrdersPaid(
  tx: Prisma.TransactionClient,
  invoiceId: number,
): Promise<void> {
  const charges = await tx.encounterCharge.findMany({
    where: { invoiceId },
    select: { sourceType: true, sourceId: true },
  });

  for (const charge of charges) {
    if (charge.sourceType === ChargeSource.LAB_ORDER && charge.sourceId) {
      const labOrder = await tx.labOrder.findUnique({
        where: { id: charge.sourceId },
        select: { orderId: true },
      });
      if (labOrder) {
        await tx.order.update({
          where: { id: labOrder.orderId },
          data: { paymentStatus: PaymentStatus.PAID },
        });
      }
    } else if (
      charge.sourceType === ChargeSource.RADIOLOGY_ORDER &&
      charge.sourceId
    ) {
      const radOrder = await tx.radiologyOrder.findUnique({
        where: { id: charge.sourceId },
        select: { orderId: true },
      });
      if (radOrder) {
        await tx.order.update({
          where: { id: radOrder.orderId },
          data: { paymentStatus: PaymentStatus.PAID },
        });
      }
    }
  }
}
