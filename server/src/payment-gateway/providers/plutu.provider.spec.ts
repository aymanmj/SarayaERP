import { BadRequestException } from '@nestjs/common';
import { PaymentGatewayMode } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { PlutuProvider, plutuAmount } from './plutu.provider';

describe('PlutuProvider LYD precision boundary & webhook HMAC', () => {
  const provider = new PlutuProvider();
  const baseCreds = {
    apiKey: 'test-api-key',
    accessToken: 'test-access-token',
    secretKey: 'super-secret-plutu-key',
    baseUrl: 'https://api.plutus.ly/api/v1/transaction',
  };

  it('validates amounts without silently rounding 3-decimal LYD dirhams', () => {
    expect(plutuAmount('100')).toBe('100.00');
    expect(plutuAmount('10.500')).toBe('10.50');
    expect(plutuAmount('0.010')).toBe('0.01');
    expect(() => plutuAmount('10.125')).toThrow(BadRequestException);
    expect(() => plutuAmount('0.005')).toThrow(BadRequestException);
  });

  it('rejects 3-decimal amounts in initiate() and confirmOtp() before outbound HTTP calls', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch');

    await expect(
      provider.initiate({
        hospitalId: 1,
        transactionId: 1,
        invoiceId: 100,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: baseCreds,
        methodCode: 'SADAD',
        amount: '25.125',
        currency: 'LYD',
        idempotencyKey: 'key-1',
        returnUrl: 'https://demo.alsarayatech.ly/return',
        cancelUrl: 'https://demo.alsarayatech.ly/cancel',
        callbackUrl: 'https://demo.alsarayatech.ly/webhook',
        mobileNumber: '0911234567',
        birthYear: '1990',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      provider.confirmOtp({
        hospitalId: 1,
        transactionId: 1,
        invoiceId: 100,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: baseCreds,
        methodCode: 'SADAD',
        amount: '25.125',
        currency: 'LYD',
        idempotencyKey: 'key-1',
        providerSessionId: 'proc-1',
        otpCode: '123456',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('verifies valid uppercase HMAC-SHA256 webhooks and rejects invalid or missing hashes', async () => {
    const queryBase: Record<string, string> = {
      gateway: 'localbankcards',
      approved: '1',
      canceled: '0',
      invoice_no: 'inv-100',
      amount: '50.25',
      transaction_id: 'tx-999',
    };
    const canonical = Object.entries(queryBase)
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const validHash = createHmac('sha256', baseCreds.secretKey)
      .update(canonical)
      .digest('hex')
      .toUpperCase();

    const okResult = await provider.parseAndVerifyWebhook({
      hospitalId: 1,
      mode: PaymentGatewayMode.SANDBOX,
      credentials: baseCreds,
      rawBody: '',
      headers: {},
      query: { ...queryBase, hashed: validHash },
      body: {},
    });
    expect(okResult.verified).toBe(true);
    expect(okResult.isPaid).toBe(true);
    expect(okResult.amountStr).toBe('50.25');

    const badResult = await provider.parseAndVerifyWebhook({
      hospitalId: 1,
      mode: PaymentGatewayMode.SANDBOX,
      credentials: baseCreds,
      rawBody: '',
      headers: {},
      query: { ...queryBase, hashed: 'INVALID' },
      body: {},
    });
    expect(badResult.verified).toBe(false);
    expect(badResult.isPaid).toBe(false);

    const missingResult = await provider.parseAndVerifyWebhook({
      hospitalId: 1,
      mode: PaymentGatewayMode.SANDBOX,
      credentials: baseCreds,
      rawBody: '',
      headers: {},
      query: queryBase,
      body: {},
    });
    expect(missingResult.verified).toBe(false);
  });
});
