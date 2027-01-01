#!/usr/bin/env node
/**
 * Saraya Enterprise ERP — Phase 5 Release Candidate Full-Stack DR Drill (OPS09)
 *
 * Executes an isolated, non-destructive disaster-recovery drill across all stateful
 * production layers using ephemeral Docker containers (--label saraya.purpose=dr-drill):
 *   1. PostgreSQL 15 + Uploads + Encrypted PII + AuditLog chain (via dr-full-restore-drill.cjs)
 *   2. Orthanc PACS (orthancteam/orthanc) DICOM Part-10 export -> fresh host restore -> DICOMweb check
 *   3. HashiCorp Vault (hashicorp/vault:1.15) KV-v2 key recovery -> AES-256-GCM decrypt & tamper check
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

const REPO_ROOT = path.resolve(__dirname, '..');
const RUN_ID = randomBytes(5).toString('hex');
const CREATED_CONTAINERS = [];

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
  const res = spawnSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!opts.allowFailure && res.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed: ${res.stderr || res.error?.message || res.status}`,
    );
  }
  return res;
}

function removeContainer(nameOrId) {
  spawnSync('docker', ['rm', '-f', nameOrId], {
    stdio: 'ignore',
    windowsHide: true,
  });
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function padEvenAscii(str, padChar = ' ') {
  return str.length % 2 === 0 ? str : `${str}${padChar}`;
}

function dicomTagExplicit(group, element, vr, valueBuf) {
  const longVrs = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN']);
  const tagBuf = Buffer.alloc(4);
  tagBuf.writeUInt16LE(group, 0);
  tagBuf.writeUInt16LE(element, 2);

  if (longVrs.has(vr)) {
    const hdr = Buffer.alloc(8);
    hdr.write(vr, 0, 2, 'ascii');
    hdr.writeUInt16LE(0, 2);
    hdr.writeUInt32LE(valueBuf.length, 4);
    return Buffer.concat([tagBuf, hdr, valueBuf]);
  }

  const hdr = Buffer.alloc(4);
  hdr.write(vr, 0, 2, 'ascii');
  hdr.writeUInt16LE(valueBuf.length, 2);
  return Buffer.concat([tagBuf, hdr, valueBuf]);
}

function dicomUi(group, element, uid) {
  return dicomTagExplicit(group, element, 'UI', Buffer.from(padEvenAscii(uid, '\0'), 'ascii'));
}

function dicomStr(group, element, vr, text) {
  return dicomTagExplicit(group, element, vr, Buffer.from(padEvenAscii(text, ' '), 'ascii'));
}

function dicomUs(group, element, val) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(val, 0);
  return dicomTagExplicit(group, element, 'US', b);
}

function buildSyntheticDicomPart10() {
  const sopClassUid = '1.2.840.10008.5.1.4.1.1.7';
  const sopInstanceUid = `1.2.826.0.1.3680043.10.543.1001`;
  const studyUid = `1.2.826.0.1.3680043.10.543.1`;
  const seriesUid = `1.2.826.0.1.3680043.10.543.2`;

  const preamble = Buffer.alloc(128, 0);
  const magic = Buffer.from('DICM', 'ascii');

  const metaBody = Buffer.concat([
    dicomUi(0x0002, 0x0002, sopClassUid),
    dicomUi(0x0002, 0x0003, sopInstanceUid),
    dicomUi(0x0002, 0x0010, '1.2.840.10008.1.2.1'),
  ]);
  const groupLenBuf = Buffer.alloc(4);
  groupLenBuf.writeUInt32LE(metaBody.length, 0);
  const metaGroupLen = dicomTagExplicit(0x0002, 0x0000, 'UL', groupLenBuf);

  const pixels = Buffer.from([
    10, 20, 30, 40,
    50, 60, 70, 80,
    90, 100, 110, 120,
    130, 140, 150, 160,
  ]);

  const dataset = Buffer.concat([
    dicomUi(0x0008, 0x0016, sopClassUid),
    dicomUi(0x0008, 0x0018, sopInstanceUid),
    dicomStr(0x0008, 0x0060, 'CS', 'OT'),
    dicomStr(0x0010, 0x0010, 'PN', 'DR^PATIENT'),
    dicomStr(0x0010, 0x0020, 'LO', 'DR-MRN-0001'),
    dicomUi(0x0020, 0x000d, studyUid),
    dicomUi(0x0020, 0x000e, seriesUid),
    dicomUs(0x0028, 0x0002, 1),
    dicomStr(0x0028, 0x0004, 'CS', 'MONOCHROME2'),
    dicomUs(0x0028, 0x0010, 4),
    dicomUs(0x0028, 0x0011, 4),
    dicomUs(0x0028, 0x0100, 8),
    dicomUs(0x0028, 0x0101, 8),
    dicomUs(0x0028, 0x0102, 7),
    dicomUs(0x0028, 0x0103, 0),
    dicomTagExplicit(0x7fe0, 0x0010, 'OB', pixels),
  ]);

  return {
    buffer: Buffer.concat([preamble, magic, metaGroupLen, metaBody, dataset]),
    studyUid,
    patientId: 'DR-MRN-0001',
  };
}

async function waitForHttp(url, headers = {}, retries = 40) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return res;
    } catch {
      // retry until service binds
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function runOrthancDrill() {
  const pacsUser = 'dr_pacs';
  const pacsPass = 'synthetic_dr_pacs_2026';
  const authHeader = `Basic ${Buffer.from(`${pacsUser}:${pacsPass}`).toString('base64')}`;
  const registeredUsers = JSON.stringify({ [pacsUser]: pacsPass });

  const startOrthanc = (name) => {
    const out = runDocker([
      'run',
      '--detach',
      '--name',
      name,
      '--label',
      'saraya.purpose=dr-drill',
      '--publish',
      '127.0.0.1::8042',
      '--env',
      'DICOM_WEB_PLUGIN_ENABLED=true',
      '--env',
      'ORTHANC__AUTHENTICATION_ENABLED=true',
      '--env',
      `ORTHANC__REGISTERED_USERS=${registeredUsers}`,
      '--env',
      'ORTHANC__REMOTE_ACCESS_ALLOWED=true',
      'orthancteam/orthanc:latest',
    ]);
    const id = out.stdout.trim();
    CREATED_CONTAINERS.push(id);
    const portAddr = runDocker(['port', name, '8042/tcp']).stdout.trim().split(/\r?\n/)[0];
    if (!/^127\.0\.0\.1:\d+$/.test(portAddr)) {
      throw new Error(`Unexpected Orthanc port binding: ${portAddr}`);
    }
    return `http://${portAddr}`;
  };

  const srcName = `saraya-dr-orthanc-src-${RUN_ID}`;
  const dstName = `saraya-dr-orthanc-dst-${RUN_ID}`;
  const { buffer: dicomBuf, studyUid, patientId } = buildSyntheticDicomPart10();

  const srcUrl = startOrthanc(srcName);
  await waitForHttp(`${srcUrl}/system`, { Authorization: authHeader });

  const uploadSrc = await fetch(`${srcUrl}/instances`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/dicom',
    },
    body: dicomBuf,
  });
  if (!uploadSrc.ok) {
    throw new Error(`Source Orthanc upload failed: HTTP ${uploadSrc.status} ${await uploadSrc.text()}`);
  }
  const uploadedMeta = await uploadSrc.json();
  const srcFileRes = await fetch(`${srcUrl}/instances/${uploadedMeta.ID}/file`, {
    headers: { Authorization: authHeader },
  });
  const exportedDicom = Buffer.from(await srcFileRes.arrayBuffer());
  const sourceDicomSha256 = sha256(exportedDicom);
  removeContainer(srcName);

  const dstStart = performance.now();
  const dstUrl = startOrthanc(dstName);
  await waitForHttp(`${dstUrl}/system`, { Authorization: authHeader });

  const uploadDst = await fetch(`${dstUrl}/instances`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/dicom',
    },
    body: exportedDicom,
  });
  if (!uploadDst.ok) {
    throw new Error(`Target Orthanc restore failed: HTTP ${uploadDst.status} ${await uploadDst.text()}`);
  }
  const restoredMeta = await uploadDst.json();
  const dstFileRes = await fetch(`${dstUrl}/instances/${restoredMeta.ID}/file`, {
    headers: { Authorization: authHeader },
  });
  const restoredDicom = Buffer.from(await dstFileRes.arrayBuffer());
  const restoredDicomSha256 = sha256(restoredDicom);
  if (restoredDicomSha256 !== sourceDicomSha256) {
    throw new Error('Orthanc restored DICOM checksum mismatch');
  }

  const studyRes = await fetch(`${dstUrl}/studies/${restoredMeta.ParentStudy}`, {
    headers: { Authorization: authHeader },
  });
  const studyJson = await studyRes.json();
  if (studyJson.PatientMainDicomTags?.PatientID !== patientId) {
    throw new Error(`Orthanc restored PatientID mismatch: ${studyJson.PatientMainDicomTags?.PatientID}`);
  }

  const qidoRes = await fetch(`${dstUrl}/dicom-web/studies`, {
    headers: { Authorization: authHeader, Accept: 'application/dicom+json' },
  });
  if (!qidoRes.ok) {
    throw new Error(`Orthanc DICOMweb query failed: HTTP ${qidoRes.status}`);
  }
  const qidoStudies = await qidoRes.json();
  const qidoHasStudy =
    Array.isArray(qidoStudies) &&
    qidoStudies.some((s) => s['0020000D']?.Value?.[0] === studyUid);
  if (!qidoHasStudy) {
    throw new Error('Restored DICOM study not visible in DICOMweb QIDO-RS');
  }

  const rtoMs = Number((performance.now() - dstStart).toFixed(2));
  removeContainer(dstName);

  return {
    passed: true,
    image: 'orthancteam/orthanc:latest',
    rtoMs,
    sourceDicomSha256,
    restoredDicomSha256,
    patientId,
    studyUid,
    dicomWebVerified: qidoHasStudy,
  };
}

async function runVaultDrill() {
  const rootToken = `synthetic-dr-vault-token-${RUN_ID}`;
  const startVault = (name) => {
    const out = runDocker([
      'run',
      '--detach',
      '--name',
      name,
      '--label',
      'saraya.purpose=dr-drill',
      '--publish',
      '127.0.0.1::8200',
      '--env',
      'SKIP_SETCAP=true',
      '--env',
      'SKIP_CHOWN=true',
      '--env',
      `VAULT_DEV_ROOT_TOKEN_ID=${rootToken}`,
      '--env',
      'VAULT_DEV_LISTEN_ADDRESS=0.0.0.0:8200',
      'hashicorp/vault:1.15',
    ]);
    const id = out.stdout.trim();
    CREATED_CONTAINERS.push(id);
    const portAddr = runDocker(['port', name, '8200/tcp']).stdout.trim().split(/\r?\n/)[0];
    if (!/^127\.0\.0\.1:\d+$/.test(portAddr)) {
      throw new Error(`Unexpected Vault port binding: ${portAddr}`);
    }
    return `http://${portAddr}`;
  };

  const srcName = `saraya-dr-vault-src-${RUN_ID}`;
  const dstName = `saraya-dr-vault-dst-${RUN_ID}`;
  const syntheticSecrets = {
    ENCRYPTION_KEY: 'synthetic_rc_dr_vault_key_32bytes',
    ENCRYPTION_SALT: 'synthetic_rc_salt_16b',
    JWT_SECRET: 'synthetic_rc_jwt_secret_dr_only',
  };

  // Encrypt synthetic patient PII using key stored in source Vault
  const derivedKey = scryptSync(syntheticSecrets.ENCRYPTION_KEY, syntheticSecrets.ENCRYPTION_SALT, 32);
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', derivedKey, iv);
  const plaintextNationalId = '218999000111';
  let ct = cipher.update(plaintextNationalId, 'utf8', 'hex');
  ct += cipher.final('hex');
  const tag = cipher.getAuthTag().toString('hex');

  const srcUrl = startVault(srcName);
  await waitForHttp(`${srcUrl}/v1/sys/health`, {}, 60);

  const writeSrc = await fetch(`${srcUrl}/v1/secret/data/saraya`, {
    method: 'POST',
    headers: { 'X-Vault-Token': rootToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: syntheticSecrets }),
  });
  if (!writeSrc.ok) {
    throw new Error(`Source Vault secret write failed: HTTP ${writeSrc.status}`);
  }
  const readSrc = await fetch(`${srcUrl}/v1/secret/data/saraya`, {
    headers: { 'X-Vault-Token': rootToken },
  });
  const exportedSecrets = (await readSrc.json()).data.data;
  const secretsSnapshotSha256 = sha256(Buffer.from(JSON.stringify(exportedSecrets)));
  removeContainer(srcName);

  const dstStart = performance.now();
  const dstUrl = startVault(dstName);
  await waitForHttp(`${dstUrl}/v1/sys/health`, {}, 60);

  const writeDst = await fetch(`${dstUrl}/v1/secret/data/saraya`, {
    method: 'POST',
    headers: { 'X-Vault-Token': rootToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: exportedSecrets }),
  });
  if (!writeDst.ok) {
    throw new Error(`Target Vault secret restore failed: HTTP ${writeDst.status}`);
  }

  const readDst = await fetch(`${dstUrl}/v1/secret/data/saraya`, {
    headers: { 'X-Vault-Token': rootToken },
  });
  const restoredSecrets = (await readDst.json()).data.data;
  const restoredKey = scryptSync(restoredSecrets.ENCRYPTION_KEY, restoredSecrets.ENCRYPTION_SALT, 32);

  const decipher = createDecipheriv('aes-256-gcm', restoredKey, iv);
  decipher.setAuthTag(Buffer.from(tag, 'hex'));
  let decrypted = decipher.update(ct, 'hex', 'utf8');
  decrypted += decipher.final('utf8');
  if (decrypted !== plaintextNationalId) {
    throw new Error('Vault-restored PII decryption mismatch');
  }

  let wrongKeyRejected = false;
  try {
    const wrongKey = scryptSync('wrong_vault_key_for_negative_check', restoredSecrets.ENCRYPTION_SALT, 32);
    const badDecipher = createDecipheriv('aes-256-gcm', wrongKey, iv);
    badDecipher.setAuthTag(Buffer.from(tag, 'hex'));
    badDecipher.update(ct, 'hex', 'utf8');
    badDecipher.final('utf8');
  } catch {
    wrongKeyRejected = true;
  }
  if (!wrongKeyRejected) {
    throw new Error('Wrong Vault key was not rejected');
  }

  const rtoMs = Number((performance.now() - dstStart).toFixed(2));
  removeContainer(dstName);

  return {
    passed: true,
    image: 'hashicorp/vault:1.15',
    rtoMs,
    secretsSnapshotSha256,
    piiDecryptRoundTrip: true,
    wrongKeyRejected,
  };
}

function combinedRecoveryMs(pg, orthanc, vault) {
  const times = [pg.totalRecoveryMs, orthanc.rtoMs, vault.rtoMs];
  if (pg.status !== 'PASSED' || !orthanc.passed || !vault.passed ||
      times.some(value => !Number.isFinite(value) || value <= 0)) {
    throw new Error('Incomplete recovery measurements');
  }
  return Number(times.reduce((sum, value) => sum + value, 0).toFixed(2));
}

async function main() {
  const { reportPath } = parseArgs(process.argv.slice(2));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'saraya-rc-dr-'));
  const pgReportPath = path.join(tmpDir, 'pg-uploads-report.json');

  try {
    // 1. PostgreSQL + Uploads + AuditLog Chain
    const pgDrillRes = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'dr-full-restore-drill.cjs'), '--report', pgReportPath],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    );
    if (pgDrillRes.status !== 0) {
      throw new Error(`dr-full-restore-drill.cjs failed: ${pgDrillRes.stderr || pgDrillRes.stdout}`);
    }
    const pgReport = JSON.parse(fs.readFileSync(pgReportPath, 'utf8'));

    // 2. Orthanc PACS + DICOMweb
    const orthancReport = await runOrthancDrill();

    // 3. HashiCorp Vault KV-v2
    const vaultReport = await runVaultDrill();

    const combinedRtoMs = combinedRecoveryMs(pgReport, orthancReport, vaultReport);
    const rtoTargetMs = 15 * 60 * 1000;

    const finalReport = {
      drill: 'rc_full_stack_disaster_recovery',
      executedAt: new Date().toISOString(),
      syntheticOnly: true,
      postgresAndUploads: pgReport,
      orthancPacs: orthancReport,
      vaultKms: vaultReport,
      combinedRtoMs,
      combinedRtoSeconds: Number((combinedRtoMs / 1000).toFixed(2)),
      rtoTargetMinutes: 15,
      withinRtoTarget: combinedRtoMs < rtoTargetMs,
      remainingSiteLevelProofs: [
        'Independent physical/VPS host restore with continuous PostgreSQL WAL archival RPO measurement',
        'Live on-call Alertmanager receiver delivery confirmation (previously verified against mock webhook)',
      ],
    };

    const outputJson = JSON.stringify(finalReport, null, 2);
    if (reportPath) {
      fs.mkdirSync(path.dirname(reportPath), { recursive: true });
      fs.writeFileSync(reportPath, outputJson + '\n', 'utf8');
    }
    console.log(outputJson);
    if (!finalReport.withinRtoTarget) process.exitCode = 1;
  } finally {
    for (const id of CREATED_CONTAINERS) {
      removeContainer(id);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { combinedRecoveryMs };
if (require.main === module) main().catch((err) => {
  console.error(err.stack || err.message || String(err));
  process.exitCode = 1;
});
