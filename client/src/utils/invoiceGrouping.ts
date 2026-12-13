import { Money } from "./money";

export type ChargeCategoryMeta = {
  type: string;
  labelAr: string;
  labelEn: string;
  order: number;
};

const CATEGORY_MAP: Record<string, ChargeCategoryMeta> = {
  SURGERY: {
    type: "SURGERY",
    labelAr: "عمليات جراحية",
    labelEn: "Surgical Operations",
    order: 1,
  },
  PROCEDURE: {
    type: "PROCEDURE",
    labelAr: "إجراءات طبية",
    labelEn: "Medical Procedures",
    order: 2,
  },
  BED: {
    type: "BED",
    labelAr: "خدمات إيوائية",
    labelEn: "Inpatient & Room Services",
    order: 3,
  },
  PHARMACY: {
    type: "PHARMACY",
    labelAr: "أدوية ومستلزمات",
    labelEn: "Pharmacy & Consumables",
    order: 4,
  },
  LAB: {
    type: "LAB",
    labelAr: "تحاليل طبية",
    labelEn: "Laboratory",
    order: 5,
  },
  RADIOLOGY: {
    type: "RADIOLOGY",
    labelAr: "أشعة وتشخيص",
    labelEn: "Radiology",
    order: 6,
  },
  CONSULTATION: {
    type: "CONSULTATION",
    labelAr: "استشارات وكشوفات",
    labelEn: "Consultations",
    order: 7,
  },
  OTHER: {
    type: "OTHER",
    labelAr: "خدمات أخرى",
    labelEn: "Other Services",
    order: 8,
  },
};

export type InvoiceChargeRow = {
  id: number;
  quantity: number | string;
  unitPrice: number | string;
  totalAmount: number | string;
  createdAt?: string | null;
  serviceItem: {
    name: string;
    code?: string | null;
    type?: string | null;
  };
};

export type ClientGroupedInvoiceCategory<T extends InvoiceChargeRow> = {
  type: string;
  labelAr: string;
  labelEn: string;
  order: number;
  groupTotal: string;
  items: T[];
};

export function groupInvoiceCharges<T extends InvoiceChargeRow>(
  charges: T[],
): ClientGroupedInvoiceCategory<T>[] {
  const buckets = new Map<
    string,
    {
      meta: ChargeCategoryMeta;
      items: T[];
    }
  >();

  for (const charge of charges) {
    const rawType = String(charge.serviceItem?.type || "OTHER").toUpperCase();
    const meta = CATEGORY_MAP[rawType] ?? CATEGORY_MAP.OTHER;
    let bucket = buckets.get(meta.type);
    if (!bucket) {
      bucket = { meta, items: [] };
      buckets.set(meta.type, bucket);
    }
    bucket.items.push(charge);
  }

  return Array.from(buckets.values())
    .sort((a, b) => a.meta.order - b.meta.order)
    .map((b) => ({
      type: b.meta.type,
      labelAr: b.meta.labelAr,
      labelEn: b.meta.labelEn,
      order: b.meta.order,
      groupTotal: Money.toDbString(
        Money.sumDecimal(
          ...b.items.map((item) => Money.decimal(item.totalAmount ?? 0)),
        ),
      ),
      items: b.items,
    }));
}
