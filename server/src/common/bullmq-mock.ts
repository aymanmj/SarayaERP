import { Module as NestModule, Inject } from '@nestjs/common';
import Module from 'node:module';

type ModuleWithInternalLoad = typeof Module & {
  _load: (
    request: string,
    parent: NodeModule | null,
    isMain: boolean,
  ) => unknown;
};

interface MockRootAsyncOptions {
  imports?: unknown[];
}

type QueueRegistrationInput = string | { name: string };

if (process.env.REDIS_MOCK === 'true') {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'FATAL: REDIS_MOCK cannot be enabled in production environment. Redis server is strictly required.',
    );
  }
  console.log(
    '⚠️ REDIS_MOCK is true: Intercepting and mocking @nestjs/bullmq and bullmq modules.',
  );

  const nodeModule = Module as ModuleWithInternalLoad;
  const originalLoad = nodeModule._load;

  // Define Mock Classes
  class MockQueue {
    constructor(public name: string) {}
    add(name: string, data: unknown) {
      console.log(`[MockQueue ${this.name}] Job added: ${name}`, data);
      return Promise.resolve({ id: `mock-job-${Date.now()}` });
    }
    getWaitingCount() {
      return Promise.resolve(0);
    }
    getDelayedCount() {
      return Promise.resolve(0);
    }
    getFailedCount() {
      return Promise.resolve(0);
    }
    getActiveCount() {
      return Promise.resolve(0);
    }
    getCompletedCount() {
      return Promise.resolve(0);
    }
  }

  class MockJob<TData = unknown> {
    public attemptsMade = 0;
    public opts: Record<string, unknown> = {};
    constructor(
      public id: string,
      public name: string,
      public data: TData,
    ) {}
  }

  // Decorators and helpers
  const Processor = (): ClassDecorator => () => undefined;

  class MockWorkerHost {
    worker = {
      pause: () => {
        console.log('Mock Worker Paused');
        return Promise.resolve();
      },
      resume: () => {
        console.log('Mock Worker Resumed');
        return Promise.resolve();
      },
    };
  }

  const InjectQueue = (name: string) => {
    return Inject(`BullQueue_${name}`);
  };

  const getQueueToken = (name: string) => `BullQueue_${name}`;

  // Mock NestJS BullModule
  @NestModule({})
  class MockBullModule {
    static forRoot() {
      return {
        module: MockBullModule,
        providers: [],
        exports: [],
      };
    }

    static forRootAsync(options: MockRootAsyncOptions) {
      return {
        module: MockBullModule,
        imports: options.imports || [],
        providers: [],
        exports: [],
      };
    }

    static registerQueue(...queues: QueueRegistrationInput[]) {
      const providers = queues.map((q) => {
        const name = typeof q === 'string' ? q : q.name;
        return {
          provide: `BullQueue_${name}`,
          useValue: new MockQueue(name),
        };
      });

      return {
        module: MockBullModule,
        providers: providers,
        exports: providers,
      };
    }
  }

  // Intercept module loading
  nodeModule._load = function (
    request: string,
    parent: NodeModule | null,
    isMain: boolean,
  ) {
    if (request === '@nestjs/bullmq') {
      return {
        BullModule: MockBullModule,
        Processor,
        WorkerHost: MockWorkerHost,
        InjectQueue,
        getQueueToken,
      };
    }
    if (request === 'bullmq') {
      return {
        Queue: MockQueue,
        Job: MockJob,
        WorkerHost: MockWorkerHost,
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
}
