import type { Prisma } from '@prisma/client';
import { Money } from '../../../common/utils/money.util';
export const obServices = {
  NVD_PKG: 'ولادة طبيعية',
  NVD_ASSIST_PKG: 'ولادة مساعدة',
  CS_EMERG_PKG: 'قيصرية طارئة',
  CS_FIRST_PKG: 'قيصرية أولى',
  CS_REPEAT_PKG: 'قيصرية متكررة',
  VBAC_PKG: 'ولادة طبيعية بعد قيصرية',
  EPIDURAL_PKG: 'تخدير فوق الجافية',
  CRYO_RENEWAL_YEARLY: 'تجديد التخزين السنوي',
};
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
