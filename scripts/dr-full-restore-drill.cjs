#!/usr/bin/env node
/**
 * Saraya ERP — Reproducible Isolated Full Dual-DB DR Restore Drill (OPS09 / Phase 25)
 *
 * Exercises full synthetic recovery across:
 *   1. Saraya PostgreSQL schema (all Prisma migrations) + pg_dump / pg_restore
 *   2. Encrypted patient PII (legacy v1 AES-256-GCM + current enc:v2 key-id/AAD format)
 *   3. Cryptographic SHA-256 AuditLog chain record + post-snapshot exclusion
 *   4. Balanced LYD 3-decimal AccountingEntry & AccountingEntryLine trial balance
 *   5. Encrypted Offsite Backup Envelope (SROBK1 AES-256-GCM) + tamper & wrong-passphrase rejection
 *   6. Attachments, synthetic license, and key bundle + SHA-256 manifest verification
 *   7. Standalone National Clearinghouse (NCHIC) PostgreSQL schema (all migrations) & data recovery
 *
 * Uses disposable Docker containers and ephemeral loopback ports only.
 */

const { spawnSync } = require('node:child_process');
const {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const {
  decryptFile,
  encryptFile,
  verifyEncryptedFile,
} = require('./offsite-backup-crypto.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const runId = randomBytes(6).toString('hex');
const SOURCE_CONTAINER = `saraya-dr-source-${runId}`;
const TARGET_CONTAINER = `saraya-dr-target-${runId}`;
const CLH_SOURCE_CONTAINER = `saraya-dr-clh-source-${runId}`;
const CLH_TARGET_CONTAINER = `saraya-dr-clh-target-${runId}`;
const containers = [];
const DB_USER = 'saraya_dr';
const DB_NAME = 'saraya_dr_drill';
const CLH_DB_NAME = 'saraya_clh_dr_drill';
const DB_PASS = 'synthetic_dr_drill_only_20261122';
const SCRIPTS = '/opt/saraya-erp/scripts';

function parseArgs(argv) {
  let reportPath = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--report' && argv[i + 1]) {
      reportPath = path.resolve(argv[i + 1]);
      i++;
    }
  }
  return { reportPath };
}

function runDocker(args, opts = {}) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    input: opts.input,
    stdio: opts.stdio,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!opts.allowFailure && result.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed: ${result.stderr || result.error?.message || result.status}`,
    );
  }
  return result;
}

function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function deriveLegacyKey(keySecret, salt) {
  return scryptSync(keySecret, salt, 32);
}

function deriveV2Key(keySecret, salt, keyId) {
  return scryptSync(keySecret, `${salt}:pii-v2:${keyId}`, 32);
}

function encryptPiiV1(plaintext, derivedKey) {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', derivedKey, iv);
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `${iv.toString('hex')}:${tag}:${encrypted}`;
}

function encryptPiiV2(plaintext, derivedKey, keyId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivedKey, iv, {
    authTagLength: 16,
  });
  cipher.setAAD(Buffer.from(`v2:${keyId}`, 'utf8'));
  let encrypted = cipher.update(plaintext, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');
  return `enc:v2:${keyId}:${iv.toString('hex')}:${tag}:${encrypted}`;
}

function decryptPii(ciphertext, keyResolver) {
  if (ciphertext.startsWith('enc:v2:')) {
    const parts = ciphertext.split(':');
    if (parts.length !== 6) {
      throw new Error('Malformed v2 encrypted payload');
    }
    const [, , keyId, ivHex, tagHex, content] = parts;
    const derivedKey = keyResolver(keyId, 'v2');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      derivedKey,
      Buffer.from(ivHex, 'hex'),
      { authTagLength: 16 },
    );
    decipher.setAAD(Buffer.from(`v2:${keyId}`, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    let decrypted = decipher.update(content, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload');
  }
  const [ivHex, tagHex, content] = parts;
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyResolver('k1', 'v1'),
    Buffer.from(ivHex, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  let decrypted = decipher.update(content, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

async function startPostgresContainer(name, dbName, publish) {
  const result = runDocker([
    'run',
    '--detach',
    '--name',
    name,
    '--label',
    'saraya.purpose=dr-drill',
    ...(publish ? ['--publish', '127.0.0.1::5432'] : ['--network', 'none']),
    '--tmpfs',
    '/var/lib/postgresql/data',
    '--tmpfs',
    '/backups',
    '--tmpfs',
    '/uploads',
    '--env',
    `POSTGRES_DB=${dbName}`,
    '--env',
    `POSTGRES_USER=${DB_USER}`,
    '--env',
    `POSTGRES_PASSWORD=${DB_PASS}`,
    'postgres:15-alpine',
  ]);
  containers.push(result.stdout.trim());

  for (let attempt = 0; attempt < 40; attempt++) {
    const ready = runDocker(
      ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', DB_USER, '-d', dbName],
      { allowFailure: true },
    );
    if (ready.status === 0) {
      runDocker(['exec', name, 'mkdir', '-p', SCRIPTS]);
      for (const script of ['backup.sh', 'restore.sh', 'verify-backup.sh']) {
        runDocker(['cp', path.join(REPO_ROOT, 'scripts', script), `${name}:${SCRIPTS}/${script}`]);
      }
      runDocker(['exec', name, 'chown', '1000:1000', '/backups', '/uploads']);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Postgres container did not become ready: ${name}`);
}

