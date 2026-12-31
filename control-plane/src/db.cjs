'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { resolveEditionPlan } = require('./catalog.cjs');
const {
  generateHardwareFingerprint,
  hashPassword,
  signRs256Jwt,
  verifyPassword,
} = require('./crypto.cjs');
const {
  compareSemver,
  evaluateUpgradePath,
  isValidSemver,
} = require('./versioning.cjs');

const VALID_STATES = new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']);
const VALID_ENFORCEMENT = new Set(['FULL', 'READ_ONLY', 'HARD_LOCK']);
const VALID_CHANNELS = new Set(['stable', 'lts', 'canary']);
const VALID_UPGRADE_POLICIES = new Set([
  'MANUAL',
  'MAINTENANCE_WINDOW',
  'AUTO_APPROVED',
]);
const VALID_UPGRADE_REPORT_STATUSES = new Set([
  'PRE_PULLED',
  'IN_PROGRESS',
  'SUCCEEDED',
  'ROLLED_BACK',
  'FAILED',
  'BLOCKED',
]);
const ONLINE_THRESHOLD_MS = 15 * 60 * 1000;
const MAINTENANCE_WINDOW_RE = /^\d{2}:\d{2}-\d{2}:\d{2}$/;

const CANONICAL_SEED_RELEASE = {
  version: '2.0.0',
  channel: 'stable',
  backendImage: 'ghcr.io/aymanmj/saraya-backend',
  frontendImage: 'ghcr.io/aymanmj/saraya-frontend',
  imageTag: 'v2.0.0',
  gitSha: '',
  minUpgradeFrom: '2.0.0',
  requiredIntermediateReleases: [],
  schemaMigrationHead: '20261229210000_staff_session_workstation_tracking',
  releaseNotes: 'الإصدار المرجعي الأول — نظام السرايا الطبي v2.0.0',
};

function defaultExpiryPlusDays(days = 365) {
  const dt = new Date(Date.now() + days * 86400000);
  return dt.toISOString().slice(0, 10);
}

function normalizeIntermediateList(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw new Error('requiredIntermediateReleases يجب أن يكون مصفوفة إصدارات SemVer.');
  }
  const cleaned = [];
  for (const item of input) {
    const v = String(item || '').trim();
    if (!v) continue;
    if (!isValidSemver(v)) {
      throw new Error(`إصدار وسيط غير صالح وفق SemVer: ${v}`);
    }
    if (!cleaned.includes(v)) cleaned.push(v);
  }
  return cleaned.sort(compareSemver);
}

