#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SEMVER_REGEX =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function isValidSemver(value) {
  return typeof value === 'string' && SEMVER_REGEX.test(value.trim());
}

function parseSemver(value) {
  if (!isValidSemver(value)) {
    throw new Error(`Invalid SemVer string: "${value}"`);
  }
  const match = SEMVER_REGEX.exec(value.trim());
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || null,
  };
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  if (pa.prerelease === pb.prerelease) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;

  return pa.prerelease.localeCompare(pb.prerelease, 'en');
}

function getLatestPrismaMigration(repoRoot) {
  const migrationsDir = path.join(repoRoot, 'server', 'prisma', 'migrations');
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Prisma migrations directory not found: ${migrationsDir}`);
  }
  const entries = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, 'en'));

  if (entries.length === 0) {
    throw new Error('No Prisma migration directories found.');
  }

  return entries[entries.length - 1];
}

function evaluateUpgradePath(currentVersion, manifest) {
  if (!isValidSemver(currentVersion)) {
    return {
      allowed: false,
      reason: `Current version "${currentVersion}" is not valid SemVer.`,
    };
  }
  if (!manifest || !isValidSemver(manifest.version)) {
    return {
      allowed: false,
      reason: 'Target release manifest version is missing or invalid.',
    };
  }

  const cmpTarget = compareSemver(manifest.version, currentVersion);
  if (cmpTarget < 0) {
    return {
      allowed: false,
      reason: `Downgrade blocked: installed version ${currentVersion} is newer than target ${manifest.version}. Use verified backup restore if rollback is required.`,
    };
  }

  if (manifest.minUpgradeFrom && isValidSemver(manifest.minUpgradeFrom)) {
    if (compareSemver(currentVersion, manifest.minUpgradeFrom) < 0) {
      return {
        allowed: false,
        reason: `Version ${currentVersion} is below minimum direct upgrade floor ${manifest.minUpgradeFrom}.`,
        requiredStops: Array.isArray(manifest.requiredIntermediateReleases)
          ? manifest.requiredIntermediateReleases
          : [],
      };
    }
  }

  const stops = Array.isArray(manifest.requiredIntermediateReleases)
    ? manifest.requiredIntermediateReleases.filter(
        (stop) =>
          isValidSemver(stop) &&
          compareSemver(stop, currentVersion) > 0 &&
          compareSemver(stop, manifest.version) < 0,
      )
    : [];

  if (stops.length > 0) {
    return {
      allowed: false,
      reason: `Direct jump from ${currentVersion} to ${manifest.version} requires intermediate release stop(s): ${stops.join(', ')}`,
      requiredStops: stops,
    };
  }

  return {
    allowed: true,
    requiredStops: [],
  };
}

module.exports = {
  isValidSemver,
  parseSemver,
  compareSemver,
  getLatestPrismaMigration,
  evaluateUpgradePath,
};