function runBackupScript(container, dbName, script, ...args) {
  return runDocker([
    'exec',
    '-e',
    'POSTGRES_HOST=127.0.0.1',
    '-e',
    `POSTGRES_USER=${DB_USER}`,
    '-e',
    `POSTGRES_PASSWORD=${DB_PASS}`,
    '-e',
    `POSTGRES_DB=${dbName}`,
    container,
    'gosu',
    '1000:1000',
    'bash',
    `${SCRIPTS}/${script}`,
    ...args,
  ]);
}

function writeContainerFile(container, localPath, containerPath) {
  const fd = fs.openSync(localPath, 'r');
  try {
    runDocker(['exec', '-i', container, 'sh', '-ec', 'cat > "$1"', 'sh', containerPath], {
      stdio: [fd, 'ignore', 'pipe'],
    });
  } finally {
    fs.closeSync(fd);
  }
}

function readContainerFile(container, containerPath, localPath) {
  const fd = fs.openSync(localPath, 'wx', 0o600);
  try {
    runDocker(['exec', container, 'cat', containerPath], {
      stdio: ['ignore', fd, 'pipe'],
    });
  } finally {
    fs.closeSync(fd);
  }
}

function execSql(container, dbName, sql) {
  const res = runDocker([
    'exec',
    '-i',
    container,
    'psql',
    '-U',
    DB_USER,
    '-d',
    dbName,
    '-v',
    'ON_ERROR_STOP=1',
    '-AtF',
    '|',
  ], { input: sql });
  return res.stdout.trim();
}

function verifyManifest(bundleDir, manifest) {
  for (const entry of manifest.files) {
    const filePath = path.join(bundleDir, entry.relativePath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing backup artifact: ${entry.relativePath}`);
    }
    const actualSha = sha256File(filePath);
    if (actualSha !== entry.sha256) {
      throw new Error(
        `Checksum mismatch for ${entry.relativePath}: expected ${entry.sha256}, got ${actualSha}`,
      );
    }
  }
}

function countLocalMigrations(migrationsDir) {
  return fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(migrationsDir, entry.name, 'migration.sql')),
    ).length;
}

function deployMigrations(container, dbName, appSubdir) {
  const addr = runDocker(['port', container, '5432/tcp']).stdout.trim();
  if (!/^127\.0\.0\.1:\d+$/.test(addr)) {
    throw new Error(`Unexpected Prisma database address: ${addr}`);
  }
  const dbUrl = `postgresql://${DB_USER}:${DB_PASS}@${addr}/${dbName}?schema=public`;
  const prismaCli = path.join(
    REPO_ROOT,
    appSubdir,
    'node_modules',
    'prisma',
    'build',
    'index.js',
  );
  const migrateRes = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: path.join(REPO_ROOT, appSubdir),
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: dbUrl },
  });
  if (migrateRes.status !== 0) {
    throw new Error(
      `${appSubdir} prisma migrate deploy failed: ${migrateRes.stderr || migrateRes.stdout}`,
    );
  }
}

