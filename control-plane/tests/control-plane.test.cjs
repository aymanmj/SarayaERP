'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createControlPlaneApp } = require('../src/server.cjs');
const { generateHardwareFingerprint, verifyRs256Jwt } = require('../src/crypto.cjs');
const {
  compareSemver,
  evaluateUpgradePath,
  isValidSemver,
} = require('../src/versioning.cjs');

async function startTestApp(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-cp-test-'));
  const app = createControlPlaneApp({
    dataDir: tmpDir,
    dbPath: ':memory:',
    privateKeyPath: path.join(tmpDir, 'keys', 'private.key'),
    publicKeyPath: path.join(tmpDir, 'keys', 'public.key'),
    adminUsername: 'owner-test',
    adminPassword: 'StrongPassword#123',
    sessionSecret: 'test-session-secret-0123456789abcdef',
    ...overrides,
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    app,
    tmpDir,
    baseUrl,
    cleanup: async () => {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function loginCookie(baseUrl, username = 'owner-test', password = 'StrongPassword#123', extraHeaders = {}) {
  const res = await fetch(`${baseUrl}/api/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ username, password }),
  });
  return {
    res,
    setCookie: res.headers.get('set-cookie') || '',
    cookie: (res.headers.get('set-cookie') || '').split(';')[0],
  };
}

test('Vendor Control Plane handles Auth, Hybrid Packages, Fleet Sync, Suspend READ_ONLY, Revoke HARD_LOCK, and Chained Audit', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Reject unauthenticated admin requests
    const unauth = await fetch(`${ctx.baseUrl}/api/admin/overview`);
    assert.equal(unauth.status, 401);

    // 2. Authenticate Vendor Admin and retain HttpOnly SameSite=Strict cookie
    const login = await loginCookie(ctx.baseUrl);
    assert.equal(login.res.status, 200);
    const { cookie, setCookie } = login;
    assert.ok(cookie.includes('saraya_vendor_session='));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);

    // 3. Create CLINIC tenant + OBGYN add-on module using maxWorkstations alias
    const machineId = 'hw-clinic-tripoli-001';
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'ALNOOR-CLINIC',
        hospitalName: 'عيادة النور التخصصية',
        city: 'طرابلس',
        machineId,
        edition: 'CLINIC',
        modules: ['RECEPTION', 'BILLING', 'LAB', 'OBGYN'],
        maxWorkstations: 30,
        expiryDate: '2028-12-31',
      }),
    });
    assert.equal(createRes.status, 201);
    const { tenant } = await createRes.json();
    assert.equal(tenant.edition, 'CLINIC');
    assert.equal(tenant.maxUsers, 30);
    assert.equal(tenant.maxWorkstations, 30);
    assert.deepEqual(tenant.modules, ['RECEPTION', 'BILLING', 'LAB', 'OBGYN']);
    assert.equal(tenant.subscriptionState, 'ACTIVE');
    assert.equal(tenant.enforcementMode, 'FULL');
    assert.match(tenant.fleetAuthToken, /^[0-9a-f]{64}$/);
    const fleetHeaders = {
      'Content-Type': 'application/json',
      'X-Saraya-Fleet-Token': tenant.fleetAuthToken,
    };

    // Unauthenticated or wrong-token fleet sync MUST fail closed (401)
    const noTokenSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId, currentVersion: '2.0.0' }),
    });
    assert.equal(noTokenSync.status, 401);
    const badTokenSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Saraya-Fleet-Token': 'wrong-token',
      },
      body: JSON.stringify({ machineId, currentVersion: '2.0.0' }),
    });
    assert.equal(badTokenSync.status, 401);

    // Verify 1-click .lic and public.key download endpoints
    const licDownload = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/license-file`,
      { headers: { Cookie: cookie } },
    );
    assert.equal(licDownload.status, 200);
    assert.match(licDownload.headers.get('content-disposition') || '', /saraya-ALNOOR-CLINIC\.lic/);
    const licText = await licDownload.text();
    assert.equal(licText, tenant.lastIssuedToken);

    const pubDownload = await fetch(`${ctx.baseUrl}/api/admin/public-key`, {
      headers: { Cookie: cookie },
    });
    assert.equal(pubDownload.status, 200);
    assert.match(pubDownload.headers.get('content-disposition') || '', /public\.key/);
    assert.equal(await pubDownload.text(), ctx.app.publicKey);

    // Verify RS256 token & hardware fingerprint match Saraya HIS contract
    const decodedInitial = verifyRs256Jwt(tenant.lastIssuedToken, ctx.app.publicKey);
    assert.equal(decodedInitial.hwId, machineId);
    assert.equal(
      decodedInitial.hwFingerprint,
      generateHardwareFingerprint(machineId, 'عيادة النور التخصصية'),
    );

    // 4. Hospital Fleet Sync updates live telemetry and issues signed ACTIVE lease
    const sync1 = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: fleetHeaders,
      body: JSON.stringify({
        machineId,
        licenseId: tenant.licenseId,
        currentVersion: '2.0.0',
        releaseChannel: 'stable',
        schemaMigrationHead: '20261229210000_staff_session_workstation_tracking',
      }),
    });
    assert.equal(sync1.status, 200);
    const sync1Body = await sync1.json();
    assert.equal(sync1Body.subscriptionState, 'ACTIVE');
    assert.equal(sync1Body.enforcementMode, 'FULL');
    assert.equal(sync1Body.upgradeDirective, null);
    const lease1 = verifyRs256Jwt(sync1Body.signedLease, ctx.app.publicKey);
    assert.ok(lease1.leaseExpiresAt);

    // 5. Vendor suspends customer into READ_ONLY -> sync reflects SUSPENDED/READ_ONLY + bumped revocationVersion
    const suspendRes = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/suspend`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enforcementMode: 'READ_ONLY',
          reason: 'تأخر سداد قسط الربع الرابع',
        }),
      },
    );
    assert.equal(suspendRes.status, 200);

    const sync2 = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: fleetHeaders,
      body: JSON.stringify({ machineId }),
    });
    const sync2Body = await sync2.json();
    assert.equal(sync2Body.subscriptionState, 'SUSPENDED');
    assert.equal(sync2Body.enforcementMode, 'READ_ONLY');
    assert.ok(sync2Body.revocationVersion > sync1Body.revocationVersion);

    // 6. Revoke requires dual confirmation matching tenant code
    const badRevoke = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/revoke`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          reason: 'إنهاء التعاقد',
          confirmCode: 'WRONG-CODE',
        }),
      },
    );
    assert.equal(badRevoke.status, 400);

    const goodRevoke = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/revoke`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          reason: 'إنهاء التعاقد النهائي',
          confirmCode: 'ALNOOR-CLINIC',
        }),
      },
    );
    assert.equal(goodRevoke.status, 200);
    const revokedTenant = (await goodRevoke.json()).tenant;
    assert.equal(revokedTenant.subscriptionState, 'REVOKED');
    assert.equal(revokedTenant.enforcementMode, 'HARD_LOCK');

    // 7. On-Premise tenant (offlineMode: true) omits leaseExpiresAt even on fleet sync; MEDICAL_CENTER edition works
    const onPremMachineId = 'hw-hospital-onprem-001';
    const onPremCreate = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'TRIPOLI-ONPREM',
        hospitalName: 'مصحّة طرابلس التخصصية',
        machineId: onPremMachineId,
        edition: 'MEDICAL_CENTER',
        offlineMode: true,
        expiryDate: '2029-12-31',
      }),
    });
    assert.equal(onPremCreate.status, 201);
    const { tenant: onPremTenant } = await onPremCreate.json();
    assert.equal(onPremTenant.edition, 'MEDICAL_CENTER');
    assert.equal(onPremTenant.offlineMode, true);
    assert.equal(onPremTenant.maxWorkstations, 25);
    const onPremSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Saraya-Fleet-Token': onPremTenant.fleetAuthToken,
      },
      body: JSON.stringify({ machineId: onPremMachineId }),
    });
    assert.equal(onPremSync.status, 200);
    const onPremLease = verifyRs256Jwt(
      (await onPremSync.json()).signedLease,
      ctx.app.publicKey,
    );
    assert.equal(onPremLease.offlineMode, true);
    assert.equal(onPremLease.leaseExpiresAt, undefined);

    // 8. Reactivate restores ACTIVE/FULL and audit chain stays intact
    const reactivateRes = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/reactivate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ reason: 'تم السداد' }),
      },
    );
    assert.equal(reactivateRes.status, 200);

    const auditRes = await fetch(`${ctx.baseUrl}/api/admin/audit-logs`, {
      headers: { Cookie: cookie },
    });
    const auditBody = await auditRes.json();
    assert.equal(auditBody.chainIntegrity.valid, true);
    assert.equal(auditBody.chainIntegrity.count, 5);

    // 9. Verify expanded 24-feature catalog, 4 canonical editions, and publicKeyFingerprint
    const overviewRes = await fetch(`${ctx.baseUrl}/api/admin/overview`, {
      headers: { Cookie: cookie },
    });
    assert.equal(overviewRes.status, 200);
    const { catalog, metrics, publicKeyFingerprint } = await overviewRes.json();
    assert.equal(catalog.features.length, 24);
    assert.equal(catalog.editions.CLINIC.defaultMaxUsers, 10);
    assert.equal(catalog.editions.MEDICAL_CENTER.defaultMaxUsers, 25);
    assert.equal(catalog.editions.HOSPITAL.defaultMaxUsers, 60);
    assert.equal(catalog.editions.ENTERPRISE.defaultModules.length, 24);
    assert.equal(metrics.onlineCount, 2);
    assert.equal(metrics.offlineModeCount, 1);
    assert.equal(metrics.releasesCount, 1);
    assert.match(publicKeyFingerprint, /^[0-9a-f]{64}$/);
  } finally {
    await ctx.cleanup();
  }
});

test('Release Registry, SemVer Upgrade Path Guards, Signed RS256 Upgrade Directives, and Upgrade Reports', async () => {
  assert.equal(isValidSemver('2.1.0'), true);
  assert.equal(isValidSemver('bad'), false);
  assert.equal(compareSemver('2.1.0', '2.0.9'), 1);
  assert.equal(
    evaluateUpgradePath('2.4.0', { version: '2.3.0' }).allowed,
    false,
  );

  const ctx = await startTestApp();
  try {
    const { cookie } = await loginCookie(ctx.baseUrl);

    // 1. Seeded canonical release 2.0.0 exists
    const initialRelRes = await fetch(`${ctx.baseUrl}/api/admin/releases`, {
      headers: { Cookie: cookie },
    });
    assert.equal(initialRelRes.status, 200);
    const initialRels = (await initialRelRes.json()).releases;
    assert.equal(initialRels.length, 1);
    assert.equal(initialRels[0].version, '2.0.0');

    // 2. Reject invalid SemVer release creation
    const badRel = await fetch(`${ctx.baseUrl}/api/admin/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ version: 'latest', imageTag: 'latest' }),
    });
    assert.equal(badRel.status, 400);

    // 3. Publish 2.1.0 and 2.3.0 (with requiredIntermediateReleases: ['2.1.0'] and minUpgradeFrom: '2.0.0')
    const rel21Res = await fetch(`${ctx.baseUrl}/api/admin/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        version: '2.1.0',
        channel: 'stable',
        imageTag: 'v2.1.0',
        minUpgradeFrom: '2.0.0',
        schemaMigrationHead: '20270110000000_phase_next',
        releaseNotes: 'تحديث الأمان والتكامل',
      }),
    });
    assert.equal(rel21Res.status, 201);

    const rel23Res = await fetch(`${ctx.baseUrl}/api/admin/releases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        version: '2.3.0',
        channel: 'stable',
        imageTag: 'v2.3.0',
        minUpgradeFrom: '2.0.0',
        requiredIntermediateReleases: ['2.1.0'],
      }),
    });
    assert.equal(rel23Res.status, 201);
    const rel23 = (await rel23Res.json()).release;

    // Update release notes via PUT
    const rel23Update = await fetch(`${ctx.baseUrl}/api/admin/releases/${rel23.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ releaseNotes: 'إصدار رئيسي محكوم' }),
    });
    assert.equal(rel23Update.status, 200);
    assert.equal((await rel23Update.json()).release.releaseNotes, 'إصدار رئيسي محكوم');

    // 4. Create tenant running v2.0.0
    const machineId = 'hw-hosp-upgrade-001';
    const createTenantRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'BENGHAZI-MED',
        hospitalName: 'مستشفى بنغازي المركزي',
        machineId,
        edition: 'HOSPITAL',
        expiryDate: '2029-12-31',
      }),
    });
    const { tenant } = await createTenantRes.json();
    const fleetHeaders = {
      'Content-Type': 'application/json',
      'X-Saraya-Fleet-Token': tenant.fleetAuthToken,
    };

    await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: fleetHeaders,
      body: JSON.stringify({ machineId, currentVersion: '2.0.0', releaseChannel: 'stable' }),
    });

    // 5. Block direct jump 2.0.0 -> 2.3.0 skipping required intermediate 2.1.0
    const skipRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        targetVersion: '2.3.0',
        upgradePolicy: 'MAINTENANCE_WINDOW',
        maintenanceWindow: '02:00-04:00',
      }),
    });
    assert.equal(skipRes.status, 400);

    // 6. Assign valid upgrade 2.0.0 -> 2.1.0
    const assignRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        targetVersion: '2.1.0',
        upgradePolicy: 'MAINTENANCE_WINDOW',
        maintenanceWindow: '02:30-04:30',
      }),
    });
    assert.equal(assignRes.status, 200);
    const assigned = (await assignRes.json()).tenant;
    assert.equal(assigned.targetVersion, '2.1.0');
    assert.equal(assigned.upgradeStatus, 'PENDING');
    assert.equal(assigned.maintenanceWindow, '02:30-04:30');

    // 7. Fleet sync delivers signed RS256 upgrade directive
    const syncUpgrade = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: fleetHeaders,
      body: JSON.stringify({ machineId, currentVersion: '2.0.0', releaseChannel: 'stable' }),
    });
    const syncUpgradeBody = await syncUpgrade.json();
    assert.ok(syncUpgradeBody.upgradeDirective);
    const directive = verifyRs256Jwt(syncUpgradeBody.upgradeDirective, ctx.app.publicKey);
    assert.equal(directive.directiveType, 'SARAYA_UPGRADE_DIRECTIVE_V1');
    assert.equal(directive.targetVersion, '2.1.0');
    assert.equal(directive.backendImage, 'ghcr.io/aymanmj/saraya-backend:v2.1.0');
    assert.equal(directive.frontendImage, 'ghcr.io/aymanmj/saraya-frontend:v2.1.0');
    assert.equal(directive.upgradePolicy, 'MAINTENANCE_WINDOW');
    assert.equal(directive.maintenanceWindow, '02:30-04:30');

    // 8. Suspended tenant must NOT receive upgradeDirective
    await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/suspend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ enforcementMode: 'READ_ONLY', reason: 'فحص التجميد' }),
    });
    const suspendedSync = await (
      await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
        method: 'POST',
        headers: fleetHeaders,
        body: JSON.stringify({ machineId, currentVersion: '2.0.0' }),
      })
    ).json();
    assert.equal(suspendedSync.upgradeDirective, null);

    // Reactivate tenant
    await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/reactivate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });

    // Forged upgrade report without valid fleet token MUST fail closed (401)
    const forgedReport = await fetch(`${ctx.baseUrl}/api/v1/fleet/upgrade-report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId, targetVersion: '2.1.0', status: 'SUCCEEDED' }),
    });
    assert.equal(forgedReport.status, 401);

    // 9. Agent reports PRE_PULLED -> IN_PROGRESS -> ROLLED_BACK
    for (const status of ['PRE_PULLED', 'IN_PROGRESS', 'ROLLED_BACK']) {
      const repRes = await fetch(`${ctx.baseUrl}/api/v1/fleet/upgrade-report`, {
        method: 'POST',
        headers: fleetHeaders,
        body: JSON.stringify({
          machineId,
          targetVersion: '2.1.0',
          currentVersion: '2.0.0',
          status,
          message: `agent stage ${status}`,
        }),
      });
      assert.equal(repRes.status, 200);
      assert.equal((await repRes.json()).upgradeStatus, status);
    }

    // 10. Cancel directive resets to IDLE
    const cancelRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ targetVersion: '' }),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).tenant.upgradeStatus, 'IDLE');

    // 11. Re-assign 2.1.0 and sync with currentVersion=2.1.0 -> auto-confirms SUCCEEDED
    await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ targetVersion: '2.1.0', upgradePolicy: 'AUTO_APPROVED' }),
    });
    const finalSync = await (
      await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
        method: 'POST',
        headers: fleetHeaders,
        body: JSON.stringify({ machineId, currentVersion: '2.1.0' }),
      })
    ).json();
    assert.equal(finalSync.upgradeDirective, null);
    assert.equal(finalSync.upgradeMeta.status, 'SUCCEEDED');

    // 12. Block downgrade 2.1.0 -> 2.0.0
    const downgradeRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/upgrade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ targetVersion: '2.0.0' }),
    });
    assert.equal(downgradeRes.status, 400);

    // 13. Audit chain remains intact across all release & upgrade actions
    const auditBody = await (
      await fetch(`${ctx.baseUrl}/api/admin/audit-logs`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(auditBody.chainIntegrity.valid, true);

    // 14. Rotating fleetAuthToken invalidates old token and preserves valid audit chain without leaking secret
    const rotRes = await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/rotate-fleet-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(rotRes.status, 200);
    const rotated = (await rotRes.json()).tenant;
    assert.notEqual(rotated.fleetAuthToken, tenant.fleetAuthToken);

    const oldTokAfterRot = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: fleetHeaders,
      body: JSON.stringify({ machineId, currentVersion: '2.1.0' }),
    });
    assert.equal(oldTokAfterRot.status, 401);

    const newTokAfterRot = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Saraya-Fleet-Token': rotated.fleetAuthToken,
      },
      body: JSON.stringify({ machineId, currentVersion: '2.1.0' }),
    });
    assert.equal(newTokAfterRot.status, 200);

    const auditAfterRot = await (
      await fetch(`${ctx.baseUrl}/api/admin/audit-logs`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(auditAfterRot.chainIntegrity.valid, true);
    assert.equal(
      JSON.stringify(auditAfterRot.logs).includes(rotated.fleetAuthToken),
      false,
    );
  } finally {
    await ctx.cleanup();
  }
});

