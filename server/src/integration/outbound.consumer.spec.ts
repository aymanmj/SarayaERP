import { Test, TestingModule } from '@nestjs/testing';
import { OutboundConsumer } from './outbound.consumer';
import { ConnectivityService } from '../common/services/connectivity.service';
import { PrismaService } from '../prisma/prisma.service';
import { ModuleRef } from '@nestjs/core';

interface MockConsumerWithWorker {
  worker: {
    pause: jest.Mock;
    resume: jest.Mock;
  };
}

describe('OutboundConsumer', () => {
  let consumer: OutboundConsumer;
  let connectivityService: {
    isOnline: jest.Mock;
  };
  let prismaService: Record<string, unknown>;
  let moduleRef: {
    get: jest.Mock;
  };

  beforeEach(async () => {
    connectivityService = {
      isOnline: jest.fn().mockReturnValue(true),
    };

    prismaService = {};
    moduleRef = {
      get: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OutboundConsumer,
        { provide: ConnectivityService, useValue: connectivityService },
        { provide: PrismaService, useValue: prismaService },
        { provide: ModuleRef, useValue: moduleRef },
      ],
    }).compile();

    consumer = module.get<OutboundConsumer>(OutboundConsumer);

    const mockWorker = {
      pause: jest.fn().mockResolvedValue(undefined),
      resume: jest.fn().mockResolvedValue(undefined),
    };

    // Mock the bullmq worker
    Object.defineProperty(consumer, 'worker', {
      get: () => mockWorker,
      configurable: true,
    });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(consumer).toBeDefined();
  });

  describe('Offline Handling (Pause/Resume)', () => {
    it('should pause worker on initialization if offline', () => {
      connectivityService.isOnline.mockReturnValue(false);

      // Use fake timers to test the setTimeout in onModuleInit
      jest.useFakeTimers();
      consumer.onModuleInit();
      jest.runAllTimers();
      jest.useRealTimers();

      expect(
        (consumer as unknown as MockConsumerWithWorker).worker.pause,
      ).toHaveBeenCalled();
    });

    it('should pause worker when handleOffline is called', async () => {
      await consumer.handleOffline();
      expect(
        (consumer as unknown as MockConsumerWithWorker).worker.pause,
      ).toHaveBeenCalled();
    });

    it('should resume worker when handleOnline is called', () => {
      consumer.handleOnline();
      expect(
        (consumer as unknown as MockConsumerWithWorker).worker.resume,
      ).toHaveBeenCalled();
    });
  });

  describe('process', () => {
    it('should throw error if attempting to process while offline (failsafe)', async () => {
      connectivityService.isOnline.mockReturnValue(false);

      const mockJob = {
        id: 'job-123',
        data: { type: 'external-api', payload: {} },
      } as unknown as Parameters<OutboundConsumer['process']>[0];

      await expect(consumer.process(mockJob)).rejects.toThrow(
        'OFFLINE: Internet connectivity unavailable — will retry',
      );
    });

    it('should dynamically resolve NphiesClaimService and process nphies-claim', async () => {
      connectivityService.isOnline.mockReturnValue(true);
      const mockProcessQueuedClaim = jest
        .fn()
        .mockResolvedValue({ success: true });
      moduleRef.get.mockReturnValue({
        processQueuedClaim: mockProcessQueuedClaim,
      });

      const mockJob = {
        id: 'job-124',
        data: { type: 'nphies-claim', payload: { claimId: 999 } },
      } as unknown as Parameters<OutboundConsumer['process']>[0];

      const result = (await consumer.process(mockJob)) as {
        status: string;
        result: unknown;
      };
      expect(moduleRef.get).toHaveBeenCalled();
      expect(mockProcessQueuedClaim).toHaveBeenCalledWith(999);
      expect(result.status).toBe('processed');
      expect(result.result).toEqual({ success: true });
    });

    it('should dynamically resolve MessagingHubService and execute messaging-dispatch', async () => {
      connectivityService.isOnline.mockReturnValue(true);
      const mockExecuteDeliveryLog = jest
        .fn()
        .mockResolvedValue({ id: 55, status: 'SENT' });
      moduleRef.get.mockReturnValue({
        executeDeliveryLog: mockExecuteDeliveryLog,
      });

      const mockJob = {
        id: 'job-125',
        data: {
          type: 'messaging-dispatch',
          hospitalId: 7,
          payload: { hospitalId: 7, deliveryLogId: 55 },
        },
      } as unknown as Parameters<OutboundConsumer['process']>[0];

      const result = (await consumer.process(mockJob)) as {
        id: number;
        status: string;
      };
      expect(moduleRef.get).toHaveBeenCalled();
      expect(mockExecuteDeliveryLog).toHaveBeenCalledWith(7, 55, {
        rethrowOnError: true,
      });
      expect(result).toEqual({ id: 55, status: 'SENT' });
    });
  });
});
