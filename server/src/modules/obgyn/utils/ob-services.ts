import type { Prisma } from '@prisma/client';
import { Money } from '../../../common/utils/money.util';
import { obServices } from '../../../../prisma/ob-services.catalog';
export type ObCode = keyof typeof obServices;
export async function obPrices(
  tx: Prisma.TransactionClient,
  hospitalId: number,
) {
  const codes = Object.keys(obServices) as ObCode[];
  const services = await tx.serviceItem.findMany({
    where: {
      hospitalId,
      code: { in: codes.flatMap((c) => [c, c + '_H' + hospitalId]) },
    },
    select: {
      id: true,
      code: true,
      isActive: true,
      isDeleted: true,
      isBillable: true,
      defaultPrice: true,
    },
  });
  return codes.map((code) => {
    const scoped = code + '_H' + hospitalId;
    const item =
      services.find((s) => s.code === scoped) ??
      services.find((s) => s.code === code);
    const ready =
      !!item &&
      item.isActive &&
      !item.isDeleted &&
      item.isBillable &&
      Money.isPositive(Money.roundDecimal(item.defaultPrice));
    return {
      code,
      serviceCode: item?.code ?? scoped,
      id: item?.id ?? null,
      price: item && ready ? Money.toUnitDbString(item.defaultPrice) : null,
      ready,
    };
  });
}