test('Control Plane enforces production fail-closed startup, CSRF Origin guard, and proxy-aware login rate limiting', async () => {
  // 1. Fail-closed when VENDOR_SESSION_SECRET missing/short in production
  assert.throws(() => {
    createControlPlaneApp({
      nodeEnv: 'production',
      dbPath: ':memory:',
      dataDir: os.tmpdir(),
      adminPassword: 'StrongPassword#123',
      sessionSecret: 'short',
    });
  }, /VENDOR_SESSION_SECRET/);

  // 2. Fail-closed when VENDOR_ADMIN_PASSWORD missing and no admin exists in production
  const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-cp-prod-'));
  try {
    assert.throws(() => {
      createControlPlaneApp({
        nodeEnv: 'production',
        dataDir: tmpEmpty,
        dbPath: ':memory:',
        privateKeyPath: path.join(tmpEmpty, 'keys', 'private.key'),
        publicKeyPath: path.join(tmpEmpty, 'keys', 'public.key'),
        adminPassword: '',
        sessionSecret: 'a-very-long-production-session-secret-0123456789',
      });
    }, /VENDOR_ADMIN_PASSWORD/);
  } finally {
    fs.rmSync(tmpEmpty, { recursive: true, force: true });
  }

  // 3. CSRF & Proxy-aware Rate Limiting
  const ctx = await startTestApp();
  try {
    const { cookie } = await loginCookie(ctx.baseUrl);

    // Cross-origin Origin rejected with 403
    const badOrigin = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ code: 'X', hospitalName: 'X', machineId: 'X' }),
    });
    assert.equal(badOrigin.status, 403);

    // Sec-Fetch-Site: cross-site rejected with 403
    const crossSite = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookie,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ code: 'X', hospitalName: 'X', machineId: 'X' }),
    });
    assert.equal(crossSite.status, 403);

    // Attacker IP hits per-user-IP lockout after 10 failures
    for (let i = 0; i < 10; i += 1) {
      const fail = await loginCookie(ctx.baseUrl, 'owner-test', 'wrong-pass', {
        'CF-Connecting-IP': '198.51.100.44',
      });
      assert.equal(fail.res.status, 401);
    }
    const locked = await loginCookie(ctx.baseUrl, 'owner-test', 'StrongPassword#123', {
      'CF-Connecting-IP': '198.51.100.44',
    });
    assert.equal(locked.res.status, 429);

    // Legitimate owner on a different CF-Connecting-IP is NOT locked out
    const legit = await loginCookie(ctx.baseUrl, 'owner-test', 'StrongPassword#123', {
      'CF-Connecting-IP': '203.0.113.10',
    });
    assert.equal(legit.res.status, 200);

    // /api/v1/fleet/sync rate-limits noisy IPs (120 req / 15m) without blocking other IPs
    for (let i = 0; i < 120; i += 1) {
      const r = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': '198.51.100.88',
        },
        body: JSON.stringify({ machineId: 'unknown-hw' }),
      });
      assert.equal(r.status, 404);
    }
    const throttledSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '198.51.100.88',
      },
      body: JSON.stringify({ machineId: 'unknown-hw' }),
    });
    assert.equal(throttledSync.status, 429);

    const unaffectedSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.20',
      },
      body: JSON.stringify({ machineId: 'unknown-hw' }),
    });
    assert.equal(unaffectedSync.status, 404);
  } finally {
    await ctx.cleanup();
  }
});

