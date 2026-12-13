import { Money, type MoneyValue } from '../common/utils/money.util';

export type ChargeGroupMeta = {
  type: string;
  labelAr: string;
  labelEn: string;
  order: number;
};

const CATEGORY_MAP: Record<string, ChargeGroupMeta> = {
  SURGERY: {
    type: 'SURGERY',
    labelAr: 'عمليات جراحية',
    labelEn: 'Surgical Operations',
    order: 1,
  },
  PROCEDURE: {
    type: 'PROCEDURE',
    labelAr: 'إجراءات طبية',
    labelEn: 'Medical Procedures',
    order: 2,
  },
  BED: {
    type: 'BED',
    labelAr: 'خدمات إيوائية',
    labelEn: 'Inpatient & Room Services',
    order: 3,
  },
  PHARMACY: {
    type: 'PHARMACY',
    labelAr: 'أدوية ومستلزمات',
    labelEn: 'Pharmacy & Consumables',
    order: 4,
  },
  LAB: {
    type: 'LAB',
    labelAr: 'تحاليل طبية',
    labelEn: 'Laboratory',
    order: 5,
  },
  RADIOLOGY: {
    type: 'RADIOLOGY',
    labelAr: 'أشعة وتشخيص',
    labelEn: 'Radiology',
    order: 6,
  },
  CONSULTATION: {
    type: 'CONSULTATION',
    labelAr: 'استشارات وكشوفات',
    labelEn: 'Consultations',
    order: 7,
  },
  OTHER: {
    type: 'OTHER',
    labelAr: 'خدمات أخرى',
    labelEn: 'Other Services',
    order: 8,
  },
};

export type GroupableChargeInput = {
  id?: number;
  serviceItem?: {
    name?: string | null;
    code?: string | null;
    type?: string | null;
  } | null;
  serviceName?: string | null;
  code?: string | null;
  createdAt?: Date | string | null;
  quantity?: number | string | null;
  unitPrice?: MoneyValue | null;
  totalAmount?: MoneyValue | null;
};

export type GroupedInvoiceChargeItem = {
  id?: number;
  serviceName: string;
  code: string | null;
  createdAt: Date | string | null;
  quantity: number;
  unitPrice: number;
  totalAmount: number;
};

export type GroupedInvoiceCategory = {
  type: string;
  labelAr: string;
  labelEn: string;
  order: number;
  groupTotal: string;
  items: GroupedInvoiceChargeItem[];
};

export function groupInvoiceCharges(
  charges: GroupableChargeInput[],
): GroupedInvoiceCategory[] {
  const buckets = new Map<
    string,
    {
      meta: ChargeGroupMeta;
      totals: MoneyValue[];
      items: GroupedInvoiceChargeItem[];
    }
  >();

  for (const c of charges) {
    const rawType = String(c.serviceItem?.type || 'OTHER').toUpperCase();
    const meta = CATEGORY_MAP[rawType] ?? CATEGORY_MAP.OTHER;
    let bucket = buckets.get(meta.type);
    if (!bucket) {
      bucket = { meta, totals: [], items: [] };
      buckets.set(meta.type, bucket);
    }

    const lineTotal = c.totalAmount ?? 0;
    bucket.totals.push(lineTotal);
    bucket.items.push({
      id: c.id,
      serviceName: String(c.serviceName ?? c.serviceItem?.name ?? ''),
      code:
        (c.code ?? c.serviceItem?.code)
          ? String(c.code ?? c.serviceItem?.code)
          : null,
      createdAt: c.createdAt ?? null,
      quantity: Number(c.quantity ?? 0),
      unitPrice: Money.toUnitDb(c.unitPrice ?? 0),
      totalAmount: Money.toDb(lineTotal),
    });
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.meta.order - b.meta.order)
    .map((b) => ({
      type: b.meta.type,
      labelAr: b.meta.labelAr,
      labelEn: b.meta.labelEn,
      order: b.meta.order,
      groupTotal: Money.toDbString(Money.sumDecimal(...b.totals)),
      items: b.items,
    }));
}
