import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, ProductType } from '@prisma/client';
import { AccountingService } from '../accounting/accounting.service';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from './inventory.service';

describe('InventoryService — Unified Alerts Hub', () => {
  let service: InventoryService;

  const prisma = {
    warehouse: { findFirst: jest.fn() },
    productStock: { findMany: jest.fn() },
    inventoryBatchRestriction: { findMany: jest.fn() },
    pharmacyWarehousePolicy: { findUnique: jest.fn() },
    product: { findMany: jest.fn() },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-12-14T12:00:00Z'));
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        { provide: PrismaService, useValue: prisma },
        { provide: AccountingService, useValue: {} },
      ],
    }).compile();

    service = module.get<InventoryService>(InventoryService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('rejects invalid expiryDays window', async () => {
    await expect(
      service.monitorStockLevels(1, { expiryDays: 500 }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects warehouseId outside hospital', async () => {
    prisma.warehouse.findFirst.mockResolvedValue(null);
    await expect(
      service.monitorStockLevels(1, { warehouseId: 999 }),
    ).rejects.toThrow(NotFoundException);
  });

  it('detects per-warehouse pharmacy stockout while main warehouse has stock and deduplicates at-risk financial value', async () => {
    prisma.warehouse.findFirst.mockResolvedValue({ id: 4 });
    prisma.pharmacyWarehousePolicy.findUnique.mockResolvedValue({
      hospitalId: 1,
      warehouseId: 4,
      warehouse: { id: 4, name: 'صيدلية العيادات', isActive: true },
    });

    prisma.product.findMany.mockResolvedValue([
      {
        id: 101,
        code: 'DRG-101',
        name: 'Amoxicillin 500mg',
        type: ProductType.DRUG,
        minStock: new Prisma.Decimal('10.000'),
        isActive: true,
      },
    ]);

    // Main warehouse has 50.000 valid Amoxicillin; Pharmacy has 2 expired & quarantined units
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 11,
        warehouseId: 1,
        warehouse: { id: 1, name: 'المخزن الرئيسي', isActive: true },
        productId: 101,
        quantity: new Prisma.Decimal('50.000'),
        minStock: new Prisma.Decimal('10.000'),
        unitCost: new Prisma.Decimal('2.0000'),
        batchNumber: 'MAIN-1',
        expiryDate: new Date('2027-06-01T00:00:00Z'),
        product: {
          id: 101,
          code: 'DRG-101',
          name: 'Amoxicillin 500mg',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('2.0000'),
          minStock: new Prisma.Decimal('10.000'),
          isActive: true,
        },
      },
      {
        id: 12,
        warehouseId: 4,
        warehouse: { id: 4, name: 'صيدلية العيادات', isActive: true },
        productId: 101,
        quantity: new Prisma.Decimal('2.000'),
        minStock: new Prisma.Decimal('10.000'),
        unitCost: new Prisma.Decimal('2.5000'),
        batchNumber: 'EXP-1',
        expiryDate: new Date('2026-12-01T00:00:00Z'),
        product: {
          id: 101,
          code: 'DRG-101',
          name: 'Amoxicillin 500mg',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('2.0000'),
          minStock: new Prisma.Decimal('10.000'),
          isActive: true,
        },
      },
      {
        id: 13,
        warehouseId: 4,
        warehouse: { id: 4, name: 'صيدلية العيادات', isActive: true },
        productId: 202,
        quantity: new Prisma.Decimal('4.000'),
        minStock: new Prisma.Decimal('0.000'),
        unitCost: new Prisma.Decimal('3.2500'),
        batchNumber: 'SOON-1',
        expiryDate: new Date('2027-01-10T00:00:00Z'),
        product: {
          id: 202,
          code: 'DRG-202',
          name: 'Insulin Pens',
          type: ProductType.DRUG,
          costPrice: new Prisma.Decimal('3.2500'),
          minStock: new Prisma.Decimal('0.000'),
          isActive: true,
        },
      },
    ]);

    prisma.inventoryBatchRestriction.findMany.mockResolvedValue([
      {
        productId: 101,
        batchNumber: 'EXP-1',
        status: 'QUARANTINED',
        reason: 'Expired batch isolated',
      },
    ]);

    const result = await service.monitorStockLevels(1, {
      warehouseId: 4,
      expiryDays: 30,
    });

    expect(result.lowStock).toHaveLength(1);
    expect(result.lowStock[0]).toMatchObject({
      productId: 101,
      warehouseId: 4,
      currentStock: 0,
      otherWarehousesStock: 50,
      severity: 'OUT_OF_STOCK',
      suggestedAction: 'MATERIAL_REQUEST',
    });

    expect(result.expired).toHaveLength(1);
    expect(result.expired[0]).toMatchObject({
      stockId: 12,
      atRiskValueText: '5.000',
      restrictionStatus: 'QUARANTINED',
    });

    expect(result.expiringSoon).toHaveLength(1);
    expect(result.expiringSoon[0]).toMatchObject({
      stockId: 13,
      atRiskValueText: '13.000',
    });

    expect(result.restricted).toHaveLength(1);
    expect(result.restricted[0]).toMatchObject({
      stockId: 12,
      atRiskValueText: '5.000',
      restrictionStatus: 'QUARANTINED',
    });

    // stockId=12 (5.000) is both expired & quarantined, so totalAtRiskValueText = 5.000 + 13.000 = 18.000 (not 23.000!)
    expect(result.summary).toMatchObject({
      lowStockCount: 1,
      outOfStockCount: 1,
      expiringSoonCount: 1,
      expiredCount: 1,
      restrictedCount: 1,
      expiredValueText: '5.000',
      expiringValueText: '13.000',
      restrictedValueText: '5.000',
      totalAtRiskValueText: '18.000',
      expiryDays: 30,
    });
  });
});
