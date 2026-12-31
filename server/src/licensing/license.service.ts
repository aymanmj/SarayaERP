// server/src/licensing/license.service.ts
// Professional Licensing System 4.1
// Host-bound RS256 signed licenses, graduated enforcement (READ_ONLY / HARD_LOCK),
// and optional Vendor Control Plane lease synchronization.

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as jwt from 'jsonwebtoken';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { SystemEdition } from './enums/system-editions.enum';
import { SystemFeature } from './enums/system-features.enum';
import {
  clearShadowLedgerModeProvider,
  registerShadowLedgerModeProvider,
} from '../accounting/shadow-ledger';
import {
  APP_VERSION,
  BUILD_GIT_SHA,
  RELEASE_CHANNEL,
  SCHEMA_MIGRATION_HEAD,
} from '../common/version';

const normalizeFeatureName = (feature: string): string => {
  const normalized = String(feature || '')
    .trim()
    .toUpperCase();
  return normalized === 'CDSS' ? SystemFeature.CDSS_ENGINE : normalized;
};

export type SubscriptionState = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
export type LicenseEnforcementMode = 'FULL' | 'READ_ONLY' | 'HARD_LOCK';

export interface LicensePayload {
  hwId: string;
  hwFingerprint: string;
  hospitalName: string;
  expiryDate: string;
  plan: string;
  maxUsers: number;
  modules: string[];
  licenseId?: string;
  subscriptionState?: SubscriptionState;
  enforcementMode?: LicenseEnforcementMode;
  reason?: string;
  leaseIssuedAt?: string;
  leaseExpiresAt?: string;
  revocationVersion?: number;
  offlineGraceDays?: number;
  offlineMode?: boolean;
}

export interface LicenseStatus {
  isValid: boolean;
  machineId: string;
  licenseId?: string;
  plan?: string;
  hospitalName?: string;
  expiryDate?: string;
  maxUsers?: number;
  maxWorkstations?: number;
  modules?: string[];
  isGracePeriod?: boolean;
  isExpired?: boolean;
  daysRemaining?: number;
  graceDaysRemaining?: number;
  subscriptionState?: SubscriptionState;
  enforcementMode?: LicenseEnforcementMode;
  isReadOnly?: boolean;
  reason?: string;
  revocationVersion?: number;
  offlineMode?: boolean;
  lastSyncedAt?: string;
  leaseExpiresAt?: string;
  error?: string;
  licensePath?: string;
}

export interface RenewalResult {
  success: boolean;
  message: string;
  newExpiryDate?: string;
  bonusDays?: number;
}

export interface LicenseSyncResult {
  success: boolean;
  message: string;
  subscriptionState?: SubscriptionState;
  enforcementMode?: LicenseEnforcementMode;
  lastSyncedAt?: string;
}

function validatedExpiry(value: string): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('Invalid signed license expiry date');
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new Error('Invalid signed license expiry date');
  }
  return date;
}

