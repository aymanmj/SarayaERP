import { PaymentGatewayMode } from '@prisma/client';
import { dpayAmount, DpayProvider } from './dpay.provider';

describe('DPay amount boundary', () => {
  it('preserves exact hundredths and rejects extra precision before rounding', () => {
    expect(dpayAmount('138.870')).toBe('138.87');
    expect(dpayAmount('0.010')).toBe('0.01');
    for (const value of ['0', '-1', '0.001', '138.875', '138.8701']) {
      expect(() => dpayAmount(value)).toThrow('DPay');
    }
  });

  it.each(['CHECKOUT', 'SADAD', 'EDFALI', 'LOCAL_CARD'])(
    'rejects a millime residual before %s sends a request',
    async (methodCode) => {
      const network = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected network call'));
      try {
        await expect(
          new DpayProvider().initiate({
            hospitalId: 1,
            transactionId: 2,
            invoiceId: 3,
            methodCode,
            credentials: { apiToken: 'sb_test' },
            mode: PaymentGatewayMode.SANDBOX,
            amount: '138.875',
            currency: 'LYD',
            idempotencyKey: 'test-payment',
            returnUrl: 'https://example.invalid/return',
            cancelUrl: 'https://example.invalid/cancel',
            callbackUrl: 'https://example.invalid/webhook',
          }),
        ).rejects.toThrow('منزلتين');
        expect(network).not.toHaveBeenCalled();
      } finally {
        network.mockRestore();
      }
    },
  );
});
