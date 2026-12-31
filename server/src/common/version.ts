export const DEFAULT_APP_VERSION = '2.0.0';
export const DEFAULT_SCHEMA_MIGRATION_HEAD =
  '20261231220000_hr_wave2_doctor_commissions_and_settlements';

export const APP_VERSION: string =
  (process.env.APP_VERSION || process.env.npm_package_version || '').trim() ||
  DEFAULT_APP_VERSION;

export const RELEASE_CHANNEL: string =
  (
    process.env.SARAYA_RELEASE_CHANNEL ||
    process.env.RELEASE_CHANNEL ||
    'stable'
  ).trim() || 'stable';

export const BUILD_GIT_SHA: string =
  (process.env.SARAYA_GIT_SHA || process.env.GIT_SHA || 'unknown').trim() ||
  'unknown';

export const BUILD_DATE: string =
  (
    process.env.SARAYA_BUILD_DATE ||
    process.env.BUILD_DATE ||
    'unknown'
  ).trim() || 'unknown';

export const SCHEMA_MIGRATION_HEAD: string =
  (process.env.SARAYA_SCHEMA_HEAD || DEFAULT_SCHEMA_MIGRATION_HEAD).trim() ||
  DEFAULT_SCHEMA_MIGRATION_HEAD;

export interface ReleaseMetadata {
  version: string;
  channel: string;
  gitSha: string;
  buildDate: string;
  schemaMigrationHead: string;
}

export function getReleaseMetadata(): ReleaseMetadata {
  return {
    version: APP_VERSION,
    channel: RELEASE_CHANNEL,
    gitSha: BUILD_GIT_SHA,
    buildDate: BUILD_DATE,
    schemaMigrationHead: SCHEMA_MIGRATION_HEAD,
  };
}
