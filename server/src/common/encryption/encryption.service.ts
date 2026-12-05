import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const V2_PREFIX = 'enc:v2';
const V2_IV_LENGTH = 12; // NIST SP 800-38D recommended 96-bit IV
const V2_TAG_LENGTH = 16;
const DEFAULT_DEV_KEY = 'your-secret-key-32-chars-long-!!!';
const DEFAULT_DEV_SALT = 'saraya-default-salt-123';
const KEY_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;
const V1_IV_HEX_REGEX = /^(?:[0-9a-f]{24}|[0-9a-f]{32})$/i;
const V2_IV_HEX_REGEX = /^[0-9a-f]{24}$/i;
const TAG_HEX_REGEX = /^[0-9a-f]{32}$/i;
const EVEN_HEX_REGEX = /^(?:[0-9a-f]{2})*$/i;

interface KeyMaterial {
  id: string;
  v2Key: Buffer;
  legacyKey: Buffer;
}

interface PreviousKeyJsonEntry {
  id?: unknown;
  key?: unknown;
  salt?: unknown;
}

function buildKeyMaterial(
  id: string,
  rawKey: string,
  rawSalt: string,
): KeyMaterial {
  return {
    id,
    v2Key: scryptSync(rawKey, `${rawSalt}:pii-v2:${id}`, 32),
    legacyKey: scryptSync(rawKey, rawSalt, 32),
  };
}

function parsePreviousKeys(
  rawPrevious: string | undefined,
  defaultSalt: string,
  activeKeyId: string,
  keyring: Map<string, KeyMaterial>,
): void {
  const trimmed = rawPrevious?.trim();
  if (!trimmed) {
    return;
  }

  if (trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('ENCRYPTION_PREVIOUS_KEYS must be valid JSON');
    }
    if (!Array.isArray(parsed)) {
      throw new Error('ENCRYPTION_PREVIOUS_KEYS JSON must be an array');
    }
    for (const item of parsed as PreviousKeyJsonEntry[]) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      const key = typeof item?.key === 'string' ? item.key.trim() : '';
      const salt =
        typeof item?.salt === 'string' && item.salt.trim()
          ? item.salt.trim()
          : defaultSalt;
      if (!KEY_ID_REGEX.test(id) || !key) {
        throw new Error('Invalid entry in ENCRYPTION_PREVIOUS_KEYS');
      }
      if (id !== activeKeyId && !keyring.has(id)) {
        keyring.set(id, buildKeyMaterial(id, key, salt));
      }
    }
    return;
  }

  for (const part of trimmed.split(',')) {
    const entry = part.trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(':');
    if (colonIdx <= 0 || colonIdx === entry.length - 1) {
      throw new Error(
        'Invalid ENCRYPTION_PREVIOUS_KEYS entry; expected id:key format',
      );
    }
    const id = entry.slice(0, colonIdx).trim();
    const key = entry.slice(colonIdx + 1).trim();
    if (!KEY_ID_REGEX.test(id) || !key) {
      throw new Error('Invalid id or key in ENCRYPTION_PREVIOUS_KEYS');
    }
    if (id !== activeKeyId && !keyring.has(id)) {
      keyring.set(id, buildKeyMaterial(id, key, defaultSalt));
    }
  }
}

@Injectable()
export class EncryptionService {
  private readonly activeKeyId: string;
  private readonly keyring = new Map<string, KeyMaterial>();
  private readonly orderedKeys: KeyMaterial[] = [];

  constructor(private readonly config: ConfigService) {
    const nodeEnv =
      this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV ?? '';
    const configuredKey = this.config.get<string>('ENCRYPTION_KEY')?.trim();
    const configuredSalt = this.config.get<string>('ENCRYPTION_SALT')?.trim();

    if (
      nodeEnv === 'production' &&
      (!configuredKey ||
        !configuredSalt ||
        configuredKey === DEFAULT_DEV_KEY ||
        configuredSalt === DEFAULT_DEV_SALT)
    ) {
      throw new Error(
        'ENCRYPTION_KEY and ENCRYPTION_SALT must be configured in production',
      );
    }

    const encryptionKey = configuredKey || DEFAULT_DEV_KEY;
    const encryptionSalt = configuredSalt || DEFAULT_DEV_SALT;
    const rawKeyId = this.config.get<string>('ENCRYPTION_KEY_ID')?.trim();
    const activeId = rawKeyId || 'k1';
    if (!KEY_ID_REGEX.test(activeId)) {
      throw new Error('ENCRYPTION_KEY_ID must match ^[A-Za-z0-9_-]{1,32}$');
    }

    this.activeKeyId = activeId;
    const activeMaterial = buildKeyMaterial(
      activeId,
      encryptionKey,
      encryptionSalt,
    );
    this.keyring.set(activeId, activeMaterial);

    parsePreviousKeys(
      this.config.get<string>('ENCRYPTION_PREVIOUS_KEYS'),
      encryptionSalt,
      activeId,
      this.keyring,
    );
    this.orderedKeys.push(...this.keyring.values());
  }

