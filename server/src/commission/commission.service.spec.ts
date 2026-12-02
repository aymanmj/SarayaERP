import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma, ServiceType } from '@prisma/client';
import { CommissionService } from './commission.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('CommissionService Money 6-decimal rates (FLOW04)', () => {
  it('preserves 6-decimal rate precision for string decimal doctorRate and hospitalRate', async () => {
    const createMock = jest.fn().mockResolvedValue({ id: 1 });
    const updateMock = jest.fn().mockResolvedValue({ id: 2 });

    const prismaMock = {
      user: {
        findFirst: jest.fn().mockResolvedValue({ id: 12 }),
      },
      commissionRule: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 2 }),
        create: createMock,
        update: updateMock,
      },
    };

    const service = new CommissionService(
      prismaMock as unknown as PrismaService,
    );

    await service.upsert(1, {
      serviceType: ServiceType.SURGERY,
      doctorId: 12,
      doctorRate: '33.333333',
    });

    expect(createMock).toHaveBeenCalledWith({
      data: {
        hospitalId: 1,
        serviceType: ServiceType.SURGERY,
        doctorId: 12,
        doctorRate: '33.333333',
        hospitalRate: '66.666667',
      },
    });

    await service.upsert(1, {
      serviceType: ServiceType.CONSULTATION,
      doctorId: null,
      doctorRate: 15.125,
    });

    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 2 },
      data: {
        doctorRate: '15.125000',
        hospitalRate: '84.875000',
      },
    });
  });

  it('rejects negative, >100, and non-numeric doctorRate inputs', async () => {
    const prismaMock = {
      commissionRule: { findFirst: jest.fn() },
    };
    const service = new CommissionService(
      prismaMock as unknown as PrismaService,
    );

    await expect(
      service.upsert(1, {
        serviceType: ServiceType.LAB,
        doctorRate: '-0.001',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.upsert(1, {
        serviceType: ServiceType.LAB,
        doctorRate: '100.000001',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.upsert(1, {
        serviceType: ServiceType.LAB,
        doctorRate: 'not-a-rate',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('reads stored Prisma Decimal rate cleanly in getDoctorRate and throws if doctor missing', async () => {
    const prismaMock = {
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      commissionRule: {
        findFirst: jest.fn().mockResolvedValueOnce({
          doctorRate: new Prisma.Decimal('42.500000'),
        }),
      },
    };
    const service = new CommissionService(
      prismaMock as unknown as PrismaService,
    );

    await expect(
      service.upsert(1, {
        serviceType: ServiceType.SURGERY,
        doctorId: 99,
        doctorRate: '20',
      }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.getDoctorRate(1, 5, ServiceType.SURGERY),
    ).resolves.toBe(42.5);
  });
});
