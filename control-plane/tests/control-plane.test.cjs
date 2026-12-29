'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createControlPlaneApp } = require('../src/server.cjs');
const { generateHardwareFingerprint, verifyRs256Jwt } = require('../src/crypto.cjs');

async function startTestApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-cp-test-'));
  const app = createControlPlaneApp({
    dataDir: tmpDir,
    dbPath: ':memory:',
    privateKeyPath: path.join(tmpDir, 'keys', 'private.key'),
    publicKeyPath: path.join(tmpDir, 'keys', 'public.key'),
    adminUsername: 'owner-test',
    adminPassword: 'StrongPassword#123',
    sessionSecret: 'test-session-secret-0123456789abcdef',
  });

  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    app,
    baseUrl,
    cleanup: async () => {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('Vendor Control Plane handles Auth, Hybrid Packages, Fleet Sync, Suspend READ_ONLY, Revoke HARD_LOCK, and Chained Audit', async () => {
  const ctx = await startTestApp();
  try {
    // 1. Reject unauthenticated admin requests
    const unauth = await fetch(`${ctx.baseUrl}/api/admin/overview`);
    assert.equal(unauth.status, 401);

    // 2. Authenticate Vendor Admin and retain HttpOnly cookie
    const loginRes = await fetch(`${ctx.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'owner-test',
        password: 'StrongPassword#123',
      }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie').split(';')[0];
    assert.ok(cookie.includes('saraya_vendor_session='));

    // 3. Create CLINIC tenant + OBGYN add-on module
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
        maxUsers: 30,
        expiryDate: '2028-12-31',
      }),
    });
    assert.equal(createRes.status, 201);
    const { tenant } = await createRes.json();
    assert.equal(tenant.edition, 'CLINIC');
    assert.deepEqual(tenant.modules, ['RECEPTION', 'BILLING', 'LAB', 'OBGYN']);
    assert.equal(tenant.subscriptionState, 'ACTIVE');
    assert.equal(tenant.enforcementMode, 'FULL');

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
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        machineId,
        licenseId: tenant.licenseId,
        currentVersion: '2.0.0',
        releaseChannel: 'stable',
        schemaMigrationHead: '20261201220000_blood_crossmatch_expiry_guard',
      }),
    });
    assert.equal(sync1.status, 200);
    const sync1Body = await sync1.json();
    assert.equal(sync1Body.subscriptionState, 'ACTIVE');
    assert.equal(sync1Body.enforcementMode, 'FULL');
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
      headers: { 'Content-Type': 'application/json' },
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

    // 7. On-Premise tenant (offlineMode: true) omits leaseExpiresAt even on fleet sync
    const onPremMachineId = 'hw-hospital-onprem-001';
    const onPremCreate = await fetch(`${ctx.baseUrl}/api/admin/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        code: 'TRIPOLI-ONPREM',
        hospitalName: 'مستشفى طرابلس المحلي',
        machineId: onPremMachineId,
        edition: 'HOSPITAL',
        offlineMode: true,
        expiryDate: '2029-12-31',
      }),
    });
    assert.equal(onPremCreate.status, 201);
    const { tenant: onPremTenant } = await onPremCreate.json();
    assert.equal(onPremTenant.offlineMode, true);
    const onPremSync = await fetch(`${ctx.baseUrl}/api/v1/fleet/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ machineId: onPremMachineId }),
    });
    assert.equal(onPremSync.status, 200);
    const onPremLease = verifyRs256Jwt(
      (await onPremSync.json()).signedLease,
      ctx.app.publicKey,
    );
    assert.equal(onPremLease.offlineMode, true);
    assert.equal(onPremLease.leaseExpiresAt, undefined);

    // 7. Reactivate restores ACTIVE/FULL and audit chain stays intact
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

    // 8. Verify expanded 24-feature catalog & 4 canonical Libyan editions
    const overviewRes = await fetch(`${ctx.baseUrl}/api/admin/overview`, {
      headers: { Cookie: cookie },
    });
    assert.equal(overviewRes.status, 200);
    const { catalog } = await overviewRes.json();
    assert.equal(catalog.features.length, 24);
    assert.equal(catalog.editions.CLINIC.defaultMaxUsers, 10);
    assert.equal(catalog.editions.MEDICAL_CENTER.defaultMaxUsers, 25);
    assert.equal(catalog.editions.HOSPITAL.defaultMaxUsers, 60);
    assert.equal(catalog.editions.ENTERPRISE.defaultModules.length, 24);
  } finally {
    await ctx.cleanup();
  }
});
