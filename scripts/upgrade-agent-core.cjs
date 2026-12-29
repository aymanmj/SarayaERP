#!/usr/bin/env node
'use strict';

/**
 * Cryptographic & SemVer Policy Core for Saraya Hospital-Side Safe Upgrade Agent.
 * Zero external dependencies; compatible with Node 18+.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  compareSemver,
  evaluateUpgradePath,
  isValidSemver,
} = require('./release-version-utils.cjs');

const SAFE_IMAGE_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_IMAGE_REF_RE = /^[a-z0-9./:_-]+$/i;
const WINDOW_RE = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;
const DEFAULT_ALLOWED_IMAGE_PREFIX = 'ghcr.io/aymanmj/saraya-';

function fromBase64Url(str) {
  return Buffer.from(str, 'base64url');
}

function verifyRs256Jwt(token, publicKeyPem) {
  if (typeof token !== 'string' || !token.trim()) {
    throw new Error('Upgrade directive token must be a non-empty string.');
  }
  const parts = token.trim().split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed RS256 upgrade directive JWT.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  try {
    header = JSON.parse(fromBase64Url(headerB64).toString('utf8'));
  } catch {
    throw new Error('Invalid JWT header encoding.');
  }
  if (!header || header.alg !== 'RS256') {
    throw new Error(`Unsupported JWT algorithm: ${String(header?.alg || 'none')}`);
  }
  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    publicKeyPem,
    fromBase64Url(sigB64),
  );
  if (!valid) {
    throw new Error('Invalid RS256 signature on upgrade directive.');
  }
  try {
    return JSON.parse(fromBase64Url(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Invalid JWT payload encoding.');
  }
}

function verifySignedUpgradeDirective(token, publicKeyPem, context = {}) {
  let payload;
  try {
    payload = verifyRs256Jwt(token, publicKeyPem);
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      reason: err instanceof Error ? err.message : 'Invalid upgrade directive signature.',
    };
  }

  if (payload.directiveType !== 'SARAYA_UPGRADE_DIRECTIVE_V1') {
    return {
      ok: false,
      blocked: true,
      reason: `Unexpected directiveType: ${String(payload.directiveType || '')}`,
    };
  }

  const nowMs = context.now ? Date.parse(context.now) : Date.now();
  const expiresMs = Date.parse(String(payload.expiresAt || ''));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      ok: false,
      blocked: true,
      reason: 'Upgrade directive has expired or is missing a valid expiresAt timestamp.',
    };
  }

  const expectedMachineId = String(context.machineId || '').trim();
  if (!expectedMachineId || String(payload.hwId || '').trim() !== expectedMachineId) {
    return {
      ok: false,
      blocked: true,
      reason: 'Upgrade directive hwId does not match this hospital machineId.',
    };
  }

  const imageTag = String(payload.imageTag || '').trim();
  if (
    !SAFE_IMAGE_TAG_RE.test(imageTag) ||
    imageTag.toLowerCase() === 'latest'
  ) {
    return {
      ok: false,
      blocked: true,
      reason: `Refusing unpinned or unsafe imageTag: "${imageTag}".`,
    };
  }

  const allowedPrefix = String(
    context.allowedImagePrefix || DEFAULT_ALLOWED_IMAGE_PREFIX,
  ).trim();
  const backendImage = String(payload.backendImage || '').trim();
  const frontendImage = String(payload.frontendImage || '').trim();
  for (const [label, img] of [
    ['backendImage', backendImage],
    ['frontendImage', frontendImage],
  ]) {
    if (
      !img ||
      !SAFE_IMAGE_REF_RE.test(img) ||
      !img.startsWith(allowedPrefix)
    ) {
      return {
        ok: false,
        blocked: true,
        reason: `Untrusted or malformed ${label}: "${img}" (expected prefix "${allowedPrefix}").`,
      };
    }
  }

  const currentVersion = String(context.currentVersion || '').trim();
  if (!isValidSemver(currentVersion)) {
    return {
      ok: false,
      blocked: true,
      reason: `Installed version "${currentVersion}" is not valid SemVer.`,
    };
  }

  const evalRes = evaluateUpgradePath(currentVersion, {
    version: payload.targetVersion,
    minUpgradeFrom: payload.minUpgradeFrom,
    requiredIntermediateReleases: payload.requiredIntermediateReleases,
  });
  if (!evalRes.allowed) {
    return {
      ok: false,
      blocked: true,
      reason: evalRes.reason,
      requiredStops: evalRes.requiredStops || [],
    };
  }

  if (compareSemver(payload.targetVersion, currentVersion) === 0) {
    return {
      ok: true,
      alreadyAtTarget: true,
      skipLoop: false,
      reason: `Already running target version ${payload.targetVersion}.`,
      directive: payload,
    };
  }

  const state = context.state || {};
  if (
    state &&
    typeof state.lastRolledBackDirectiveVersion === 'number' &&
    state.lastRolledBackDirectiveVersion === Number(payload.directiveVersion) &&
    state.lastRolledBackTargetVersion === payload.targetVersion
  ) {
    return {
      ok: true,
      alreadyAtTarget: false,
      skipLoop: true,
      reason: 'Directive version already rolled back; awaiting new vendor directive.',
      directive: payload,
    };
  }

  return {
    ok: true,
    alreadyAtTarget: false,
    skipLoop: false,
    directive: payload,
  };
}

function parseMinutes(hh, mm) {
  const h = Number(hh);
  const m = Number(mm);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

function isWithinMaintenanceWindow(
  windowStr,
  nowDate = new Date(),
  timeZone = 'Africa/Tripoli',
) {
  const match = WINDOW_RE.exec(String(windowStr || '').trim());
  if (!match) return false;
  const start = parseMinutes(match[1], match[2]);
  const end = parseMinutes(match[3], match[4]);
  if (start === null || end === null || start === end) return false;

  const dateObj = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (!Number.isFinite(dateObj.getTime())) return false;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dateObj);
  const hourStr = parts.find((p) => p.type === 'hour')?.value || '0';
  const minStr = parts.find((p) => p.type === 'minute')?.value || '0';
  const normalizedHour = Number(hourStr) === 24 ? 0 : Number(hourStr);
  const cur = normalizedHour * 60 + Number(minStr);

  if (start < end) {
    return cur >= start && cur < end;
  }
  // Midnight-crossing window, e.g. 23:00-02:00
  return cur >= start || cur < end;
}

function evaluateExecutionGate(
  directive,
  {
    now = new Date(),
    timeZone = 'Africa/Tripoli',
    manualApprovalVersion = '',
  } = {},
) {
  const cleanApproval = String(manualApprovalVersion || '').trim();
  if (cleanApproval && cleanApproval === directive.targetVersion) {
    return {
      canApply: true,
      reason: 'Local site-admin approval matched target version.',
    };
  }

  const policy = String(directive.upgradePolicy || 'MANUAL').toUpperCase();
  if (policy === 'AUTO_APPROVED') {
    return {
      canApply: true,
      reason: 'Policy AUTO_APPROVED.',
    };
  }

  if (policy === 'MAINTENANCE_WINDOW') {
    if (isWithinMaintenanceWindow(directive.maintenanceWindow, now, timeZone)) {
      return {
        canApply: true,
        reason: `Inside approved maintenance window (${directive.maintenanceWindow} ${timeZone}).`,
      };
    }
    return {
      canApply: false,
      reason: `Outside maintenance window (${directive.maintenanceWindow} ${timeZone}); images pre-pulled and waiting.`,
    };
  }

  return {
    canApply: false,
    reason: 'Policy MANUAL; images pre-pulled and awaiting local site-admin approval.',
  };
}

function updateEnvImageTag(envFilePath, newTag) {
  const cleanTag = String(newTag || '').trim();
  if (!SAFE_IMAGE_TAG_RE.test(cleanTag) || cleanTag.toLowerCase() === 'latest') {
    throw new Error(`Refusing invalid or unpinned IMAGE_TAG: "${cleanTag}".`);
  }
  const existingContent = fs.existsSync(envFilePath)
    ? fs.readFileSync(envFilePath, 'utf8')
    : '';
  const lineEnding = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const mode = fs.existsSync(envFilePath)
    ? fs.statSync(envFilePath).mode & 0o777
    : 0o600;

  let previousTag = '';
  let replaced = false;
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const nextLines = lines.map((line) => {
    if (/^\s*IMAGE_TAG\s*=/.test(line)) {
      previousTag = line.replace(/^\s*IMAGE_TAG\s*=\s*/, '').trim().replace(/^["']|["']$/g, '');
      replaced = true;
      return `IMAGE_TAG=${cleanTag}`;
    }
    return line;
  });

  if (!replaced) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines.splice(nextLines.length - 1, 0, `IMAGE_TAG=${cleanTag}`);
    } else {
      nextLines.push(`IMAGE_TAG=${cleanTag}`);
    }
  }

  const finalContent =
    nextLines.join(lineEnding) +
    (existingContent.endsWith('\n') || !replaced ? (nextLines[nextLines.length - 1] === '' ? '' : lineEnding) : '');

  const dir = path.dirname(envFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${envFilePath}.${crypto.randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(tmpPath, 'wx', mode);
    try {
      fs.writeFileSync(fd, finalContent, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, envFilePath);
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }

  return { previousTag, newTag: cleanTag };
}

function readJsonDotField(filePath, dotPath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let cur = JSON.parse(raw);
  for (const part of String(dotPath || '').split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return '';
    cur = cur[part];
  }
  if (cur === null || cur === undefined) return '';
  return typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      opts[key] = true;
    } else {
      opts[key] = next;
      i += 1;
    }
  }
  return opts;
}

