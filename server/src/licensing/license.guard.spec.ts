import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { LicenseGuard } from './license.guard';
import type { LicenseService } from './license.service';

describe('LicenseGuard (H-04 Path Bypass Prevention)', () => {
  let guard: LicenseGuard;
  let reflector: { getAllAndOverride: jest.Mock };
  let licenseService: { getStatus: jest.Mock; hasFeature: jest.Mock };

  const makeContext = (
    url: string,
    path?: string,
    method = 'GET',
  ): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ method, url, path }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(undefined),
    };
    licenseService = {
      getStatus: jest.fn().mockReturnValue({
        isValid: false,
        error: 'License expired',
      }),
      hasFeature: jest.fn().mockReturnValue(false),
    };
    guard = new LicenseGuard(
      reflector as unknown as Reflector,
      licenseService as unknown as LicenseService,
    );
  });

  it('allows exact Prometheus metrics endpoints without license', () => {
    expect(guard.canActivate(makeContext('/api/metrics'))).toBe(true);
    expect(guard.canActivate(makeContext('/api/health/metrics'))).toBe(true);
  });

  it('does NOT allow bypassing license check via query string or path suffix /metrics', () => {
    expect(() =>
      guard.canActivate(makeContext('/api/patients?/metrics', '/api/patients')),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(makeContext('/api/patients/metrics')),
    ).toThrow(ForbiddenException);
  });

  it('enforces READ_ONLY mode: allows clinical GET, blocks mutations & export/print, allows license/auth', () => {
    licenseService.getStatus.mockReturnValue({
      isValid: true,
      subscriptionState: 'SUSPENDED',
      enforcementMode: 'READ_ONLY',
      isReadOnly: true,
      reason: 'تأخر سداد الاشتراك',
    });

    // Clinical reads remain accessible for patient safety
    expect(
      guard.canActivate(makeContext('/api/patients', '/api/patients', 'GET')),
    ).toBe(true);

    // Sync & auth routes remain accessible to recover subscription
    expect(
      guard.canActivate(
        makeContext('/api/license/sync', '/api/license/sync', 'POST'),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(
        makeContext('/api/auth/login', '/api/auth/login', 'POST'),
      ),
    ).toBe(true);

    // Mutations blocked
    expect(() =>
      guard.canActivate(makeContext('/api/patients', '/api/patients', 'POST')),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        makeContext('/api/invoices/1', '/api/invoices/1', 'PATCH'),
      ),
    ).toThrow(ForbiddenException);

    // Exports & print blocked even via GET
    expect(() =>
      guard.canActivate(
        makeContext('/api/reports/export', '/api/reports/export', 'GET'),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        makeContext('/api/invoices/10/pdf', '/api/invoices/10/pdf', 'GET'),
      ),
    ).toThrow(ForbiddenException);
  });

  it('enforces HARD_LOCK on REVOKED lease even for clinical GET', () => {
    licenseService.getStatus.mockReturnValue({
      isValid: false,
      subscriptionState: 'REVOKED',
      enforcementMode: 'HARD_LOCK',
      error: 'تم إلغاء الاشتراك من المورّد',
    });

    expect(() =>
      guard.canActivate(makeContext('/api/patients', '/api/patients', 'GET')),
    ).toThrow(ForbiddenException);
  });
});
