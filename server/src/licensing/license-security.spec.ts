import { createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as jwt from 'jsonwebtoken';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { LicenseService, type LicensePayload } from './license.service';
import { SystemFeature } from './enums/system-features.enum';

describe('Signed license expiry integrity', () => {
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  let folder: string;
  let licensePath: string;
  let previousPath: string | undefined;
  let previousBypass: string | undefined;
  let service: LicenseService;
  const hwId = 'synthetic-license-test-machine';
  const hospitalName = 'Synthetic License Hospital';
  const sign = (expiryDate: string, patch: Partial<LicensePayload> = {}) =>
    jwt.sign(
      {
        hwId,
        hospitalName,
        hwFingerprint: createHash('sha256')
          .update(`${hwId}::${hospitalName}`)
          .digest('hex'),
        expiryDate,
        plan: 'PRO',
        maxUsers: 10,
        modules: [],
        ...patch,
      },
      keys.privateKey,
      { algorithm: 'RS256' },
    );

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-license-security-'));
    licensePath = path.join(folder, 'saraya.lic');
    previousPath = process.env.LICENSE_PATH;
    previousBypass = process.env.LICENSE_BYPASS;
    process.env.LICENSE_PATH = licensePath;
    process.env.LICENSE_BYPASS = 'false';
    service = new LicenseService();
    Object.assign(service, { _publicKey: keys.publicKey, _machineId: hwId });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (previousPath === undefined) delete process.env.LICENSE_PATH;
    else process.env.LICENSE_PATH = previousPath;
    if (previousBypass === undefined) delete process.env.LICENSE_BYPASS;
    else process.env.LICENSE_BYPASS = previousBypass;
    if (
      path.dirname(path.resolve(folder)) !== path.resolve(os.tmpdir()) ||
      !path.basename(folder).startsWith('saraya-license-security-')
    )
      throw new Error('Unexpected test directory');
    fs.rmSync(folder, { recursive: true, force: true });
  });

  it('ignores forged metadata extending an expired signed key', () => {
    fs.writeFileSync(licensePath, sign('2000-01-01'));
    fs.writeFileSync(
      path.join(folder, 'renewal.meta.json'),
      JSON.stringify({ bonusDays: 99999, adjustedExpiryDate: '2099-12-31' }),
    );
    expect(service.getStatus(true)).toMatchObject({
      isValid: false,
      isExpired: true,
    });
  });

  it('uses the signed date and cannot stack days by replaying renewal', () => {
    expect(service.activateLicense(sign('2040-01-01')).success).toBe(true);
    const renewal = sign('2041-01-01');
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(service.renewLicense(renewal)).toMatchObject({
        success: true,
        newExpiryDate: '2041-01-01',
        bonusDays: 0,
      });
      expect(service.getStatus(true).expiryDate).toBe('2041-01-01');
    }
    expect(fs.existsSync(path.join(folder, 'renewal.meta.json'))).toBe(false);
  });

  it.each(['not-a-date', '2040-02-30', '2041-02-29', '2040-13-01'])(
    'rejects invalid signed date %s without replacing the current key',
    (invalidDate) => {
      const original = sign('2040-01-01');
      fs.writeFileSync(licensePath, original);
      expect(service.renewLicense(sign(invalidDate)).success).toBe(false);
      expect(service.activateLicense(sign(invalidDate)).success).toBe(false);
      expect(fs.readFileSync(licensePath, 'utf8')).toBe(original);
    },
  );

  it('rejects wrong-machine and altered signatures', () => {
    expect(
      service.renewLicense(sign('2040-01-01', { hwId: 'other-machine' }))
        .success,
    ).toBe(false);
    const token = sign('2040-01-01');
    const parts = token.split('.');
    parts[1] = Buffer.from(
      JSON.stringify({ expiryDate: '2099-01-01' }),
    ).toString('base64url');
    expect(service.activateLicense(parts.join('.')).success).toBe(false);
  });

  it('preserves the current signed key if persisting its replacement fails', () => {
    const original = sign('2040-01-01');
    fs.writeFileSync(licensePath, original);
    jest.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('synthetic storage failure');
    });
    expect(service.renewLicense(sign('2041-01-01')).success).toBe(false);
    expect(fs.readFileSync(licensePath, 'utf8')).toBe(original);
    expect(fs.readdirSync(folder)).toEqual(['saraya.lic']);
  });

  it('rejects downgrading or backdating an active valid license', () => {
    const active = sign('2041-06-01');
    expect(service.activateLicense(active).success).toBe(true);
    expect(service.activateLicense(sign('2040-01-01')).success).toBe(false);
    expect(service.renewLicense(sign('2000-01-01')).success).toBe(false);
    expect(service.getStatus(true).expiryDate).toBe('2041-06-01');
  });

  it('applies vendor-signed SUSPENDED READ_ONLY and REVOKED HARD_LOCK leases and blocks lower revocationVersion replay', () => {
    expect(
      service.applySignedLease(
        sign('2041-06-01', {
          subscriptionState: 'ACTIVE',
          enforcementMode: 'FULL',
          revocationVersion: 5,
        }),
      ).success,
    ).toBe(true);
    expect(service.getStatus(true)).toMatchObject({
      isValid: true,
      isReadOnly: false,
      enforcementMode: 'FULL',
      revocationVersion: 5,
    });

    // Replaying an older revocationVersion is blocked
    expect(
      service.applySignedLease(
        sign('2041-06-01', {
          subscriptionState: 'ACTIVE',
          enforcementMode: 'FULL',
          revocationVersion: 4,
        }),
      ).success,
    ).toBe(false);

    // Vendor suspends into READ_ONLY
    expect(
      service.applySignedLease(
        sign('2041-06-01', {
          subscriptionState: 'SUSPENDED',
          enforcementMode: 'READ_ONLY',
          reason: 'Billing overdue',
          revocationVersion: 6,
        }),
      ),
    ).toMatchObject({
      success: true,
      subscriptionState: 'SUSPENDED',
      enforcementMode: 'READ_ONLY',
    });
    expect(service.getStatus(true)).toMatchObject({
      isValid: true,
      isReadOnly: true,
      enforcementMode: 'READ_ONLY',
      reason: 'Billing overdue',
    });

    // Vendor revokes into HARD_LOCK
    expect(
      service.applySignedLease(
        sign('2041-06-01', {
          subscriptionState: 'REVOKED',
          enforcementMode: 'HARD_LOCK',
          reason: 'Contract terminated',
          revocationVersion: 7,
        }),
      ),
    ).toMatchObject({
      success: true,
      subscriptionState: 'REVOKED',
      enforcementMode: 'HARD_LOCK',
    });
    expect(service.getStatus(true)).toMatchObject({
      isValid: false,
      isReadOnly: false,
      enforcementMode: 'HARD_LOCK',
      subscriptionState: 'REVOKED',
    });
  });

  it('enforces minimal technical core for modular CLINIC plan without unpurchased modules', () => {
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'CLINIC',
        modules: ['RECEPTION', 'BILLING', 'OBGYN', 'CDSS'],
      }),
    );

    const { edition, features } = service.getActiveEditionAndFeatures();
    expect(edition).toBe('CLINIC');
    expect(features).toContain(SystemFeature.RECEPTION);
    expect(features).toContain(SystemFeature.BILLING);
    expect(features).toContain(SystemFeature.OBGYN);
    expect(features).toContain(SystemFeature.CDSS_ENGINE);

    // Non-core modules omitted from modules[] MUST NOT be granted automatically
    expect(service.isModuleEnabled(SystemFeature.LAB)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.RADIOLOGY)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.PHARMACY)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.HR)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.ACCOUNTS)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.INSURANCE_INTEGRATION)).toBe(
      false,
    );

    // Legacy 'CDSS' alias resolves to CDSS_ENGINE
    expect(service.isModuleEnabled('CDSS')).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.CDSS_ENGINE)).toBe(true);
  });

  it('retains backward-compatible STANDARD fallback when legacy license modules[] is empty', () => {
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'STANDARD',
        modules: [],
      }),
    );

    expect(service.isModuleEnabled(SystemFeature.RECEPTION)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.BILLING)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.LAB)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.RADIOLOGY)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.PHARMACY)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.HR)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.OBGYN)).toBe(false);
  });

  it('grants every SystemFeature on ENTERPRISE plan regardless of explicit list', () => {
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'ENTERPRISE',
        modules: ['RECEPTION'],
      }),
    );

    for (const feature of Object.values(SystemFeature)) {
      expect(service.isModuleEnabled(feature)).toBe(true);
    }
  });

  it('keeps On-Premise offlineMode licenses FULL beyond 7-day lease expiry while enforcing expiryDate and REVOKED/SUSPENDED', () => {
    const expiredLease = '2020-01-01T00:00:00.000Z';

    // Online license (offlineMode omitted/false) with expired lease -> READ_ONLY
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'HOSPITAL',
        offlineGraceDays: 7,
        leaseExpiresAt: expiredLease,
        modules: ['RECEPTION', 'BILLING'],
      }),
    );
    expect(service.getStatus(true)).toMatchObject({
      isValid: true,
      isReadOnly: true,
      enforcementMode: 'READ_ONLY',
    });

    // On-Premise license (offlineMode: true) stays FULL despite expired lease
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'HOSPITAL',
        offlineMode: true,
        offlineGraceDays: 7,
        leaseExpiresAt: expiredLease,
        modules: ['RECEPTION', 'BILLING'],
      }),
    );
    expect(service.getStatus(true)).toMatchObject({
      isValid: true,
      isReadOnly: false,
      enforcementMode: 'FULL',
      offlineMode: true,
    });

    // Signed expiryDate is STILL enforced even with offlineMode: true
    fs.writeFileSync(
      licensePath,
      sign('2000-01-01', {
        plan: 'HOSPITAL',
        offlineMode: true,
        modules: ['RECEPTION', 'BILLING'],
      }),
    );
    expect(service.getStatus(true)).toMatchObject({
      isValid: false,
      isExpired: true,
    });

    // Signed REVOKED is STILL enforced even with offlineMode: true
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'HOSPITAL',
        offlineMode: true,
        subscriptionState: 'REVOKED',
        enforcementMode: 'HARD_LOCK',
        modules: ['RECEPTION', 'BILLING'],
      }),
    );
    expect(service.getStatus(true)).toMatchObject({
      isValid: false,
      subscriptionState: 'REVOKED',
      enforcementMode: 'HARD_LOCK',
    });
  });

  it('recognizes MEDICAL_CENTER edition and enables shadow ledger only when ACCOUNTS is unlicensed', () => {
    // CLINIC without ACCOUNTS -> shadow ledger ON
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'CLINIC',
        modules: ['RECEPTION', 'BILLING', 'LAB', 'PHARMACY'],
      }),
    );
    expect(service.getStatus(true).isValid).toBe(true);
    expect(service.isShadowLedgerEnabled()).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.BLOOD_BANK)).toBe(false);

    // MEDICAL_CENTER with ACCOUNTS -> recognized edition & shadow ledger OFF
    fs.writeFileSync(
      licensePath,
      sign('2040-01-01', {
        plan: 'MEDICAL_CENTER',
        modules: [
          'RECEPTION',
          'BILLING',
          'LAB',
          'RADIOLOGY',
          'PHARMACY',
          'INPATIENT_ADT',
          'SURGERY',
          'ACCOUNTS',
          'INVENTORY_PROCUREMENT',
          'HR',
        ],
      }),
    );
    expect(service.getStatus(true).isValid).toBe(true);
    expect(service.getActiveEditionAndFeatures().edition).toBe(
      'MEDICAL_CENTER',
    );
    expect(service.isShadowLedgerEnabled()).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.INPATIENT_ADT)).toBe(true);
    expect(service.isModuleEnabled(SystemFeature.ICU)).toBe(false);
    expect(service.isModuleEnabled(SystemFeature.BLOOD_BANK)).toBe(false);

    // LICENSE_BYPASS=true keeps shadow ledger OFF for strict dev/test accounting
    process.env.LICENSE_BYPASS = 'true';
    expect(service.isShadowLedgerEnabled()).toBe(false);
  });

  it('forwards X-Saraya-Fleet-Token when syncing with the Vendor Control Plane', async () => {
    const prevUrl = process.env.SARAYA_LICENSE_SERVER_URL;
    const prevToken = process.env.SARAYA_FLEET_AUTH_TOKEN;
    const signed = sign('2040-01-01', {
      plan: 'HOSPITAL',
      modules: ['RECEPTION', 'BILLING'],
      revocationVersion: 2,
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ signedLease: signed }),
    } as Response);

    try {
      process.env.SARAYA_LICENSE_SERVER_URL =
        'https://licenses.alsarayatech.ly';
      process.env.SARAYA_FLEET_AUTH_TOKEN = 'test-fleet-secret-token-64hex';
      const result = await service.syncWithControlPlane();
      expect(result.success).toBe(true);
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://licenses.alsarayatech.ly/api/v1/fleet/sync',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
            'X-Saraya-Fleet-Token': 'test-fleet-secret-token-64hex',
          }) as Record<string, string>,
        }),
      );
    } finally {
      fetchSpy.mockRestore();
      if (prevUrl === undefined) delete process.env.SARAYA_LICENSE_SERVER_URL;
      else process.env.SARAYA_LICENSE_SERVER_URL = prevUrl;
      if (prevToken === undefined) delete process.env.SARAYA_FLEET_AUTH_TOKEN;
      else process.env.SARAYA_FLEET_AUTH_TOKEN = prevToken;
    }
  });

  it('emits license.updated on EventEmitter2 when applying a signed lease and triggers immediate sync on SSE lease_updated', async () => {
    const emitter = new EventEmitter2();
    const emitSpy = jest.spyOn(emitter, 'emit');
    const reactiveService = new LicenseService(emitter);
    Object.assign(reactiveService, {
      _publicKey: keys.publicKey,
      _machineId: hwId,
    });

    const suspendedLease = sign('2040-01-01', {
      plan: 'HOSPITAL',
      subscriptionState: 'SUSPENDED',
      enforcementMode: 'READ_ONLY',
      reason: 'تأخر السداد',
      revocationVersion: 5,
    });
    const applied = reactiveService.applySignedLease(suspendedLease);
    expect(applied.success).toBe(true);
    expect(emitSpy).toHaveBeenCalledWith(
      'license.updated',
      expect.objectContaining({
        subscriptionState: 'SUSPENDED',
        enforcementMode: 'READ_ONLY',
        isReadOnly: true,
        revocationVersion: 5,
      }),
    );

    const prevUrl = process.env.SARAYA_LICENSE_SERVER_URL;
    const prevToken = process.env.SARAYA_FLEET_AUTH_TOKEN;
    const syncSpy = jest
      .spyOn(reactiveService, 'syncWithControlPlane')
      .mockResolvedValue({ success: true, message: 'ok' });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: connected\ndata: {"revocationVersion":5}\n\nevent: lease_updated\ndata: {"reason":"suspended"}\n\n',
          ),
        );
        controller.close();
      },
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      body: stream,
    } as unknown as Response);

    try {
      process.env.SARAYA_LICENSE_SERVER_URL =
        'https://licenses.alsarayatech.ly';
      process.env.SARAYA_FLEET_AUTH_TOKEN = 'sse-secret-token';
      const ok = await reactiveService.consumeControlPlaneEventStreamOnce();
      expect(ok).toBe(true);
      expect(syncSpy).toHaveBeenCalledTimes(1);
    } finally {
      reactiveService.onModuleDestroy();
      fetchSpy.mockRestore();
      syncSpy.mockRestore();
      if (prevUrl === undefined) delete process.env.SARAYA_LICENSE_SERVER_URL;
      else process.env.SARAYA_LICENSE_SERVER_URL = prevUrl;
      if (prevToken === undefined) delete process.env.SARAYA_FLEET_AUTH_TOKEN;
      else process.env.SARAYA_FLEET_AUTH_TOKEN = prevToken;
    }
  });
});
