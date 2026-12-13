import { ArgumentsHost, HttpStatus, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './http-exception.filter';

function createMockHost(url = '/api/patients') {
  const json = jest.fn<void, [Record<string, unknown>]>();
  const type = jest.fn().mockReturnValue({ json });
  const status = jest.fn().mockReturnValue({ json, type });
  const request = {
    method: 'POST',
    originalUrl: url,
    url,
  };
  const response = { status };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;

  return { host, status, json, type };
}

describe('AllExceptionsFilter', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  let filter: AllExceptionsFilter;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    filter = new AllExceptionsFilter();
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
    jest.restoreAllMocks();
  });

  it('hides Prisma unique constraint column targets and raw codes in production', () => {
    process.env.NODE_ENV = 'production';
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique failed', {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { target: ['hospitalId', 'nationalId'] },
    });
    const host1 = createMockHost('/api/patients');
    filter.catch(p2002, host1.host);

    expect(host1.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(host1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        statusCode: HttpStatus.CONFLICT,
        message: 'هذا السجل موجود مسبقاً.',
      }),
    );
    const body1 = host1.json.mock.calls[0][0] as { message: string };
    expect(body1.message).not.toContain('nationalId');

    const p2034 = new Prisma.PrismaClientKnownRequestError('Conflict', {
      code: 'P2034',
      clientVersion: '6.19.3',
    });
    const host2 = createMockHost('/api/billing');
    filter.catch(p2034, host2.host);

    expect(host2.status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    const body2 = host2.json.mock.calls[0][0] as { message: string };
    expect(body2.message).toBe(
      'تعذر إتمام العملية بسبب خطأ في قاعدة البيانات.',
    );
    expect(body2.message).not.toContain('P2034');
  });

  it('keeps Prisma field targets and error codes in non-production for debugging', () => {
    process.env.NODE_ENV = 'test';
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique failed', {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { target: ['nationalId'] },
    });
    const host1 = createMockHost('/api/patients');
    filter.catch(p2002, host1.host);

    expect(host1.status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    const body1 = host1.json.mock.calls[0][0] as { message: string };
    expect(body1.message).toContain('nationalId');

    const p2034 = new Prisma.PrismaClientKnownRequestError('Conflict', {
      code: 'P2034',
      clientVersion: '6.19.3',
    });
    const host2 = createMockHost('/api/billing');
    filter.catch(p2034, host2.host);

    const body2 = host2.json.mock.calls[0][0] as { message: string };
    expect(body2.message).toContain('P2034');
  });

  it('returns generic 500 without leaking raw internal error text for unhandled errors', () => {
    process.env.NODE_ENV = 'production';
    const host = createMockHost('/api/internal-test');
    filter.catch(new Error('SQL syntax near secret_table'), host.host);

    expect(host.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    const body = host.json.mock.calls[0][0] as { message: string };
    expect(body.message).toBe('حدث خطأ غير متوقع في الخادم.');
    expect(body.message).not.toContain('secret_table');
  });

  it('returns FHIR OperationOutcome with application/fhir+json on FHIR routes', () => {
    process.env.NODE_ENV = 'production';
    const host = createMockHost('/api/fhir/Patient/123');
    filter.catch(new Error('Internal failure'), host.host);

    expect(host.status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(host.type).toHaveBeenCalledWith('application/fhir+json');
    expect(host.json).toHaveBeenCalledWith({
      resourceType: 'OperationOutcome',
      issue: [
        {
          severity: 'error',
          code: 'exception',
          diagnostics: 'حدث خطأ غير متوقع في الخادم.',
        },
      ],
    });
  });
});
