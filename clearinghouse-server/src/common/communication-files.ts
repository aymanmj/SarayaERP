import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

function encryptionKey() {
  const hex = process.env.CLEARINGHOUSE_ATTACHMENT_KEY ?? '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new ServiceUnavailableException('مفتاح تخزين المرفقات غير متاح');
  }
  return Buffer.from(hex, 'hex');
}

export function sealCommunicationFile(id: string, content: Buffer) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(id));
  const encrypted = Buffer.concat([cipher.update(content), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

export function openCommunicationFile(id: string, sealed: Buffer) {
  const cipher = createDecipheriv('aes-256-gcm', encryptionKey(), sealed.subarray(0, 12));
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(sealed.subarray(12, 28));
  return Buffer.concat([cipher.update(sealed.subarray(28)), cipher.final()]);
}
