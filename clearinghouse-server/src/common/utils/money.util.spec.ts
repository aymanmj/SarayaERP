import { Money } from './money.util';
import {
  computeHmacSignature,
  sha256Hex,
  verifyHmacSignature,
} from './crypto.util';

describe('Clearinghouse Money & Crypto Utilities', () => {
  it('computes 3dp LYD financial operations with ROUND_HALF_EVEN without float drift', () => {
    expect(Money.toDbString('0.1')).toBe('0.100');
    expect(Money.toDbString(Money.addDecimal('0.1', '0.2'))).toBe('0.300');

    const split = Money.splitShareDecimal('100.005', '15.000000');
    expect(
      Money.toDbString(
        Money.addDecimal(split.patientShare, split.insuranceShare),
      ),
    ).toBe('100.005');

    const fhir = Money.toFhirMoney('80.1255', 'LYD');
    expect(fhir).toEqual({ value: 80.126, currency: 'LYD' });
  });

  it('signs and verifies HMAC-SHA256 webhook payloads and rejects tampered body', () => {
    const secret = 'test-secret-key-2026';
    const deliveryId = '11111111-1111-4111-8111-111111111111';
    const timestampIso = new Date().toISOString();
    const rawPayload = JSON.stringify({ batchId: 42, approved: '80.000' });
    const sig = computeHmacSignature(
      secret,
      timestampIso,
      deliveryId,
      sha256Hex(rawPayload),
    );

    expect(
      verifyHmacSignature({
        signingSecret: secret,
        timestampIso,
        deliveryId,
        rawPayload,
        signature: sig,
      }).ok,
    ).toBe(true);

    expect(
      verifyHmacSignature({
        signingSecret: secret,
        timestampIso,
        deliveryId,
        rawPayload: JSON.stringify({ batchId: 42, approved: '99.000' }),
        signature: sig,
      }),
    ).toMatchObject({ ok: false, reason: 'SIGNATURE_MISMATCH' });
  });
});