  getActiveKeyId(): string {
    return this.activeKeyId;
  }

  encrypt(text: string | null | undefined): string | null {
    if (!text) return text as null;
    const active = this.keyring.get(this.activeKeyId)!;
    const iv = randomBytes(V2_IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, active.v2Key, iv, {
      authTagLength: V2_TAG_LENGTH,
    });
    cipher.setAAD(Buffer.from(`v2:${this.activeKeyId}`, 'utf8'));

    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');

    const tag = cipher.getAuthTag().toString('hex');
    return `${V2_PREFIX}:${this.activeKeyId}:${iv.toString('hex')}:${tag}:${encrypted}`;
  }

  decrypt(encryptedText: string | null | undefined): string | null {
    if (!encryptedText) return encryptedText as null;

    if (encryptedText.startsWith(`${V2_PREFIX}:`)) {
      return this.decryptV2(encryptedText);
    }

    if (this.isLegacyEncrypted(encryptedText)) {
      return this.decryptLegacy(encryptedText);
    }

    return encryptedText;
  }

  isEncrypted(value: string | null | undefined): boolean {
    if (!value) return false;
    if (value.startsWith(`${V2_PREFIX}:`)) {
      return true;
    }
    return this.isLegacyEncrypted(value);
  }

  needsReEncryption(value: string | null | undefined): boolean {
    if (!value) return false;
    if (value.startsWith(`${V2_PREFIX}:`)) {
      const parts = value.split(':');
      return parts.length !== 6 || parts[2] !== this.activeKeyId;
    }
    return this.isLegacyEncrypted(value);
  }

  reEncrypt(value: string | null | undefined): string | null {
    if (!value) return value as null;
    const plaintext = this.decrypt(value);
    if (plaintext === null || plaintext === undefined) {
      return plaintext;
    }
    if (!this.needsReEncryption(value) && this.isEncrypted(value)) {
      return value;
    }
    return this.encrypt(plaintext);
  }

  verifyKeyringIntegrity(): boolean {
    const probe = `saraya-keyring-probe:${this.activeKeyId}`;
    const cipher = this.encrypt(probe);
    const roundTrip = this.decrypt(cipher);
    return roundTrip === probe;
  }

  private isLegacyEncrypted(value: string): boolean {
    const parts = value.split(':');
    if (parts.length !== 3) return false;
    const [ivHex, tagHex, contentHex] = parts;
    return (
      V1_IV_HEX_REGEX.test(ivHex) &&
      TAG_HEX_REGEX.test(tagHex) &&
      EVEN_HEX_REGEX.test(contentHex)
    );
  }

  private decryptV2(encryptedText: string): string {
    const parts = encryptedText.split(':');
    if (parts.length !== 6) {
      throw new Error('ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH');
    }
    const [, , keyId, ivHex, tagHex, contentHex] = parts;
    const material = this.keyring.get(keyId);
    if (
      !material ||
      !V2_IV_HEX_REGEX.test(ivHex) ||
      !TAG_HEX_REGEX.test(tagHex) ||
      !EVEN_HEX_REGEX.test(contentHex)
    ) {
      throw new Error('ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH');
    }

    try {
      const decipher = createDecipheriv(
        ALGORITHM,
        material.v2Key,
        Buffer.from(ivHex, 'hex'),
        { authTagLength: V2_TAG_LENGTH },
      );
      decipher.setAAD(Buffer.from(`v2:${keyId}`, 'utf8'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));

      let decrypted = decipher.update(contentHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    } catch {
      throw new Error('ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH');
    }
  }

  private decryptLegacy(encryptedText: string): string {
    const [ivHex, tagHex, contentHex] = encryptedText.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');

    for (const material of this.orderedKeys) {
      try {
        const decipher = createDecipheriv(ALGORITHM, material.legacyKey, iv, {
          authTagLength: V2_TAG_LENGTH,
        });
        decipher.setAuthTag(tag);
        let decrypted = decipher.update(contentHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        return decrypted;
      } catch {
        // Try next key in keyring
      }
    }

    throw new Error('ENCRYPTED_PAYLOAD_CORRUPTED_OR_KEY_MISMATCH');
  }
}
