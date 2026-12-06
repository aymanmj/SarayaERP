#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');

const MAGIC = Buffer.from('SROBK1', 'ascii'); // 6 bytes
const VERSION = 0x01; // 1 byte
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + 1 + SALT_LEN + IV_LEN; // 35 bytes
const MIN_PASSPHRASE_LEN = 24;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };

function requirePassphrase() {
  const passphrase = process.env.OFFSITE_BACKUP_PASSPHRASE || '';
  if (passphrase.length < MIN_PASSPHRASE_LEN) {
    throw new Error(
      `OFFSITE_BACKUP_PASSPHRASE must be at least ${MIN_PASSPHRASE_LEN} characters.`,
    );
  }
  return passphrase;
}

function buildAad(encryptedPath) {
  return Buffer.from(`SROBK1:${path.basename(encryptedPath)}`, 'utf8');
}

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(passphrase, salt, 32, SCRYPT_OPTIONS);
}

async function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function writeSha256File(targetPath, digestHex) {
  const shaPath = `${targetPath}.sha256`;
  const line = `${digestHex}  ${path.basename(targetPath)}\n`;
  fs.writeFileSync(shaPath, line, { encoding: 'utf8', mode: 0o600 });
  return shaPath;
}

async function verifySidecarSha256IfPresent(encryptedPath) {
  const shaPath = `${encryptedPath}.sha256`;
  if (!fs.existsSync(shaPath)) {
    return null;
  }
  const content = fs.readFileSync(shaPath, 'utf8').trim();
  const match = content.match(/^([0-9a-f]{64})\b/i);
  if (!match) {
    throw new Error(`Invalid SHA-256 checksum format in ${shaPath}`);
  }
  const expected = match[1].toLowerCase();
  const actual = await computeFileSha256(encryptedPath);
  if (actual !== expected) {
    throw new Error(
      `SHA-256 mismatch for ${path.basename(encryptedPath)}: expected ${expected}, got ${actual}`,
    );
  }
  return actual;
}

async function encryptFile(inputPath, outputPath) {
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }
  const passphrase = requirePassphrase();
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);
  const aad = buildAad(outputPath);

  const header = Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv]);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);

  const tmpOut = `${outputPath}.tmp.${process.pid}`;
  try {
    await new Promise((resolve, reject) => {
      const readStream = fs.createReadStream(inputPath);
      const writeStream = fs.createWriteStream(tmpOut, { mode: 0o600 });

      writeStream.on('error', reject);
      readStream.on('error', reject);
      cipher.on('error', reject);

      writeStream.write(header);

      readStream.on('data', (chunk) => {
        const encryptedChunk = cipher.update(chunk);
        if (encryptedChunk.length > 0 && !writeStream.write(encryptedChunk)) {
          readStream.pause();
          writeStream.once('drain', () => readStream.resume());
        }
      });

      readStream.on('end', () => {
        try {
          const finalChunk = cipher.final();
          if (finalChunk.length > 0) {
            writeStream.write(finalChunk);
          }
          writeStream.write(cipher.getAuthTag());
          writeStream.end();
        } catch (err) {
          reject(err);
        }
      });

      writeStream.on('finish', resolve);
    });

    fs.renameSync(tmpOut, outputPath);
    fs.chmodSync(outputPath, 0o600);
    const sha256 = await computeFileSha256(outputPath);
    const shaPath = writeSha256File(outputPath, sha256);
    return { outputPath, shaPath, sha256 };
  } catch (err) {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  }
}