class ControlPlaneStore {
  constructor(dbPath, privateKeyPem) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.privateKeyPem = privateKeyPem;
    this._initSchema();
  }

  close() {
    this.db.close();
  }

  _initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS vendor_admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tenants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        license_id TEXT NOT NULL UNIQUE,
        code TEXT NOT NULL UNIQUE,
        hospital_name TEXT NOT NULL,
        city TEXT DEFAULT '',
        contact_name TEXT DEFAULT '',
        contact_phone TEXT DEFAULT '',
        contact_email TEXT DEFAULT '',
        machine_id TEXT NOT NULL,
        edition TEXT NOT NULL,
        plan_label TEXT NOT NULL,
        max_users INTEGER NOT NULL DEFAULT 60,
        modules_json TEXT NOT NULL DEFAULT '[]',
        expiry_date TEXT NOT NULL,
        offline_grace_days INTEGER NOT NULL DEFAULT 7,
        offline_mode INTEGER NOT NULL DEFAULT 0,
        release_channel TEXT NOT NULL DEFAULT 'stable',
        subscription_state TEXT NOT NULL DEFAULT 'ACTIVE',
        enforcement_mode TEXT NOT NULL DEFAULT 'FULL',
        status_reason TEXT DEFAULT '',
        revocation_version INTEGER NOT NULL DEFAULT 1,
        fleet_auth_token TEXT NOT NULL DEFAULT '',
        last_issued_token TEXT NOT NULL DEFAULT '',
        last_issued_at TEXT NOT NULL,
        last_seen_version TEXT DEFAULT '',
        last_seen_channel TEXT DEFAULT '',
        last_seen_git_sha TEXT DEFAULT '',
        last_seen_schema_head TEXT DEFAULT '',
        last_seen_at TEXT DEFAULT '',
        target_version TEXT DEFAULT '',
        upgrade_policy TEXT NOT NULL DEFAULT 'MANUAL',
        maintenance_window TEXT NOT NULL DEFAULT '02:00-04:00',
        upgrade_status TEXT NOT NULL DEFAULT 'IDLE',
        upgrade_status_message TEXT DEFAULT '',
        last_upgrade_report_at TEXT DEFAULT '',
        upgrade_directive_version INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS releases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        version TEXT NOT NULL UNIQUE,
        channel TEXT NOT NULL DEFAULT 'stable',
        backend_image TEXT NOT NULL DEFAULT 'ghcr.io/aymanmj/saraya-backend',
        frontend_image TEXT NOT NULL DEFAULT 'ghcr.io/aymanmj/saraya-frontend',
        image_tag TEXT NOT NULL,
        git_sha TEXT DEFAULT '',
        min_upgrade_from TEXT DEFAULT '',
        required_intermediate_json TEXT NOT NULL DEFAULT '[]',
        schema_migration_head TEXT DEFAULT '',
        release_notes TEXT DEFAULT '',
        is_active INTEGER NOT NULL DEFAULT 1,
        published_at TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        tenant_id INTEGER,
        tenant_code TEXT DEFAULT '',
        details_json TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        entry_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    // Safe forward migrations for existing control-plane SQLite DBs
    const existingCols = new Set(
      this.db
        .prepare('PRAGMA table_info(tenants)')
        .all()
        .map((col) => col.name),
    );
    const tenantMigrations = [
      ['offline_mode', 'INTEGER NOT NULL DEFAULT 0'],
      ['fleet_auth_token', "TEXT NOT NULL DEFAULT ''"],
      ['target_version', "TEXT DEFAULT ''"],
      ['upgrade_policy', "TEXT NOT NULL DEFAULT 'MANUAL'"],
      ['maintenance_window', "TEXT NOT NULL DEFAULT '02:00-04:00'"],
      ['upgrade_status', "TEXT NOT NULL DEFAULT 'IDLE'"],
      ['upgrade_status_message', "TEXT DEFAULT ''"],
      ['last_upgrade_report_at', "TEXT DEFAULT ''"],
      ['upgrade_directive_version', 'INTEGER NOT NULL DEFAULT 0'],
    ];
    for (const [colName, colDef] of tenantMigrations) {
      if (!existingCols.has(colName)) {
        this.db.exec(`ALTER TABLE tenants ADD COLUMN ${colName} ${colDef}`);
      }
    }

    // Backfill per-tenant fleetAuthToken for any existing row created before Wave 4C
    const missingTokenRows = this.db
      .prepare("SELECT id FROM tenants WHERE fleet_auth_token IS NULL OR fleet_auth_token = ''")
      .all();
    if (missingTokenRows.length > 0) {
      const updateStmt = this.db.prepare(
        'UPDATE tenants SET fleet_auth_token = ? WHERE id = ?',
      );
      for (const r of missingTokenRows) {
        updateStmt.run(crypto.randomBytes(32).toString('hex'), r.id);
      }
    }

    // Seed canonical 2.0.0 release ONLY when the releases table is empty
    const relCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM releases').get();
    if (!relCount || Number(relCount.cnt) === 0) {
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO releases (
            version, channel, backend_image, frontend_image, image_tag, git_sha,
            min_upgrade_from, required_intermediate_json, schema_migration_head,
            release_notes, is_active, published_at, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'system-seed', ?, ?)`,
        )
        .run(
          CANONICAL_SEED_RELEASE.version,
          CANONICAL_SEED_RELEASE.channel,
          CANONICAL_SEED_RELEASE.backendImage,
          CANONICAL_SEED_RELEASE.frontendImage,
          CANONICAL_SEED_RELEASE.imageTag,
          CANONICAL_SEED_RELEASE.gitSha,
          CANONICAL_SEED_RELEASE.minUpgradeFrom,
          JSON.stringify(CANONICAL_SEED_RELEASE.requiredIntermediateReleases),
          CANONICAL_SEED_RELEASE.schemaMigrationHead,
          CANONICAL_SEED_RELEASE.releaseNotes,
          now,
          now,
          now,
        );
    }
  }

  hasAnyAdmin() {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM vendor_admins').get();
    return Number(row?.cnt || 0) > 0;
  }

  ensureDefaultAdmin(username, password, fullName = 'Saraya Vendor Admin') {
    const existing = this.db
      .prepare('SELECT id FROM vendor_admins WHERE username = ?')
      .get(username);
    if (existing) return;

    this.db
      .prepare(
        'INSERT INTO vendor_admins (username, password_hash, full_name, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(username, hashPassword(password), fullName, new Date().toISOString());
  }

  authenticateAdmin(username, password) {
    const row = this.db
      .prepare('SELECT id, username, password_hash, full_name FROM vendor_admins WHERE username = ?')
      .get(username);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return null;
    }
    return {
      id: row.id,
      username: row.username,
      fullName: row.full_name,
    };
  }

  _appendAudit(actor, action, tenantId, tenantCode, details) {
    const last = this.db
      .prepare('SELECT entry_hash FROM audit_logs ORDER BY id DESC LIMIT 1')
      .get();
    const prevHash = last ? last.entry_hash : 'GENESIS';
    const createdAt = new Date().toISOString();
    const detailsJson = JSON.stringify(details || {});
    const entryHash = crypto
      .createHash('sha256')
      .update(`${prevHash}|${actor}|${action}|${tenantCode}|${detailsJson}|${createdAt}`)
      .digest('hex');

    this.db
      .prepare(
        `INSERT INTO audit_logs (actor, action, tenant_id, tenant_code, details_json, prev_hash, entry_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(actor, action, tenantId || null, tenantCode || '', detailsJson, prevHash, entryHash, createdAt);
  }

  _buildSignedToken(row, includeLeaseWindow = true) {
    const modules = JSON.parse(row.modules_json || '[]');
    const now = new Date();
    const graceDays = Math.max(1, Number(row.offline_grace_days || 7));
    const offlineMode = Boolean(row.offline_mode);
    const leaseExpires = new Date(now.getTime() + graceDays * 86400000);

    const payload = {
      licenseId: row.license_id,
      hwId: row.machine_id,
      hwFingerprint: generateHardwareFingerprint(row.machine_id, row.hospital_name),
      hospitalName: row.hospital_name,
      expiryDate: row.expiry_date,
      plan: row.plan_label || row.edition,
      maxUsers: Number(row.max_users),
      modules,
      subscriptionState: row.subscription_state,
      enforcementMode: row.enforcement_mode,
      reason: row.status_reason || undefined,
      revocationVersion: Number(row.revocation_version),
      offlineGraceDays: graceDays,
      offlineMode,
      ...(includeLeaseWindow && !offlineMode
        ? {
            leaseIssuedAt: now.toISOString(),
            leaseExpiresAt: leaseExpires.toISOString(),
          }
        : {}),
    };

    return signRs256Jwt(payload, this.privateKeyPem);
  }

  _mapRelease(row) {
    if (!row) return null;
    return {
      id: row.id,
      version: row.version,
      channel: row.channel,
      backendImage: row.backend_image,
      frontendImage: row.frontend_image,
      imageTag: row.image_tag,
      gitSha: row.git_sha || '',
      minUpgradeFrom: row.min_upgrade_from || '',
      requiredIntermediateReleases: JSON.parse(row.required_intermediate_json || '[]'),
      schemaMigrationHead: row.schema_migration_head || '',
      releaseNotes: row.release_notes || '',
      isActive: Boolean(row.is_active),
      publishedAt: row.published_at,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  _mapTenant(row) {
    if (!row) return null;
    const expiryMs = new Date(`${row.expiry_date}T23:59:59Z`).getTime();
    const daysRemaining = Math.ceil((expiryMs - Date.now()) / 86400000);
    const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
    const isOnline =
      Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs <= ONLINE_THRESHOLD_MS;

    return {
      id: row.id,
      licenseId: row.license_id,
      code: row.code,
      hospitalName: row.hospital_name,
      city: row.city,
      contactName: row.contact_name,
      contactPhone: row.contact_phone,
      contactEmail: row.contact_email,
      machineId: row.machine_id,
      edition: row.edition,
      planLabel: row.plan_label,
      maxUsers: row.max_users,
      maxWorkstations: row.max_users,
      modules: JSON.parse(row.modules_json || '[]'),
      expiryDate: row.expiry_date,
      daysRemaining,
      offlineGraceDays: row.offline_grace_days,
      offlineMode: Boolean(row.offline_mode),
      releaseChannel: row.release_channel,
      subscriptionState: row.subscription_state,
      enforcementMode: row.enforcement_mode,
      statusReason: row.status_reason,
      revocationVersion: row.revocation_version,
      fleetAuthToken: row.fleet_auth_token || '',
      lastIssuedToken: row.last_issued_token,
      lastIssuedAt: row.last_issued_at,
      lastSeenVersion: row.last_seen_version,
      lastSeenChannel: row.last_seen_channel,
      lastSeenGitSha: row.last_seen_git_sha,
      lastSeenSchemaHead: row.last_seen_schema_head,
      lastSeenAt: row.last_seen_at,
      isOnline,
      targetVersion: row.target_version || '',
      upgradePolicy: row.upgrade_policy || 'MANUAL',
      maintenanceWindow: row.maintenance_window || '02:00-04:00',
      upgradeStatus: row.upgrade_status || 'IDLE',
      upgradeStatusMessage: row.upgrade_status_message || '',
      lastUpgradeReportAt: row.last_upgrade_report_at || '',
      upgradeDirectiveVersion: Number(row.upgrade_directive_version || 0),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  getTenantById(id) {
    const row = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    return this._mapTenant(row);
  }

  listTenants({ search = '', state = 'ALL', edition = 'ALL' } = {}) {
    const rows = this.db.prepare('SELECT * FROM tenants ORDER BY id DESC').all();
    const q = String(search || '').trim().toLowerCase();
    return rows
      .map((r) => this._mapTenant(r))
      .filter((t) => {
        if (state === 'EXPIRING_SOON') {
          if (t.subscriptionState === 'REVOKED') return false;
          if (!(t.daysRemaining >= 0 && t.daysRemaining <= 30)) return false;
        } else if (state !== 'ALL' && t.subscriptionState !== state) {
          return false;
        }
        if (edition !== 'ALL' && t.edition !== edition) return false;
        if (!q) return true;
        return (
          t.hospitalName.toLowerCase().includes(q) ||
          t.code.toLowerCase().includes(q) ||
          t.city.toLowerCase().includes(q) ||
          t.machineId.toLowerCase().includes(q)
        );
      });
  }

  getOverviewMetrics() {
    const all = this.listTenants();
    let active = 0;
    let suspendedReadOnly = 0;
    let revokedHardLock = 0;
    let expiringSoon = 0;
    let onlineCount = 0;
    let offlineModeCount = 0;
    let pendingUpgradesCount = 0;

    for (const t of all) {
      if (t.subscriptionState === 'ACTIVE') active += 1;
      if (t.subscriptionState === 'SUSPENDED') suspendedReadOnly += 1;
      if (t.subscriptionState === 'REVOKED') revokedHardLock += 1;
      if (t.subscriptionState === 'ACTIVE' && t.daysRemaining <= 30) expiringSoon += 1;
      if (t.isOnline) onlineCount += 1;
      if (t.offlineMode) offlineModeCount += 1;
      if (['PENDING', 'PRE_PULLED', 'IN_PROGRESS'].includes(t.upgradeStatus)) {
        pendingUpgradesCount += 1;
      }
    }

    const relRow = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM releases WHERE is_active = 1')
      .get();

    return {
      totalTenants: all.length,
      active,
      suspendedReadOnly,
      revokedHardLock,
      expiringSoon,
      onlineCount,
      offlineModeCount,
      pendingUpgradesCount,
      releasesCount: Number(relRow?.cnt || 0),
    };
  }

  createTenant(input, actor = 'vendor-admin') {
    const code = String(input.code || '').trim().toUpperCase();
    const hospitalName = String(input.hospitalName || '').trim();
    const machineId = String(input.machineId || '').trim();
    if (!code || !hospitalName || !machineId) {
      throw new Error('كود المؤسسة واسم المستشفى ومعرّف الجهاز مطلوبة.');
    }

    const plan = resolveEditionPlan(input.edition);
    const modules = Array.isArray(input.modules) && input.modules.length > 0
      ? [...new Set(input.modules.map((m) => String(m).toUpperCase()))]
      : plan.defaultModules;
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.expiryDate || ''))
      ? input.expiryDate
      : defaultExpiryPlusDays(365);
    const maxUsers = Math.max(
      1,
      Number(input.maxWorkstations ?? input.maxUsers ?? plan.defaultMaxUsers),
    );
    const offlineGraceDays = Math.max(1, Number(input.offlineGraceDays || 7));
    const offlineMode = input.offlineMode ? 1 : 0;
    const releaseChannel = VALID_CHANNELS.has(input.releaseChannel)
      ? input.releaseChannel
      : 'stable';
    const licenseId = `LIC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const fleetAuthToken = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      const result = this.db
        .prepare(
          `INSERT INTO tenants (
            license_id, code, hospital_name, city, contact_name, contact_phone, contact_email,
            machine_id, edition, plan_label, max_users, modules_json, expiry_date,
            offline_grace_days, offline_mode, release_channel, subscription_state, enforcement_mode,
            status_reason, revocation_version, fleet_auth_token, last_issued_token, last_issued_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'FULL', '', 1, ?, '', ?, ?, ?)`,
        )
        .run(
          licenseId,
          code,
          hospitalName,
          String(input.city || ''),
          String(input.contactName || ''),
          String(input.contactPhone || ''),
          String(input.contactEmail || ''),
          machineId,
          plan.code,
          String(input.planLabel || plan.code),
          maxUsers,
          JSON.stringify(modules),
          expiryDate,
          offlineGraceDays,
          offlineMode,
          releaseChannel,
          fleetAuthToken,
          now,
          now,
          now,
        );

      const createdRow = this.db
        .prepare('SELECT * FROM tenants WHERE id = ?')
        .get(result.lastInsertRowid);
      const token = this._buildSignedToken(createdRow, false);
      this.db
        .prepare('UPDATE tenants SET last_issued_token = ? WHERE id = ?')
        .run(token, createdRow.id);

      this._appendAudit(actor, 'TENANT_CREATED', createdRow.id, code, {
        edition: plan.code,
        maxWorkstations: maxUsers,
        offlineMode: Boolean(offlineMode),
        expiryDate,
        modulesCount: modules.length,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(createdRow.id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  updateTenantPackage(id, input, actor = 'vendor-admin') {
    const existing = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    if (!existing) throw new Error('المؤسسة غير موجودة.');

    const plan = resolveEditionPlan(input.edition || existing.edition);
    const hospitalName = String(input.hospitalName || existing.hospital_name).trim();
    const machineId = String(input.machineId || existing.machine_id).trim();
    const modules = Array.isArray(input.modules)
      ? [...new Set(input.modules.map((m) => String(m).toUpperCase()))]
      : JSON.parse(existing.modules_json || '[]');
    const maxUsers = Math.max(
      1,
      Number(input.maxWorkstations ?? input.maxUsers ?? existing.max_users),
    );
    const offlineGraceDays = Math.max(
      1,
      Number(input.offlineGraceDays ?? existing.offline_grace_days),
    );
    const offlineMode =
      input.offlineMode === undefined
        ? Number(existing.offline_mode || 0)
        : input.offlineMode
          ? 1
          : 0;
    const releaseChannel = VALID_CHANNELS.has(input.releaseChannel)
      ? input.releaseChannel
      : existing.release_channel;
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.expiryDate || ''))
      ? input.expiryDate
      : existing.expiry_date;

    const nextRev = Number(existing.revocation_version) + 1;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            hospital_name = ?, city = ?, contact_name = ?, contact_phone = ?, contact_email = ?,
            machine_id = ?, edition = ?, plan_label = ?, max_users = ?, modules_json = ?,
            expiry_date = ?, offline_grace_days = ?, offline_mode = ?, release_channel = ?,
            revocation_version = ?, last_issued_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          hospitalName,
          String(input.city ?? existing.city),
          String(input.contactName ?? existing.contact_name),
          String(input.contactPhone ?? existing.contact_phone),
          String(input.contactEmail ?? existing.contact_email),
          machineId,
          plan.code,
          String(input.planLabel || plan.code),
          maxUsers,
          JSON.stringify(modules),
          expiryDate,
          offlineGraceDays,
          offlineMode,
          releaseChannel,
          nextRev,
          now,
          now,
          id,
        );

      const updated = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
      const token = this._buildSignedToken(updated, false);
      this.db
        .prepare('UPDATE tenants SET last_issued_token = ? WHERE id = ?')
        .run(token, id);

      this._appendAudit(actor, 'TENANT_PACKAGE_UPDATED', id, existing.code, {
        edition: plan.code,
        maxWorkstations: maxUsers,
        offlineMode: Boolean(offlineMode),
        expiryDate,
        revocationVersion: nextRev,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  renewTenant(id, { expiryDate, addDays } = {}, actor = 'vendor-admin') {
    const existing = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    if (!existing) throw new Error('المؤسسة غير موجودة.');

    let nextExpiry = existing.expiry_date;
    if (expiryDate && /^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
      nextExpiry = expiryDate;
    } else {
      const days = Math.max(1, Number(addDays || 365));
      const baseMs = Math.max(
        Date.now(),
        new Date(`${existing.expiry_date}T00:00:00Z`).getTime(),
      );
      nextExpiry = new Date(baseMs + days * 86400000).toISOString().slice(0, 10);
    }

    const nextRev = Number(existing.revocation_version) + 1;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            expiry_date = ?, subscription_state = 'ACTIVE', enforcement_mode = 'FULL',
            status_reason = '', revocation_version = ?, last_issued_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(nextExpiry, nextRev, now, now, id);

      const updated = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
      const token = this._buildSignedToken(updated, false);
      this.db
        .prepare('UPDATE tenants SET last_issued_token = ? WHERE id = ?')
        .run(token, id);

      this._appendAudit(actor, 'SUBSCRIPTION_RENEWED', id, existing.code, {
        previousExpiry: existing.expiry_date,
        newExpiry: nextExpiry,
        revocationVersion: nextRev,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  setSubscriptionState(
    id,
    { state, enforcementMode, reason = '', confirmCode },
    actor = 'vendor-admin',
  ) {
    if (!VALID_STATES.has(state)) {
      throw new Error(`Invalid subscription state: ${state}`);
    }
    if (!VALID_ENFORCEMENT.has(enforcementMode)) {
      throw new Error(`Invalid enforcement mode: ${enforcementMode}`);
    }
    const existing = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    if (!existing) throw new Error('المؤسسة غير موجودة.');

    const cleanReason = String(reason || '').trim();
    if ((state === 'SUSPENDED' || state === 'REVOKED') && !cleanReason) {
      throw new Error('يجب إدخال سبب واضح لتعليق أو إلغاء الاشتراك.');
    }
    if (state === 'REVOKED' && String(confirmCode || '').trim().toUpperCase() !== existing.code) {
      throw new Error('كود تأكيد الإلغاء النهائي غير مطابق لكود المؤسسة.');
    }

    const nextRev = Number(existing.revocation_version) + 1;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            subscription_state = ?, enforcement_mode = ?, status_reason = ?,
            revocation_version = ?, last_issued_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(state, enforcementMode, cleanReason, nextRev, now, now, id);

      const updated = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
      const token = this._buildSignedToken(updated, true);
      this.db
        .prepare('UPDATE tenants SET last_issued_token = ? WHERE id = ?')
        .run(token, id);

      this._appendAudit(actor, `SUBSCRIPTION_${state}`, id, existing.code, {
        enforcementMode,
        reason: cleanReason,
        revocationVersion: nextRev,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ==================== Release Registry (SemVer 2.0) ====================

  listReleases({ channel = 'ALL', activeOnly = false } = {}) {
    const rows = this.db.prepare('SELECT * FROM releases').all();
    return rows
      .map((r) => this._mapRelease(r))
      .filter((rel) => {
        if (activeOnly && !rel.isActive) return false;
        if (channel && channel !== 'ALL' && rel.channel !== channel) return false;
        return true;
      })
      .sort((a, b) => compareSemver(b.version, a.version));
  }

  _findReleaseByVersion(version, activeOnly = false) {
    const sql = activeOnly
      ? 'SELECT * FROM releases WHERE version = ? AND is_active = 1'
      : 'SELECT * FROM releases WHERE version = ?';
    const row = this.db.prepare(sql).get(String(version || '').trim());
    return this._mapRelease(row);
  }

  createRelease(input, actor = 'vendor-admin') {
    const version = String(input.version || '').trim();
    if (!isValidSemver(version)) {
      throw new Error(`رقم الإصدار غير صالح وفق SemVer 2.0: "${version}"`);
    }
    const channel = String(input.channel || 'stable').trim().toLowerCase();
    if (!VALID_CHANNELS.has(channel)) {
      throw new Error('قناة الإصدار يجب أن تكون stable أو lts أو canary.');
    }
    const imageTag = String(input.imageTag || '').trim();
    if (!imageTag) {
      throw new Error('وسم الصورة (imageTag) مطلوب لتثبيت الإصدار.');
    }
    const minUpgradeFrom = String(input.minUpgradeFrom || '').trim();
    if (minUpgradeFrom && !isValidSemver(minUpgradeFrom)) {
      throw new Error(`الحد الأدنى للترقية (minUpgradeFrom) غير صالح وفق SemVer: "${minUpgradeFrom}"`);
    }
    const requiredIntermediateReleases = normalizeIntermediateList(
      input.requiredIntermediateReleases,
    );
    const backendImage =
      String(input.backendImage || 'ghcr.io/aymanmj/saraya-backend').trim() ||
      'ghcr.io/aymanmj/saraya-backend';
    const frontendImage =
      String(input.frontendImage || 'ghcr.io/aymanmj/saraya-frontend').trim() ||
      'ghcr.io/aymanmj/saraya-frontend';
    const isActive = input.isActive === undefined ? 1 : input.isActive ? 1 : 0;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      const result = this.db
        .prepare(
          `INSERT INTO releases (
            version, channel, backend_image, frontend_image, image_tag, git_sha,
            min_upgrade_from, required_intermediate_json, schema_migration_head,
            release_notes, is_active, published_at, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          version,
          channel,
          backendImage,
          frontendImage,
          imageTag,
          String(input.gitSha || '').trim(),
          minUpgradeFrom,
          JSON.stringify(requiredIntermediateReleases),
          String(input.schemaMigrationHead || '').trim(),
          String(input.releaseNotes || '').trim(),
          isActive,
          input.publishedAt || now,
          actor,
          now,
          now,
        );

      this._appendAudit(actor, 'RELEASE_PUBLISHED', null, `v${version}`, {
        version,
        channel,
        imageTag,
        minUpgradeFrom: minUpgradeFrom || null,
        requiredIntermediateReleases,
      });

      this.db.exec('COMMIT');
      return this._mapRelease(
        this.db.prepare('SELECT * FROM releases WHERE id = ?').get(result.lastInsertRowid),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  updateRelease(id, input, actor = 'vendor-admin') {
    const existing = this.db.prepare('SELECT * FROM releases WHERE id = ?').get(id);
    if (!existing) throw new Error('الإصدار غير موجود.');

    const channel =
      input.channel !== undefined
        ? String(input.channel).trim().toLowerCase()
        : existing.channel;
    if (!VALID_CHANNELS.has(channel)) {
      throw new Error('قناة الإصدار يجب أن تكون stable أو lts أو canary.');
    }
    const imageTag =
      input.imageTag !== undefined
        ? String(input.imageTag || '').trim()
        : existing.image_tag;
    if (!imageTag) {
      throw new Error('وسم الصورة (imageTag) مطلوب لتثبيت الإصدار.');
    }
    const minUpgradeFrom =
      input.minUpgradeFrom !== undefined
        ? String(input.minUpgradeFrom || '').trim()
        : existing.min_upgrade_from || '';
    if (minUpgradeFrom && !isValidSemver(minUpgradeFrom)) {
      throw new Error(`الحد الأدنى للترقية (minUpgradeFrom) غير صالح وفق SemVer: "${minUpgradeFrom}"`);
    }
    const requiredIntermediateReleases =
      input.requiredIntermediateReleases !== undefined
        ? normalizeIntermediateList(input.requiredIntermediateReleases)
        : JSON.parse(existing.required_intermediate_json || '[]');
    const isActive =
      input.isActive === undefined ? Number(existing.is_active) : input.isActive ? 1 : 0;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE releases SET
            channel = ?, backend_image = ?, frontend_image = ?, image_tag = ?, git_sha = ?,
            min_upgrade_from = ?, required_intermediate_json = ?, schema_migration_head = ?,
            release_notes = ?, is_active = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          channel,
          String(input.backendImage ?? existing.backend_image).trim(),
          String(input.frontendImage ?? existing.frontend_image).trim(),
          imageTag,
          String(input.gitSha ?? existing.git_sha).trim(),
          minUpgradeFrom,
          JSON.stringify(requiredIntermediateReleases),
          String(input.schemaMigrationHead ?? existing.schema_migration_head).trim(),
          String(input.releaseNotes ?? existing.release_notes).trim(),
          isActive,
          now,
          id,
        );

      this._appendAudit(actor, 'RELEASE_UPDATED', null, `v${existing.version}`, {
        version: existing.version,
        channel,
        imageTag,
        isActive: Boolean(isActive),
        minUpgradeFrom: minUpgradeFrom || null,
        requiredIntermediateReleases,
      });

      this.db.exec('COMMIT');
      return this._mapRelease(
        this.db.prepare('SELECT * FROM releases WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ==================== Remote Upgrade Directives ====================

  assignTenantUpgrade(
    id,
    { targetVersion, upgradePolicy, maintenanceWindow } = {},
    actor = 'vendor-admin',
  ) {
    const existing = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    if (!existing) throw new Error('المؤسسة غير موجودة.');

    const cleanPolicy = upgradePolicy
      ? String(upgradePolicy).trim().toUpperCase()
      : existing.upgrade_policy || 'MANUAL';
    if (!VALID_UPGRADE_POLICIES.has(cleanPolicy)) {
      throw new Error('سياسة الترقية غير صالحة (MANUAL / MAINTENANCE_WINDOW / AUTO_APPROVED).');
    }

    const cleanWindow = maintenanceWindow
      ? String(maintenanceWindow).trim()
      : existing.maintenance_window || '02:00-04:00';
    if (!MAINTENANCE_WINDOW_RE.test(cleanWindow)) {
      throw new Error('صيغة نافذة الصيانة غير صالحة (مثال: 02:00-04:00).');
    }

    const cleanTarget = String(targetVersion ?? '').trim();
    const nextDirectiveVer = Number(existing.upgrade_directive_version || 0) + 1;
    const now = new Date().toISOString();

    if (!cleanTarget) {
      this.db.exec('BEGIN');
      try {
        this.db
          .prepare(
            `UPDATE tenants SET
              target_version = '', upgrade_policy = ?, maintenance_window = ?,
              upgrade_status = 'IDLE', upgrade_status_message = 'تم إلغاء توجيه الترقية',
              upgrade_directive_version = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(cleanPolicy, cleanWindow, nextDirectiveVer, now, id);

        this._appendAudit(actor, 'TENANT_UPGRADE_CANCELLED', id, existing.code, {
          previousTarget: existing.target_version || null,
          directiveVersion: nextDirectiveVer,
        });

        this.db.exec('COMMIT');
        return this._mapTenant(
          this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
        );
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }

    const release = this._findReleaseByVersion(cleanTarget, true);
    if (!release) {
      throw new Error(`الإصدار المستهدف غير موجود أو غير مفعّل: ${cleanTarget}`);
    }

    let nextStatus = 'PENDING';
    let nextMessage = '';
    if (existing.last_seen_version && isValidSemver(existing.last_seen_version)) {
      const evalRes = evaluateUpgradePath(existing.last_seen_version, release);
      if (!evalRes.allowed) {
        throw new Error(`مسار الترقية محظور: ${evalRes.reason}`);
      }
      if (compareSemver(release.version, existing.last_seen_version) === 0) {
        nextStatus = 'SUCCEEDED';
        nextMessage = 'المؤسسة تعمل بالفعل على الإصدار المستهدف';
      }
    }

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            target_version = ?, upgrade_policy = ?, maintenance_window = ?,
            upgrade_status = ?, upgrade_status_message = ?,
            upgrade_directive_version = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          release.version,
          cleanPolicy,
          cleanWindow,
          nextStatus,
          nextMessage,
          nextDirectiveVer,
          now,
          id,
        );

      this._appendAudit(actor, 'TENANT_UPGRADE_ASSIGNED', id, existing.code, {
        targetVersion: release.version,
        imageTag: release.imageTag,
        upgradePolicy: cleanPolicy,
        maintenanceWindow: cleanWindow,
        directiveVersion: nextDirectiveVer,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  _buildSignedUpgradeDirective(tenantRow) {
    if (
      !tenantRow.target_version ||
      tenantRow.subscription_state !== 'ACTIVE'
    ) {
      return { upgradeDirective: null, upgradeMeta: null };
    }

    const release = this._findReleaseByVersion(tenantRow.target_version, true);
    if (!release) {
      return { upgradeDirective: null, upgradeMeta: null };
    }

    if (tenantRow.last_seen_version && isValidSemver(tenantRow.last_seen_version)) {
      if (compareSemver(release.version, tenantRow.last_seen_version) === 0) {
        return {
          upgradeDirective: null,
          upgradeMeta: {
            targetVersion: release.version,
            status: 'SUCCEEDED',
            upgradePolicy: tenantRow.upgrade_policy || 'MANUAL',
            maintenanceWindow: tenantRow.maintenance_window || '02:00-04:00',
          },
        };
      }

      const evalRes = evaluateUpgradePath(tenantRow.last_seen_version, release);
      if (!evalRes.allowed) {
        return {
          upgradeDirective: null,
          upgradeMeta: {
            targetVersion: release.version,
            status: 'BLOCKED',
            blockedReason: evalRes.reason,
            requiredStops: evalRes.requiredStops || [],
          },
        };
      }
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const directiveVersion = Number(tenantRow.upgrade_directive_version || 0);
    const upgradePolicy = tenantRow.upgrade_policy || 'MANUAL';
    const maintenanceWindow = tenantRow.maintenance_window || '02:00-04:00';

    const payload = {
      directiveType: 'SARAYA_UPGRADE_DIRECTIVE_V1',
      licenseId: tenantRow.license_id,
      hwId: tenantRow.machine_id,
      tenantCode: tenantRow.code,
      directiveVersion,
      targetVersion: release.version,
      channel: release.channel,
      backendImage: `${release.backendImage}:${release.imageTag}`,
      frontendImage: `${release.frontendImage}:${release.imageTag}`,
      imageTag: release.imageTag,
      gitSha: release.gitSha || undefined,
      minUpgradeFrom: release.minUpgradeFrom || undefined,
      requiredIntermediateReleases: release.requiredIntermediateReleases,
      schemaMigrationHead: release.schemaMigrationHead || undefined,
      upgradePolicy,
      maintenanceWindow,
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };

    const upgradeDirective = signRs256Jwt(payload, this.privateKeyPem);
    return {
      upgradeDirective,
      upgradeMeta: {
        targetVersion: release.version,
        imageTag: release.imageTag,
        channel: release.channel,
        upgradePolicy,
        maintenanceWindow,
        directiveVersion,
        status: tenantRow.upgrade_status || 'PENDING',
      },
    };
  }

  rotateFleetAuthToken(id, actor = 'vendor-admin') {
    const existing = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
    if (!existing) throw new Error('المؤسسة غير موجودة.');

    const nextToken = crypto.randomBytes(32).toString('hex');
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          'UPDATE tenants SET fleet_auth_token = ?, updated_at = ? WHERE id = ?',
        )
        .run(nextToken, now, id);

      // NEVER log the token secret itself in audit details
      this._appendAudit(actor, 'TENANT_FLEET_TOKEN_ROTATED', id, existing.code, {
        rotatedAt: now,
      });

      this.db.exec('COMMIT');
      return this._mapTenant(
        this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id),
      );
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  verifyFleetAuth(machineId, licenseId, providedToken) {
    const row = this._findTenantForFleet(machineId, licenseId);
    if (!row) {
      return { found: false, authorized: false, tenantRow: null };
    }
    const stored = String(row.fleet_auth_token || '').trim();
    const provided = String(providedToken || '').trim();
    if (!stored || !provided) {
      return { found: true, authorized: false, tenantRow: row };
    }
    const d = (s) => crypto.createHash('sha256').update(s).digest();
    const authorized = crypto.timingSafeEqual(d(stored), d(provided));
    return { found: true, authorized, tenantRow: row };
  }

  _findTenantForFleet(machineId, licenseId) {
    const cleanMachineId = String(machineId || '').trim();
    if (!cleanMachineId) return null;
    if (licenseId) {
      const exact = this.db
        .prepare('SELECT * FROM tenants WHERE license_id = ? AND machine_id = ?')
        .get(String(licenseId).trim(), cleanMachineId);
      if (exact) return exact;
    }
    return (
      this.db
        .prepare('SELECT * FROM tenants WHERE machine_id = ? ORDER BY id DESC LIMIT 1')
        .get(cleanMachineId) || null
    );
  }

  syncHospitalFleet({
    machineId,
    licenseId,
    currentVersion,
    releaseChannel,
    gitSha,
    schemaMigrationHead,
  }) {
    const cleanMachineId = String(machineId || '').trim();
    if (!cleanMachineId) {
      throw new Error('machineId is required');
    }

    const row = this._findTenantForFleet(cleanMachineId, licenseId);
    if (!row) {
      return null;
    }

    const now = new Date().toISOString();
    const cleanVersion = String(currentVersion || '').trim();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            last_seen_version = ?, last_seen_channel = ?, last_seen_git_sha = ?,
            last_seen_schema_head = ?, last_seen_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          cleanVersion,
          String(releaseChannel || ''),
          String(gitSha || ''),
          String(schemaMigrationHead || ''),
          now,
          now,
          row.id,
        );

      if (
        cleanVersion &&
        row.target_version &&
        isValidSemver(cleanVersion) &&
        isValidSemver(row.target_version) &&
        compareSemver(cleanVersion, row.target_version) === 0 &&
        ['PENDING', 'PRE_PULLED', 'IN_PROGRESS'].includes(row.upgrade_status)
      ) {
        this.db
          .prepare(
            `UPDATE tenants SET
              upgrade_status = 'SUCCEEDED',
              upgrade_status_message = 'اكتملت الترقية وتطابقت نسخة التشغيل',
              last_upgrade_report_at = ?,
              updated_at = ?
             WHERE id = ?`,
          )
          .run(now, now, row.id);

        this._appendAudit('fleet-agent', 'FLEET_UPGRADE_CONFIRMED', row.id, row.code, {
          targetVersion: row.target_version,
          currentVersion: cleanVersion,
          gitSha: String(gitSha || ''),
        });
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const freshRow = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(row.id);
    const signedLease = this._buildSignedToken(freshRow, true);
    const { upgradeDirective, upgradeMeta } = this._buildSignedUpgradeDirective(freshRow);

    return {
      signedLease,
      subscriptionState: freshRow.subscription_state,
      enforcementMode: freshRow.enforcement_mode,
      revocationVersion: freshRow.revocation_version,
      expiryDate: freshRow.expiry_date,
      upgradeDirective,
      upgradeMeta,
    };
  }

  recordFleetUpgradeReport({
    machineId,
    licenseId,
    targetVersion,
    status,
    message,
    currentVersion,
    gitSha,
    schemaMigrationHead,
    directiveVersion,
  }) {
    const cleanMachineId = String(machineId || '').trim();
    if (!cleanMachineId) {
      throw new Error('machineId is required');
    }
    const cleanStatus = String(status || '').trim().toUpperCase();
    if (!VALID_UPGRADE_REPORT_STATUSES.has(cleanStatus)) {
      throw new Error(`Invalid upgrade report status: ${cleanStatus}`);
    }

    const row = this._findTenantForFleet(cleanMachineId, licenseId);
    if (!row) return null;

    const now = new Date().toISOString();
    const cleanMessage = String(message || '').trim().slice(0, 500);
    const nextVersion = currentVersion ? String(currentVersion).trim() : row.last_seen_version;
    const nextGitSha = gitSha ? String(gitSha).trim() : row.last_seen_git_sha;
    const nextSchemaHead = schemaMigrationHead
      ? String(schemaMigrationHead).trim()
      : row.last_seen_schema_head;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE tenants SET
            upgrade_status = ?, upgrade_status_message = ?, last_upgrade_report_at = ?,
            last_seen_version = ?, last_seen_git_sha = ?, last_seen_schema_head = ?,
            last_seen_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          cleanStatus,
          cleanMessage,
          now,
          nextVersion,
          nextGitSha,
          nextSchemaHead,
          now,
          now,
          row.id,
        );

      this._appendAudit('fleet-agent', 'FLEET_UPGRADE_REPORT', row.id, row.code, {
        status: cleanStatus,
        targetVersion: String(targetVersion || row.target_version || ''),
        currentVersion: nextVersion || '',
        directiveVersion: directiveVersion ?? row.upgrade_directive_version,
        message: cleanMessage,
      });

      this.db.exec('COMMIT');
      return {
        ok: true,
        upgradeStatus: cleanStatus,
        tenantCode: row.code,
      };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listAuditLogs(limit = 100) {
    const rows = this.db
      .prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?')
      .all(Math.min(500, Math.max(1, Number(limit || 100))));
    return rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      tenantId: r.tenant_id,
      tenantCode: r.tenant_code,
      details: JSON.parse(r.details_json || '{}'),
      prevHash: r.prev_hash,
      entryHash: r.entry_hash,
      createdAt: r.created_at,
    }));
  }

  verifyAuditChain() {
    const rows = this.db.prepare('SELECT * FROM audit_logs ORDER BY id ASC').all();
    let expectedPrev = 'GENESIS';
    for (const r of rows) {
      if (r.prev_hash !== expectedPrev) {
        return { valid: false, brokenAtId: r.id };
      }
      const recomputed = crypto
        .createHash('sha256')
        .update(`${r.prev_hash}|${r.actor}|${r.action}|${r.tenant_code}|${r.details_json}|${r.created_at}`)
        .digest('hex');
      if (recomputed !== r.entry_hash) {
        return { valid: false, brokenAtId: r.id };
      }
      expectedPrev = r.entry_hash;
    }
    return { valid: true, count: rows.length };
  }
}

module.exports = { ControlPlaneStore };
