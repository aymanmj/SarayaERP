import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const HMAC_SIG_PATTERN = /^sha256=[\da-f]{64}$/i;
export const MAX_HMAC_SKEW_MS = 5 * 60 * 1000;

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function safeEqualString(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function computeHmacSignature(
  signingSecret: string,
  timestampIso: string,
  deliveryId: string,
  payloadSha256: string,
): string {
  const signingInput = `${timestampIso}.${deliveryId.toLowerCase()}.${payloadSha256}`;
  const digest = createHmac('sha256', signingSecret)
    .update(signingInput, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

export function verifyHmacSignature(params: {
  signingSecret: string;
  timestampIso: string;
  deliveryId: string;
  rawPayload: string;
  signature: string;
  nowMs?: number;
}): { ok: boolean; reason?: string; payloadSha256: string } {
  const payloadSha256 = sha256Hex(params.rawPayload);

  if (!HMAC_SIG_PATTERN.test(params.signature ?? '')) {
    return {
      ok: false,
      reason: 'INVALID_SIGNATURE_FORMAT',
      payloadSha256,
    };
  }

  const parsedTime = new Date(params.timestampIso);
  if (Number.isNaN(parsedTime.getTime())) {
    return {
      ok: false,
      reason: 'INVALID_TIMESTAMP',
      payloadSha256,
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  if (Math.abs(nowMs - parsedTime.getTime()) > MAX_HMAC_SKEW_MS) {
    return {
      ok: false,
      reason: 'TIMESTAMP_OUTSIDE_SKEW_WINDOW',
      payloadSha256,
    };
  }

  const expected = computeHmacSignature(
    params.signingSecret,
    params.timestampIso,
    params.deliveryId,
    payloadSha256,
  );

  if (
    !safeEqualString(
      expected.toLowerCase(),
      params.signature.trim().toLowerCase(),
    )
  ) {
    return {
      ok: false,
      reason: 'SIGNATURE_MISMATCH',
      payloadSha256,
    };
  }

  return { ok: true, payloadSha256 };
}

export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJsonStringify(obj[key])}`)
    .join(',')}}`;
}
