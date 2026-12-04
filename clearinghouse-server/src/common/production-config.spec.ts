import { validateSettingsAndGetOrigins } from './production-config';

describe('national production startup', () => {
  const config = {
    NODE_ENV: 'production',
    CLEARINGHOUSE_ATTACHMENT_KEY: 'd'.repeat(64),
    CLEARINGHOUSE_JWT_SECRET: 'a'.repeat(64),
    CLEARINGHOUSE_FALLBACK_HMAC_SECRET: 'b'.repeat(64),
    CLEARINGHOUSE_REDIS_PASSWORD: 'c'.repeat(64),
    CLEARINGHOUSE_CORS_ORIGIN: 'https://portal.example.test',
  };

  it('accepts an explicit portal origin with independent secrets', () => {
    expect(validateSettingsAndGetOrigins(config)).toEqual([
      'https://portal.example.test',
    ]);
  });

  it.each([
    { CLEARINGHOUSE_CORS_ORIGIN: '*' },
    { CLEARINGHOUSE_ATTACHMENT_KEY: 'g'.repeat(64) },
    { CLEARINGHOUSE_ATTACHMENT_KEY: undefined },
    { CLEARINGHOUSE_JWT_SECRET: undefined },
    {
      CLEARINGHOUSE_REDIS_PASSWORD:
        'replace_with_independent_random_redis_password',
    },
    { CLEARINGHOUSE_FALLBACK_HMAC_SECRET: config.CLEARINGHOUSE_JWT_SECRET },
  ])('stops startup with unsafe configuration', (change) => {
    expect(() =>
      validateSettingsAndGetOrigins({ ...config, ...change }),
    ).toThrow();
  });
});
