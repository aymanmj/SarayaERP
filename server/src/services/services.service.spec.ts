import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ServiceType } from '@prisma/client';
import { ServicesService } from './services.service';
import type { PrismaService } from '../prisma/prisma.service';

describe('ServicesService Money & Tenant Isolation (FLOW04 & SEC03)', () => {
  it('stores 4-decimal unit prices via Money.toUnitDbString and rejects invalid or negative prices', async () => {
    const createMock = jest.fn().mockResolvedValue({ id: 10 });
    const updateMock = jest.fn().mockResolvedValue({ id: 10 });

    const prismaMock = {
      serviceItem: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 10 }),
        create: createMock,
        update: updateMock,
      },
    };

    const service = new ServicesService(prismaMock as unknown as PrismaService);

    await service.create(1, {
      code: 'LAB-CBC',
      name: 'Complete Blood Count',
      type: ServiceType.LAB,
      defaultPrice: '45.1255',
    });

    expect(createMock.mock.calls).toMatchObject([
      [
        {
          data: {
            hospitalId: 1,
            code: 'LAB-CBC',
            defaultPrice: '45.1255',
          },
        },
      ],
    ]);

    await service.update(1, 10, { defaultPrice: 50.5 });
    expect(updateMock.mock.calls).toMatchObject([
      [
        {
          where: { id: 10 },
          data: {
            defaultPrice: '50.5000',
          },
        },
      ],
    ]);

    await expect(
      service.create(1, {
        code: 'BAD-1',
        name: 'Negative Service',
        type: ServiceType.LAB,
        defaultPrice: '-1.500',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.create(1, {
        code: 'BAD-2',
        name: 'Non-numeric Service',
        type: ServiceType.LAB,
        defaultPrice: 'abc',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects cross-hospital update attempts with NotFoundException', async () => {
    const updateMock = jest.fn();
    const prismaMock = {
      serviceItem: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: updateMock,
      },
    };

    const service = new ServicesService(prismaMock as unknown as PrismaService);

    await expect(
      service.update(2, 10, { defaultPrice: '99.0000' }),
    ).rejects.toThrow(NotFoundException);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
