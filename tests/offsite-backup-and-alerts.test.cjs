'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');

const {
  encryptFile,
  decryptFile,
  verifyEncryptedFile,
  computeFileSha256,
} = require('../scripts/offsite-backup-crypto.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const SYNC_SCRIPT = path.join(REPO_ROOT, 'scripts', 'offsite-backup-sync.sh');
const RESTORE_SCRIPT = path.join(
  REPO_ROOT,
  'scripts',
  'offsite-backup-restore.sh',
);
const RENDER_ALERTMANAGER_SCRIPT = path.join(
  REPO_ROOT,
  'scripts',
  'render-alertmanager-config.sh',
);

const VALID_PASSPHRASE = 'Synthetic-Offsite-Key-2026-12-06-Strong!';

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
  if (process.platform !== 'win32') {
    return targetPath;
  }
  return targetPath
    .replace(/\\/g, '/')
    .replace(/^([A-Za-z]):\//, (_m, drive) => `/${drive.toLowerCase()}/`);
}

function createUstarTar(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, 'utf8');
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    header.write(
      Math.floor(Date.now() / 1000)
        .toString(8)
        .padStart(11, '0') + '\0',
      136,
      12,
      'ascii',
    );
    header.fill(0x20, 148, 156); // checksum placeholder spaces
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i];
    }
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');

    blocks.push(header);
    if (data.length > 0) {
      blocks.push(data);
      const remainder = data.length % 512;
      if (remainder !== 0) {
        blocks.push(Buffer.alloc(512 - remainder, 0));
      }
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

test('offsite-backup-crypto encrypts, verifies, and decrypts cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-roundtrip-'));
  const prevPassphrase = process.env.OFFSITE_BACKUP_PASSPHRASE;
  process.env.OFFSITE_BACKUP_PASSPHRASE = VALID_PASSPHRASE;

  try {
    const plainPath = path.join(tmpDir, 'payload.tar');
    const encPath = path.join(tmpDir, 'saraya_offsite_2026-12-06_01-00-00.tar.enc');
    const decryptedPath = path.join(tmpDir, 'decrypted.tar');
    const sample = crypto.randomBytes(64 * 1024 + 137);
    fs.writeFileSync(plainPath, sample);

    const encResult = await encryptFile(plainPath, encPath);
    assert.ok(fs.existsSync(encPath));
    assert.ok(fs.existsSync(encResult.shaPath));
    assert.match(encResult.sha256, /^[0-9a-f]{64}$/);

    const verifyRes = await verifyEncryptedFile(encPath);
    assert.equal(verifyRes.verified, true);

    await decryptFile(encPath, decryptedPath);
    assert.equal(fs.readFileSync(decryptedPath).equals(sample), true);
  } finally {
    if (prevPassphrase === undefined) delete process.env.OFFSITE_BACKUP_PASSPHRASE;
    else process.env.OFFSITE_BACKUP_PASSPHRASE = prevPassphrase;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('offsite-backup-crypto fails closed on ciphertext tamper, tag tamper, AAD rename, wrong or short passphrase', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-tamper-'));
  const prevPassphrase = process.env.OFFSITE_BACKUP_PASSPHRASE;

  try {
    process.env.OFFSITE_BACKUP_PASSPHRASE = 'short';
    await assert.rejects(
      encryptFile(path.join(tmpDir, 'missing.bin'), path.join(tmpDir, 'out.enc')),
    );

    const plainPath = path.join(tmpDir, 'plain.bin');
    const plainBytes = Buffer.from('Synthetic PHI Financial Snapshot 123.456 LYD', 'utf8');
    fs.writeFileSync(plainPath, plainBytes);
    await assert.rejects(
      encryptFile(plainPath, path.join(tmpDir, 'short.enc')),
      /at least 24 characters/,
    );

    process.env.OFFSITE_BACKUP_PASSPHRASE = VALID_PASSPHRASE;
    const encPath = path.join(tmpDir, 'saraya_offsite_stampA.tar.enc');
    await encryptFile(plainPath, encPath);

    // 1) Wrong passphrase
    process.env.OFFSITE_BACKUP_PASSPHRASE = 'Wrong-Passphrase-2026-Completely-Different!';
    const failedOut = path.join(tmpDir, 'should-not-exist.bin');
    await assert.rejects(decryptFile(encPath, failedOut));
    assert.equal(fs.existsSync(failedOut), false);

    // 2) Rename swap breaks AAD even when .sha256 sidecar is regenerated/absent
    process.env.OFFSITE_BACKUP_PASSPHRASE = VALID_PASSPHRASE;
    const renamedEnc = path.join(tmpDir, 'saraya_offsite_stampB.tar.enc');
    fs.copyFileSync(encPath, renamedEnc);
    await assert.rejects(verifyEncryptedFile(renamedEnc));

    // 3) 1-byte ciphertext flip (remove .sha256 so GCM auth itself rejects)
    const cipherTamperPath = path.join(tmpDir, 'saraya_offsite_cipher.tar.enc');
    const bufCipher = Buffer.from(fs.readFileSync(encPath));
    // Re-encrypt directly with target filename so AAD matches
    await encryptFile(plainPath, cipherTamperPath);
    fs.unlinkSync(`${cipherTamperPath}.sha256`);
    const tamperedCipher = Buffer.from(fs.readFileSync(cipherTamperPath));
    tamperedCipher[40] ^= 0x01;
    fs.writeFileSync(cipherTamperPath, tamperedCipher);
    await assert.rejects(decryptFile(cipherTamperPath, failedOut));
    assert.equal(fs.existsSync(failedOut), false);

    // 4) 1-byte GCM tag flip (last byte)
    const tagTamperPath = path.join(tmpDir, 'saraya_offsite_tag.tar.enc');
    await encryptFile(plainPath, tagTamperPath);
    fs.unlinkSync(`${tagTamperPath}.sha256`);
    const tamperedTag = Buffer.from(fs.readFileSync(tagTamperPath));
    tamperedTag[tamperedTag.length - 1] ^= 0xff;
    fs.writeFileSync(tagTamperPath, tamperedTag);
    await assert.rejects(verifyEncryptedFile(tagTamperPath));
  } finally {
    if (prevPassphrase === undefined) delete process.env.OFFSITE_BACKUP_PASSPHRASE;
    else process.env.OFFSITE_BACKUP_PASSPHRASE = prevPassphrase;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('offsite-backup-sync.sh and offsite-backup-restore.sh complete local encrypted round-trip', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-e2e-'));
  const backupDir = path.join(tmpDir, 'backups');
  const offsiteDir = path.join(tmpDir, 'offsite');
  const restoredDir = path.join(tmpDir, 'restored');
  fs.mkdirSync(backupDir, { recursive: true });

  const stamp = '2026-12-06_02-15-00';
  const dbName = `saraya_backup_${stamp}.sql.gz`;
  const uploadsName = `saraya_uploads_${stamp}.tar.gz`;
  const dbPath = path.join(backupDir, dbName);
  const uploadsPath = path.join(backupDir, uploadsName);

  try {
    const dbGzip = zlib.gzipSync(Buffer.from('-- synthetic custom dump payload\n', 'utf8'));
    fs.writeFileSync(dbPath, dbGzip);
    const dbSha = await computeFileSha256(dbPath);
    fs.writeFileSync(`${dbPath}.sha256`, `${dbSha}  ${dbName}\n`, 'utf8');

    const uploadsTarGz = zlib.gzipSync(
      createUstarTar([
        { name: 'attachment-proof.txt', content: 'Synthetic encrypted clinical attachment' },
      ]),
    );
    fs.writeFileSync(uploadsPath, uploadsTarGz);
    const uploadsSha = await computeFileSha256(uploadsPath);
    fs.writeFileSync(`${uploadsPath}.sha256`, `${uploadsSha}  ${uploadsName}\n`, 'utf8');

    const bashExe = resolveBashExecutable();
    const baseEnv = {
      ...process.env,
      OFFSITE_TRANSPORT: 'local',
      OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
      BACKUP_DIR: toPosixPath(backupDir),
      OFFSITE_LOCAL_DIR: toPosixPath(offsiteDir),
    };

    const syncOut = execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
      env: baseEnv,
      encoding: 'utf8',
    });
    assert.match(syncOut, /OFFSITE_SYNC_OK/);

    const receiptPath = path.join(backupDir, 'last-offsite-sync.json');
    assert.ok(fs.existsSync(receiptPath));
    const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(receipt.status, 'ok');
    assert.equal(receipt.stamp, stamp);
    assert.equal(receipt.includesUploads, true);
    assert.equal(receipt.transport, 'local');

    const fakeBinDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const fakePgRestore = path.join(fakeBinDir, 'pg_restore');
    const pgRestoreMarker = path.join(tmpDir, 'pg_restore.called');
    fs.writeFileSync(
      fakePgRestore,
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'if [[ "${1:-}" != "--file=/dev/null" ]]; then',
        '  echo "unexpected pg_restore args: $*" >&2',
        '  exit 2',
        'fi',
        'PAYLOAD="$(cat)"',
        'if [[ "$PAYLOAD" != "-- synthetic custom dump payload" ]]; then',
        '  echo "unexpected pg_restore payload: $PAYLOAD" >&2',
        '  exit 3',
        'fi',
        `printf 'ok\\n' > "${toPosixPath(pgRestoreMarker)}"`,
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const restoreOut = execFileSync(bashExe, [toPosixPath(RESTORE_SCRIPT)], {
      env: {
        ...baseEnv,
        PATH: `${toPosixPath(fakeBinDir)}:${process.env.PATH || ''}`,
        BACKUP_STAMP: stamp,
        RESTORE_OUTPUT_DIR: toPosixPath(restoredDir),
      },
      encoding: 'utf8',
    });
    assert.match(restoreOut, /OFFSITE_RESTORE_VERIFIED/);
    assert.equal(fs.existsSync(pgRestoreMarker), true);
    assert.equal(fs.readFileSync(path.join(restoredDir, dbName)).equals(dbGzip), true);
    assert.equal(fs.readFileSync(path.join(restoredDir, uploadsName)).equals(uploadsTarGz), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('render-alertmanager-config.sh fails closed without channels and renders Telegram & Webhook configs', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-am-render-'));
  const bashExe = resolveBashExecutable();

  try {
    const emptyOut = path.join(tmpDir, 'empty.yml');
    assert.throws(() =>
      execFileSync(bashExe, [toPosixPath(RENDER_ALERTMANAGER_SCRIPT)], {
        env: {
          ...process.env,
          OUTPUT_PATH: toPosixPath(emptyOut),
          ALERT_TELEGRAM_BOT_TOKEN: '',
          ALERT_TELEGRAM_CHAT_ID: '',
          ALERT_WEBHOOK_URL: '',
          ALERT_EMAIL_TO: '',
          ALERT_EMAIL_FROM: '',
          ALERT_SMTP_SMARTHOST: '',
        },
        encoding: 'utf8',
      }),
    );

    const tgOut = path.join(tmpDir, 'telegram.yml');
    const tgLog = execFileSync(
      bashExe,
      [toPosixPath(RENDER_ALERTMANAGER_SCRIPT)],
      {
        env: {
          ...process.env,
          OUTPUT_PATH: toPosixPath(tgOut),
          ALERT_TELEGRAM_BOT_TOKEN: '123456:synthetic-bot-token',
          ALERT_TELEGRAM_CHAT_ID: '-100123456789',
          ALERT_WEBHOOK_URL: 'https://ops-relay.internal/alerts',
          ALERT_EMAIL_TO: '',
          ALERT_EMAIL_FROM: '',
          ALERT_SMTP_SMARTHOST: '',
        },
        encoding: 'utf8',
      },
    );
    assert.match(tgLog, /telegram=true webhook=true email=false/);
    const yml = fs.readFileSync(tgOut, 'utf8');
    assert.match(yml, /telegram_configs:/);
    assert.match(yml, /chat_id: -100123456789/);
    assert.match(yml, /webhook_configs:/);
    assert.match(yml, /send_resolved: true/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('offsite-backup-sync.sh preserves lastSuccessTimestamp on subsequent upload failure', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-fail-'));
  const backupDir = path.join(tmpDir, 'backups');
  const offsiteDir = path.join(tmpDir, 'offsite');
  const badBinDir = path.join(tmpDir, 'badbin');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(badBinDir, { recursive: true });

  // Fake rclone binary that always exits non-zero to simulate remote upload outage
  const fakeRclone = path.join(badBinDir, 'rclone');
  fs.writeFileSync(fakeRclone, '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });

  const stamp = '2026-12-24_03-00-00';
  const dbName = `saraya_backup_${stamp}.sql.gz`;
  const dbPath = path.join(backupDir, dbName);

  try {
    fs.writeFileSync(dbPath, zlib.gzipSync(Buffer.from('-- dump\n', 'utf8')));
    const dbSha = await computeFileSha256(dbPath);
    fs.writeFileSync(`${dbPath}.sha256`, `${dbSha}  ${dbName}\n`, 'utf8');

    const bashExe = resolveBashExecutable();
    // 1) Successful local sync records lastSuccessTimestamp
    execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
      env: {
        ...process.env,
        OFFSITE_TRANSPORT: 'local',
        OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
        BACKUP_DIR: toPosixPath(backupDir),
        OFFSITE_LOCAL_DIR: toPosixPath(offsiteDir),
      },
      encoding: 'utf8',
    });

    const receiptPath = path.join(backupDir, 'last-offsite-sync.json');
    const firstReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(firstReceipt.status, 'ok');
    assert.ok(firstReceipt.lastSuccessTimestamp);

    // 2) Failed rclone sync sets status='error' while preserving prior lastSuccessTimestamp
    assert.throws(() =>
      execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
        env: {
          ...process.env,
          PATH: `${toPosixPath(badBinDir)}:${process.env.PATH || ''}`,
          OFFSITE_TRANSPORT: 'rclone',
          OFFSITE_RCLONE_REMOTE: 'r2:saraya-test',
          OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
          BACKUP_DIR: toPosixPath(backupDir),
        },
        encoding: 'utf8',
      }),
    );

    const secondReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(secondReceipt.status, 'error');
    assert.equal(secondReceipt.lastSuccessTimestamp, firstReceipt.lastSuccessTimestamp);
    assert.match(secondReceipt.errorMessage, /failed/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('setup-oncall-alerts.sh --validate-only stages files and renders alertmanager config', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-setup-alerts-'));
  const alertsDir = path.join(tmpDir, 'saraya-alerts');
  const setupScript = path.join(REPO_ROOT, 'scripts', 'setup-oncall-alerts.sh');
  const bashExe = resolveBashExecutable();

  try {
    const out = execFileSync(
      bashExe,
      [toPosixPath(setupScript), '--alerts-dir', toPosixPath(alertsDir), '--validate-only'],
      {
        env: {
          ...process.env,
          SKIP_DOCKER_VALIDATE: 'true',
          ALERT_TELEGRAM_BOT_TOKEN: '987654:synthetic-setup-token',
          ALERT_TELEGRAM_CHAT_ID: '-100987654321',
          ALERT_WEBHOOK_URL: '',
          ALERT_EMAIL_TO: '',
          ALERT_EMAIL_FROM: '',
          ALERT_SMTP_SMARTHOST: '',
        },
        encoding: 'utf8',
      },
    );

    assert.match(out, /ONCALL_ALERTS_VALIDATED/);
    assert.ok(fs.existsSync(path.join(alertsDir, 'docker-compose.alerts.vps.yml')));
    assert.ok(fs.existsSync(path.join(alertsDir, 'monitoring', 'prometheus.vps.yml')));
    assert.ok(fs.existsSync(path.join(alertsDir, 'monitoring', 'alert.rules.yml')));
    const generated = fs.readFileSync(path.join(alertsDir, 'alertmanager.generated.yml'), 'utf8');
    assert.match(generated, /telegram_configs:/);
    assert.match(generated, /chat_id: -100987654321/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('offsite-backup-sync.sh supports dual-target local mirror and preserves mirror on remote outage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-dual-'));
  const backupDir = path.join(tmpDir, 'backups');
  const mirrorDir = path.join(tmpDir, 'nas-mirror');
  const remoteDir = path.join(tmpDir, 'remote');
  const badBinDir = path.join(tmpDir, 'badbin');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(badBinDir, { recursive: true });

  const fakeRclone = path.join(badBinDir, 'rclone');
  fs.writeFileSync(fakeRclone, '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });

  const stamp = '2026-12-29_19-00-00';
  const dbName = `saraya_backup_${stamp}.sql.gz`;
  const dbPath = path.join(backupDir, dbName);

  try {
    fs.writeFileSync(dbPath, zlib.gzipSync(Buffer.from('-- dual target dump\n', 'utf8')));
    const dbSha = await computeFileSha256(dbPath);
    fs.writeFileSync(`${dbPath}.sha256`, `${dbSha}  ${dbName}\n`, 'utf8');

    const bashExe = resolveBashExecutable();
    // 1) Both local mirror and remote target succeed
    const okOut = execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
      env: {
        ...process.env,
        OFFSITE_TRANSPORT: 'local',
        OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
        BACKUP_DIR: toPosixPath(backupDir),
        LOCAL_MIRROR_DIR: toPosixPath(mirrorDir),
        OFFSITE_LOCAL_DIR: toPosixPath(remoteDir),
      },
      encoding: 'utf8',
    });
    assert.match(okOut, /OFFSITE_SYNC_OK/);
    assert.match(okOut, /localMirror=ok/);

    const encName = `saraya_offsite_${stamp}.tar.enc`;
    assert.ok(fs.existsSync(path.join(mirrorDir, encName)));
    assert.ok(fs.existsSync(path.join(remoteDir, encName)));

    const receiptPath = path.join(backupDir, 'last-offsite-sync.json');
    const okReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(okReceipt.status, 'ok');
    assert.equal(okReceipt.localMirrorStatus, 'ok');
    assert.equal(okReceipt.remoteStatus, 'ok');

    // 2) Remote fails while local mirror succeeds -> mirror still updated, receipt reports partial failure
    assert.throws(() =>
      execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
        env: {
          ...process.env,
          PATH: `${toPosixPath(badBinDir)}:${process.env.PATH || ''}`,
          OFFSITE_TRANSPORT: 'rclone',
          OFFSITE_RCLONE_REMOTE: 'r2:saraya-dr',
          OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
          BACKUP_DIR: toPosixPath(backupDir),
          LOCAL_MIRROR_DIR: toPosixPath(mirrorDir),
        },
        encoding: 'utf8',
      }),
    );

    const partialReceipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
    assert.equal(partialReceipt.status, 'error');
    assert.equal(partialReceipt.localMirrorStatus, 'ok');
    assert.equal(partialReceipt.remoteStatus, 'error');
    assert.equal(partialReceipt.lastSuccessTimestamp, okReceipt.lastSuccessTimestamp);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('offsite-backup-sync.sh fails closed when rclone copyto fails even if lsf exits 0 empty', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-obk-copyfail-'));
  const backupDir = path.join(tmpDir, 'backups');
  const mirrorDir = path.join(tmpDir, 'mirror');
  const fakeBinDir = path.join(tmpDir, 'fakebin');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(mirrorDir, { recursive: true });
  fs.mkdirSync(fakeBinDir, { recursive: true });

  const bashExe = resolveBashExecutable();
  try {
    const stamp = '2026-12-30_00-10-00';
    const dbName = `saraya_backup_${stamp}.sql.gz`;
    const dbGzip = zlib.gzipSync(Buffer.from('-- synthetic db\n'));
    fs.writeFileSync(path.join(backupDir, dbName), dbGzip);
    const dbSha = crypto.createHash('sha256').update(dbGzip).digest('hex');
    fs.writeFileSync(path.join(backupDir, `${dbName}.sha256`), `${dbSha}  ${dbName}\n`);

    // Simulate rclone copyto returning 403 while subsequent lsf exits 0 with empty stdout.
    const fakeRclone = path.join(fakeBinDir, 'rclone');
    fs.writeFileSync(
      fakeRclone,
      '#!/usr/bin/env bash\nif [[ "${1:-}" == "copyto" ]]; then echo "Forbidden (403)" >&2; exit 1; fi\nexit 0\n',
      { mode: 0o755 },
    );

    assert.throws(() =>
      execFileSync(bashExe, [toPosixPath(SYNC_SCRIPT)], {
        env: {
          ...process.env,
          PATH: `${toPosixPath(fakeBinDir)}:${process.env.PATH || ''}`,
          OFFSITE_TRANSPORT: 'rclone',
          OFFSITE_RCLONE_REMOTE: 'drvault:saraya-dr-demo',
          OFFSITE_BACKUP_PASSPHRASE: VALID_PASSPHRASE,
          BACKUP_DIR: toPosixPath(backupDir),
          LOCAL_MIRROR_DIR: toPosixPath(mirrorDir),
        },
        encoding: 'utf8',
      }),
    );

    const receipt = JSON.parse(fs.readFileSync(path.join(backupDir, 'last-offsite-sync.json'), 'utf8'));
    assert.equal(receipt.status, 'error');
    assert.equal(receipt.localMirrorStatus, 'ok');
    assert.equal(receipt.remoteStatus, 'error');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Saraya Managed DR Vault compose and tenant provisioning script enforce WORM and immutable IAM', () => {
  const composeText = fs.readFileSync(path.join(REPO_ROOT, 'docker-compose.dr-vault.yml'), 'utf8');
  assert.match(composeText, /127\.0\.0\.1:9000:9000/);
  assert.match(composeText, /127\.0\.0\.1:9001:9001/);
  assert.match(composeText, /DR_VAULT_ROOT_USER:\?/);
  assert.match(composeText, /DR_VAULT_ROOT_PASSWORD:\?/);
  assert.match(composeText, /pgsty\/minio:RELEASE\./);

  const provisionText = fs.readFileSync(
    path.join(REPO_ROOT, 'scripts', 'provision-dr-vault-tenant.sh'),
    'utf8',
  );
  assert.match(provisionText, /mc mb --with-lock/);
  assert.match(provisionText, /mc retention set --default/);
  assert.match(provisionText, /mc quota set/);
  assert.match(provisionText, /"s3:PutObject"/);
  assert.match(provisionText, /"s3:GetObject"/);
  assert.doesNotMatch(provisionText, /"Action":\s*\[[^\]]*"s3:DeleteObject"/);
  assert.doesNotMatch(provisionText, /"Action":\s*\[[^\]]*"s3:DeleteObjectVersion"/);
  assert.doesNotMatch(provisionText, /"Action":\s*\[[^\]]*"s3:DeleteBucket"/);
  assert.doesNotMatch(provisionText, /"Action":\s*\[[^\]]*"s3:PutObjectRetention"/);
  assert.doesNotMatch(provisionText, /"Action":\s*\[[^\]]*"s3:BypassGovernanceRetention"/);
});