function readHeaderAndTag(encryptedPath) {
  const stat = fs.statSync(encryptedPath);
  if (stat.size < HEADER_LEN + TAG_LEN) {
    throw new Error(
      `Encrypted archive ${path.basename(encryptedPath)} is truncated (${stat.size} bytes).`,
    );
  }

  const fd = fs.openSync(encryptedPath, 'r');
  try {
    const header = Buffer.alloc(HEADER_LEN);
    const headerBytes = fs.readSync(fd, header, 0, HEADER_LEN, 0);
    if (headerBytes !== HEADER_LEN) {
      throw new Error('Failed to read complete encryption header.');
    }

    const magic = header.subarray(0, MAGIC.length);
    if (!magic.equals(MAGIC)) {
      throw new Error('Invalid backup encryption envelope magic bytes.');
    }
    const version = header[MAGIC.length];
    if (version !== VERSION) {
      throw new Error(`Unsupported backup envelope version: ${version}`);
    }

    const saltStart = MAGIC.length + 1;
    const salt = header.subarray(saltStart, saltStart + SALT_LEN);
    const iv = header.subarray(saltStart + SALT_LEN, HEADER_LEN);

    const tag = Buffer.alloc(TAG_LEN);
    const tagPos = stat.size - TAG_LEN;
    const tagBytes = fs.readSync(fd, tag, 0, TAG_LEN, tagPos);
    if (tagBytes !== TAG_LEN) {
      throw new Error('Failed to read GCM authentication tag.');
    }

    return { salt, iv, tag, cipherEnd: tagPos - 1 };
  } finally {
    fs.closeSync(fd);
  }
}

async function processEncryptedArchive(encryptedPath, outputPathOrNull) {
  const passphrase = requirePassphrase();
  await verifySidecarSha256IfPresent(encryptedPath);

  const { salt, iv, tag, cipherEnd } = readHeaderAndTag(encryptedPath);
  const key = deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(buildAad(encryptedPath));
  decipher.setAuthTag(tag);

  const tmpOut = outputPathOrNull
    ? `${outputPathOrNull}.tmp.${process.pid}`
    : null;

  try {
    const cipherStream =
      cipherEnd >= HEADER_LEN
        ? fs.createReadStream(encryptedPath, {
            start: HEADER_LEN,
            end: cipherEnd,
          })
        : null;

    if (tmpOut) {
      const writeStream = fs.createWriteStream(tmpOut, { mode: 0o600 });
      if (cipherStream) {
        await pipeline(cipherStream, decipher, writeStream);
      } else {
        decipher.final();
        writeStream.end();
      }
      fs.renameSync(tmpOut, outputPathOrNull);
      fs.chmodSync(outputPathOrNull, 0o600);
      return { verified: true, outputPath: outputPathOrNull };
    }

    if (cipherStream) {
      for await (const chunk of cipherStream) {
        decipher.update(chunk);
      }
    }
    decipher.final();
    return { verified: true };
  } catch (err) {
    if (tmpOut) {
      try {
        if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
      } catch {
        // Ignore cleanup errors
      }
    }
    throw new Error(
      `Offsite backup authentication/decryption failed: ${err.message}`,
    );
  }
}

async function decryptFile(encryptedPath, outputPath) {
  return processEncryptedArchive(encryptedPath, outputPath);
}

async function verifyEncryptedFile(encryptedPath) {
  return processEncryptedArchive(encryptedPath, null);
}

async function main() {
  const [command, arg1, arg2] = process.argv.slice(2);
  if (command === 'encrypt' && arg1 && arg2) {
    const res = await encryptFile(arg1, arg2);
    process.stdout.write(
      `ENCRYPTED ${path.basename(res.outputPath)} sha256=${res.sha256}\n`,
    );
    return;
  }
  if (command === 'decrypt' && arg1 && arg2) {
    await decryptFile(arg1, arg2);
    process.stdout.write(`DECRYPTED ${path.basename(arg2)}\n`);
    return;
  }
  if (command === 'verify' && arg1) {
    await verifyEncryptedFile(arg1);
    process.stdout.write(`VERIFIED ${path.basename(arg1)}\n`);
    return;
  }

  process.stderr.write(
    'Usage:\n' +
      '  offsite-backup-crypto.cjs encrypt <input> <output.enc>\n' +
      '  offsite-backup-crypto.cjs decrypt <input.enc> <output>\n' +
      '  offsite-backup-crypto.cjs verify <input.enc>\n',
  );
  process.exit(1);
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}

module.exports = {
  encryptFile,
  decryptFile,
  verifyEncryptedFile,
  computeFileSha256,
};
