import { Test, TestingModule } from '@nestjs/testing';
import { ExecutionContext, CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import { AuditInterceptor } from '../src/audit/audit.interceptor';
import { AuditService } from '../src/audit/audit.service';
import { Sensitive } from '../src/audit/audit.decorator';

describe('AuditInterceptor', () => {
  let interceptor: AuditInterceptor;
  let logMock: jest.Mock;

  beforeEach(async () => {
    logMock = jest.fn();
    const auditServiceMock = {
      log: logMock,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuditInterceptor,
        { provide: AuditService, useValue: auditServiceMock },
        Reflector,
      ],
    }).compile();

    interceptor = module.get<AuditInterceptor>(AuditInterceptor);
  });

  const createMockContext = (
    method: string,
    path: string,
    handler: (...args: unknown[]) => unknown,
    classRef: object,
  ) => {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          method,
          originalUrl: path,
          user: { sub: 1, hospitalId: 1 },
          ip: '127.0.0.1',
          headers: {},
        }),
        getResponse: () => ({ statusCode: 200 }),
      }),
      getHandler: () => handler,
      getClass: () => classRef,
    } as unknown as ExecutionContext;
  };

  const next: CallHandler = {
    handle: () => of('response'),
  };

  it('should log mutation requests (POST)', (done) => {
    const context = createMockContext('POST', '/test', () => undefined, {});

    interceptor.intercept(context, next).subscribe(() => {
      expect(logMock).toHaveBeenCalled();
      done();
    });
  });

  it('should log sensitive GET requests decorated with @Sensitive', (done) => {
    class TestClass {
      @Sensitive('VIEW_SENSITIVE')
      testMethod() {}
    }
    const instance = new TestClass();
    const handler = (...args: unknown[]) => {
      void args;
      return instance.testMethod();
    };
    const descriptor = Object.getOwnPropertyDescriptor(
      TestClass.prototype,
      'testMethod',
    );
    const decoratedHandler = (descriptor?.value ?? handler) as (
      ...args: unknown[]
    ) => unknown;

    // Jest spy to mock Reflector behavior if needed, but Test.createTestingModule handles it if we use standard decorators.
    // However, since we are testing the interceptor which USES the reflector, we rely on the reflector finding the metadata.
    // Standard Reflector should work with the decorator if defined properly.

    const context = createMockContext(
      'GET',
      '/sensitive',
      decoratedHandler,
      TestClass,
    );

    interceptor.intercept(context, next).subscribe(() => {
      expect(logMock).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'VIEW_SENSITIVE',
        }),
      );
      done();
    });
  });

  it('should NOT log normal GET requests without decoration', (done) => {
    const context = createMockContext('GET', '/normal', () => undefined, {});

    interceptor.intercept(context, next).subscribe(() => {
      expect(logMock).not.toHaveBeenCalled();
      done();
    });
  });
});