@Injectable()
export class LicenseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LicenseService.name);

  // Offline / Expiry Grace period = 7 full days by default
  private readonly GRACE_PERIOD_DAYS = 7;

  private readonly licenseFilePath =
    process.env.LICENSE_PATH ||
    path.join(process.cwd(), 'license', 'saraya.lic');

  private readonly machineIdFilePath = path.join(
    path.dirname(this.licenseFilePath),
    'machine.id',
  );

  private _machineId = 'LOADING';
  private _publicKey: string | null = null;
  private _cachedStatus: LicenseStatus | null = null;
  private _lastValidationTime = 0;
  private _lastSyncedAt: string | undefined;
  private _syncTimer: ReturnType<typeof setInterval> | null = null;
  private _sseAbortController: AbortController | null = null;
  private _sseReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _sseBackoffMs = 2000;
  private _destroyed = false;
  private readonly CACHE_TTL_MS = 30 * 1000;

  constructor(@Optional() private readonly eventEmitter?: EventEmitter2) {}

  onModuleInit(): Promise<void> {
    this.logger.log('🔑 Initializing License Service v4.1...');
    this._destroyed = false;
    this._loadPublicKey();
    this._initMachineId();
    this._validateLicenseInternal();
    registerShadowLedgerModeProvider(() => this.isShadowLedgerEnabled());
    this._startPeriodicControlPlaneSync();
    this._startControlPlaneSseStream();
    this.logger.log('🔑 License Service Ready');
    return Promise.resolve();
  }

  onModuleDestroy() {
    this._destroyed = true;
    clearShadowLedgerModeProvider();
    if (this._syncTimer) {
      clearInterval(this._syncTimer);
      this._syncTimer = null;
    }
    this._stopControlPlaneSseStream();
  }

  private _emitLicenseUpdated(status: LicenseStatus): void {
    this.eventEmitter?.emit('license.updated', {
      isValid: status.isValid,
      subscriptionState: status.subscriptionState,
      enforcementMode: status.enforcementMode,
      isReadOnly: status.isReadOnly,
      revocationVersion: status.revocationVersion,
      reason: status.reason,
      modules: status.modules,
      plan: status.plan,
      maxWorkstations: status.maxWorkstations ?? status.maxUsers,
      expiryDate: status.expiryDate,
    });
  }

  private _initMachineId(): void {
    if (fs.existsSync(this.machineIdFilePath)) {
      this._machineId = fs.readFileSync(this.machineIdFilePath, 'utf8').trim();
      this.logger.log(`📍 Machine ID loaded: ${this._machineId}`);
      return;
    }

    const hostPath = process.env.MACHINE_ID_PATH;
    if (hostPath && fs.existsSync(hostPath)) {
      this._machineId = fs.readFileSync(hostPath, 'utf8').trim();
      this.logger.log(`🏠 Host Machine ID detected`);
      this._persistMachineId();
      return;
    }

    this._machineId = crypto.randomUUID().replace(/-/g, '');
    this.logger.warn('⚠️ Fallback Machine ID generated');
    this._persistMachineId();
  }

  private _persistMachineId() {
    const dir = path.dirname(this.licenseFilePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(this.machineIdFilePath, this._machineId, 'utf8');
  }

  getMachineId(): string {
    return this._machineId;
  }

  private _generateFingerprint(
    machineId: string,
    hospitalName: string,
  ): string {
    return crypto
      .createHash('sha256')
      .update(`${machineId}::${hospitalName}`)
      .digest('hex');
  }

  private _loadPublicKey() {
    const paths = [
      path.join(path.dirname(this.licenseFilePath), 'public.key'),
      path.join(process.cwd(), 'src/licensing/public.key'),
      path.join(process.cwd(), 'dist/licensing/public.key'),
      path.join(process.cwd(), 'public.key'),
      path.join(__dirname, 'public.key'),
    ];

    for (const p of paths) {
      if (fs.existsSync(p)) {
        this._publicKey = fs.readFileSync(p, 'utf8');
        this.logger.log('✅ Public key loaded');
        return;
      }
    }

    this.logger.error('❌ Public key not found');
  }

  getStatus(force = false): LicenseStatus {
    if (
      process.env.LICENSE_BYPASS === 'true' &&
      process.env.NODE_ENV !== 'production'
    ) {
      return {
        isValid: true,
        machineId: this._machineId || 'BYPASS',
        hospitalName: 'مستشفى السرايا الدولي — Enterprise Demo',
        plan: 'ENTERPRISE',
        expiryDate: '2030-12-31',
        maxUsers: 99999,
        maxWorkstations: 99999,
        modules: Object.values(SystemFeature),
        isGracePeriod: false,
        isExpired: false,
        daysRemaining: 9999,
        subscriptionState: 'ACTIVE',
        enforcementMode: 'FULL',
        isReadOnly: false,
        licensePath: this.licenseFilePath,
      };
    }
    if (
      !force &&
      this._cachedStatus &&
      Date.now() - this._lastValidationTime < this.CACHE_TTL_MS
    ) {
      return this._cachedStatus;
    }
    return this._validateLicenseInternal();
  }

  get details(): LicenseStatus | null {
    const status = this.getStatus();
    return status.isValid ? status : null;
  }

  getActiveEditionAndFeatures(): {
    edition: SystemEdition;
    features: string[];
  } {
    const status = this.getStatus();
    if (!status.isValid) {
      return { edition: SystemEdition.STANDARD, features: [] };
    }

    const planStr = (status.plan || '').toLowerCase();
    let edition = SystemEdition.STANDARD;
    if (
      planStr.includes('مؤسسة') ||
      planStr.includes('شامل') ||
      planStr.includes('enterprise')
    ) {
      edition = SystemEdition.ENTERPRISE;
    } else if (
      planStr.includes('medical_center') ||
      planStr.includes('medical center') ||
      planStr.includes('مصح')
    ) {
      edition = SystemEdition.MEDICAL_CENTER;
    } else if (planStr.includes('hospital') || planStr.includes('مستشفى')) {
      edition = SystemEdition.HOSPITAL;
    } else if (planStr.includes('clinic') || planStr.includes('عياد')) {
      edition = SystemEdition.CLINIC;
    }

    const features: Set<string> = new Set([
      SystemFeature.RECEPTION,
      SystemFeature.BILLING,
    ]);

    if (edition === SystemEdition.ENTERPRISE) {
      Object.values(SystemFeature).forEach((f) => features.add(f));
    } else if (Array.isArray(status.modules) && status.modules.length > 0) {
      for (const rawModule of status.modules) {
        const normalized = normalizeFeatureName(rawModule);
        if (normalized) {
          features.add(normalized);
        }
      }
    } else {
      // Backward compatibility for legacy STANDARD licenses with empty modules[]
      features.add(SystemFeature.LAB);
      features.add(SystemFeature.RADIOLOGY);
      features.add(SystemFeature.PHARMACY);
    }

    return {
      edition,
      features: Array.from(features),
    };
  }

  isModuleEnabled(module: string): boolean {
    const normalized = normalizeFeatureName(module);
    if (!normalized) return false;
    const { features } = this.getActiveEditionAndFeatures();
    return features.includes(normalized);
  }

  /**
   * Returns true ONLY when a valid signed license is active (non-bypass)
   * and the ACCOUNTS general ledger UI module is NOT included in the plan.
   * Allows core billing/cashier posting to lazily maintain calendar years
   * and periods in the background without breaking CLINIC deployments.
   */
  isShadowLedgerEnabled(): boolean {
    if (process.env.LICENSE_BYPASS === 'true') return false;
    const status = this.getStatus();
    if (!status.isValid) return false;
    return !this.isModuleEnabled(SystemFeature.ACCOUNTS);
  }

  checkUserLimit(activeUsers: number): boolean {
    const status = this.getStatus();
    if (!status.isValid || !status.maxUsers) return false;
    return activeUsers < status.maxUsers;
  }

  /**
   * Returns the concurrent active workstation ceiling for the active license,
   * or null when unlimited / running in LICENSE_BYPASS dev mode.
   * Individual staff accounts remain unlimited so every clinician/cashier
   * keeps a personal SHA-256 audit identity without password sharing.
   */
  getMaxWorkstations(): number | null {
    if (process.env.LICENSE_BYPASS === 'true') return null;
    const status = this.getStatus();
    if (!status.isValid) return null;
    const limit = status.maxWorkstations ?? status.maxUsers;
    if (!limit || !Number.isFinite(limit) || limit <= 0) return null;
    return Math.floor(limit);
  }

  private _verifySignedPayload(key: string): LicensePayload {
    if (!this._publicKey) {
      throw new Error('Public key missing');
    }
    const decoded = jwt.verify(key, this._publicKey, {
      algorithms: ['RS256'],
    }) as LicensePayload;

    validatedExpiry(decoded.expiryDate);

    if (decoded.hwId !== this._machineId) {
      throw new Error('كود الجهاز غير مطابق. هذا المفتاح خاص بجهاز آخر.');
    }

    const expectedFp = this._generateFingerprint(
      this._machineId,
      decoded.hospitalName,
    );
    if (decoded.hwFingerprint !== expectedFp) {
      throw new Error('بصمة الترخيص غير مطابقة.');
    }

    const current = this.getStatus(true);
    if (
      typeof decoded.revocationVersion === 'number' &&
      typeof current.revocationVersion === 'number' &&
      decoded.revocationVersion < current.revocationVersion
    ) {
      throw new Error('لا يمكن استبدال عقد ترخيص أحدث بنسخة أقدم.');
    }

    return decoded;
  }

  activateLicense(key: string): { success: boolean; message: string } {
    try {
      const decoded = this._verifySignedPayload(key);

      const downgradeError = this._assertNotDowngradingActiveLicense(
        decoded.expiryDate,
        decoded,
      );
      if (downgradeError) {
        return { success: false, message: downgradeError };
      }

      this._storeSignedLicense(key);
      this._clearBonusMetadata();
      this._cachedStatus = null;
      this._lastValidationTime = 0;
      const nextStatus = this.getStatus(true);
      this._emitLicenseUpdated(nextStatus);

      this.logger.log(
        `✅ License activated for ${decoded.hospitalName}, expires ${decoded.expiryDate}`,
      );

      return { success: true, message: 'تم تفعيل الترخيص بنجاح' };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'فشل التفعيل';
      return { success: false, message };
    }
  }

  renewLicense(key: string): RenewalResult {
    try {
      const newLicense = this._verifySignedPayload(key);

      const downgradeError = this._assertNotDowngradingActiveLicense(
        newLicense.expiryDate,
        newLicense,
      );
      if (downgradeError) {
        return { success: false, message: downgradeError };
      }

      const finalExpiryDate = newLicense.expiryDate;
      const bonusDays = 0;
      this._storeSignedLicense(key);
      this._clearBonusMetadata();
      this._cachedStatus = null;
      this._lastValidationTime = 0;
      const nextStatus = this.getStatus(true);
      this._emitLicenseUpdated(nextStatus);

      this.logger.log(
        `🔄 License renewed for ${newLicense.hospitalName}. New expiry: ${finalExpiryDate}`,
      );

      return {
        success: true,
        message: `تم تجديد الاشتراك بنجاح وفق التاريخ المعتمد في المفتاح الموقّع. ينتهي في ${finalExpiryDate}`,
        newExpiryDate: finalExpiryDate,
        bonusDays,
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'خطأ غير معروف';
      this.logger.error(`❌ Renewal failed: ${msg}`);
      return { success: false, message: `فشل التجديد: ${msg}` };
    }
  }

  /**
   * Applies an authoritative RS256-signed lease returned by the Vendor Control Plane.
   * Unlike manual renewals, vendor-signed leases may lower state to SUSPENDED (READ_ONLY)
   * or REVOKED (HARD_LOCK) when revocationVersion >= currentRevocationVersion.
   */
  applySignedLease(key: string): LicenseSyncResult {
    try {
      this._verifySignedPayload(key);
      this._storeSignedLicense(key);
      this._clearBonusMetadata();
      this._lastSyncedAt = new Date().toISOString();
      this._cachedStatus = null;
      this._lastValidationTime = 0;
      const nextStatus = this.getStatus(true);
      this._emitLicenseUpdated(nextStatus);

      return {
        success: true,
        message: 'تمت مزامنة حالة الاشتراك بنجاح.',
        subscriptionState: nextStatus.subscriptionState,
        enforcementMode: nextStatus.enforcementMode,
        lastSyncedAt: this._lastSyncedAt,
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'فشل تطبيق عقد الاشتراك';
      return { success: false, message: msg };
    }
  }

  async syncWithControlPlane(): Promise<LicenseSyncResult> {
    const baseUrl = (process.env.SARAYA_LICENSE_SERVER_URL || '').trim();
    if (!baseUrl) {
      return {
        success: false,
        message:
          'خادم التراخيص المركزي غير مهيأ في هذا التنصيب (وضع مستقل/معزول).',
      };
    }

    const current = this.getStatus(true);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    try {
      const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/v1/fleet/sync`;
      const fleetToken = (process.env.SARAYA_FLEET_AUTH_TOKEN || '').trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (fleetToken) {
        headers['X-Saraya-Fleet-Token'] = fleetToken;
      }
      const response = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          machineId: this._machineId,
          hospitalName: current.hospitalName || undefined,
          licenseId: current.licenseId || undefined,
          currentVersion: APP_VERSION,
          releaseChannel: RELEASE_CHANNEL,
          gitSha: BUILD_GIT_SHA,
          schemaMigrationHead: SCHEMA_MIGRATION_HEAD,
          currentRevocationVersion: current.revocationVersion ?? 0,
        }),
      });

      const body = (await response.json()) as {
        signedLease?: string;
        message?: string;
      };

      if (!response.ok || !body?.signedLease) {
        return {
          success: false,
          message:
            body?.message ||
            `تعذرت المزامنة مع خادم التراخيص (HTTP ${response.status}).`,
        };
      }

      return this.applySignedLease(body.signedLease);
    } catch (e: unknown) {
      const msg =
        e instanceof Error ? e.message : 'تعذر الوصول إلى خادم التراخيص';
      return { success: false, message: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  private _startPeriodicControlPlaneSync() {
    const baseUrl = (process.env.SARAYA_LICENSE_SERVER_URL || '').trim();
    if (!baseUrl || process.env.NODE_ENV === 'test') {
      return;
    }
    const intervalMs = Math.max(
      60_000,
      Number(process.env.SARAYA_LICENSE_SYNC_INTERVAL_MS || 5 * 60 * 1000),
    );
    void this.syncWithControlPlane();
    this._syncTimer = setInterval(() => {
      void this.syncWithControlPlane();
    }, intervalMs);
    this._syncTimer.unref?.();
  }

  private _stopControlPlaneSseStream() {
    if (this._sseReconnectTimer) {
      clearTimeout(this._sseReconnectTimer);
      this._sseReconnectTimer = null;
    }
    if (this._sseAbortController) {
      this._sseAbortController.abort();
      this._sseAbortController = null;
    }
  }

  private _startControlPlaneSseStream() {
    const baseUrl = (process.env.SARAYA_LICENSE_SERVER_URL || '').trim();
    if (!baseUrl || process.env.NODE_ENV === 'test' || this._destroyed) {
      return;
    }
    this._stopControlPlaneSseStream();
    void this._runSseLoop();
  }

  private async _runSseLoop() {
    if (this._destroyed) return;
    const connectedOk = await this.consumeControlPlaneEventStreamOnce();
    if (this._destroyed) return;
    if (connectedOk) {
      this._sseBackoffMs = 2000;
    }
    const delayMs = this._sseBackoffMs;
    this._sseBackoffMs = Math.min(60_000, this._sseBackoffMs * 2);
    this._sseReconnectTimer = setTimeout(() => {
      void this._runSseLoop();
    }, delayMs);
    this._sseReconnectTimer.unref?.();
  }

  async consumeControlPlaneEventStreamOnce(): Promise<boolean> {
    const baseUrl = (process.env.SARAYA_LICENSE_SERVER_URL || '').trim();
    if (!baseUrl) return false;

    const current = this.getStatus();
    const params = new URLSearchParams({
      machineId: this._machineId,
      ...(current.licenseId ? { licenseId: current.licenseId } : {}),
    });
    const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/v1/fleet/stream?${params.toString()}`;
    const fleetToken = (process.env.SARAYA_FLEET_AUTH_TOKEN || '').trim();
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
    };
    if (fleetToken) {
      headers['X-Saraya-Fleet-Token'] = fleetToken;
    }

    const controller = new AbortController();
    this._sseAbortController = controller;

    try {
      const response = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        this.logger.warn(
          `Control Plane SSE stream returned HTTP ${response.status}; falling back to periodic sync.`,
        );
        return false;
      }

      this._sseBackoffMs = 2000;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (!this._destroyed) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const eventLine = frame
            .split(/\r?\n/)
            .find((line) => line.startsWith('event:'));
          const eventName = eventLine ? eventLine.slice(6).trim() : 'message';
          if (eventName === 'lease_updated') {
            this.logger.log(
              '⚡ Instant lease_updated signal received — syncing with Control Plane now.',
            );
            void this.syncWithControlPlane();
          }
        }
      }
      return true;
    } catch (e: unknown) {
      if (this._destroyed || controller.signal.aborted) {
        return true;
      }
      this.logger.warn(
        `Control Plane SSE stream disconnected: ${e instanceof Error ? e.message : String(e)}`,
      );
      return false;
    } finally {
      if (this._sseAbortController === controller) {
        this._sseAbortController = null;
      }
    }
  }

  private get _bonusMetadataPath(): string {
    return path.join(path.dirname(this.licenseFilePath), 'renewal.meta.json');
  }

  private _assertNotDowngradingActiveLicense(
    newExpiryStr: string,
    incomingPayload?: LicensePayload,
  ): string | null {
    const current = this.getStatus(true);
    if (!current.isValid || current.isExpired || !current.expiryDate) {
      return null;
    }

    const incomingIsRestoringNormal =
      !incomingPayload?.subscriptionState ||
      incomingPayload.subscriptionState === 'ACTIVE';
    if (
      current.isReadOnly &&
      incomingIsRestoringNormal &&
      typeof incomingPayload?.revocationVersion === 'number' &&
      typeof current.revocationVersion === 'number' &&
      incomingPayload.revocationVersion > current.revocationVersion
    ) {
      return null;
    }

    const currentExpiry = validatedExpiry(current.expiryDate);
    const newExpiry = validatedExpiry(newExpiryStr);
    if (
      newExpiry.getTime() < currentExpiry.getTime() ||
      newExpiry.getTime() < Date.now() - 86400000
    ) {
      return 'لا يمكن استبدال ترخيص نشط بمفتاح منتهٍ أو بتاريخ انتهاء أقدم.';
    }
    return null;
  }

  private _storeSignedLicense(key: string): void {
    const dir = path.dirname(this.licenseFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const temporary = `${this.licenseFilePath}.${crypto.randomUUID()}.tmp`;
    try {
      const descriptor = fs.openSync(temporary, 'wx', 0o600);
      try {
        fs.writeFileSync(descriptor, key, 'utf8');
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      fs.renameSync(temporary, this.licenseFilePath);
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }

  private _clearBonusMetadata() {
    try {
      if (fs.existsSync(this._bonusMetadataPath)) {
        fs.unlinkSync(this._bonusMetadataPath);
      }
    } catch {
      // Ignore
    }
  }

  private _validateLicenseInternal(): LicenseStatus {
    const base: LicenseStatus = {
      isValid: false,
      machineId: this._machineId,
      licensePath: this.licenseFilePath,
      lastSyncedAt: this._lastSyncedAt,
    };

    if (!this._publicKey || !fs.existsSync(this.licenseFilePath)) {
      base.error = 'License missing';
      return this._cache(base);
    }

    try {
      const token = fs.readFileSync(this.licenseFilePath, 'utf8');
      const decoded = jwt.verify(token, this._publicKey, {
        algorithms: ['RS256'],
      }) as LicensePayload;

      if (decoded.hwId !== this._machineId) {
        base.error = 'Machine mismatch';
        return this._cache(base);
      }

      const fp = this._generateFingerprint(
        this._machineId,
        decoded.hospitalName,
      );
      if (fp !== decoded.hwFingerprint) {
        base.error = 'Fingerprint mismatch';
        return this._cache(base);
      }

      const subscriptionState: SubscriptionState =
        decoded.subscriptionState || 'ACTIVE';
      const enforcementMode: LicenseEnforcementMode =
        decoded.enforcementMode ||
        (subscriptionState === 'REVOKED'
          ? 'HARD_LOCK'
          : subscriptionState === 'SUSPENDED'
            ? 'READ_ONLY'
            : 'FULL');

      // 1. Vendor-revoked or HARD_LOCK lease
      if (subscriptionState === 'REVOKED' || enforcementMode === 'HARD_LOCK') {
        return this._cache({
          ...base,
          isValid: false,
          licenseId: decoded.licenseId,
          hospitalName: decoded.hospitalName,
          plan: decoded.plan,
          expiryDate: decoded.expiryDate,
          maxUsers: decoded.maxUsers,
          modules: decoded.modules,
          subscriptionState: 'REVOKED',
          enforcementMode: 'HARD_LOCK',
          isReadOnly: false,
          reason: decoded.reason,
          revocationVersion: decoded.revocationVersion,
          leaseExpiresAt: decoded.leaseExpiresAt,
          error:
            decoded.reason || 'تم إلغاء الاشتراك وإغلاق النظام من مزود الخدمة.',
        });
      }

      // 2. Vendor-suspended or READ_ONLY lease
      if (
        subscriptionState === 'SUSPENDED' ||
        enforcementMode === 'READ_ONLY'
      ) {
        return this._cache({
          ...base,
          isValid: true,
          licenseId: decoded.licenseId,
          hospitalName: decoded.hospitalName,
          plan: decoded.plan,
          expiryDate: decoded.expiryDate,
          maxUsers: decoded.maxUsers,
          modules: decoded.modules,
          subscriptionState: 'SUSPENDED',
          enforcementMode: 'READ_ONLY',
          isReadOnly: true,
          reason: decoded.reason,
          revocationVersion: decoded.revocationVersion,
          leaseExpiresAt: decoded.leaseExpiresAt,
          isGracePeriod: false,
          isExpired: false,
          daysRemaining: 0,
        });
      }

      const effectiveExpiryStr = decoded.expiryDate;
      const expiry = validatedExpiry(effectiveExpiryStr);
      expiry.setHours(23, 59, 59, 999);
      const now = new Date();
      const diffMs = expiry.getTime() - now.getTime();
      const daysRemaining = Math.ceil(diffMs / 86400000);

      // 3. Online lease sync check (7-day offline grace window).
      // On-Premise LAN / Perpetual licenses (offlineMode: true) skip the short lease window
      // so internet outages never drop the hospital into READ_ONLY; signed expiryDate and
      // signed SUSPENDED/REVOKED enforcement remain strictly active.
      if (decoded.leaseExpiresAt && decoded.offlineMode !== true) {
        const leaseExpiry = new Date(decoded.leaseExpiresAt);
        if (Number.isFinite(leaseExpiry.getTime()) && now > leaseExpiry) {
          const graceDays = Math.max(
            1,
            Number(decoded.offlineGraceDays ?? this.GRACE_PERIOD_DAYS),
          );
          const daysPastLease = Math.floor(
            (now.getTime() - leaseExpiry.getTime()) / 86400000,
          );
          if (daysPastLease >= graceDays) {
            return this._cache({
              ...base,
              isValid: true,
              licenseId: decoded.licenseId,
              hospitalName: decoded.hospitalName,
              plan: decoded.plan,
              expiryDate: effectiveExpiryStr,
              maxUsers: decoded.maxUsers,
              modules: decoded.modules,
              subscriptionState: 'SUSPENDED',
              enforcementMode: 'READ_ONLY',
              isReadOnly: true,
              isGracePeriod: true,
              isExpired: false,
              daysRemaining: Math.max(0, daysRemaining),
              graceDaysRemaining: 0,
              reason:
                'انتهت مهلة الاتصال بخادم التراخيص (7 أيام) — النظام في وضع القراءة فقط لحين المزامنة.',
              revocationVersion: decoded.revocationVersion,
              leaseExpiresAt: decoded.leaseExpiresAt,
            });
          }
        }
      }

      if (now <= expiry) {
        return this._cache({
          ...base,
          isValid: true,
          licenseId: decoded.licenseId,
          hospitalName: decoded.hospitalName,
          plan: decoded.plan,
          expiryDate: effectiveExpiryStr,
          maxUsers: decoded.maxUsers,
          maxWorkstations: decoded.maxUsers,
          modules: decoded.modules,
          subscriptionState: 'ACTIVE',
          enforcementMode: 'FULL',
          isReadOnly: false,
          isGracePeriod: false,
          isExpired: false,
          daysRemaining: Math.max(0, daysRemaining),
          revocationVersion: decoded.revocationVersion,
          offlineMode: decoded.offlineMode === true,
          leaseExpiresAt: decoded.leaseExpiresAt,
        });
      }

      const graceDays = Math.max(
        1,
        Number(decoded.offlineGraceDays ?? this.GRACE_PERIOD_DAYS),
      );
      const daysPastExpiry = Math.floor(
        (now.getTime() - expiry.getTime()) / 86400000,
      );

      if (daysPastExpiry < graceDays) {
        const graceDaysLeft = graceDays - daysPastExpiry;

        this.logger.warn(
          `⏳ Grace period: day ${daysPastExpiry + 1}/${graceDays}, ${graceDaysLeft} days left`,
        );

        return this._cache({
          ...base,
          isValid: true,
          licenseId: decoded.licenseId,
          hospitalName: decoded.hospitalName,
          plan: decoded.plan,
          expiryDate: effectiveExpiryStr,
          maxUsers: decoded.maxUsers,
          maxWorkstations: decoded.maxUsers,
          modules: decoded.modules,
          subscriptionState: 'ACTIVE',
          enforcementMode: 'FULL',
          isReadOnly: false,
          isGracePeriod: true,
          isExpired: true,
          daysRemaining: 0,
          graceDaysRemaining: graceDaysLeft,
          revocationVersion: decoded.revocationVersion,
          offlineMode: decoded.offlineMode === true,
          leaseExpiresAt: decoded.leaseExpiresAt,
        });
      }

      this.logger.error(
        `❌ License expired ${daysPastExpiry} days ago. Grace period (${graceDays} days) exhausted.`,
      );
      base.error = 'License expired';
      base.isExpired = true;
      base.enforcementMode = 'HARD_LOCK';
      return this._cache(base);
    } catch (e: unknown) {
      base.error = e instanceof Error ? e.message : 'License error';
      return this._cache(base);
    }
  }

  private _cache(status: LicenseStatus): LicenseStatus {
    this._cachedStatus = status;
    this._lastValidationTime = Date.now();
    return status;
  }
}
