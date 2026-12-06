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

    const restoreOut = execFileSync(bashExe, [toPosixPath(RESTORE_SCRIPT)], {
      env: {
        ...baseEnv,
        BACKUP_STAMP: stamp,
        RESTORE_OUTPUT_DIR: toPosixPath(restoredDir),
      },
      encoding: 'utf8',
    });
    assert.match(restoreOut, /OFFSITE_RESTORE_VERIFIED/);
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
