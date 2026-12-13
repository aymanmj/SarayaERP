import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Prisma, ProductType, StockTransactionType } from '@prisma/client';
import { AccountingService } from '../accounting/accounting.service';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryCountService } from './inventory-count.service';

describe('InventoryCountService', () => {
  let service: InventoryCountService;
  const prisma = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    user: {
      findFirst: jest.fn(),
    },
    warehouse: {
      findFirst: jest.fn(),
    },
    productStock: {
      findMany: jest.fn(),
    },
    purchaseOrder: {
      count: jest.fn(),
    },
    inventoryCount: {
      count: jest.fn(),
      groupBy: jest.fn(),
      create: jest.fn(),
    },
    inventoryCountLine: {
      createMany: jest.fn(),
    },
    inventoryBatchRestriction: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditLog: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 1 }),
    },
    stockTransaction: {
      findMany: jest.fn(),
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-11-15T12:00:00Z'));
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryCountService,
        { provide: PrismaService, useValue: prisma },
        { provide: AccountingService, useValue: {} },
      ],
    }).compile();

    service = module.get<InventoryCountService>(InventoryCountService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('rejects getDashboardStats when warehouseId does not belong to hospital', async () => {
    prisma.warehouse.findFirst.mockResolvedValue(null);

    await expect(service.getDashboardStats(1, 999)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('reconstructs 6-month UTC stockTrend accurately using Money for IN, OUT, and signed ADJUST', async () => {
    prisma.warehouse.findFirst.mockResolvedValue({ id: 5 });
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 1,
        productId: 10,
        quantity: new Prisma.Decimal('100.000'),
        minStock: new Prisma.Decimal('10.000'),
        product: {
          id: 10,
          name: 'Surgical Gloves',
          costPrice: new Prisma.Decimal('10.000'),
          minStock: new Prisma.Decimal('10.000'),
          isActive: true,
        },
      },
    ]);
    prisma.purchaseOrder.count.mockResolvedValue(2);
    prisma.inventoryCount.count.mockResolvedValue(1);
    prisma.inventoryCount.groupBy.mockResolvedValue([]);

    // Current value = 1000.000 (Nov 2026)
    // Nov 2026 delta = +250.000 (IN 300.000, OUT 50.000) -> Oct end = 750.000
    // Oct 2026 delta = -120.500 (negative ADJUST -120.500) -> Sep end = 870.500
    // Sep 2026 delta = +20.500 (positive ADJUST +20.500) -> Aug end = 850.000
    // Jun-Aug deltas = 0 -> Jun, Jul, Aug = 850.000
    prisma.stockTransaction.findMany.mockResolvedValue([
      {
        type: StockTransactionType.IN,
        quantity: new Prisma.Decimal('30'),
        baseQuantity: new Prisma.Decimal('30'),
        totalCost: new Prisma.Decimal('300.000'),
        createdAt: new Date('2026-11-05T10:00:00Z'),
      },
      {
        type: StockTransactionType.OUT,
        quantity: new Prisma.Decimal('5'),
        baseQuantity: new Prisma.Decimal('5'),
        totalCost: new Prisma.Decimal('50.000'),
        createdAt: new Date('2026-11-10T10:00:00Z'),
      },
      {
        type: StockTransactionType.ADJUST,
        quantity: new Prisma.Decimal('-12'),
        baseQuantity: new Prisma.Decimal('-12'),
        totalCost: new Prisma.Decimal('120.500'),
        createdAt: new Date('2026-10-14T10:00:00Z'),
      },
      {
        type: StockTransactionType.ADJUST,
        quantity: new Prisma.Decimal('2'),
        baseQuantity: new Prisma.Decimal('2'),
        totalCost: new Prisma.Decimal('20.500'),
        createdAt: new Date('2026-09-03T10:00:00Z'),
      },
    ]);

    const result = await service.getDashboardStats(1, 5);

    expect(result.totalValueText).toBe('1000.000');
    expect(result.stockTrend).toEqual([
      { name: '2026-06', value: 850, valueText: '850.000' },
      { name: '2026-07', value: 850, valueText: '850.000' },
      { name: '2026-08', value: 850, valueText: '850.000' },
      { name: '2026-09', value: 870.5, valueText: '870.500' },
      { name: '2026-10', value: 750, valueText: '750.000' },
      { name: '2026-11', value: 1000, valueText: '1000.000' },
    ]);
  });

  it('clamps reconstructed historical stockTrend values at 0.000 instead of negative', async () => {
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 1,
        productId: 10,
        quantity: new Prisma.Decimal('10.000'),
        minStock: new Prisma.Decimal('1.000'),
        product: {
          id: 10,
          name: 'Mask',
          costPrice: new Prisma.Decimal('5.000'),
          minStock: new Prisma.Decimal('1.000'),
          isActive: true,
        },
      },
    ]);
    prisma.purchaseOrder.count.mockResolvedValue(0);
    prisma.inventoryCount.count.mockResolvedValue(0);
    prisma.inventoryCount.groupBy.mockResolvedValue([]);
    prisma.stockTransaction.findMany.mockResolvedValue([
      {
        type: StockTransactionType.IN,
        quantity: new Prisma.Decimal('20'),
        baseQuantity: new Prisma.Decimal('20'),
        totalCost: new Prisma.Decimal('200.000'),
        createdAt: new Date('2026-11-01T10:00:00Z'),
      },
    ]);

    const result = await service.getDashboardStats(1);
    expect(result.stockTrend[5].value).toBe(50);
    expect(result.stockTrend[4]).toEqual({
      name: '2026-10',
      value: 0,
      valueText: '0.000',
    });
  });

  it('evaluates lowStockCount per warehouse excluding quarantined batches', async () => {
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 1,
        warehouseId: 4,
        warehouse: { id: 4, name: 'Pharmacy', isActive: true },
        productId: 10,
        quantity: new Prisma.Decimal('25.000'),
        minStock: new Prisma.Decimal('20.000'),
        batchNumber: 'B-QUAR',
        expiryDate: null,
        product: {
          id: 10,
          code: 'D-10',
          name: 'Cefuroxime',
          costPrice: new Prisma.Decimal('5.000'),
          minStock: new Prisma.Decimal('20.000'),
          isActive: true,
        },
      },
    ]);
    prisma.inventoryBatchRestriction.findMany.mockResolvedValue([
      { productId: 10, batchNumber: 'B-QUAR' },
    ]);
    prisma.purchaseOrder.count.mockResolvedValue(0);
    prisma.inventoryCount.count.mockResolvedValue(0);
    prisma.inventoryCount.groupBy.mockResolvedValue([]);
    prisma.stockTransaction.findMany.mockResolvedValue([]);

    const result = await service.getDashboardStats(1);
    expect(result.lowStockCount).toBe(1);
    expect(result.lowStockItems[0]).toMatchObject({
      name: 'Cefuroxime',
      qty: 0,
      limit: 20,
      severity: 'OUT_OF_STOCK',
    });
  });

  it('supports cycle-count scoping by productType and onlyControlled in createDraftCount', async () => {
    prisma.$transaction.mockImplementation(
      (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma),
    );
    prisma.$executeRaw.mockResolvedValue(1);
    prisma.$queryRaw.mockResolvedValue([{ id: 4 }]);
    prisma.user.findFirst.mockResolvedValue({ id: 9, hospitalId: 1 });
    prisma.productStock.findMany.mockResolvedValue([
      {
        id: 12,
        warehouseId: 4,
        productId: 77,
        batchNumber: 'CTRL-1',
        expiryDate: null,
        quantity: new Prisma.Decimal('8.000'),
        version: 2,
        product: {
          id: 77,
          hospitalId: 1,
          costPrice: new Prisma.Decimal('15.0000'),
          version: 3,
        },
      },
    ]);
    prisma.inventoryCount.create.mockResolvedValue({ id: 55, status: 'DRAFT' });
    prisma.inventoryCountLine.createMany.mockResolvedValue({ count: 1 });

    const created = await service.createDraftCount({
      hospitalId: 1,
      warehouseId: 4,
      userId: 9,
      type: 'SPOT_CHECK',
      productType: ProductType.DRUG,
      onlyControlled: true,
      notes: 'Controlled cycle count',
    });

    expect(created).toEqual({ id: 55, status: 'DRAFT' });
    expect(prisma.productStock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          hospitalId: 1,
          warehouseId: 4,
          product: {
            type: ProductType.DRUG,
            isControlled: true,
          },
        },
      }),
    );
  });
});
