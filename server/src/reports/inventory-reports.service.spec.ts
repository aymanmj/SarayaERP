import { NotFoundException } from '@nestjs/common';
import { Prisma, ProductType, StockTransactionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryReportsService } from './inventory-reports.service';

describe('InventoryReportsService', () => {
  let service: InventoryReportsService;

  const prisma = {
    warehouse: { findFirst: jest.fn() },
    product: { findFirst: jest.fn() },
    productStock: { findMany: jest.fn() },
    stockTransaction: { findMany: jest.fn() },
    inventoryBatchRestriction: { findMany: jest.fn() },
    dispenseItem: { findMany: jest.fn() },
    inventoryCount: { findMany: jest.fn() },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T12:00:00Z'));
    service = new InventoryReportsService(prisma as unknown as PrismaService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('computes inventory valuation using Money 3-decimal precision', async () => {
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 1,
        warehouseId: 1,
        warehouse: { id: 1, name: 'المخزن الرئيسي' },
        productId: 10,
        quantity: new Prisma.Decimal('10.000'),
        unitCost: new Prisma.Decimal('2.3450'),
        product: {
          id: 10,
          code: 'DRG-10',
          name: 'Paracetamol',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('2.0000'),
          sellPrice: new Prisma.Decimal('4.0000'),
        },
      },
    ]);

    const res = await service.getInventoryValuation(1);
    expect(res.summary).toMatchObject({
      totalSkus: 1,
      totalUnits: 10,
      totalCostValueText: '23.450',
      totalRetailValueText: '40.000',
      potentialMarginText: '16.550',
    });
  });

  it('computes stock card opening balance and running balances sequentially', async () => {
    prisma.product.findFirst.mockResolvedValue({
      id: 10,
      code: 'DRG-10',
      name: 'Paracetamol',
      type: ProductType.DRUG,
      costPrice: new Prisma.Decimal('2.0000'),
      sellPrice: new Prisma.Decimal('4.0000'),
      stockOnHand: new Prisma.Decimal('13.000'),
    });
    prisma.stockTransaction.findMany.mockResolvedValue([
      {
        id: 1,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        type: StockTransactionType.IN,
        quantity: new Prisma.Decimal('20.000'),
        unitCost: new Prisma.Decimal('2.0000'),
        totalCost: new Prisma.Decimal('40.000'),
        batchNumber: 'B1',
        expiryDate: null,
        referenceType: 'GRN',
        notes: null,
        warehouse: { id: 1, name: 'Main' },
        createdBy: { id: 1, fullName: 'Admin' },
      },
      {
        id: 2,
        createdAt: new Date('2026-12-10T10:00:00Z'),
        type: StockTransactionType.OUT,
        quantity: new Prisma.Decimal('7.000'),
        unitCost: new Prisma.Decimal('2.0000'),
        totalCost: new Prisma.Decimal('14.000'),
        batchNumber: 'B1',
        expiryDate: null,
        referenceType: 'PRESCRIPTION',
        notes: null,
        warehouse: { id: 1, name: 'Main' },
        createdBy: { id: 2, fullName: 'Pharm' },
      },
    ]);

    const card = await service.getStockCard(1, {
      productId: 10,
      from: new Date('2026-12-05T00:00:00Z'),
    });

    expect(card.openingBalance).toBe(20);
    expect(card.totalOutQty).toBe(7);
    expect(card.closingBalance).toBe(13);
    expect(card.movements).toHaveLength(1);
    expect(card.movements[0].signedQuantity).toBe(-7);
    expect(card.movements[0].balanceAfter).toBe(13);
  });

  it('rejects unknown warehouse in getSlowMovingAndDeadStock', async () => {
    prisma.warehouse.findFirst.mockResolvedValue(null);
    await expect(
      service.getSlowMovingAndDeadStock(1, { warehouseId: 999 }),
    ).rejects.toThrow(NotFoundException);
  });

  it('buckets expiry loss forecast across 0-30, 31-60, 61-90, 91-180 and EXPIRED horizons', async () => {
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 1,
        warehouseId: 1,
        warehouse: { id: 1, name: 'Pharmacy' },
        productId: 10,
        quantity: new Prisma.Decimal('5.000'),
        unitCost: new Prisma.Decimal('10.0000'),
        batchNumber: 'EXP-OLD',
        expiryDate: new Date('2026-12-01T00:00:00Z'),
        product: {
          id: 10,
          code: 'D-10',
          name: 'Drug A',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('10.0000'),
        },
      },
      {
        id: 2,
        warehouseId: 1,
        warehouse: { id: 1, name: 'Pharmacy' },
        productId: 11,
        quantity: new Prisma.Decimal('3.000'),
        unitCost: new Prisma.Decimal('5.0000'),
        batchNumber: 'SOON-20',
        expiryDate: new Date('2027-01-03T00:00:00Z'),
        product: {
          id: 11,
          code: 'D-11',
          name: 'Drug B',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('5.0000'),
        },
      },
    ]);
    prisma.inventoryBatchRestriction.findMany.mockResolvedValue([]);

    const forecast = await service.getExpiryLossForecast(1);
    expect(forecast.summary).toMatchObject({
      totalBatches: 2,
      expiredValueText: '50.000',
      totalAtRiskValueText: '65.000',
    });
  });

  it('aggregates drug consumption by drug, department, and doctor with Money precision', async () => {
    prisma.dispenseItem.findMany.mockResolvedValue([
      {
        productId: 50,
        quantity: new Prisma.Decimal('4.000'),
        totalAmount: new Prisma.Decimal('24.500'),
        product: {
          id: 50,
          code: 'D-50',
          name: 'Azithromycin',
          costPrice: new Prisma.Decimal('3.2500'),
        },
        dispenseRecord: {
          id: 1,
          prescription: {
            id: 7,
            doctor: { id: 9, fullName: 'د. أحمد' },
            encounter: { department: { id: 3, name: 'الباطنة' } },
          },
        },
      },
    ]);

    const res = await service.getDrugConsumptionReport(1);
    expect(res.summary).toMatchObject({
      distinctDrugsCount: 1,
      totalDispensedQty: 4,
      totalCostValueText: '13.000',
      totalRevenueValueText: '24.500',
    });
    expect(res.byDepartment[0].departmentName).toBe('الباطنة');
    expect(res.byDoctor[0].doctorName).toBe('د. أحمد');
  });

  it('summarizes posted inventory counts surplus/shortage and manual adjustments', async () => {
    prisma.inventoryCount.findMany.mockResolvedValue([
      {
        id: 15,
        updatedAt: new Date('2026-12-12T00:00:00Z'),
        type: 'FULL',
        warehouse: { id: 1, name: 'Main' },
        approvedBy: { id: 2, fullName: 'Auditor' },
        lines: [
          {
            variance: new Prisma.Decimal('2.000'),
            costPrice: new Prisma.Decimal('5.0000'),
          },
          {
            variance: new Prisma.Decimal('-1.000'),
            costPrice: new Prisma.Decimal('3.500'),
          },
        ],
      },
    ]);
    prisma.stockTransaction.findMany.mockResolvedValue([]);

    const res = await service.getCountVariancesAndAdjustments(1);
    expect(res.summary).toMatchObject({
      postedCountsCount: 1,
      totalSurplusValueText: '10.000',
      totalShortageValueText: '3.500',
      netCountVarianceText: '6.500',
    });
  });
});