async function main() {
  const { reportPath } = parseArgs(process.argv.slice(2));
  const expectedMigrations = countLocalMigrations(
    path.join(REPO_ROOT, 'server', 'prisma', 'migrations'),
  );
  const expectedClearinghouseMigrations = countLocalMigrations(
    path.join(REPO_ROOT, 'clearinghouse-server', 'prisma', 'migrations'),
  );
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-dr-drill-'));

  try {
    runDocker(['info', '--format', '{{.ServerVersion}}']);

    // =========================================================================
    // PART A — SARAYA HIS DATABASE + PII v1/v2 + FINANCIAL LEDGER + OFFSITE CRYPTO
    // =========================================================================
    await startPostgresContainer(SOURCE_CONTAINER, DB_NAME, true);
    deployMigrations(SOURCE_CONTAINER, DB_NAME, 'server');

    const syntheticKeyV1 = 'synthetic_dr_encryption_key_v1_32chars';
    const syntheticKeyV2 = 'synthetic_dr_encryption_key_v2_32chars';
    const syntheticSalt = 'synthetic_dr_encryption_salt_16c';
    const syntheticJwt = 'synthetic_dr_jwt_secret_for_drill_only';
    const offsitePassphrase = 'Synthetic_Offsite_DR_Passphrase_2026_Strong!';

    const derivedKeyV1 = deriveLegacyKey(syntheticKeyV1, syntheticSalt);
    const derivedKeyV2 = deriveV2Key(syntheticKeyV2, syntheticSalt, 'k2');

    const originalNationalIdV1 = '119900445566';
    const originalNationalIdV2 = '219950887766';
    const encryptedNationalIdV1 = encryptPiiV1(originalNationalIdV1, derivedKeyV1);
    const encryptedNationalIdV2 = encryptPiiV2(originalNationalIdV2, derivedKeyV2, 'k2');

    const createdAtIso = new Date().toISOString();
    const auditAction = 'DR_DRILL_SEED_PATIENT';
    const auditEntity = 'Patient';
    const previousHash = 'GENESIS';
    const auditHash = sha256Buffer(
      Buffer.from(`${previousHash}|${auditAction}|${auditEntity}|1||${createdAtIso}`),
    );

    execSql(
      SOURCE_CONTAINER,
      DB_NAME,
      `
      BEGIN;
      INSERT INTO "Hospital" ("id", "code", "name", "updatedAt")
      VALUES (1, 'DR-HOSP-1', 'Synthetic DR Hospital', NOW());

      INSERT INTO "Patient" ("id", "hospitalId", "mrn", "fullName", "nationalId", "updatedAt")
      VALUES
        (1, 1, 'DR-MRN-0001', 'Synthetic DR Patient V1', '${encryptedNationalIdV1}', NOW()),
        (2, 1, 'DR-MRN-0002', 'Synthetic DR Patient V2', '${encryptedNationalIdV2}', NOW());

      INSERT INTO "AuditLog" ("hospitalId", "entityId", "entity", "action", "previousHash", "hash", "createdAt")
      VALUES (1, 1, '${auditEntity}', '${auditAction}', '${previousHash}', '${auditHash}', '${createdAtIso}');

      INSERT INTO "FinancialYear" ("id", "hospitalId", "name", "code", "startDate", "endDate", "status", "isCurrent", "updatedAt")
      VALUES (1, 1, 'FY 2026', 'FY-2026', '2026-01-01T00:00:00Z', '2026-12-31T23:59:59Z', 'OPEN', true, NOW());

      INSERT INTO "FinancialPeriod" ("id", "financialYearId", "periodIndex", "periodCode", "monthStartDate", "monthEndDate", "numberOfDays", "isOpen", "updatedAt")
      VALUES (1, 1, 12, '2026-12', '2026-12-01T00:00:00Z', '2026-12-31T23:59:59Z', 31, true, NOW());

      INSERT INTO "Account" ("id", "hospitalId", "code", "name", "type", "isActive", "updatedAt")
      VALUES
        (1, 1, '101100', 'Main Cash', 'ASSET', true, NOW()),
        (2, 1, '400100', 'Medical Revenue', 'REVENUE', true, NOW());

      INSERT INTO "AccountingEntry" ("id", "hospitalId", "entryDate", "description", "financialYearId", "financialPeriodId", "sourceModule", "updatedAt")
      VALUES (1, 1, '2026-12-13T08:00:00Z', 'Synthetic DR Ledger Balance Entry', 1, 1, 'MANUAL', NOW());

      INSERT INTO "AccountingEntryLine" ("entryId", "accountId", "description", "debit", "credit")
      VALUES
        (1, 1, 'Cash receipt DR drill', '125.750'::numeric(18,3), '0.000'::numeric(18,3)),
        (1, 2, 'Medical revenue DR drill', '0.000'::numeric(18,3), '125.750'::numeric(18,3));
      COMMIT;
      `,
    );

    const srcPatientUploads = path.join(workDir, 'patients');
    fs.mkdirSync(srcPatientUploads);
    const attachmentSrc = path.join(srcPatientUploads, 'clinical-doc-1.txt');
    fs.writeFileSync(
      attachmentSrc,
      'Synthetic DICOM/clinical consent attachment payload for DR drill.\n',
      'utf8',
    );
    const attachmentSha = sha256File(attachmentSrc);

    const bundleDir = path.join(workDir, 'backup-bundle');
    const bundleSecretsDir = path.join(bundleDir, 'secrets');
    fs.mkdirSync(bundleSecretsDir, { recursive: true });

    runDocker(['exec', SOURCE_CONTAINER, 'mkdir', '/uploads/patients']);
    writeContainerFile(SOURCE_CONTAINER, attachmentSrc, '/uploads/patients/clinical-doc-1.txt');
    runBackupScript(SOURCE_CONTAINER, DB_NAME, 'backup.sh');
    const databaseArchive = runDocker([
      'exec',
      SOURCE_CONTAINER,
      'sh',
      '-ec',
      'set -- /backups/saraya_backup_*.sql.gz; test "$#" = 1 && test -f "$1" && basename "$1"',
    ]).stdout.trim();
    const uploadsArchive = databaseArchive
      .replace(/^saraya_backup_/, 'saraya_uploads_')
      .replace(/\.sql\.gz$/, '.tar.gz');
    const archives = [
      databaseArchive,
      `${databaseArchive}.sha256`,
      uploadsArchive,
      `${uploadsArchive}.sha256`,
    ];
    for (const archive of archives) {
      readContainerFile(SOURCE_CONTAINER, `/backups/${archive}`, path.join(bundleDir, archive));
    }

    execSql(
      SOURCE_CONTAINER,
      DB_NAME,
      `INSERT INTO "AuditLog" ("hospitalId", "action") VALUES (1, 'DR_DRILL_AFTER_SNAPSHOT');`,
    );

    const secretsPath = path.join(bundleSecretsDir, 'keys.json');
    fs.writeFileSync(
      secretsPath,
      JSON.stringify(
        {
          ENCRYPTION_KEY_ID: 'k2',
          ENCRYPTION_KEY: syntheticKeyV2,
          ENCRYPTION_SALT: syntheticSalt,
          ENCRYPTION_PREVIOUS_KEYS: [{ id: 'k1', key: syntheticKeyV1, salt: syntheticSalt }],
          JWT_SECRET: syntheticJwt,
          generatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      'utf8',
    );

    const licensePath = path.join(bundleSecretsDir, 'saraya.lic');
    fs.writeFileSync(
      licensePath,
      JSON.stringify({ hospitalCode: 'DR-HOSP-1', mode: 'SYNTHETIC_DR_DRILL' }),
      'utf8',
    );

    const manifest = {
      createdAt: new Date().toISOString(),
      expectedMigrations,
      files: [
        ...archives,
        path.join('secrets', 'keys.json'),
        path.join('secrets', 'saraya.lic'),
      ].map((relativePath) => ({
        relativePath,
        sha256: sha256File(path.join(bundleDir, relativePath)),
      })),
    };
    const manifestPath = path.join(bundleDir, 'manifest.sha256.json');
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    // Encrypt bundle with SROBK1 offsite envelope (AES-256-GCM + scrypt)
    const offsiteTarPath = path.join(workDir, 'saraya_offsite_dr.tar');
    const tarCreate = spawnSync('tar', ['-cf', offsiteTarPath, '-C', bundleDir, '.'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (tarCreate.status !== 0) {
      throw new Error(`Failed creating offsite tar: ${tarCreate.stderr}`);
    }

    const offsiteEncPath = path.join(workDir, 'saraya_offsite_dr.tar.enc');
    process.env.OFFSITE_BACKUP_PASSPHRASE = offsitePassphrase;
    await encryptFile(offsiteTarPath, offsiteEncPath);

    // Negative check 1: Tamper detection on encrypted offsite archive (header/ciphertext + sidecar)
    const tamperedEncPath = path.join(workDir, 'tampered_saraya_offsite_dr.tar.enc');
    fs.copyFileSync(offsiteEncPath, tamperedEncPath);
    const encBytes = fs.readFileSync(tamperedEncPath);
    encBytes[Math.min(40, encBytes.length - 1)] ^= 0xff;
    fs.writeFileSync(tamperedEncPath, encBytes);
    let encryptedTamperRejected = false;
    try {
      await verifyEncryptedFile(tamperedEncPath);
    } catch {
      encryptedTamperRejected = true;
    }
    if (!encryptedTamperRejected) {
      throw new Error('Tampered SROBK1 archive was not rejected');
    }

    // Negative check 2: Wrong offsite passphrase rejection
    process.env.OFFSITE_BACKUP_PASSPHRASE = 'Wrong_Offsite_DR_Passphrase_Should_Fail!';
    let wrongOffsitePassphraseRejected = false;
    try {
      await decryptFile(offsiteEncPath, path.join(workDir, 'should_not_decrypt.tar'));
    } catch {
      wrongOffsitePassphraseRejected = true;
    }
    if (!wrongOffsitePassphraseRejected) {
      throw new Error('Wrong offsite passphrase unexpectedly decrypted archive');
    }
    process.env.OFFSITE_BACKUP_PASSPHRASE = offsitePassphrase;

    // Negative check 3: Corrupted SQL dump inside extracted bundle
    const tamperDir = path.join(workDir, 'tamper-check');
    fs.cpSync(bundleDir, tamperDir, { recursive: true });
    const tamperedDump = path.join(tamperDir, databaseArchive);
    const tamperedBytes = fs.readFileSync(tamperedDump);
    tamperedBytes[0] = tamperedBytes[0] ^ 0xff;
    fs.writeFileSync(tamperedDump, tamperedBytes);

    let tamperDetectionPassed = false;
    try {
      verifyManifest(tamperDir, manifest);
    } catch (err) {
      if (/Checksum mismatch/i.test(err.message)) {
        tamperDetectionPassed = true;
      } else {
        throw err;
      }
    }
    if (!tamperDetectionPassed) {
      throw new Error('Tamper check did not reject corrupted backup');
    }

    // Measure Saraya recovery from clean target container startup + offsite decrypt through full verification
    const sarayaRecoveryStart = performance.now();
    const decryptedTarPath = path.join(workDir, 'restored_offsite.tar');
    const restoredBundleDir = path.join(workDir, 'restored-bundle');
    fs.mkdirSync(restoredBundleDir, { recursive: true });
    await decryptFile(offsiteEncPath, decryptedTarPath);
    const tarExtract = spawnSync('tar', ['-xf', decryptedTarPath, '-C', restoredBundleDir], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (tarExtract.status !== 0) {
      throw new Error(`Failed extracting decrypted offsite tar: ${tarExtract.stderr}`);
    }
    verifyManifest(
      restoredBundleDir,
      JSON.parse(fs.readFileSync(path.join(restoredBundleDir, 'manifest.sha256.json'), 'utf8')),
    );

    await startPostgresContainer(TARGET_CONTAINER, DB_NAME, false);
    for (const archive of archives) {
      writeContainerFile(
        TARGET_CONTAINER,
        path.join(restoredBundleDir, archive),
        `/backups/${archive}`,
      );
    }
    runDocker(['exec', TARGET_CONTAINER, 'chown', '-R', '1000:1000', '/backups']);
    runBackupScript(TARGET_CONTAINER, DB_NAME, 'restore.sh', `/backups/${databaseArchive}`);
    runDocker([
      'exec',
      TARGET_CONTAINER,
      'gosu',
      '1000:1000',
      'tar',
      '-xzf',
      `/backups/${uploadsArchive}`,
      '-C',
      '/uploads',
    ]);

    const appliedMigrations = Number(
      execSql(
        TARGET_CONTAINER,
        DB_NAME,
        `SELECT COUNT(*) FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL;`,
      ),
    );
    if (appliedMigrations !== expectedMigrations) {
      throw new Error(
        `Saraya migration count mismatch after restore: expected ${expectedMigrations}, got ${appliedMigrations}`,
      );
    }

    const restoredKeys = JSON.parse(
      fs.readFileSync(path.join(restoredBundleDir, 'secrets', 'keys.json'), 'utf8'),
    );
    const keyResolver = (keyId, version) => {
      if (version === 'v1' || keyId === 'k1') {
        const prev = restoredKeys.ENCRYPTION_PREVIOUS_KEYS.find((k) => k.id === 'k1');
        return deriveLegacyKey(prev.key, prev.salt);
      }
      return deriveV2Key(restoredKeys.ENCRYPTION_KEY, restoredKeys.ENCRYPTION_SALT, keyId);
    };

    const encV1 = execSql(
      TARGET_CONTAINER,
      DB_NAME,
      `SELECT "nationalId" FROM "Patient" WHERE "mrn" = 'DR-MRN-0001';`,
    );
    const encV2 = execSql(
      TARGET_CONTAINER,
      DB_NAME,
      `SELECT "nationalId" FROM "Patient" WHERE "mrn" = 'DR-MRN-0002';`,
    );
    const decryptedV1 = decryptPii(encV1, keyResolver);
    const decryptedV2 = decryptPii(encV2, keyResolver);
    if (decryptedV1 !== originalNationalIdV1 || decryptedV2 !== originalNationalIdV2) {
      throw new Error('Decrypted v1/v2 patient PII did not match original plaintext');
    }

    let wrongKeyRejected = false;
    try {
      decryptPii(encV2, (_kid) =>
        deriveV2Key('wrong_dr_key_for_negative_check_32c', restoredKeys.ENCRYPTION_SALT, 'k2'),
      );
    } catch {
      wrongKeyRejected = true;
    }
    if (!wrongKeyRejected) {
      throw new Error('Wrong encryption key unexpectedly decrypted v2 PII');
    }

    const restoredAuditHash = execSql(
      TARGET_CONTAINER,
      DB_NAME,
      `SELECT "hash" FROM "AuditLog" WHERE "action" = '${auditAction}' LIMIT 1;`,
    );
    if (restoredAuditHash !== auditHash) {
      throw new Error(`AuditLog hash mismatch: expected ${auditHash}, got ${restoredAuditHash}`);
    }

    const trialBalance = execSql(
      TARGET_CONTAINER,
      DB_NAME,
      `SELECT COALESCE(SUM("debit"), 0)::numeric(18,3)::text || '|' || COALESCE(SUM("credit"), 0)::numeric(18,3)::text || '|' || (COALESCE(SUM("debit"), 0) - COALESCE(SUM("credit"), 0))::numeric(18,3)::text FROM "AccountingEntryLine";`,
    );
    if (trialBalance !== '125.750|125.750|0.000') {
      throw new Error(`Financial trial balance mismatch after restore: ${trialBalance}`);
    }

    const restoredAttachmentSha = runDocker([
      'exec',
      TARGET_CONTAINER,
      'gosu',
      '1000:1000',
      'sha256sum',
      '/uploads/patients/clinical-doc-1.txt',
    ])
      .stdout.trim()
      .split(/\s+/)[0];
    if (restoredAttachmentSha !== attachmentSha) {
      throw new Error('Restored attachment SHA-256 mismatch');
    }

    const postSnapshotAuditCount = execSql(
      TARGET_CONTAINER,
      DB_NAME,
      `SELECT COUNT(*) FROM "AuditLog" WHERE "action" = 'DR_DRILL_AFTER_SNAPSHOT';`,
    );
    if (postSnapshotAuditCount !== '0') {
      throw new Error('A transaction committed after the backup appeared in the restored snapshot');
    }
    const measuredSarayaRecoveryMs = Math.round(performance.now() - sarayaRecoveryStart);

    // =========================================================================
    // PART B — NATIONAL CLEARINGHOUSE (NCHIC) DATABASE RESTORE VERIFICATION
    // =========================================================================
    await startPostgresContainer(CLH_SOURCE_CONTAINER, CLH_DB_NAME, true);
    deployMigrations(CLH_SOURCE_CONTAINER, CLH_DB_NAME, 'clearinghouse-server');

    execSql(
      CLH_SOURCE_CONTAINER,
      CLH_DB_NAME,
      `
      INSERT INTO "ProviderOrganization" ("code", "nameAr", "nameEn", "hisVendor", "licenseNumber", "isActive", "updatedAt")
      VALUES ('DR-PROV-1', 'مستشفى بروفة التعافي', 'DR Drill Hospital', 'SARAYA_ERP', 'LIC-DR-001', true, NOW());

      INSERT INTO "PayerOrganization" ("code", "nameAr", "nameEn", "payerType", "licenseNumber", "isActive", "updatedAt")
      VALUES ('DR-PAYER-1', 'ضامن بروفة التعافي', 'DR Drill Payer', 'PRIVATE_INSURER', 'PAY-DR-001', true, NOW());
      `,
    );

    runBackupScript(CLH_SOURCE_CONTAINER, CLH_DB_NAME, 'backup.sh');
    const clhArchive = runDocker([
      'exec',
      CLH_SOURCE_CONTAINER,
      'sh',
      '-ec',
      'set -- /backups/saraya_backup_*.sql.gz; test "$#" = 1 && test -f "$1" && basename "$1"',
    ]).stdout.trim();
    const clhBundleDir = path.join(workDir, 'clh-bundle');
    fs.mkdirSync(clhBundleDir, { recursive: true });
    for (const f of [clhArchive, `${clhArchive}.sha256`]) {
      readContainerFile(CLH_SOURCE_CONTAINER, `/backups/${f}`, path.join(clhBundleDir, f));
    }

    execSql(
      CLH_SOURCE_CONTAINER,
      CLH_DB_NAME,
      `
      INSERT INTO "ProviderOrganization" ("code", "nameAr", "nameEn", "hisVendor", "licenseNumber", "isActive", "updatedAt")
      VALUES ('DR-PROV-AFTER', 'منشأة بعد اللقطة', 'Post Snapshot Provider', 'EXTERNAL_HIS', 'LIC-DR-AFTER', true, NOW());
      `,
    );

    const clhRecoveryStart = performance.now();
    await startPostgresContainer(CLH_TARGET_CONTAINER, CLH_DB_NAME, false);
    for (const f of [clhArchive, `${clhArchive}.sha256`]) {
      writeContainerFile(CLH_TARGET_CONTAINER, path.join(clhBundleDir, f), `/backups/${f}`);
    }
    runDocker(['exec', CLH_TARGET_CONTAINER, 'chown', '-R', '1000:1000', '/backups']);
    runBackupScript(CLH_TARGET_CONTAINER, CLH_DB_NAME, 'restore.sh', `/backups/${clhArchive}`);

    const appliedClearinghouseMigrations = Number(
      execSql(
        CLH_TARGET_CONTAINER,
        CLH_DB_NAME,
        `SELECT COUNT(*) FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL;`,
      ),
    );
    if (appliedClearinghouseMigrations !== expectedClearinghouseMigrations) {
      throw new Error(
        `Clearinghouse migration count mismatch: expected ${expectedClearinghouseMigrations}, got ${appliedClearinghouseMigrations}`,
      );
    }

    const clhCounts = execSql(
      CLH_TARGET_CONTAINER,
      CLH_DB_NAME,
      `SELECT (SELECT COUNT(*) FROM "ProviderOrganization") || '|' || (SELECT COUNT(*) FROM "PayerOrganization") || '|' || (SELECT COUNT(*) FROM "ProviderOrganization" WHERE "code" = 'DR-PROV-AFTER');`,
    );
    if (clhCounts !== '1|1|0') {
      throw new Error(`Unexpected Clearinghouse restored data counts: ${clhCounts}`);
    }
    const measuredClearinghouseRecoveryMs = Math.round(performance.now() - clhRecoveryStart);
    const totalRecoveryMs = measuredSarayaRecoveryMs + measuredClearinghouseRecoveryMs;

    const report = {
      status: 'PASSED',
      executedAt: new Date().toISOString(),
      measuredSarayaRecoveryMs,
      measuredClearinghouseRecoveryMs,
      totalRecoveryMs,
      rtoTargetMs: 900000,
      rtoCompliant: totalRecoveryMs < 900000,
      measuredRecoveryScope:
        'SROBK1 offsite decryption + clean PostgreSQL startup + full schema/data/uploads restore + verification across both Saraya HIS and Clearinghouse NCHIC',
      saraya: {
        appliedMigrations,
        expectedMigrations,
        piiV1DecryptMatched: decryptedV1 === originalNationalIdV1,
        piiV2DecryptMatched: decryptedV2 === originalNationalIdV2,
        wrongKeyRejected,
        auditHashMatched: restoredAuditHash === auditHash,
        preSnapshotAuditRecovered: true,
        postSnapshotAuditExcluded: true,
        financialTrialBalance: trialBalance,
        attachmentChecksumMatched: restoredAttachmentSha === attachmentSha,
      },
      clearinghouse: {
        appliedMigrations: appliedClearinghouseMigrations,
        expectedMigrations: expectedClearinghouseMigrations,
        providerAndPayerRecovered: true,
        postSnapshotExcluded: true,
      },
      securityChecks: {
        srobk1TamperRejected: encryptedTamperRejected,
        srobk1WrongPassphraseRejected: wrongOffsitePassphraseRejected,
        manifestTamperRejected: tamperDetectionPassed,
      },
      limitations: [
        'Measured on synthetic clean Docker containers; real multi-GB hospital database & Orthanc volume sizes determine site cutover RTO.',
        'PITR/WAL RPO and Alertmanager webhook delivery are exercised in scripts/dr-pitr-and-alerting-drill.cjs.',
      ],
    };

    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    delete process.env.OFFSITE_BACKUP_PASSPHRASE;
    if (containers.length) runDocker(['rm', '-f', ...containers], { allowFailure: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ DR Drill failed:', err.message);
  process.exit(1);
});
