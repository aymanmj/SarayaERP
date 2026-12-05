import { ConfigService } from '@nestjs/config';
import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { EncryptionService } from './encryption.service';

describe('EncryptionService', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('encrypts with v2 AAD-bound 12-byte GCM envelope and decrypts cleanly', () => {
    const service = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'test-key-32-bytes-minimum-length!',
        ENCRYPTION_SALT: 'test-salt-16-bytes!',
        ENCRYPTION_KEY_ID: 'k1',
      }),
    );

    const encrypted = service.encrypt('218910001122');
    expect(encrypted).toMatch(
      /^enc:v2:k1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/i,
    );
    expect(service.isEncrypted(encrypted)).toBe(true);
    expect(service.needsReEncryption(encrypted)).toBe(false);
    expect(service.decrypt(encrypted)).toBe('218910001122');
    expect(service.verifyKeyringIntegrity()).toBe(true);
  });

  it('preserves unencrypted plaintext including strings containing colons', () => {
    const service = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'test-key-32-bytes-minimum-length!',
        ENCRYPTION_SALT: 'test-salt-16-bytes!',
      }),
    );

    expect(service.isEncrypted('10:30:00')).toBe(false);
    expect(service.decrypt('10:30:00')).toBe('10:30:00');
    expect(service.decrypt('note:a:b')).toBe('note:a:b');
    expect(service.decrypt(null)).toBeNull();
    expect(service.encrypt('')).toBe('');
  });

  it('rejects tampered ciphertext, auth tags, keyIds (AAD), and truncated envelopes', () => {
    const service = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: 'test-key-32-bytes-minimum-length!',
        ENCRYPTION_SALT: 'test-salt-16-bytes!',
        ENCRYPTION_KEY_ID: 'k1',
        ENCRYPTION_PREVIOUS_KEYS: JSON.stringify([
          { id: 'k0', key: 'previous-key-32-bytes-min-length!' },
        ]),
      }),
    );

    const encrypted = service.encrypt('119900112233')!;
    const parts = encrypted.split(':');

    // Flip ciphertext byte
    const tamperedCipher = [
      ...parts.slice(0, 5),
      `${parts[5].slice(0, -2)}${parts[5].endsWith('ff') ? '00' : 'ff'}`,
    ].join(':');
    expect(() => service.decrypt(tamperedCipher)).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );

    // Flip AuthTag byte
    const tamperedTag = [
      ...parts.slice(0, 4),
      `${parts[4].slice(0, -2)}${parts[4].endsWith('ff') ? '00' : 'ff'}`,
      parts[5],
    ].join(':');
    expect(() => service.decrypt(tamperedTag)).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );

    // Swap keyId (bound via AAD and distinct scrypt key)
    const swappedKeyId = [
      parts[0],
      parts[1],
      'k0',
      parts[3],
      parts[4],
      parts[5],
    ].join(':');
    expect(() => service.decrypt(swappedKeyId)).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );

    // Truncated envelope
    expect(() => service.decrypt('enc:v2:k1:abcd')).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );
  });

  it('supports key rotation, re-encryption, and old-backup key failure detection', () => {
    const oldKey = 'old-key-32-chars-minimum-000001!';
    const newKey = 'new-key-32-chars-minimum-000002!';
    const salt = 'shared-rotation-salt-16';

    const oldService = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: oldKey,
        ENCRYPTION_SALT: salt,
        ENCRYPTION_KEY_ID: 'k1',
      }),
    );
    const oldCipher = oldService.encrypt('091-555-0199')!;

    const rotatedService = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: newKey,
        ENCRYPTION_SALT: salt,
        ENCRYPTION_KEY_ID: 'k2',
        ENCRYPTION_PREVIOUS_KEYS: JSON.stringify([{ id: 'k1', key: oldKey }]),
      }),
    );

    expect(rotatedService.getActiveKeyId()).toBe('k2');
    expect(rotatedService.needsReEncryption(oldCipher)).toBe(true);
    expect(rotatedService.decrypt(oldCipher)).toBe('091-555-0199');

    const upgraded = rotatedService.reEncrypt(oldCipher)!;
    expect(upgraded.startsWith('enc:v2:k2:')).toBe(true);
    expect(rotatedService.needsReEncryption(upgraded)).toBe(false);
    expect(rotatedService.decrypt(upgraded)).toBe('091-555-0199');

    const withoutOldKey = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: newKey,
        ENCRYPTION_SALT: salt,
        ENCRYPTION_KEY_ID: 'k2',
      }),
    );
    expect(() => withoutOldKey.decrypt(oldCipher)).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );
  });

  it('decrypts legacy v1 16-byte IV payloads, upgrades them, and rejects tampered v1 payloads', () => {
    const keyStr = 'legacy-key-32-bytes-minimum-test!';
    const saltStr = 'legacy-salt-16-bytes!';
    const legacyKey = scryptSync(keyStr, saltStr, 32);
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-gcm', legacyKey, iv);
    let hexCipher = cipher.update('198801020304', 'utf8', 'hex');
    hexCipher += cipher.final('hex');
    const tagHex = cipher.getAuthTag().toString('hex');
    const v1Payload = `${iv.toString('hex')}:${tagHex}:${hexCipher}`;

    const service = new EncryptionService(
      new ConfigService({
        NODE_ENV: 'test',
        ENCRYPTION_KEY: keyStr,
        ENCRYPTION_SALT: saltStr,
        ENCRYPTION_KEY_ID: 'k2',
      }),
    );

    expect(service.isEncrypted(v1Payload)).toBe(true);
    expect(service.needsReEncryption(v1Payload)).toBe(true);
    expect(service.decrypt(v1Payload)).toBe('198801020304');

    const upgraded = service.reEncrypt(v1Payload)!;
    expect(upgraded.startsWith('enc:v2:k2:')).toBe(true);
    expect(service.decrypt(upgraded)).toBe('198801020304');

    const tamperedV1 = `${iv.toString('hex')}:${'0'.repeat(32)}:${hexCipher}`;
    expect(() => service.decrypt(tamperedV1)).toThrow(
      'ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH',
    );
  });

  it('fails closed in production when ENCRYPTION_KEY or ENCRYPTION_SALT uses defaults or is missing', () => {
    expect(
      () =>
        new EncryptionService(
          new ConfigService({
            NODE_ENV: 'production',
          }),
        ),
    ).toThrow('ENCRYPTION_KEY and ENCRYPTION_SALT must be configured');

    expect(
      () =>
        new EncryptionService(
          new ConfigService({
            NODE_ENV: 'production',
            ENCRYPTION_KEY: 'your-secret-key-32-chars-long-!!!',
            ENCRYPTION_SALT: 'valid-salt-value-16',
          }),
        ),
    ).toThrow('ENCRYPTION_KEY and ENCRYPTION_SALT must be configured');
  });
});