test('Control Plane outbound SSE stream pushes instant lease_updated signals and disconnects on token rotation', async () => {
  const ctx = await startTestApp();
  try {
    const { cookie } = await loginCookie(ctx.baseUrl);
    const machineId = 'hw-sse-instant-001';
    const createRes = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'SSE-HOSP',
        hospitalName: 'مستشفى التحديث الفوري',
        machineId,
        edition: 'HOSPITAL',
        expiryDate: '2029-12-31',
      }),
    });
    const { tenant } = await createRes.json();

    // 1. Reject unauthenticated SSE stream with 401
    const unauthStream = await fetch(
      `${ctx.baseUrl}/api/v1/fleet/stream?machineId=${encodeURIComponent(machineId)}`,
    );
    assert.equal(unauthStream.status, 401);

    // 2. Open authenticated SSE stream and verify connected + instant lease_updated on suspend
    const abortCtrl = new AbortController();
    const streamRes = await fetch(
      `${ctx.baseUrl}/api/v1/fleet/stream?machineId=${encodeURIComponent(machineId)}&licenseId=${encodeURIComponent(tenant.licenseId)}`,
      {
        headers: {
          Accept: 'text/event-stream',
          'X-Saraya-Fleet-Token': tenant.fleetAuthToken,
        },
        signal: abortCtrl.signal,
      },
    );
    assert.equal(streamRes.status, 200);
    assert.match(streamRes.headers.get('content-type') || '', /text\/event-stream/);
    assert.equal(streamRes.headers.get('x-accel-buffering'), 'no');

    const reader = streamRes.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const readUntil = async (marker, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !buffer.includes(marker)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      return buffer;
    };

    const initialText = await readUntil('event: connected');
    assert.match(initialText, /event: connected/);

    const startedAt = Date.now();
    const suspendRes = await fetch(
      `${ctx.baseUrl}/api/admin/tenants/${tenant.id}/suspend`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          enforcementMode: 'READ_ONLY',
          reason: 'اختبار التعليق الفوري',
        }),
      },
    );
    assert.equal(suspendRes.status, 200);

    const updatedText = await readUntil('event: lease_updated');
    const elapsedMs = Date.now() - startedAt;
    assert.match(updatedText, /event: lease_updated/);
    assert.match(updatedText, /"subscriptionState":"SUSPENDED"/);
    assert.match(updatedText, /"enforcementMode":"READ_ONLY"/);
    assert.ok(elapsedMs < 1500, `Expected instant SSE push (<1500ms), got ${elapsedMs}ms`);

    // 3. Rotating fleet token closes the existing SSE stream
    await fetch(`${ctx.baseUrl}/api/admin/tenants/${tenant.id}/rotate-fleet-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    const endRead = await reader.read();
    assert.equal(endRead.done, true);
    abortCtrl.abort();
  } finally {
    await ctx.cleanup();
  }
});
