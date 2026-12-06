#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  getLatestPrismaMigration,
  isValidSemver,
} = require('./release-version-utils.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));
}

function extractConst(relPath, regex, label) {
  const text = fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
  const match = regex.exec(text);
  if (!match) {
    throw new Error(`Could not extract ${label} from ${relPath}`);
  }
  return match[1];
}

function main() {
  const serverPkg = readJson('server/package.json');
  const clientPkg = readJson('client/package.json');
  const serverLock = readJson('server/package-lock.json');
  const clientLock = readJson('client/package-lock.json');
  const releaseManifest = readJson('release-manifest.json');

  const dockerViteVersion = extractConst(
    'client/Dockerfile',
    /ARG\s+VITE_APP_VERSION=([^\s\r\n]+)/,
    'ARG VITE_APP_VERSION',
  );
  const dockerServerVersion = extractConst(
    'server/Dockerfile',
    /ARG\s+APP_VERSION=([^\s\r\n]+)/,
    'ARG APP_VERSION',
  );
  const clientAppVersion = extractConst(
    'client/src/config/appVersion.ts',
    /DEFAULT_APP_VERSION\s*=\s*["']([^"']+)["']/,
    'client DEFAULT_APP_VERSION',
  );
  const serverAppVersion = extractConst(
    'server/src/common/version.ts',
    /DEFAULT_APP_VERSION\s*=\s*["']([^"']+)["']/,
    'server DEFAULT_APP_VERSION',
  );
  const serverSchemaHead = extractConst(
    'server/src/common/version.ts',
    /DEFAULT_SCHEMA_MIGRATION_HEAD\s*=\s*[\r\n\s]*['"]([^'"]+)['"]/,
    'server DEFAULT_SCHEMA_MIGRATION_HEAD',
  );

  const checks = [
    { source: 'server/package.json', value: serverPkg.version },
    { source: 'server/package-lock.json (root)', value: serverLock.version },
    {
      source: 'server/package-lock.json (packages[""])',
      value: serverLock.packages?.['']?.version,
    },
    { source: 'server/Dockerfile', value: dockerServerVersion },
    { source: 'server/src/common/version.ts', value: serverAppVersion },
    { source: 'client/package.json', value: clientPkg.version },
    { source: 'client/package-lock.json (root)', value: clientLock.version },
    {
      source: 'client/package-lock.json (packages[""])',
      value: clientLock.packages?.['']?.version,
    },
    { source: 'client/Dockerfile', value: dockerViteVersion },
    { source: 'client/src/config/appVersion.ts', value: clientAppVersion },
    { source: 'release-manifest.json', value: releaseManifest.version },
  ];

  const canonical = serverPkg.version;
  if (!isValidSemver(canonical)) {
    throw new Error(`Canonical version "${canonical}" is not valid SemVer.`);
  }

  const latestMigration = getLatestPrismaMigration(REPO_ROOT);
  const mismatches = checks.filter((c) => c.value !== canonical);

  console.log(`Canonical Saraya Medical ERP version: ${canonical}`);
  for (const c of checks) {
    console.log(`  - ${c.source}: ${c.value}`);
  }
  console.log(`Latest Prisma migration head: ${latestMigration}`);

  if (!canonical || mismatches.length > 0) {
    console.error('Version mismatch detected:');
    for (const m of mismatches) {
      console.error(`  [FAIL] ${m.source} = "${m.value}" (expected "${canonical}")`);
    }
    process.exit(1);
  }

  if (releaseManifest.schemaMigrationHead !== latestMigration) {
    console.error(
      `[FAIL] release-manifest.json schemaMigrationHead = "${releaseManifest.schemaMigrationHead}" (expected "${latestMigration}")`,
    );
    process.exit(1);
  }

  if (serverSchemaHead !== latestMigration) {
    console.error(
      `[FAIL] server/src/common/version.ts SCHEMA_MIGRATION_HEAD = "${serverSchemaHead}" (expected "${latestMigration}")`,
    );
    process.exit(1);
  }

  console.log(
    `PASS: All ${checks.length} version sources and Prisma migration head (${latestMigration}) are synchronized at v${canonical}.`,
  );
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = { main };
