export function validateSettingsAndGetOrigins(settings: NodeJS.ProcessEnv) {
  const origins = settings.CLEARINGHOUSE_CORS_ORIGIN?.split(',').map((s) =>
    s.trim(),
  );
  if (settings.NODE_ENV === 'production') {
    const keys = [
      'CLEARINGHOUSE_JWT_SECRET',
      'CLEARINGHOUSE_FALLBACK_HMAC_SECRET',
      'CLEARINGHOUSE_REDIS_PASSWORD',
    ];
    const secrets = keys.map((key) => {
      const value = settings[key]?.trim();
      if (
        !value ||
        value.length < 32 ||
        /change.me|replace.with|placeholder|saraya_clearinghouse_(dev|fallback)/i.test(
          value,
        )
      ) {
        throw new Error('Missing or unsafe production secret: ' + key);
      }
      return value;
    });
    if (new Set(secrets).size !== keys.length)
      throw new Error('Production secrets must be independent');
    if (
      !origins?.length ||
      origins.some((origin) => {
        try {
          const url = new URL(origin);
          const localDev =
            url.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
          return (
            (!localDev && url.protocol !== 'https:') ||
            url.origin !== origin ||
            origin.includes('*')
          );
        } catch {
          return true;
        }
      })
    )
      throw new Error(
        'Expected explicit HTTPS origins in CLEARINGHOUSE_CORS_ORIGIN',
      );
  }
  return origins;
}
