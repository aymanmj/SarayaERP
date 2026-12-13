import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ProductType, StockTransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Money, type FinancialDecimal } from '../common/utils/money.util';
import { buildBatchRestrictionKey } from '../inventory/stock-alert-rules.util';

@Injectable()
export class InventoryReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertWarehouseScope(
    hospitalId: number,
    warehouseId?: number,
  ): Promise<void> {
    if (warehouseId === undefined) return;
    const wh = await this.prisma.warehouse.findFirst({
      where: { id: warehouseId, hospitalId },
      select: { id: true },
    });
    if (!wh) {
      throw new NotFoundException('المخزن غير موجود ضمن هذه المنشأة');
    }
  }

  /**
   * 1. تقرير تقييم المخزون حسب المستودع والتصنيف (التكلفة مقابل البيع)
   */
  async getInventoryValuation(
    hospitalId: number,
    options?: { warehouseId?: number; productType?: ProductType },
  ) {
    await this.assertWarehouseScope(hospitalId, options?.warehouseId);

    const stocks = await this.prisma.productStock.findMany({
      where: {
        hospitalId,
        quantity: { gt: 0 },
        ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
        warehouse: { isActive: true },
        product: {
          hospitalId,
          isActive: true,
          isDeleted: false,
          ...(options?.productType ? { type: options.productType } : {}),
        },
      },
      include: {
        warehouse: { select: { id: true, name: true } },
        product: {
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
            costPrice: true,
            sellPrice: true,
          },
        },
      },
      orderBy: [{ warehouseId: 'asc' }, { productId: 'asc' }],
    });

    type GroupRow = {
      warehouseId: number;
      warehouseName: string;
      productId: number;
      productCode: string | null;
      productName: string;
      productType: ProductType;
      quantityDec: FinancialDecimal;
      costValStrings: string[];
      retailValStrings: string[];
      sellPrice: Prisma.Decimal;
    };

    const grouped = new Map<string, GroupRow>();
    const skuSet = new Set<number>();

    for (const s of stocks) {
      const qtyDec = Money.decimal(s.quantity);
      if (qtyDec.lte(0)) continue;

      skuSet.add(s.productId);
      const effectiveCost = Money.gt(s.unitCost, 0)
        ? s.unitCost
        : s.product.costPrice;
      const lineCostStr = Money.toDbString(
        Money.multiply(effectiveCost, qtyDec),
      );
      const lineRetailStr = Money.toDbString(
        Money.multiply(s.product.sellPrice, qtyDec),
      );

      const key = `${s.warehouseId}:${s.productId}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          warehouseId: s.warehouseId,
          warehouseName: s.warehouse.name,
          productId: s.productId,
          productCode: s.product.code ?? null,
          productName: s.product.name,
          productType: s.product.type,
          quantityDec: Money.decimal(0),
          costValStrings: [],
          retailValStrings: [],
          sellPrice: s.product.sellPrice,
        };
        grouped.set(key, entry);
      }

      entry.quantityDec = entry.quantityDec.plus(qtyDec);
      entry.costValStrings.push(lineCostStr);
      entry.retailValStrings.push(lineRetailStr);
    }

    const byWarehouseMap = new Map<
      number,
      {
        warehouseId: number;
        warehouseName: string;
        skuSet: Set<number>;
        qtyDec: FinancialDecimal;
        costStrings: string[];
        retailStrings: string[];
      }
    >();
    const byTypeMap = new Map<
      ProductType,
      {
        productType: ProductType;
        skuSet: Set<number>;
        qtyDec: FinancialDecimal;
        costStrings: string[];
        retailStrings: string[];
      }
    >();

    const allCostStrings: string[] = [];
    const allRetailStrings: string[] = [];
    let totalUnitsDec = Money.decimal(0);

    const rows = Array.from(grouped.values()).map((g) => {
      const costDec = Money.sumPosted(...g.costValStrings);
      const retailDec = Money.sumPosted(...g.retailValStrings);
      const marginDec = costDec.gt(0) ? retailDec.minus(costDec) : retailDec;
      const avgUnitCostDec = g.quantityDec.gt(0)
        ? Money.divide(costDec, g.quantityDec)
        : Money.decimal(0);

      const costText = Money.toDbString(costDec);
      const retailText = Money.toDbString(retailDec);
      const marginText = Money.toDbString(marginDec);

      allCostStrings.push(costText);
      allRetailStrings.push(retailText);
      totalUnitsDec = totalUnitsDec.plus(g.quantityDec);

      let whAgg = byWarehouseMap.get(g.warehouseId);
      if (!whAgg) {
        whAgg = {
          warehouseId: g.warehouseId,
          warehouseName: g.warehouseName,
          skuSet: new Set<number>(),
          qtyDec: Money.decimal(0),
          costStrings: [],
          retailStrings: [],
        };
        byWarehouseMap.set(g.warehouseId, whAgg);
      }
      whAgg.skuSet.add(g.productId);
      whAgg.qtyDec = whAgg.qtyDec.plus(g.quantityDec);
      whAgg.costStrings.push(costText);
      whAgg.retailStrings.push(retailText);

      let typeAgg = byTypeMap.get(g.productType);
      if (!typeAgg) {
        typeAgg = {
          productType: g.productType,
          skuSet: new Set<number>(),
          qtyDec: Money.decimal(0),
          costStrings: [],
          retailStrings: [],
        };
        byTypeMap.set(g.productType, typeAgg);
      }
      typeAgg.skuSet.add(g.productId);
      typeAgg.qtyDec = typeAgg.qtyDec.plus(g.quantityDec);
      typeAgg.costStrings.push(costText);
      typeAgg.retailStrings.push(retailText);

      return {
        warehouseId: g.warehouseId,
        warehouseName: g.warehouseName,
        productId: g.productId,
        productCode: g.productCode,
        productName: g.productName,
        productType: g.productType,
        quantity: Money.toDb(g.quantityDec),
        avgUnitCost: Money.toUnitDb(avgUnitCostDec),
        sellPrice: Money.toUnitDb(g.sellPrice),
        costValue: Money.toDb(costText),
        costValueText: costText,
        retailValue: Money.toDb(retailText),
        retailValueText: retailText,
        potentialMargin: Money.toDb(marginText),
        potentialMarginText: marginText,
      };
    });

    rows.sort((a, b) => b.costValue - a.costValue);

    const byWarehouse = Array.from(byWarehouseMap.values()).map((w) => {
      const cDec = Money.sumPosted(...w.costStrings);
      const rDec = Money.sumPosted(...w.retailStrings);
      return {
        warehouseId: w.warehouseId,
        warehouseName: w.warehouseName,
        skusCount: w.skuSet.size,
        totalUnits: Money.toDb(w.qtyDec),
        costValue: Money.toDb(cDec),
        costValueText: Money.toDbString(cDec),
        retailValue: Money.toDb(rDec),
        retailValueText: Money.toDbString(rDec),
      };
    });

    const byProductType = Array.from(byTypeMap.values()).map((tp) => {
      const cDec = Money.sumPosted(...tp.costStrings);
      const rDec = Money.sumPosted(...tp.retailStrings);
      return {
        productType: tp.productType,
        skusCount: tp.skuSet.size,
        totalUnits: Money.toDb(tp.qtyDec),
        costValue: Money.toDb(cDec),
        costValueText: Money.toDbString(cDec),
        retailValue: Money.toDb(rDec),
        retailValueText: Money.toDbString(rDec),
      };
    });

    const totalCostDec = Money.sumPosted(...allCostStrings);
    const totalRetailDec = Money.sumPosted(...allRetailStrings);
    const potentialMarginDec = totalRetailDec.minus(totalCostDec);

    return {
      rows,
      byWarehouse,
      byProductType,
      summary: {
        totalSkus: skuSet.size,
        totalUnits: Money.toDb(totalUnitsDec),
        totalCostValueText: Money.toDbString(totalCostDec),
        totalRetailValueText: Money.toDbString(totalRetailDec),
        potentialMarginText: Money.toDbString(potentialMarginDec),
      },
    };
  }

  /**
   * 2. بطاقة الصنف (Stock Card / Bin Card) برصيد تراكمي متسلسل
   */
  async getStockCard(
    hospitalId: number,
    params: {
      productId: number;
      warehouseId?: number;
      from?: Date;
      to?: Date;
    },
  ) {
    const { productId, warehouseId, from, to } = params;
    await this.assertWarehouseScope(hospitalId, warehouseId);

    const product = await this.prisma.product.findFirst({
      where: { id: productId, hospitalId, isDeleted: false },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        costPrice: true,
        sellPrice: true,
        stockOnHand: true,
      },
    });
    if (!product) {
      throw new NotFoundException('الصنف غير موجود ضمن هذه المنشأة');
    }

    let toEnd: Date | undefined;
    if (to) {
      toEnd = new Date(to);
      toEnd.setHours(23, 59, 59, 999);
    }

    const txns = await this.prisma.stockTransaction.findMany({
      where: {
        hospitalId,
        productId,
        ...(warehouseId ? { warehouseId } : {}),
        ...(toEnd ? { createdAt: { lte: toEnd } } : {}),
      },
      include: {
        warehouse: { select: { id: true, name: true } },
        createdBy: { select: { id: true, fullName: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });

    let runningDec = Money.decimal(0);
    let openingBalanceDec = Money.decimal(0);
    let totalInDec = Money.decimal(0);
    let totalOutDec = Money.decimal(0);
    let totalAdjustDec = Money.decimal(0);
    const costInStrings: string[] = [];
    const costOutStrings: string[] = [];

    const fromMs = from ? from.getTime() : null;

    const movements: {
      id: number;
      createdAt: Date;
      type: StockTransactionType;
      signedQuantity: number;
      balanceAfter: number;
      unitCost: number;
      totalCost: number;
      totalCostText: string;
      batchNumber: string | null;
      expiryDate: Date | null;
      warehouseName: string;
      referenceType: string | null;
      notes: string | null;
      createdByName: string | null;
    }[] = [];

    for (const t of txns) {
      const rawQty = Money.decimal(t.quantity);
      const signedQtyDec =
        t.type === StockTransactionType.OUT
          ? rawQty.abs().negated()
          : t.type === StockTransactionType.IN
            ? rawQty.abs()
            : rawQty;

      const createdAtMs = new Date(t.createdAt).getTime();
      if (fromMs !== null && createdAtMs < fromMs) {
        runningDec = runningDec.plus(signedQtyDec);
        openingBalanceDec = runningDec;
        continue;
      }

      runningDec = runningDec.plus(signedQtyDec);
      const totalCostStr = Money.toDbString(t.totalCost);

      if (t.type === StockTransactionType.IN) {
        totalInDec = totalInDec.plus(rawQty.abs());
        costInStrings.push(totalCostStr);
      } else if (t.type === StockTransactionType.OUT) {
        totalOutDec = totalOutDec.plus(rawQty.abs());
        costOutStrings.push(totalCostStr);
      } else {
        totalAdjustDec = totalAdjustDec.plus(rawQty);
      }

      movements.push({
        id: t.id,
        createdAt: t.createdAt,
        type: t.type,
        signedQuantity: Money.toDb(signedQtyDec),
        balanceAfter: Money.toDb(runningDec),
        unitCost: Money.toUnitDb(t.unitCost),
        totalCost: Money.toDb(totalCostStr),
        totalCostText: totalCostStr,
        batchNumber: t.batchNumber ?? null,
        expiryDate: t.expiryDate ?? null,
        warehouseName: t.warehouse?.name ?? '—',
        referenceType: t.referenceType ?? null,
        notes: t.notes ?? null,
        createdByName: t.createdBy?.fullName ?? null,
      });
    }

    return {
      product: {
        id: product.id,
        code: product.code,
        name: product.name,
        type: product.type,
        costPrice: Money.toUnitDb(product.costPrice),
        sellPrice: Money.toUnitDb(product.sellPrice),
        hospitalStockOnHand: Money.toDb(product.stockOnHand),
      },
      warehouseId: warehouseId ?? null,
      openingBalance: Money.toDb(openingBalanceDec),
      closingBalance: Money.toDb(runningDec),
      totalInQty: Money.toDb(totalInDec),
      totalOutQty: Money.toDb(totalOutDec),
      totalAdjustQty: Money.toDb(totalAdjustDec),
      totalCostInText: Money.toDbString(Money.sumPosted(...costInStrings)),
      totalCostOutText: Money.toDbString(Money.sumPosted(...costOutStrings)),
      movements,
    };
  }

  /**
   * 3. تقرير الأصناف الراكدة وبطيئة الحركة (Slow-Moving & Dead Stock)
   */
  async getSlowMovingAndDeadStock(
    hospitalId: number,
    options?: {
      days?: number;
      warehouseId?: number;
      productType?: ProductType;
    },
  ) {
    const days = options?.days ?? 90;
    if (!Number.isInteger(days) || days < 7 || days > 730) {
      throw new BadRequestException(
        'نافذة الركود يجب أن تكون بين 7 و 730 يوماً',
      );
    }
    await this.assertWarehouseScope(hospitalId, options?.warehouseId);

    const now = new Date();
    const windowStart = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

    const [stocks, outTxns] = await Promise.all([
      this.prisma.productStock.findMany({
        where: {
          hospitalId,
          quantity: { gt: 0 },
          ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
          warehouse: { isActive: true },
          product: {
            hospitalId,
            isActive: true,
            isDeleted: false,
            ...(options?.productType ? { type: options.productType } : {}),
          },
        },
        include: {
          warehouse: { select: { id: true, name: true } },
          product: {
            select: {
              id: true,
              code: true,
              name: true,
              type: true,
              costPrice: true,
            },
          },
        },
      }),
      this.prisma.stockTransaction.findMany({
        where: {
          hospitalId,
          type: StockTransactionType.OUT,
          ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
        },
        select: {
          warehouseId: true,
          productId: true,
          quantity: true,
          createdAt: true,
        },
      }),
    ]);

    const windowOutByKey = new Map<string, FinancialDecimal>();
    const lastOutByKey = new Map<string, Date>();

    for (const tx of outTxns) {
      const key = `${tx.warehouseId ?? 0}:${tx.productId}`;
      const txDate = new Date(tx.createdAt);
      const prevDate = lastOutByKey.get(key);
      if (!prevDate || txDate.getTime() > prevDate.getTime()) {
        lastOutByKey.set(key, txDate);
      }
      if (txDate.getTime() >= windowStart.getTime()) {
        const prevQty = windowOutByKey.get(key) ?? Money.decimal(0);
        windowOutByKey.set(key, prevQty.plus(Money.decimal(tx.quantity).abs()));
      }
    }

    type StockGroup = {
      warehouseId: number;
      warehouseName: string;
      productId: number;
      productCode: string | null;
      productName: string;
      productType: ProductType;
      qtyDec: FinancialDecimal;
      valueStrings: string[];
    };

    const grouped = new Map<string, StockGroup>();
    for (const s of stocks) {
      const qtyDec = Money.decimal(s.quantity);
      if (qtyDec.lte(0)) continue;
      const effectiveCost = Money.gt(s.unitCost, 0)
        ? s.unitCost
        : s.product.costPrice;
      const valStr = Money.toDbString(Money.multiply(effectiveCost, qtyDec));
      const key = `${s.warehouseId}:${s.productId}`;

      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          warehouseId: s.warehouseId,
          warehouseName: s.warehouse.name,
          productId: s.productId,
          productCode: s.product.code ?? null,
          productName: s.product.name,
          productType: s.product.type,
          qtyDec: Money.decimal(0),
          valueStrings: [],
        };
        grouped.set(key, entry);
      }
      entry.qtyDec = entry.qtyDec.plus(qtyDec);
      entry.valueStrings.push(valStr);
    }

    const deadValStrings: string[] = [];
    const slowValStrings: string[] = [];
    let deadStockCount = 0;
    let slowMovingCount = 0;

    const rows: {
      warehouseId: number;
      warehouseName: string;
      productId: number;
      productCode: string | null;
      productName: string;
      productType: ProductType;
      currentStock: number;
      outQtyInWindow: number;
      lastMovementDate: Date | null;
      tiedUpValue: number;
      tiedUpValueText: string;
      classification: 'DEAD_STOCK' | 'SLOW_MOVING';
    }[] = [];

    for (const [key, g] of grouped.entries()) {
      const outQtyDec = windowOutByKey.get(key) ?? Money.decimal(0);
      const tenPercentThreshold = g.qtyDec.times('0.1');

      let classification: 'DEAD_STOCK' | 'SLOW_MOVING' | null = null;
      if (outQtyDec.lte(0)) {
        classification = 'DEAD_STOCK';
      } else if (outQtyDec.lt(tenPercentThreshold)) {
        classification = 'SLOW_MOVING';
      }

      if (!classification) continue;

      const valDec = Money.sumPosted(...g.valueStrings);
      const valStr = Money.toDbString(valDec);
      if (classification === 'DEAD_STOCK') {
        deadStockCount++;
        deadValStrings.push(valStr);
      } else {
        slowMovingCount++;
        slowValStrings.push(valStr);
      }

      rows.push({
        warehouseId: g.warehouseId,
        warehouseName: g.warehouseName,
        productId: g.productId,
        productCode: g.productCode,
        productName: g.productName,
        productType: g.productType,
        currentStock: Money.toDb(g.qtyDec),
        outQtyInWindow: Money.toDb(outQtyDec),
        lastMovementDate: lastOutByKey.get(key) ?? null,
        tiedUpValue: Money.toDb(valStr),
        tiedUpValueText: valStr,
        classification,
      });
    }

    rows.sort((a, b) => b.tiedUpValue - a.tiedUpValue);

    const deadValDec = Money.sumPosted(...deadValStrings);
    const slowValDec = Money.sumPosted(...slowValStrings);
    const totalValDec = deadValDec.plus(slowValDec);

    return {
      rows,
      summary: {
        days,
        deadStockCount,
        slowMovingCount,
        deadStockValueText: Money.toDbString(deadValDec),
        slowMovingValueText: Money.toDbString(slowValDec),
        totalTiedUpValueText: Money.toDbString(totalValDec),
      },
    };
  }

  /**
   * 4. تقرير توقع خسائر الصلاحية (30 / 60 / 90 / 180 يوم والمنتهي)
   */
  async getExpiryLossForecast(
    hospitalId: number,
    options?: { warehouseId?: number; productType?: ProductType },
  ) {
    await this.assertWarehouseScope(hospitalId, options?.warehouseId);

    const now = new Date();
    const nowMs = now.getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    const maxHorizon = new Date(nowMs + 180 * dayMs);

    const [batches, restrictions] = await Promise.all([
      this.prisma.productStock.findMany({
        where: {
          hospitalId,
          quantity: { gt: 0 },
          expiryDate: { not: null, lte: maxHorizon },
          ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
          warehouse: { isActive: true },
          product: {
            hospitalId,
            isActive: true,
            isDeleted: false,
            ...(options?.productType ? { type: options.productType } : {}),
          },
        },
        include: {
          warehouse: { select: { id: true, name: true } },
          product: {
            select: {
              id: true,
              code: true,
              name: true,
              type: true,
              costPrice: true,
            },
          },
        },
        orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.inventoryBatchRestriction.findMany({
        where: { hospitalId, status: { in: ['QUARANTINED', 'RECALLED'] } },
        select: { productId: true, batchNumber: true, status: true },
      }),
    ]);

    const restrictionMap = new Map<string, string>();
    for (const r of restrictions) {
      const k = buildBatchRestrictionKey(r.productId, r.batchNumber);
      if (k) restrictionMap.set(k, r.status);
    }

    type BucketKey =
      | 'EXPIRED'
      | 'DAYS_0_30'
      | 'DAYS_31_60'
      | 'DAYS_61_90'
      | 'DAYS_91_180';

    const bucketAcc: Record<
      BucketKey,
      { count: number; qtyDec: FinancialDecimal; valueStrings: string[] }
    > = {
      EXPIRED: { count: 0, qtyDec: Money.decimal(0), valueStrings: [] },
      DAYS_0_30: { count: 0, qtyDec: Money.decimal(0), valueStrings: [] },
      DAYS_31_60: { count: 0, qtyDec: Money.decimal(0), valueStrings: [] },
      DAYS_61_90: { count: 0, qtyDec: Money.decimal(0), valueStrings: [] },
      DAYS_91_180: { count: 0, qtyDec: Money.decimal(0), valueStrings: [] },
    };

    const allValStrings: string[] = [];

    const rows = batches.map((b) => {
      const expDate = new Date(b.expiryDate!);
      const daysRemaining = Math.ceil((expDate.getTime() - nowMs) / dayMs);

      let bucket: BucketKey = 'DAYS_91_180';
      if (expDate.getTime() < nowMs) bucket = 'EXPIRED';
      else if (daysRemaining <= 30) bucket = 'DAYS_0_30';
      else if (daysRemaining <= 60) bucket = 'DAYS_31_60';
      else if (daysRemaining <= 90) bucket = 'DAYS_61_90';

      const qtyDec = Money.decimal(b.quantity);
      const effectiveCost = Money.gt(b.unitCost, 0)
        ? b.unitCost
        : b.product.costPrice;
      const valStr = Money.toDbString(Money.multiply(effectiveCost, qtyDec));

      bucketAcc[bucket].count++;
      bucketAcc[bucket].qtyDec = bucketAcc[bucket].qtyDec.plus(qtyDec);
      bucketAcc[bucket].valueStrings.push(valStr);
      allValStrings.push(valStr);

      const rKey = buildBatchRestrictionKey(b.productId, b.batchNumber);
      const restrictionStatus = rKey
        ? (restrictionMap.get(rKey) ?? null)
        : null;

      return {
        stockId: b.id,
        warehouseId: b.warehouseId,
        warehouseName: b.warehouse.name,
        productId: b.productId,
        productCode: b.product.code ?? null,
        productName: b.product.name,
        productType: b.product.type,
        batchNumber: b.batchNumber ?? 'GENERAL',
        expiryDate: b.expiryDate!,
        daysRemaining,
        bucket,
        quantity: Money.toDb(qtyDec),
        unitCost: Money.toUnitDb(effectiveCost),
        atRiskValue: Money.toDb(valStr),
        atRiskValueText: valStr,
        restrictionStatus,
      };
    });

    const buckets = (Object.keys(bucketAcc) as BucketKey[]).map((key) => {
      const acc = bucketAcc[key];
      const valDec = Money.sumPosted(...acc.valueStrings);
      return {
        bucket: key,
        count: acc.count,
        quantity: Money.toDb(acc.qtyDec),
        atRiskValue: Money.toDb(valDec),
        atRiskValueText: Money.toDbString(valDec),
      };
    });

    return {
      buckets,
      rows,
      summary: {
        totalBatches: rows.length,
        totalAtRiskValueText: Money.toDbString(
          Money.sumPosted(...allValStrings),
        ),
        expiredValueText: Money.toDbString(
          Money.sumPosted(...bucketAcc.EXPIRED.valueStrings),
        ),
      },
    };
  }

  /**
   * 5. تحليل استهلاك وصرف الأدوية حسب الصنف والقسم والطبيب
   */
  async getDrugConsumptionReport(
    hospitalId: number,
    options?: { from?: Date; to?: Date },
  ) {
    let toEnd: Date | undefined;
    if (options?.to) {
      toEnd = new Date(options.to);
      toEnd.setHours(23, 59, 59, 999);
    }

    const items = await this.prisma.dispenseItem.findMany({
      where: {
        dispenseRecord: {
          hospitalId,
          ...(options?.from || toEnd
            ? {
                dispensedAt: {
                  ...(options?.from ? { gte: options.from } : {}),
                  ...(toEnd ? { lte: toEnd } : {}),
                },
              }
            : {}),
        },
      },
      include: {
        product: {
          select: { id: true, code: true, name: true, costPrice: true },
        },
        dispenseRecord: {
          select: {
            id: true,
            prescription: {
              select: {
                id: true,
                doctor: { select: { id: true, fullName: true } },
                encounter: {
                  select: {
                    department: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    const drugMap = new Map<
      number,
      {
        productId: number;
        code: string | null;
        name: string;
        qtyDec: FinancialDecimal;
        costStrings: string[];
        revStrings: string[];
        dispenseIds: Set<number>;
      }
    >();
    const deptMap = new Map<
      string,
      {
        departmentId: number | null;
        departmentName: string;
        qtyDec: FinancialDecimal;
        costStrings: string[];
        revStrings: string[];
      }
    >();
    const docMap = new Map<
      string,
      {
        doctorId: number | null;
        doctorName: string;
        qtyDec: FinancialDecimal;
        costStrings: string[];
        revStrings: string[];
        prescriptionIds: Set<number>;
      }
    >();

    let totalQtyDec = Money.decimal(0);
    const allCostStrings: string[] = [];
    const allRevStrings: string[] = [];

    for (const item of items) {
      const qtyDec = Money.decimal(item.quantity);
      const costStr = Money.toDbString(
        Money.multiply(item.product.costPrice, qtyDec),
      );
      const revStr = Money.toDbString(item.totalAmount);

      totalQtyDec = totalQtyDec.plus(qtyDec);
      allCostStrings.push(costStr);
      allRevStrings.push(revStr);

      let dAgg = drugMap.get(item.productId);
      if (!dAgg) {
        dAgg = {
          productId: item.productId,
          code: item.product.code ?? null,
          name: item.product.name,
          qtyDec: Money.decimal(0),
          costStrings: [],
          revStrings: [],
          dispenseIds: new Set<number>(),
        };
        drugMap.set(item.productId, dAgg);
      }
      dAgg.qtyDec = dAgg.qtyDec.plus(qtyDec);
      dAgg.costStrings.push(costStr);
      dAgg.revStrings.push(revStr);
      dAgg.dispenseIds.add(item.dispenseRecord.id);

      const dept = item.dispenseRecord.prescription?.encounter?.department;
      const deptKey = dept ? String(dept.id) : 'unassigned';
      let deptAgg = deptMap.get(deptKey);
      if (!deptAgg) {
        deptAgg = {
          departmentId: dept?.id ?? null,
          departmentName: dept?.name ?? 'أقسام غير محددة',
          qtyDec: Money.decimal(0),
          costStrings: [],
          revStrings: [],
        };
        deptMap.set(deptKey, deptAgg);
      }
      deptAgg.qtyDec = deptAgg.qtyDec.plus(qtyDec);
      deptAgg.costStrings.push(costStr);
      deptAgg.revStrings.push(revStr);

      const doc = item.dispenseRecord.prescription?.doctor;
      const docKey = doc ? String(doc.id) : 'unassigned';
      let docAgg = docMap.get(docKey);
      if (!docAgg) {
        docAgg = {
          doctorId: doc?.id ?? null,
          doctorName: doc?.fullName ?? 'غير محدد',
          qtyDec: Money.decimal(0),
          costStrings: [],
          revStrings: [],
          prescriptionIds: new Set<number>(),
        };
        docMap.set(docKey, docAgg);
      }
      docAgg.qtyDec = docAgg.qtyDec.plus(qtyDec);
      docAgg.costStrings.push(costStr);
      docAgg.revStrings.push(revStr);
      if (item.dispenseRecord.prescription?.id) {
        docAgg.prescriptionIds.add(item.dispenseRecord.prescription.id);
      }
    }

    const topDrugs = Array.from(drugMap.values())
      .map((d) => {
        const costText = Money.toDbString(Money.sumPosted(...d.costStrings));
        const revText = Money.toDbString(Money.sumPosted(...d.revStrings));
        return {
          productId: d.productId,
          code: d.code,
          name: d.name,
          totalQty: Money.toDb(d.qtyDec),
          costValue: Money.toDb(costText),
          costValueText: costText,
          revenueValue: Money.toDb(revText),
          revenueValueText: revText,
          dispenseCount: d.dispenseIds.size,
        };
      })
      .sort((a, b) => b.totalQty - a.totalQty);

    const byDepartment = Array.from(deptMap.values())
      .map((d) => {
        const costText = Money.toDbString(Money.sumPosted(...d.costStrings));
        const revText = Money.toDbString(Money.sumPosted(...d.revStrings));
        return {
          departmentId: d.departmentId,
          departmentName: d.departmentName,
          totalQty: Money.toDb(d.qtyDec),
          costValue: Money.toDb(costText),
          costValueText: costText,
          revenueValue: Money.toDb(revText),
          revenueValueText: revText,
        };
      })
      .sort((a, b) => b.revenueValue - a.revenueValue);

    const byDoctor = Array.from(docMap.values())
      .map((d) => {
        const costText = Money.toDbString(Money.sumPosted(...d.costStrings));
        const revText = Money.toDbString(Money.sumPosted(...d.revStrings));
        return {
          doctorId: d.doctorId,
          doctorName: d.doctorName,
          totalQty: Money.toDb(d.qtyDec),
          costValue: Money.toDb(costText),
          costValueText: costText,
          revenueValue: Money.toDb(revText),
          revenueValueText: revText,
          prescriptionCount: d.prescriptionIds.size,
        };
      })
      .sort((a, b) => b.revenueValue - a.revenueValue);

    return {
      topDrugs,
      byDepartment,
      byDoctor,
      summary: {
        distinctDrugsCount: drugMap.size,
        totalDispensedQty: Money.toDb(totalQtyDec),
        totalCostValueText: Money.toDbString(
          Money.sumPosted(...allCostStrings),
        ),
        totalRevenueValueText: Money.toDbString(
          Money.sumPosted(...allRevStrings),
        ),
      },
    };
  }

  /**
   * 6. تقرير فروقات الجرد والتسويات المخزنية والإتلاف
   */
  async getCountVariancesAndAdjustments(
    hospitalId: number,
    options?: { from?: Date; to?: Date; warehouseId?: number },
  ) {
    await this.assertWarehouseScope(hospitalId, options?.warehouseId);

    let toEnd: Date | undefined;
    if (options?.to) {
      toEnd = new Date(options.to);
      toEnd.setHours(23, 59, 59, 999);
    }

    const dateFilter =
      options?.from || toEnd
        ? {
            ...(options?.from ? { gte: options.from } : {}),
            ...(toEnd ? { lte: toEnd } : {}),
          }
        : undefined;

    const [postedCounts, adjustTxns] = await Promise.all([
      this.prisma.inventoryCount.findMany({
        where: {
          hospitalId,
          status: 'POSTED',
          ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
          ...(dateFilter ? { updatedAt: dateFilter } : {}),
        },
        include: {
          warehouse: { select: { id: true, name: true } },
          approvedBy: { select: { id: true, fullName: true } },
          lines: true,
        },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.stockTransaction.findMany({
        where: {
          hospitalId,
          type: StockTransactionType.ADJUST,
          ...(options?.warehouseId ? { warehouseId: options.warehouseId } : {}),
          ...(dateFilter ? { createdAt: dateFilter } : {}),
        },
        include: {
          warehouse: { select: { id: true, name: true } },
          product: { select: { id: true, code: true, name: true } },
          createdBy: { select: { id: true, fullName: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const totalSurplusAll: string[] = [];
    const totalShortageAll: string[] = [];

    const counts = postedCounts.map((c) => {
      const surplusVals: string[] = [];
      const shortageVals: string[] = [];
      let varianceLinesCount = 0;

      for (const l of c.lines) {
        const varDec = Money.decimal(l.variance);
        if (!varDec.isZero()) {
          varianceLinesCount++;
          const valStr = Money.toDbString(
            varDec.abs().times(Money.decimal(l.costPrice)),
          );
          if (varDec.gt(0)) {
            surplusVals.push(valStr);
            totalSurplusAll.push(valStr);
          } else {
            shortageVals.push(valStr);
            totalShortageAll.push(valStr);
          }
        }
      }

      const sDec = Money.sumPosted(...surplusVals);
      const shDec = Money.sumPosted(...shortageVals);
      const netDec = sDec.minus(shDec);

      return {
        id: c.id,
        date: c.updatedAt,
        type: c.type,
        warehouseName: c.warehouse.name,
        approvedByName: c.approvedBy?.fullName ?? null,
        totalLines: c.lines.length,
        varianceLinesCount,
        surplusValueText: Money.toDbString(sDec),
        shortageValueText: Money.toDbString(shDec),
        netVarianceText: Money.toDbString(netDec),
      };
    });

    const manualAdjValStrings: string[] = [];
    const adjustments = adjustTxns.map((t) => {
      const qtyDec = Money.decimal(t.quantity);
      const signedCostDec = qtyDec.lt(0)
        ? Money.decimal(t.totalCost).abs().negated()
        : Money.decimal(t.totalCost).abs();
      const signedCostStr = Money.toDbString(signedCostDec);
      if (t.referenceType !== 'INVENTORY_COUNT') {
        manualAdjValStrings.push(signedCostStr);
      }

      return {
        id: t.id,
        createdAt: t.createdAt,
        productName: t.product.name,
        productCode: t.product.code ?? null,
        warehouseName: t.warehouse?.name ?? '—',
        quantity: Money.toDb(qtyDec),
        totalCostText: signedCostStr,
        referenceType: t.referenceType ?? 'MANUAL',
        notes: t.notes ?? null,
        createdByName: t.createdBy?.fullName ?? null,
      };
    });

    const totalSurplusDec = Money.sumPosted(...totalSurplusAll);
    const totalShortageDec = Money.sumPosted(...totalShortageAll);
    const netCountDec = totalSurplusDec.minus(totalShortageDec);
    const manualNetDec = Money.sumPosted(...manualAdjValStrings);

    return {
      counts,
      adjustments,
      summary: {
        postedCountsCount: counts.length,
        totalSurplusValueText: Money.toDbString(totalSurplusDec),
        totalShortageValueText: Money.toDbString(totalShortageDec),
        netCountVarianceText: Money.toDbString(netCountDec),
        manualAdjustmentsCount: adjustments.filter(
          (a) => a.referenceType !== 'INVENTORY_COUNT',
        ).length,
        manualAdjustmentNetValueText: Money.toDbString(manualNetDec),
      },
    };
  }
}
