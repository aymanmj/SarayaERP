import type { ExecutionContext } from '@nestjs/common';
import {
  buildAccountLoginThrottleKey,
  buildNatIpLoginThrottleKey,
  normalizeLoginIdentity,
  resolveNatLoginIpLimit,
} from './sensitive-throttle';

class DummyAuthController {}

function fakeLoginHandler() {
  return undefined;
}

function createMockExecutionContext(username?: unknown): ExecutionContext {
  return {
    getClass: () => DummyAuthController,
    getHandler: () => fakeLoginHandler,
    switchToHttp: () => ({
      getRequest: () => ({ body: { username } }),
    }),
  } as unknown as ExecutionContext;
}

describe('sensitive-throttle (hospital shared-NAT helpers)', () => {
  const originalNatEnv = process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;

  afterEach(() => {
    if (originalNatEnv === undefined) {
      delete process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;
    } else {
      process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = originalNatEnv;
    }
  });

  it('normalizes usernames by trimming and lowercasing, falling back to __anonymous__', () => {
    expect(
      normalizeLoginIdentity(createMockExecutionContext('  Dr.Ahmed  ')),
    ).toBe('dr.ahmed');
    expect(normalizeLoginIdentity(createMockExecutionContext('   '))).toBe(
      '__anonymous__',
    );
    expect(normalizeLoginIdentity(createMockExecutionContext(12345))).toBe(
      '__anonymous__',
    );
  });

  it('resolves shared NAT limit with defaults, valid overrides, clamping, and invalid fallbacks', () => {
    delete process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN;
    expect(resolveNatLoginIpLimit(30)).toBe(30);

    process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = '45';
    expect(resolveNatLoginIpLimit(30)).toBe(45);

    process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = '2';
    expect(resolveNatLoginIpLimit(30)).toBe(5);

    process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = '500';
    expect(resolveNatLoginIpLimit(30)).toBe(120);

    process.env.AUTH_LOGIN_NAT_LIMIT_PER_MIN = 'abc';
    expect(resolveNatLoginIpLimit(30)).toBe(30);
  });

  it('isolates per-account throttle keys behind the same NAT IP while normalizing case and whitespace', () => {
    const keyDoctorOne = buildAccountLoginThrottleKey(
      createMockExecutionContext('doctor1'),
      '198.51.100.10',
    );
    const keyDoctorOneUpper = buildAccountLoginThrottleKey(
      createMockExecutionContext('  DOCTOR1 '),
      '198.51.100.10',
    );
    const keyDoctorTwo = buildAccountLoginThrottleKey(
      createMockExecutionContext('doctor2'),
      '198.51.100.10',
    );

    expect(keyDoctorOne.startsWith('identity:')).toBe(true);
    expect(keyDoctorOne).toBe(keyDoctorOneUpper);
    expect(keyDoctorTwo).not.toBe(keyDoctorOne);
  });

  it('shares one NAT IP bucket across colleagues on the same IP and isolates distinct NAT IPs', () => {
    const natKeyStaffA = buildNatIpLoginThrottleKey(
      createMockExecutionContext('doctor1'),
      '198.51.100.10',
    );
    const natKeyStaffB = buildNatIpLoginThrottleKey(
      createMockExecutionContext('nurse2'),
      '198.51.100.10',
    );
    const natKeyOtherHospital = buildNatIpLoginThrottleKey(
      createMockExecutionContext('doctor1'),
      '198.51.100.99',
    );

    expect(natKeyStaffA.startsWith('identity:')).toBe(true);
    expect(natKeyStaffA).toBe(natKeyStaffB);
    expect(natKeyOtherHospital).not.toBe(natKeyStaffA);
  });
});
