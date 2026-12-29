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

const VALID_STATES = new Set(['ACTIVE', 'SUSPENDED', 'REVOKED']);
const VALID_ENFORCEMENT = new Set(['FULL', 'READ_ONLY', 'HARD_LOCK']);

function defaultExpiryPlusDays(days = 365) {
  const dt = new Date(Date.now() + days * 86400000);
  return dt.toISOString().slice(0, 10);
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
        max_users INTEGER NOT NULL DEFAULT 50,
        modules_json TEXT NOT NULL DEFAULT '[]',
        expiry_date TEXT NOT NULL,
        offline_grace_days INTEGER NOT NULL DEFAULT 7,
        offline_mode INTEGER NOT NULL DEFAULT 0,
        release_channel TEXT NOT NULL DEFAULT 'stable',
        subscription_state TEXT NOT NULL DEFAULT 'ACTIVE',
        enforcement_mode TEXT NOT NULL DEFAULT 'FULL',
        status_reason TEXT DEFAULT '',
        revocation_version INTEGER NOT NULL DEFAULT 1,
        last_issued_token TEXT NOT NULL DEFAULT '',
        last_issued_at TEXT NOT NULL,
        last_seen_version TEXT DEFAULT '',
        last_seen_channel TEXT DEFAULT '',
        last_seen_git_sha TEXT DEFAULT '',
        last_seen_schema_head TEXT DEFAULT '',
        last_seen_at TEXT DEFAULT '',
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

    // Safe forward migration for existing control-plane SQLite DBs
    const tenantColumns = this.db.prepare('PRAGMA table_info(tenants)').all();
    if (!tenantColumns.some((col) => col.name === 'offline_mode')) {
      this.db.exec('ALTER TABLE tenants ADD COLUMN offline_mode INTEGER NOT NULL DEFAULT 0');
    }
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

  _mapTenant(row) {
    if (!row) return null;
    const expiryMs = new Date(`${row.expiry_date}T23:59:59Z`).getTime();
    const daysRemaining = Math.ceil((expiryMs - Date.now()) / 86400000);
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
      lastIssuedToken: row.last_issued_token,
      lastIssuedAt: row.last_issued_at,
      lastSeenVersion: row.last_seen_version,
      lastSeenChannel: row.last_seen_channel,
      lastSeenGitSha: row.last_seen_git_sha,
      lastSeenSchemaHead: row.last_seen_schema_head,
      lastSeenAt: row.last_seen_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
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

    for (const t of all) {
      if (t.subscriptionState === 'ACTIVE') active += 1;
      if (t.subscriptionState === 'SUSPENDED') suspendedReadOnly += 1;
      if (t.subscriptionState === 'REVOKED') revokedHardLock += 1;
      if (t.subscriptionState === 'ACTIVE' && t.daysRemaining <= 30) expiringSoon += 1;
    }

    return {
      totalTenants: all.length,
      active,
      suspendedReadOnly,
      revokedHardLock,
      expiringSoon,
    };
  }

  createTenant(input, actor = 'vendor-admin') {
    const code = String(input.code || '').trim().toUpperCase();
    const hospitalName = String(input.hospitalName || '').trim();
    const machineId = String(input.machineId || '').trim();
    if (!code || !hospitalName || !machineId) {
      throw new Error('كود المنشأة واسم المستشفى ومعرّف الجهاز مطلوبة.');
    }

    const plan = resolveEditionPlan(input.edition);
    const modules = Array.isArray(input.modules) && input.modules.length > 0
      ? [...new Set(input.modules.map((m) => String(m).toUpperCase()))]
      : plan.defaultModules;
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.expiryDate || ''))
      ? input.expiryDate
      : defaultExpiryPlusDays(365);
    const maxUsers = Math.max(1, Number(input.maxUsers || plan.defaultMaxUsers));
    const offlineGraceDays = Math.max(1, Number(input.offlineGraceDays || 7));
    const offlineMode = input.offlineMode ? 1 : 0;
    const releaseChannel = ['stable', 'lts', 'canary'].includes(input.releaseChannel)
      ? input.releaseChannel
      : 'stable';
    const licenseId = `LIC-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const now = new Date().toISOString();

    this.db.exec('BEGIN');
    try {
      const result = this.db
        .prepare(
          `INSERT INTO tenants (
            license_id, code, hospital_name, city, contact_name, contact_phone, contact_email,
            machine_id, edition, plan_label, max_users, modules_json, expiry_date,
            offline_grace_days, offline_mode, release_channel, subscription_state, enforcement_mode,
            status_reason, revocation_version, last_issued_token, last_issued_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'FULL', '', 1, '', ?, ?, ?)`,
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
        maxUsers,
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
    if (!existing) throw new Error('المنشأة غير موجودة.');

    const plan = resolveEditionPlan(input.edition || existing.edition);
    const hospitalName = String(input.hospitalName || existing.hospital_name).trim();
    const machineId = String(input.machineId || existing.machine_id).trim();
    const modules = Array.isArray(input.modules)
      ? [...new Set(input.modules.map((m) => String(m).toUpperCase()))]
      : JSON.parse(existing.modules_json || '[]');
    const maxUsers = Math.max(1, Number(input.maxUsers || existing.max_users));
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
    const releaseChannel = ['stable', 'lts', 'canary'].includes(input.releaseChannel)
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
        maxUsers,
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
    if (!existing) throw new Error('المنشأة غير موجودة.');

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
    if (!existing) throw new Error('المنشأة غير موجودة.');

    const cleanReason = String(reason || '').trim();
    if ((state === 'SUSPENDED' || state === 'REVOKED') && !cleanReason) {
      throw new Error('يجب إدخال سبب واضح لتعليق أو إلغاء الاشتراك.');
    }
    if (state === 'REVOKED' && String(confirmCode || '').trim().toUpperCase() !== existing.code) {
      throw new Error('كود تأكيد الإلغاء النهائي غير مطابق لكود المنشأة.');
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

    let row = null;
    if (licenseId) {
      row = this.db
        .prepare('SELECT * FROM tenants WHERE license_id = ? AND machine_id = ?')
        .get(String(licenseId).trim(), cleanMachineId);
    }
    if (!row) {
      row = this.db
        .prepare('SELECT * FROM tenants WHERE machine_id = ? ORDER BY id DESC LIMIT 1')
        .get(cleanMachineId);
    }
    if (!row) {
      return null;
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE tenants SET
          last_seen_version = ?, last_seen_channel = ?, last_seen_git_sha = ?,
          last_seen_schema_head = ?, last_seen_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        String(currentVersion || ''),
        String(releaseChannel || ''),
        String(gitSha || ''),
        String(schemaMigrationHead || ''),
        now,
        now,
        row.id,
      );

    const freshRow = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(row.id);
    const signedLease = this._buildSignedToken(freshRow, true);

    return {
      signedLease,
      subscriptionState: freshRow.subscription_state,
      enforcementMode: freshRow.enforcement_mode,
      revocationVersion: freshRow.revocation_version,
      expiryDate: freshRow.expiry_date,
    };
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
