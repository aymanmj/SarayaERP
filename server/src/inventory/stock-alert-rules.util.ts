import { Prisma, ProductType } from '@prisma/client';
import { FinancialDecimal, Money } from '../common/utils/money.util';

export interface LowStockEvalInputRow {
  warehouseId?: number | null;
  warehouseName?: string | null;
  warehouse?: { id: number; name: string; isActive?: boolean } | null;
  productId: number;
  quantity: Prisma.Decimal;
  minStock: Prisma.Decimal;
  batchNumber?: string | null;
  expiryDate?: Date | null;
  product: {
    id: number;
    code?: string | null;
    name: string;
    type?: ProductType | null;
    minStock: Prisma.Decimal;
    isActive: boolean;
  };
}

export interface RequiredWarehouseProduct {
  warehouseId: number;
  warehouseName: string;
  product: {
    id: number;
    code?: string | null;
    name: string;
    type?: ProductType | null;
    minStock: Prisma.Decimal;
    isActive: boolean;
  };
}

export interface WarehouseLowStockAlert {
  type: 'LOW_STOCK';
  severity: 'OUT_OF_STOCK' | 'LOW_STOCK';
  productId: number;
  productCode: string | null;
  productName: string;
  productType: ProductType | null;
  warehouseId: number;
  warehouseName: string;
  currentStock: number;
  minStock: number;
  otherWarehousesStock: number;
  suggestedAction: 'MATERIAL_REQUEST' | 'PURCHASE_REQUEST';
  message: string;
}

export function buildBatchRestrictionKey(
  productId: number,
  batchNumber: string | null | undefined,
): string {
  const normalized = (batchNumber ?? '').trim();
  return normalized ? `${productId}:${normalized}` : '';
}

