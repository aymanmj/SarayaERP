'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const {
  compareSemver,
  evaluateUpgradePath,
  getLatestPrismaMigration,
  isValidSemver,
  parseSemver,
} = require('../scripts/release-version-utils.cjs');

test('SemVer parser and comparator follow SemVer 2.0 ordering', () => {
  assert.equal(isValidSemver('2.0.0'), true);
  assert.equal(isValidSemver('2.1.0-rc.1'), true);
  assert.equal(isValidSemver('latest'), false);
  assert.equal(isValidSemver('2.0'), false);

  assert.deepEqual(parseSemver('2.1.3-beta.1'), {
    major: 2,
    minor: 1,
    patch: 3,
    prerelease: 'beta.1',
  });

  assert.equal(compareSemver('2.0.0', '2.0.0'), 0);
  assert.equal(compareSemver('2.1.0', '2.0.9'), 1);
  assert.equal(compareSemver('2.0.0-rc.1', '2.0.0'), -1);
  assert.equal(compareSemver('2.0.0', '2.0.0-rc.1'), 1);
});

test('evaluateUpgradePath blocks downgrades, floors, and skipped upgrade stops', () => {
  const manifest = {
    version: '2.3.0',
    minUpgradeFrom: '2.0.0',
    requiredIntermediateReleases: ['2.1.0', '2.2.0'],
  };

  assert.equal(evaluateUpgradePath('2.2.0', manifest).allowed, true);
  assert.equal(evaluateUpgradePath('2.3.0', manifest).allowed, true);

  const downgrade = evaluateUpgradePath('2.4.0', manifest);
  assert.equal(downgrade.allowed, false);
  assert.match(downgrade.reason, /Downgrade blocked/);

  const belowFloor = evaluateUpgradePath('1.9.0', manifest);
  assert.equal(belowFloor.allowed, false);
  assert.match(belowFloor.reason, /minimum direct upgrade floor/);

  const skippedStop = evaluateUpgradePath('2.0.0', manifest);
  assert.equal(skippedStop.allowed, false);
  assert.deepEqual(skippedStop.requiredStops, ['2.1.0', '2.2.0']);
});

test('check-version-sync validates all version sources and Prisma migration head', () => {
  const out = execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, 'scripts/check-version-sync.cjs')],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.match(out, /PASS: All 11 version sources/);
  const latest = getLatestPrismaMigration(REPO_ROOT);
  assert.ok(out.includes(latest));
});

test('bump-version --dry-run validates cleanly without modifying workspace files', () => {
  const beforeManifest = fs.readFileSync(
    path.join(REPO_ROOT, 'release-manifest.json'),
    'utf8',
  );
  const out = execFileSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'scripts/bump-version.cjs'),
      '2.1.0',
      '--channel',
      'stable',
      '--dry-run',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.match(out, /\[DRY-RUN\] Version bump ready: v2\.1\.0 \(stable\)/);
  const afterManifest = fs.readFileSync(
    path.join(REPO_ROOT, 'release-manifest.json'),
    'utf8',
  );
  assert.equal(afterManifest, beforeManifest);
});

test('Watchtower is absent from active production compose and health checks', () => {
  const prodCompose = fs.readFileSync(
    path.join(REPO_ROOT, 'docker-compose.production.yml'),
    'utf8',
  );
  const healthCheck = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts/health-check.sh'),
    'utf8',
  );
  const envExample = fs.readFileSync(
    path.join(REPO_ROOT, '.env.example'),
    'utf8',
  );

  assert.equal(/containrrr\/watchtower/i.test(prodCompose), false);
  assert.equal(/saraya_watchtower/i.test(healthCheck), false);
  assert.equal(/WATCHTOWER_TOKEN/i.test(envExample), false);
});
