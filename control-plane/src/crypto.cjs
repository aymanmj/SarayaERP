'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function toBase64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64url');
}

function fromBase64Url(str) {
  return Buffer.from(str, 'base64url');
}

/**
 * Generates an RSA-2048 keypair if keys do not yet exist at target paths.
 */
function ensureRsaKeyPair(privateKeyPath, publicKeyPath) {
  if (fs.existsSync(privateKeyPath) && fs.existsSync(publicKeyPath)) {
    return {
      privateKey: fs.readFileSync(privateKeyPath, 'utf8'),
      publicKey: fs.readFileSync(publicKeyPath, 'utf8'),
    };
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  fs.mkdirSync(path.dirname(privateKeyPath), { recursive: true });
  fs.mkdirSync(path.dirname(publicKeyPath), { recursive: true });
  fs.writeFileSync(privateKeyPath, privateKey, { mode: 0o600 });
  fs.writeFileSync(publicKeyPath, publicKey, { mode: 0o644 });

  return { privateKey, publicKey };
}

/**
 * Produces standard RS256 JWT tokens compatible with jsonwebtoken.verify().
 */
function signRs256Jwt(payload, privateKeyPem) {
  const header = { alg: 'RS256', typ: 'JWT' };
  const body = {
    ...payload,
    iat: Math.floor(Date.now() / 1000),
  };
  const signingInput = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(body))}`;
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKeyPem)
    .toString('base64url');
  return `${signingInput}.${signature}`;
}

function verifyRs256Jwt(token, publicKeyPem) {
  if (typeof token !== 'string') throw new Error('Token must be a string');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT token');
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(fromBase64Url(headerB64).toString('utf8'));
  if (header.alg !== 'RS256') throw new Error('Unsupported JWT algorithm');

  const valid = crypto.verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`, 'utf8'),
    publicKeyPem,
    fromBase64Url(sigB64),
  );
  if (!valid) throw new Error('Invalid RS256 signature');

  return JSON.parse(fromBase64Url(payloadB64).toString('utf8'));
}

/**
 * Exact SHA-256 hardware fingerprint contract matching server/src/licensing/license.service.ts.
 */
function generateHardwareFingerprint(machineId, hospitalName) {
  return crypto
    .createHash('sha256')
    .update(`${machineId}::${hospitalName}`)
    .digest('hex');
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('scrypt:')) {
    return false;
  }
  const [, salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

function signSessionToken(payload, secret) {
  const data = toBase64Url(JSON.stringify(payload));
  const sig = crypto
    .createHmac('sha256', secret)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

function verifySessionToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto
    .createHmac('sha256', secret)
    .update(data)
    .digest();
  const actual = fromBase64Url(sig);
  if (expected.length !== actual.length) return null;
  if (!crypto.timingSafeEqual(expected, actual)) return null;

  try {
    const decoded = JSON.parse(fromBase64Url(data).toString('utf8'));
    if (!decoded.exp || Date.now() > decoded.exp) return null;
    return decoded;
  } catch {
    return null;
  }
}

module.exports = {
  ensureRsaKeyPair,
  signRs256Jwt,
  verifyRs256Jwt,
  generateHardwareFingerprint,
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
};
