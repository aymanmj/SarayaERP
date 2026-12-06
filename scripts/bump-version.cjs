#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  compareSemver,
  getLatestPrismaMigration,
  isValidSemver,
} = require('./release-version-utils.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const VALID_CHANNELS = new Set(['stable', 'lts', 'canary']);

function parseArgs(argv) {
  const args = argv.slice(2);
  let version = null;
  let channel = 'stable';
  let minUpgradeFrom = null;
  let dryRun = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--channel') {
      channel = args[++i];
    } else if (token === '--min-upgrade-from') {
      minUpgradeFrom = args[++i];
    } else if (token === '--dry-run') {
      dryRun = true;
    } else if (!token.startsWith('-') && !version) {
      version = token.replace(/^v/i, '');
    } else {
      throw new Error(`Unknown or duplicate argument: ${token}`);
    }
  }

  if (!version || !isValidSemver(version)) {
    throw new Error(
      'Usage: node scripts/bump-version.cjs <X.Y.Z> [--channel stable|lts|canary] [--min-upgrade-from <X.Y.Z>] [--dry-run]',
    );
  }
  if (!VALID_CHANNELS.has(channel)) {
    throw new Error(`Invalid release channel "${channel}". Expected: stable, lts, or canary.`);
  }
  if (minUpgradeFrom) {
    minUpgradeFrom = minUpgradeFrom.replace(/^v/i, '');
    if (!isValidSemver(minUpgradeFrom)) {
      throw new Error(`Invalid --min-upgrade-from SemVer: "${minUpgradeFrom}"`);
    }
    if (compareSemver(minUpgradeFrom, version) > 0) {
      throw new Error('--min-upgrade-from cannot exceed target version.');
    }
  }

  return { version, channel, minUpgradeFrom, dryRun };
}

function updateJsonFile(relPath, mutator, dryRun) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const current = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  const updated = mutator(structuredClone(current));
  if (!dryRun) {
    fs.writeFileSync(fullPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  }
  return relPath;
}

function replaceTextFile(relPath, regex, replacement, dryRun) {
  const fullPath = path.join(REPO_ROOT, relPath);
  const current = fs.readFileSync(fullPath, 'utf8');
  if (!regex.test(current)) {
    throw new Error(`Expected pattern ${regex} not found in ${relPath}`);
  }
  const next = current.replace(regex, replacement);
  if (!dryRun) {
    fs.writeFileSync(fullPath, next, 'utf8');
  }
  return relPath;
}

function main() {
  const { version, channel, minUpgradeFrom, dryRun } = parseArgs(process.argv);
  const latestMigration = getLatestPrismaMigration(REPO_ROOT);
  const today = new Date().toISOString().slice(0, 10);

  const touched = [];

  touched.push(
    updateJsonFile('server/package.json', (pkg) => ({ ...pkg, version }), dryRun),
  );
  touched.push(
    updateJsonFile(
      'server/package-lock.json',
      (lock) => {
        lock.version = version;
        if (lock.packages && lock.packages['']) {
          lock.packages[''].version = version;
        }
        return lock;
      },
      dryRun,
    ),
  );
  touched.push(
    replaceTextFile(
      'server/src/common/version.ts',
      /DEFAULT_APP_VERSION\s*=\s*['"][^'"]+['"]/,
      `DEFAULT_APP_VERSION = '${version}'`,
      dryRun,
    ),
  );
  touched.push(
    replaceTextFile(
      'server/src/common/version.ts',
      /(DEFAULT_SCHEMA_MIGRATION_HEAD\s*=\s*[\r\n\s]*['"])[^'"]+(['"])/,
      `$1${latestMigration}$2`,
      dryRun,
    ),
  );
  touched.push(
    replaceTextFile(
      'server/Dockerfile',
      /(ARG\s+APP_VERSION=)[^\s\r\n]+/,
      `$1${version}`,
      dryRun,
    ),
  );

  touched.push(
    updateJsonFile('client/package.json', (pkg) => ({ ...pkg, version }), dryRun),
  );
  touched.push(
    updateJsonFile(
      'client/package-lock.json',
      (lock) => {
        lock.version = version;
        if (lock.packages && lock.packages['']) {
          lock.packages[''].version = version;
        }
        return lock;
      },
      dryRun,
    ),
  );
  touched.push(
    replaceTextFile(
      'client/Dockerfile',
      /(ARG\s+VITE_APP_VERSION=)[^\s\r\n]+/,
      `$1${version}`,
      dryRun,
    ),
  );
  touched.push(
    replaceTextFile(
      'client/src/config/appVersion.ts',
      /(DEFAULT_APP_VERSION\s*=\s*")[^"]+(")/,
      `$1${version}$2`,
      dryRun,
    ),
  );

  touched.push(
    updateJsonFile(
      'release-manifest.json',
      (manifest) => ({
        ...manifest,
        version,
        channel,
        releaseDate: today,
        minUpgradeFrom: minUpgradeFrom || manifest.minUpgradeFrom || version,
        schemaMigrationHead: latestMigration,
      }),
      dryRun,
    ),
  );

  const uniqueTouched = [...new Set(touched)];
  console.log(
    `${dryRun ? '[DRY-RUN] ' : ''}Version bump ready: v${version} (${channel}), schemaHead=${latestMigration}`,
  );
  for (const file of uniqueTouched) {
    console.log(`  - ${file}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(`[FAIL] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

module.exports = { main, parseArgs };