function readStateFile(stateFilePath) {
  if (!stateFilePath || !fs.existsSync(stateFilePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(stateFilePath, 'utf8'));
  } catch {
    return {};
  }
}

function writeStateFile(stateFilePath, patch) {
  const dir = path.dirname(stateFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const prev = readStateFile(stateFilePath);
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  const tmpPath = `${stateFilePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmpPath, stateFilePath);
  } finally {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  }
  return next;
}

function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (command === 'verify-directive') {
    const token = fs.readFileSync(String(args['token-file']), 'utf8').trim();
    const publicKey = fs.readFileSync(String(args['public-key']), 'utf8');
    const state = readStateFile(args['state-file']);
    const result = verifySignedUpgradeDirective(token, publicKey, {
      machineId: args['machine-id'],
      currentVersion: args['current-version'],
      allowedImagePrefix: args['allowed-prefix'] || undefined,
      now: args.now || undefined,
      state,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.ok ? 0 : 2);
  }

  if (command === 'check-window') {
    const res = evaluateExecutionGate(
      {
        upgradePolicy: args.policy,
        maintenanceWindow: args.window,
        targetVersion: args['target-version'],
      },
      {
        now: args.now ? new Date(String(args.now)) : new Date(),
        timeZone: String(args.tz || 'Africa/Tripoli'),
        manualApprovalVersion: String(args['approve-version'] || ''),
      },
    );
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }

  if (command === 'update-env-tag') {
    const res = updateEnvImageTag(
      String(args['env-file']),
      String(args['image-tag']),
    );
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }

  if (command === 'read-json-field') {
    const value = readJsonDotField(String(args.file), String(args.field));
    process.stdout.write(value);
    return;
  }

  if (command === 'write-state') {
    const status = String(args.status || '');
    const targetVersion = String(args['target-version'] || '');
    const directiveVersion = Number(args['directive-version'] || 0);
    const patch = {
      lastStatus: status,
      lastTargetVersion: targetVersion,
      lastDirectiveVersion: directiveVersion,
    };
    if (args['rolled-back']) {
      patch.lastRolledBackDirectiveVersion = directiveVersion;
      patch.lastRolledBackTargetVersion = targetVersion;
    } else if (status === 'SUCCEEDED') {
      patch.lastRolledBackDirectiveVersion = null;
      patch.lastRolledBackTargetVersion = null;
      patch.lastSucceededVersion = targetVersion;
    }
    const next = writeStateFile(String(args['state-file']), patch);
    process.stdout.write(`${JSON.stringify(next)}\n`);
    return;
  }

  console.error(
    'Usage: upgrade-agent-core.cjs <verify-directive|check-window|update-env-tag|read-json-field|write-state> [...]',
  );
  process.exit(1);
}

if (require.main === module) {
  runCli();
}

module.exports = {
  verifyRs256Jwt,
  verifySignedUpgradeDirective,
  isWithinMaintenanceWindow,
  evaluateExecutionGate,
  updateEnvImageTag,
  readJsonDotField,
  readStateFile,
  writeStateFile,
};
