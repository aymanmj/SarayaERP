import { NotFoundException } from '@nestjs/common';
import { IntegrationDirection, IntegrationProtocol } from '@prisma/client';
import { IntegrationController } from './integration.controller';
import type { PrismaService } from '../prisma/prisma.service';
import type { OutboundQueueService } from './outbound-queue.service';
import type { IntegrationService } from './integration.service';
import type { JwtPayload } from '../auth/jwt-payload.type';

function makeReq(hospitalId: number) {
  return {
    user: {
      sub: 1,
      hospitalId,
      roles: ['ADMIN'],
      permissions: ['integration:manage'],
    } as JwtPayload,
  };
}

describe('IntegrationController tenant isolation & diagnostics', () => {
  it('blocks cross-tenant updateDevice, deleteDevice, getMappings, createMapping, and deleteMapping', async () => {
    const prismaMock = {
      medicalDevice: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
        delete: jest.fn(),
      },
      labTest: {
        findFirst: jest.fn().mockResolvedValue({ id: 9 }),
      },
      testMapping: {
        findMany: jest.fn(),
        create: jest.fn(),
        findFirst: jest.fn().mockResolvedValue(null),
        delete: jest.fn(),
      },
      integrationLog: {
        findMany: jest.fn(),
      },
    };
    const controller = new IntegrationController(
      prismaMock as unknown as PrismaService,
      {} as OutboundQueueService,
      {} as IntegrationService,
    );

    const req = makeReq(2);
    await expect(
      controller.updateDevice(req, 10, { name: 'Hacked' }),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.medicalDevice.update).not.toHaveBeenCalled();

    await expect(controller.deleteDevice(req, 10)).rejects.toThrow(
      NotFoundException,
    );
    expect(prismaMock.medicalDevice.delete).not.toHaveBeenCalled();

    await expect(controller.getMappings(req, 10)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      controller.createMapping(req, 10, { labTestId: 9, deviceCode: 'GLU' }),
    ).rejects.toThrow(NotFoundException);
    await expect(controller.deleteMapping(req, 55)).rejects.toThrow(
      NotFoundException,
    );
    expect(prismaMock.testMapping.delete).not.toHaveBeenCalled();
  });

  it('creates mapping only when both device and labTest belong to caller hospital', async () => {
    const prismaMock = {
      medicalDevice: {
        findFirst: jest.fn().mockResolvedValue({ id: 4 }),
      },
      labTest: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      testMapping: {
        create: jest.fn(),
      },
    };
    const controller = new IntegrationController(
      prismaMock as unknown as PrismaService,
      {} as OutboundQueueService,
      {} as IntegrationService,
    );

    await expect(
      controller.createMapping(makeReq(1), 4, {
        labTestId: 999,
        deviceCode: 'WBC',
      }),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.testMapping.create).not.toHaveBeenCalled();
  });

  it('delegates listener status, testConnection, simulate, and retry with hospitalId', async () => {
    const integrationServiceMock = {
      getListenerStatus: jest.fn().mockReturnValue({
        hl7Port: 6661,
        hl7Listening: true,
        astmPort: 6662,
        astmListening: true,
      }),
      testDeviceConnection: jest.fn().mockResolvedValue({
        deviceId: 7,
        reachable: true,
        latencyMs: 12,
      }),
      simulateInboundMessage: jest.fn().mockResolvedValue({
        id: 88,
        direction: IntegrationDirection.INBOUND,
        status: 'SUCCESS',
      }),
      retryInboundLog: jest.fn().mockResolvedValue({
        queued: true,
        logId: 88,
        protocol: 'ASTM',
      }),
    };
    const outboundQueueMock = {
      getQueueStatus: jest.fn().mockResolvedValue({
        waiting: 0,
        active: 0,
        failed: 0,
      }),
    };

    const controller = new IntegrationController(
      {} as PrismaService,
      outboundQueueMock as unknown as OutboundQueueService,
      integrationServiceMock as unknown as IntegrationService,
    );

    const status = await controller.getListenerStatus();
    expect(status.listeners.astmPort).toBe(6662);
    expect(status.queue).toEqual({ waiting: 0, active: 0, failed: 0 });

    await controller.testConnection(makeReq(3), 7);
    expect(integrationServiceMock.testDeviceConnection).toHaveBeenCalledWith(
      3,
      7,
    );

    await controller.simulateMessage(makeReq(3), 7, {
      rawMessage: 'H|\\^&|||MINDRAY',
      protocol: IntegrationProtocol.ASTM_E1394,
    });
    expect(integrationServiceMock.simulateInboundMessage).toHaveBeenCalledWith(
      3,
      7,
      'H|\\^&|||MINDRAY',
      IntegrationProtocol.ASTM_E1394,
    );

    await controller.retryLog(makeReq(3), 88);
    expect(integrationServiceMock.retryInboundLog).toHaveBeenCalledWith(3, 88);
  });
});
