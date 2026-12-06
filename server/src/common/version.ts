export const DEFAULT_APP_VERSION = '2.0.0';

export const APP_VERSION: string =
  (process.env.APP_VERSION || process.env.npm_package_version || '').trim() ||
  DEFAULT_APP_VERSION;