export function evaluateWarehouseLowStock(params: {
  stocks: LowStockEvalInputRow[];
  restrictedKeys: Set<string>;
  now: Date;
  requiredWarehouseProducts?: RequiredWarehouseProduct[];
}): WarehouseLowStockAlert[] {
  const {
    stocks,
    restrictedKeys,
    now,
    requiredWarehouseProducts = [],
  } = params;
  const nowMs = now.getTime();

  type GroupState = {
    warehouseId: number;
    warehouseName: string;
    product: LowStockEvalInputRow['product'];
    availableQty: FinancialDecimal;
    maxStockMin: FinancialDecimal;
    hasStockRow: boolean;
    fromRequiredCatalog: boolean;
  };

  const groups = new Map<string, GroupState>();
  const productWarehouseAvailable = new Map<
    number,
    Map<number, FinancialDecimal>
  >();

  for (const row of stocks) {
    if (!row.product.isActive) continue;
    if (row.warehouse && row.warehouse.isActive === false) continue;

    const warehouseId = row.warehouseId ?? row.warehouse?.id ?? 0;
    const warehouseName =
      row.warehouse?.name ??
      row.warehouseName ??
      (warehouseId > 0 ? `#${warehouseId}` : 'غير محدد');
    const groupKey = `${warehouseId}:${row.productId}`;

    let group = groups.get(groupKey);
    if (!group) {
      group = {
        warehouseId,
        warehouseName,
        product: row.product,
        availableQty: Money.decimal(0),
        maxStockMin: Money.decimal(0),
        hasStockRow: true,
        fromRequiredCatalog: false,
      };
      groups.set(groupKey, group);
    } else {
      group.hasStockRow = true;
    }

    const rowMin = Money.decimal(row.minStock);
    if (rowMin.gt(group.maxStockMin)) {
      group.maxStockMin = rowMin;
    }

    const qtyDec = Money.decimal(row.quantity);
    const isExpired =
      row.expiryDate != null && new Date(row.expiryDate).getTime() < nowMs;
    const restrictionKey = buildBatchRestrictionKey(
      row.productId,
      row.batchNumber,
    );
    const isRestricted =
      restrictionKey !== '' && restrictedKeys.has(restrictionKey);

    if (qtyDec.gt(0) && !isExpired && !isRestricted) {
      group.availableQty = group.availableQty.plus(qtyDec);

      let perProduct = productWarehouseAvailable.get(row.productId);
      if (!perProduct) {
        perProduct = new Map<number, FinancialDecimal>();
        productWarehouseAvailable.set(row.productId, perProduct);
      }
      const prev = perProduct.get(warehouseId) ?? Money.decimal(0);
      perProduct.set(warehouseId, prev.plus(qtyDec));
    }
  }

  for (const reqItem of requiredWarehouseProducts) {
    if (!reqItem.product.isActive) continue;
    const groupKey = `${reqItem.warehouseId}:${reqItem.product.id}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        warehouseId: reqItem.warehouseId,
        warehouseName: reqItem.warehouseName,
        product: reqItem.product,
        availableQty: Money.decimal(0),
        maxStockMin: Money.decimal(0),
        hasStockRow: false,
        fromRequiredCatalog: true,
      });
    } else {
      groups.get(groupKey)!.fromRequiredCatalog = true;
    }
  }

  const alerts: WarehouseLowStockAlert[] = [];

  for (const group of groups.values()) {
    const productMin = Money.decimal(group.product.minStock);
    const effectiveMin = group.maxStockMin.gt(0)
      ? group.maxStockMin
      : productMin.gt(0)
        ? productMin
        : Money.decimal(0);

    const isOutOfStock =
      group.availableQty.lte(0) &&
      (effectiveMin.gt(0) || group.hasStockRow || group.fromRequiredCatalog);
    const isLowStock =
      !isOutOfStock &&
      effectiveMin.gt(0) &&
      group.availableQty.lte(effectiveMin);

    if (!isOutOfStock && !isLowStock) continue;

    let otherWarehousesDec = Money.decimal(0);
    const perProduct = productWarehouseAvailable.get(group.product.id);
    if (perProduct) {
      for (const [whId, qty] of perProduct.entries()) {
        if (whId !== group.warehouseId) {
          otherWarehousesDec = otherWarehousesDec.plus(qty);
        }
      }
    }

    const severity = isOutOfStock ? 'OUT_OF_STOCK' : 'LOW_STOCK';
    const currentStockStr = Money.toDbString(group.availableQty);
    const minStockStr = Money.toDbString(effectiveMin);

    alerts.push({
      type: 'LOW_STOCK',
      severity,
      productId: group.product.id,
      productCode: group.product.code ?? null,
      productName: group.product.name,
      productType: group.product.type ?? null,
      warehouseId: group.warehouseId,
      warehouseName: group.warehouseName,
      currentStock: Money.toDb(group.availableQty),
      minStock: Money.toDb(effectiveMin),
      otherWarehousesStock: Money.toDb(otherWarehousesDec),
      suggestedAction: otherWarehousesDec.gt(0)
        ? 'MATERIAL_REQUEST'
        : 'PURCHASE_REQUEST',
      message: isOutOfStock
        ? effectiveMin.gt(0)
          ? `نفد الرصيد القابل للصرف في ${group.warehouseName} (الحد الأدنى ${minStockStr})`
          : `نفد الرصيد القابل للصرف في ${group.warehouseName}`
        : `الرصيد القابل للصرف في ${group.warehouseName} (${currentStockStr}) أقل من أو يساوي حد الطلب (${minStockStr})`,
    });
  }

  alerts.sort((a, b) => {
    const sevDiff =
      (a.severity === 'OUT_OF_STOCK' ? 0 : 1) -
      (b.severity === 'OUT_OF_STOCK' ? 0 : 1);
    if (sevDiff !== 0) return sevDiff;
    const stockDiff = a.currentStock - b.currentStock;
    if (stockDiff !== 0) return stockDiff;
    return a.productName.localeCompare(b.productName, 'ar');
  });

  return alerts;
}
