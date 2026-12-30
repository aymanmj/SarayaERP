'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const {
  evaluateExecutionGate,
  isWithinMaintenanceWindow,
  updateEnvImageTag,
  verifySignedUpgradeDirective,
} = require('../scripts/upgrade-agent-core.cjs');
const { createControlPlaneApp } = require('../control-plane/src/server.cjs');
const { signRs256Jwt } = require('../control-plane/src/crypto.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const AGENT_SCRIPT = path.join(REPO_ROOT, 'scripts', 'saraya-upgrade-agent.sh');

function resolveBashExecutable() {
  if (process.platform === 'win32') {
    const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
    if (fs.existsSync(gitBash)) {
      return gitBash;
    }
  }
  return 'bash';
}

function toPosixPath(targetPath) {
  if (process.platform !== 'win32') return targetPath;
  const resolved = path.resolve(targetPath);
  const drive = resolved[0].toLowerCase();
  const rest = resolved.slice(2).replace(/\\/g, '/');
  return `/${drive}${rest}`;
}

function makeKeyPair() {
  return crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function makeBaseDirective(overrides = {}) {
  return {
    directiveType: 'SARAYA_UPGRADE_DIRECTIVE_V1',
    licenseId: 'LIC-TEST0001',
    hwId: 'hw-test-001',
    tenantCode: 'TEST-HOSP',
    directiveVersion: 1,
    targetVersion: '2.1.0',
    channel: 'stable',
    backendImage: 'ghcr.io/aymanmj/saraya-backend:v2.1.0',
    frontendImage: 'ghcr.io/aymanmj/saraya-frontend:v2.1.0',
    imageTag: 'v2.1.0',
    minUpgradeFrom: '2.0.0',
    requiredIntermediateReleases: [],
    upgradePolicy: 'MAINTENANCE_WINDOW',
    maintenanceWindow: '02:00-04:00',
    issuedAt: '2026-12-30T00:00:00.000Z',
    expiresAt: '2026-12-31T00:00:00.000Z',
    ...overrides,
  };
}

test('upgrade-agent-core enforces RS256, expiry, hwId, pinned imageTag, registry prefix, SemVer path, and anti-loop', () => {
  const { privateKey, publicKey } = makeKeyPair();
  const otherKeys = makeKeyPair();
  const now = '2026-12-30T01:00:00.000Z';

  // Valid directive
  const validTok = signRs256Jwt(makeBaseDirective(), privateKey);
  const validRes = verifySignedUpgradeDirective(validTok, publicKey, {
    machineId: 'hw-test-001',
    currentVersion: '2.0.0',
    now,
  });
  assert.equal(validRes.ok, true);
  assert.equal(validRes.alreadyAtTarget, false);
  assert.equal(validRes.skipLoop, false);

  // Wrong public key
  const wrongKey = verifySignedUpgradeDirective(validTok, otherKeys.publicKey, {
    machineId: 'hw-test-001',
    currentVersion: '2.0.0',
    now,
  });
  assert.equal(wrongKey.ok, false);
  assert.equal(wrongKey.blocked, true);

  // Tampered payload
  const parts = validTok.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify(makeBaseDirective({ imageTag: 'evil-tag' })),
  ).toString('base64url');
  const tamperedRes = verifySignedUpgradeDirective(
    `${parts[0]}.${tamperedPayload}.${parts[2]}`,
    publicKey,
    { machineId: 'hw-test-001', currentVersion: '2.0.0', now },
  );
  assert.equal(tamperedRes.ok, false);

  // Wrong machineId
  const wrongHw = verifySignedUpgradeDirective(validTok, publicKey, {
    machineId: 'hw-other-999',
    currentVersion: '2.0.0',
    now,
  });
  assert.equal(wrongHw.ok, false);
  assert.match(wrongHw.reason, /hwId/);

  // Expired directive
  const expiredTok = signRs256Jwt(
    makeBaseDirective({ expiresAt: '2026-12-29T00:00:00.000Z' }),
    privateKey,
  );
  assert.equal(
    verifySignedUpgradeDirective(expiredTok, publicKey, {
      machineId: 'hw-test-001',
      currentVersion: '2.0.0',
      now,
    }).ok,
    false,
  );

  // Unpinned 'latest' tag refused
  const latestTok = signRs256Jwt(
    makeBaseDirective({
      imageTag: 'latest',
      backendImage: 'ghcr.io/aymanmj/saraya-backend:latest',
      frontendImage: 'ghcr.io/aymanmj/saraya-frontend:latest',
    }),
    privateKey,
  );
  assert.equal(
    verifySignedUpgradeDirective(latestTok, publicKey, {
      machineId: 'hw-test-001',
      currentVersion: '2.0.0',
      now,
    }).ok,
    false,
  );

  // Untrusted registry prefix refused
  const untrustedTok = signRs256Jwt(
    makeBaseDirective({
      backendImage: 'evil.registry.invalid/saraya-backend:v2.1.0',
    }),
    privateKey,
  );
  assert.equal(
    verifySignedUpgradeDirective(untrustedTok, publicKey, {
      machineId: 'hw-test-001',
      currentVersion: '2.0.0',
      now,
    }).ok,
    false,
  );

  // Downgrade refused
  const downgradeRes = verifySignedUpgradeDirective(validTok, publicKey, {
    machineId: 'hw-test-001',
    currentVersion: '2.2.0',
    now,
  });
  assert.equal(downgradeRes.ok, false);
  assert.match(downgradeRes.reason, /Downgrade blocked/);

  // Skipped intermediate release refused
  const skipTok = signRs256Jwt(
    makeBaseDirective({
      targetVersion: '2.3.0',
      requiredIntermediateReleases: ['2.1.0'],
    }),
    privateKey,
  );
  const skipRes = verifySignedUpgradeDirective(skipTok, publicKey, {
    machineId: 'hw-test-001',
    currentVersion: '2.0.0',
    now,
  });
  assert.equal(skipRes.ok, false);
  assert.deepEqual(skipRes.requiredStops, ['2.1.0']);

  // Anti-loop skip after rollback
  const loopRes = verifySignedUpgradeDirective(validTok, publicKey, {
    machineId: 'hw-test-001',
    currentVersion: '2.0.0',
    now,
    state: {
      lastRolledBackDirectiveVersion: 1,
      lastRolledBackTargetVersion: '2.1.0',
    },
  });
  assert.equal(loopRes.ok, true);
  assert.equal(loopRes.skipLoop, true);
});

test('maintenance window evaluation and atomic .env IMAGE_TAG update work accurately', () => {
  // Africa/Tripoli is UTC+2 (no DST):
  // 2026-12-30T00:30:00Z => 02:30 Tripoli (inside 02:00-04:00)
  // 2026-12-30T12:00:00Z => 14:00 Tripoli (outside 02:00-04:00)
  assert.equal(
    isWithinMaintenanceWindow('02:00-04:00', new Date('2026-12-30T00:30:00Z'), 'Africa/Tripoli'),
    true,
  );
  assert.equal(
    isWithinMaintenanceWindow('02:00-04:00', new Date('2026-12-30T12:00:00Z'), 'Africa/Tripoli'),
    false,
  );
  // Midnight-crossing window 23:00-02:00
  assert.equal(
    isWithinMaintenanceWindow('23:00-02:00', new Date('2026-12-30T21:30:00Z'), 'Africa/Tripoli'),
    true,
  );
  assert.equal(
    isWithinMaintenanceWindow('23:00-02:00', new Date('2026-12-30T23:30:00Z'), 'Africa/Tripoli'),
    true,
  );
  assert.equal(
    isWithinMaintenanceWindow('23:00-02:00', new Date('2026-12-30T12:00:00Z'), 'Africa/Tripoli'),
    false,
  );

  // Execution gates
  const manual = { upgradePolicy: 'MANUAL', maintenanceWindow: '02:00-04:00', targetVersion: '2.1.0' };
  assert.equal(evaluateExecutionGate(manual, { now: '2026-12-30T00:30:00Z' }).canApply, false);
  assert.equal(
    evaluateExecutionGate(manual, { now: '2026-12-30T12:00:00Z', manualApprovalVersion: '2.1.0' }).canApply,
    true,
  );
  assert.equal(
    evaluateExecutionGate({ upgradePolicy: 'AUTO_APPROVED', targetVersion: '2.1.0' }).canApply,
    true,
  );

  // Atomic .env update
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-env-tag-'));
  try {
    const envPath = path.join(tmpDir, '.env');
    fs.writeFileSync(envPath, 'POSTGRES_DB=saraya_erp\nIMAGE_TAG=v2.0.0\nPORT=3000\n', 'utf8');
    const res = updateEnvImageTag(envPath, 'v2.1.0');
    assert.deepEqual(res, { previousTag: 'v2.0.0', newTag: 'v2.1.0' });
    const updated = fs.readFileSync(envPath, 'utf8');
    assert.equal(updated, 'POSTGRES_DB=saraya_erp\nIMAGE_TAG=v2.1.0\nPORT=3000\n');
    assert.throws(() => updateEnvImageTag(envPath, 'latest'), /unpinned/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('saraya-upgrade-agent.sh end-to-end against live Control Plane: defer, backup fail, auto-rollback+anti-loop, success, and blocked key', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-agent-e2e-'));
  const cpApp = createControlPlaneApp({
    dataDir: path.join(tmpDir, 'cp'),
    dbPath: ':memory:',
    privateKeyPath: path.join(tmpDir, 'cp', 'keys', 'private.key'),
    publicKeyPath: path.join(tmpDir, 'cp', 'keys', 'public.key'),
    adminUsername: 'owner-e2e',
    adminPassword: 'StrongAgentTest#123',
    sessionSecret: 'agent-e2e-session-secret-0123456789abcdef',
  });
  await new Promise((resolve) => cpApp.server.listen(0, '127.0.0.1', resolve));
  const cpUrl = `http://127.0.0.1:${cpApp.server.address().port}`;

  // Dynamic mock hospital readiness server
  let readyMode = 'healthy';
  const healthServer = http.createServer((req, res) => {
    if (readyMode === 'healthy') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: { ready: true } }));
    } else {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, data: { ready: false } }));
    }
  });
  await new Promise((resolve) => healthServer.listen(0, '127.0.0.1', resolve));
  const healthUrl = `http://127.0.0.1:${healthServer.address().port}/api/health/ready`;

  const bash = resolveBashExecutable();

  try {
    // Seed Control Plane: release 2.1.0 + active hospital tenant on v2.0.0
    const loginRes = await fetch(`${cpUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner-e2e', password: 'StrongAgentTest#123' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    await fetch(`${cpUrl}/api/admin/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        version: '2.1.0',
        channel: 'stable',
        imageTag: 'v2.1.0',
        minUpgradeFrom: '2.0.0',
      }),
    });

    const machineId = 'hw-e2e-hospital-01';
    const tenantRes = await fetch(`${cpUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'E2E-HOSP',
        hospitalName: 'مستشفى الاختبار الآلي',
        machineId,
        edition: 'HOSPITAL',
        expiryDate: '2029-12-31',
      }),
    });
    const { tenant } = await tenantRes.json();

    await fetch(`${cpUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        targetVersion: '2.1.0',
        upgradePolicy: 'MAINTENANCE_WINDOW',
        maintenanceWindow: '02:00-04:00',
      }),
    });

    // Prepare mock hospital files matching production layout (data/license, .env.production, vault-tls override)
    const hospDir = path.join(tmpDir, 'hospital');
    const licenseDir = path.join(hospDir, 'data', 'license');
    const stateDir = path.join(tmpDir, 'state');
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(licenseDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });

    const envFile = path.join(hospDir, '.env.production');
    const vaultOverlayFile = path.join(hospDir, 'docker-compose.vault-tls.override.yml');
    const machineIdFile = path.join(licenseDir, 'machine.id');
    const pubKeyFile = path.join(licenseDir, 'public.key');
    const wrongPubFile = path.join(hospDir, 'wrong-public.key');
    const versionFile = path.join(stateDir, 'current-version');
    const dockerLog = path.join(tmpDir, 'docker.log');
    const composeLog = path.join(tmpDir, 'compose.log');
    const fakeDocker = path.join(binDir, 'fake-docker.sh');

    fs.writeFileSync(envFile, 'POSTGRES_DB=saraya\nIMAGE_TAG=v2.0.0\n', 'utf8');
    fs.writeFileSync(vaultOverlayFile, 'services: {}\n', 'utf8');
    fs.writeFileSync(machineIdFile, `${machineId}\n`, 'utf8');
    fs.writeFileSync(pubKeyFile, cpApp.publicKey, 'utf8');
    fs.writeFileSync(wrongPubFile, makeKeyPair().publicKey, 'utf8');
    fs.writeFileSync(versionFile, '2.0.0\n', 'utf8');
    fs.writeFileSync(
      fakeDocker,
      [
        '#!/usr/bin/env bash',
        `echo "$*" >> "${toPosixPath(dockerLog)}"`,
        'if [[ "${1:-}" == "exec" && "${3:-}" == "curl" ]]; then',
        '  printf \'{"success":true,"data":{"ready":true}}\\n\'',
        'fi',
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const runAgent = (overrides = {}) =>
      new Promise((resolve) => {
        const env = {
          ...process.env,
          SARAYA_LICENSE_SERVER_URL: cpUrl,
          SARAYA_FLEET_AUTH_TOKEN: tenant.fleetAuthToken,
          LICENSE_ID: tenant.licenseId,
          DEPLOY_DIR: toPosixPath(hospDir),
          STATE_DIR: toPosixPath(stateDir),
          CURRENT_VERSION_FILE: toPosixPath(versionFile),
          HEALTH_READY_URL: healthUrl,
          HEALTH_TIMEOUT_SEC: '2',
          HEALTH_INTERVAL_SEC: '1',
          DOCKER_BIN: toPosixPath(fakeDocker),
          AGENT_TZ: 'Africa/Tripoli',
          PRE_UPGRADE_BACKUP_CMD: 'true',
          COMPOSE_UP_CMD: `echo "compose:$(grep IMAGE_TAG ${toPosixPath(envFile)})" >> "${toPosixPath(composeLog)}"`,
          ...overrides,
        };
        const child = spawn(bash, [toPosixPath(AGENT_SCRIPT)], { env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d) => {
          stdout += d.toString('utf8');
        });
        child.stderr.on('data', (d) => {
          stderr += d.toString('utf8');
        });
        child.on('close', (status) => resolve({ status, stdout, stderr }));
      });

    const getTenant = async () => {
      const list = await (
        await fetch(`${cpUrl}/api/admin/tenants`, { headers: { Cookie: cookie } })
      ).json();
      return list.tenants.find((t) => t.id === tenant.id);
    };

    // Scenario 1: Outside maintenance window (14:00 Tripoli = 12:00Z) -> PRE_PULLED & deferred
    const s1 = await runAgent({ AGENT_NOW_ISO: '2026-12-30T12:00:00Z' });
    assert.equal(s1.status, 0, s1.stderr);
    assert.match(s1.stdout, /UPGRADE_AGENT_DEFERRED/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /IMAGE_TAG=v2\.0\.0/);
    assert.equal((await getTenant()).upgradeStatus, 'PRE_PULLED');
    assert.match(fs.readFileSync(dockerLog, 'utf8'), /pull ghcr\.io\/aymanmj\/saraya-backend:v2\.1\.0/);

    // Scenario 2: Inside window (02:30 Tripoli = 00:30Z) but backup fails -> aborts cleanly
    const s2 = await runAgent({
      AGENT_NOW_ISO: '2026-12-30T00:30:00Z',
      PRE_UPGRADE_BACKUP_CMD: 'false',
    });
    assert.notEqual(s2.status, 0);
    assert.match(s2.stderr, /UPGRADE_AGENT_FAILED/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /IMAGE_TAG=v2\.0\.0/);
    assert.equal((await getTenant()).upgradeStatus, 'FAILED');
    assert.equal(fs.existsSync(composeLog), false);

    // Scenario 3: Inside window, readiness fails (503) -> auto-rollback to v2.0.0 & anti-loop skip
    readyMode = 'unhealthy';
    const s3 = await runAgent({ AGENT_NOW_ISO: '2026-12-30T00:30:00Z' });
    assert.notEqual(s3.status, 0);
    assert.match(s3.stderr, /UPGRADE_AGENT_ROLLED_BACK/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /IMAGE_TAG=v2\.0\.0/);
    const composeLines = fs.readFileSync(composeLog, 'utf8').trim().split(/\r?\n/);
    assert.deepEqual(composeLines, ['compose:IMAGE_TAG=v2.1.0', 'compose:IMAGE_TAG=v2.0.0']);
    assert.equal((await getTenant()).upgradeStatus, 'ROLLED_BACK');

    // Second run with same directiveVersion skips loop
    const s3Retry = await runAgent({ AGENT_NOW_ISO: '2026-12-30T00:30:00Z' });
    assert.equal(s3Retry.status, 0);
    assert.match(s3Retry.stdout, /UPGRADE_AGENT_SKIPPED_LOOP/);

    // Scenario 4: Wrong public.key -> fails closed (BLOCKED) without touching .env or docker pull
    const pullLinesBefore = fs.readFileSync(dockerLog, 'utf8').trim().split(/\r?\n/).length;
    const s5 = await runAgent({
      AGENT_NOW_ISO: '2026-12-30T00:30:00Z',
      PUBLIC_KEY_FILE: toPosixPath(wrongPubFile),
    });
    assert.notEqual(s5.status, 0);
    assert.match(s5.stderr, /UPGRADE_AGENT_BLOCKED/);
    const pullLinesAfter = fs.readFileSync(dockerLog, 'utf8').trim().split(/\r?\n/).length;
    assert.equal(pullLinesAfter, pullLinesBefore);
    assert.equal((await getTenant()).upgradeStatus, 'BLOCKED');

    // Scenario 5: Wrong fleetAuthToken fails closed (HTTP 401) before pulling
    const badFleetTok = await runAgent({
      AGENT_NOW_ISO: '2026-12-30T00:30:00Z',
      SARAYA_FLEET_AUTH_TOKEN: 'invalid-fleet-token',
    });
    assert.notEqual(badFleetTok.status, 0);
    assert.equal(
      fs.readFileSync(dockerLog, 'utf8').trim().split(/\r?\n/).length,
      pullLinesAfter,
    );

    // Scenario 6: Vendor re-issues directive + default docker exec readiness + auto vault-tls overlay -> SUCCEEDED
    await fetch(`${cpUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        targetVersion: '2.1.0',
        upgradePolicy: 'MAINTENANCE_WINDOW',
        maintenanceWindow: '02:00-04:00',
      }),
    });
    readyMode = 'healthy';
    const s4 = await runAgent({
      AGENT_NOW_ISO: '2026-12-30T00:30:00Z',
      HEALTH_READY_URL: '',
      COMPOSE_UP_CMD: '',
    });
    assert.equal(s4.status, 0, s4.stderr);
    assert.match(s4.stdout, /UPGRADE_AGENT_SUCCEEDED version=2\.1\.0 tag=v2\.1\.0/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /IMAGE_TAG=v2\.1\.0/);
    assert.equal(fs.readFileSync(versionFile, 'utf8').trim(), '2.1.0');
    const dockerLogFinal = fs.readFileSync(dockerLog, 'utf8');
    assert.match(dockerLogFinal, /docker-compose\.vault-tls\.override\.yml/);
    assert.match(dockerLogFinal, /exec saraya_backend curl -fsS --max-time 5 http:\/\/127\.0\.0\.1:3000\/api\/health\/ready/);
    assert.match(dockerLogFinal, /exec saraya_nginx nginx -s reload/);

    const finalTenant = await getTenant();
    assert.equal(finalTenant.upgradeStatus, 'SUCCEEDED');
    assert.equal(finalTenant.lastSeenVersion, '2.1.0');

    const audit = await (
      await fetch(`${cpUrl}/api/admin/audit-logs`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(audit.chainIntegrity.valid, true);
  } finally {
    await new Promise((resolve) => healthServer.close(resolve));
    await cpApp.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
