import { BadRequestException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import {
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
} from '@prisma/client';
import { sanitizeGatewayPayload } from './payment-gateway.types';
import { DpayProvider } from './providers/dpay.provider';
import { MockSandboxProvider } from './providers/mock-sandbox.provider';
import { PlutuProvider } from './providers/plutu.provider';

describe('Libyan Payment Gateway Providers', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('sanitizeGatewayPayload', () => {
    it('redacts sensitive OTP, code, token, secret, signature, and hashed fields', () => {
      const sanitized = sanitizeGatewayPayload({
        process_id: 'proc_123',
        otp: '111111',
        code: '998877',
        nested: {
          api_key: 'live_key_123',
          accessToken: 'tok_abc',
          hashed: 'ABCDEF',
          signature: 'sig_123',
          amount: '150.000',
        },
      });

      expect(sanitized).toEqual({
        process_id: 'proc_123',
        otp: '[REDACTED]',
        code: '[REDACTED]',
        nested: {
          api_key: '[REDACTED]',
          accessToken: '[REDACTED]',
          hashed: '[REDACTED]',
          signature: '[REDACTED]',
          amount: '150.000',
        },
      });
    });
  });

  describe('MockSandboxProvider', () => {
    const provider = new MockSandboxProvider();

    it('rejects LIVE mode strictly', async () => {
      await expect(
        provider.initiate({
          hospitalId: 1,
          transactionId: 10,
          invoiceId: 20,
          idempotencyKey: 'gw_1',
          methodCode: 'SANDBOX_OTP',
          amount: '50.000',
          currency: 'LYD',
          mode: PaymentGatewayMode.LIVE,
          credentials: {},
          returnUrl: 'http://localhost:5173/cashier',
          cancelUrl: 'http://localhost:5173/cashier',
          callbackUrl:
            'http://localhost:3000/api/webhooks/payments/sandbox_mock/1',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('supports 2-step OTP: 111111 succeeds, 000000 fails INSUFFICIENT_FUNDS, others retryable', async () => {
      const init = await provider.initiate({
        hospitalId: 1,
        transactionId: 11,
        invoiceId: 21,
        idempotencyKey: 'gw_otp_1',
        methodCode: 'SANDBOX_OTP',
        amount: '125.500',
        currency: 'LYD',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: {},
        returnUrl: 'http://localhost:5173/cashier',
        cancelUrl: 'http://localhost:5173/cashier',
        callbackUrl:
          'http://localhost:3000/api/webhooks/payments/sandbox_mock/1',
      });
      expect(init.flowType).toBe(PaymentFlowType.OTP_2STEP);
      expect(init.status).toBe(PaymentTransactionStatus.AWAITING_OTP);

      const ok = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 11,
        invoiceId: 21,
        idempotencyKey: 'gw_otp_1',
        methodCode: 'SANDBOX_OTP',
        amount: '125.500',
        currency: 'LYD',
        providerSessionId: init.providerSessionId,
        otpCode: '111111',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: {},
      });
      expect(ok.status).toBe('SUCCEEDED');
      expect(ok.gatewayReference).toMatch(/^SBX-OTP-11-/);

      const insufficient = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 11,
        invoiceId: 21,
        idempotencyKey: 'gw_otp_1',
        methodCode: 'SANDBOX_OTP',
        amount: '125.500',
        currency: 'LYD',
        providerSessionId: init.providerSessionId,
        otpCode: '000000',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: {},
      });
      expect(insufficient.status).toBe('FAILED');
      expect(insufficient.failureCode).toBe('INSUFFICIENT_FUNDS');

      const retryable = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 11,
        invoiceId: 21,
        idempotencyKey: 'gw_otp_1',
        methodCode: 'SANDBOX_OTP',
        amount: '125.500',
        currency: 'LYD',
        providerSessionId: init.providerSessionId,
        otpCode: '654321',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: {},
      });
      expect(retryable.status).toBe('RETRYABLE_OTP_ERROR');
    });

    it('requires valid x-sandbox-signature HMAC on webhooks and rejects missing or forged signatures', async () => {
      const payload = {
        outcome: 'SUCCEEDED',
        providerSessionId: 'sbx_sess_11',
        amount: '125.500',
      };
      const rawBody = JSON.stringify(payload);
      const validSig = provider.computeSandboxSignature(rawBody, 'my-secret');

      const missing = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: { webhookSecret: 'my-secret' },
        rawBody,
        headers: {},
        query: {},
        body: payload,
      });
      expect(missing.verified).toBe(false);

      const forged = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: { webhookSecret: 'my-secret' },
        rawBody,
        headers: { 'x-sandbox-signature': '0'.repeat(64) },
        query: {},
        body: payload,
      });
      expect(forged.verified).toBe(false);

      const valid = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: { webhookSecret: 'my-secret' },
        rawBody,
        headers: { 'x-sandbox-signature': validSig },
        query: {},
        body: payload,
      });
      expect(valid.verified).toBe(true);
      expect(valid.isPaid).toBe(true);
      expect(valid.providerSessionId).toBe('sbx_sess_11');
    });
  });

  describe('PlutuProvider', () => {
    const provider = new PlutuProvider();
    const creds = {
      apiKey: 'plutu_api_key',
      accessToken: 'plutu_access_tok',
      secretKey: 'plutu_hmac_secret',
    };

    it('enforces Secret Key and HTTPS baseUrl in LIVE validateConfig', () => {
      expect(
        provider.validateConfig(
          { apiKey: 'k', accessToken: 't' },
          PaymentGatewayMode.LIVE,
        ).ok,
      ).toBe(false);
      expect(
        provider.validateConfig(
          { ...creds, baseUrl: 'http://insecure.local' },
          PaymentGatewayMode.LIVE,
        ).ok,
      ).toBe(false);
      expect(provider.validateConfig(creds, PaymentGatewayMode.LIVE).ok).toBe(
        true,
      );
    });

    it('executes SADAD 2-step verify and confirm flow against Plutu form endpoints', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 200,
              result: { process_id: 'proc_998' },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 200,
              result: { transaction_id: 'PLT-TX-777' },
            }),
        } as Response);

      const init = await provider.initiate({
        hospitalId: 1,
        transactionId: 30,
        invoiceId: 40,
        idempotencyKey: 'gw_plutu_1',
        methodCode: 'SADAD',
        amount: '85.250',
        currency: 'LYD',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: creds,
        mobileNumber: '+218911234567',
        birthYear: '1992',
        returnUrl: 'http://localhost:5173/cashier',
        cancelUrl: 'http://localhost:5173/cashier',
        callbackUrl: 'http://localhost:3000/api/webhooks/payments/plutu/1',
      });

      expect(init.providerSessionId).toBe('proc_998');
      expect(init.flowType).toBe(PaymentFlowType.OTP_2STEP);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [verifyUrl, verifyReq] = fetchMock.mock.calls[0];
      expect(typeof verifyUrl === 'string' ? verifyUrl : '').toContain(
        '/sadadapi/verify',
      );
      const verifyBody =
        typeof verifyReq?.body === 'string' ? verifyReq.body : '';
      expect(verifyBody).toContain('mobile_number=0911234567');
      expect(verifyBody).toContain('birth_year=1992');
      expect(verifyBody).toContain('amount=85.25');

      const confirmed = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 30,
        invoiceId: 40,
        idempotencyKey: 'gw_plutu_1',
        methodCode: 'SADAD',
        amount: '85.250',
        currency: 'LYD',
        providerSessionId: init.providerSessionId,
        otpCode: '123456',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: creds,
      });

      expect(confirmed.status).toBe('SUCCEEDED');
      expect(confirmed.gatewayReference).toBe('PLT-TX-777');
    });

    it('supports LOCAL_CARD redirect initiation and verifies uppercase HMAC callbacks', async () => {
      jest.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 200,
            result: { redirect_url: 'https://checkout.plutus.ly/pay/abc' },
          }),
      } as Response);

      const init = await provider.initiate({
        hospitalId: 1,
        transactionId: 31,
        invoiceId: 41,
        idempotencyKey: 'gw_plutu_card_1',
        methodCode: 'LOCAL_CARD',
        amount: '200.000',
        currency: 'LYD',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        returnUrl: 'https://his.example.com/cashier',
        cancelUrl: 'https://his.example.com/cashier',
        callbackUrl: 'https://his.example.com/api/webhooks/payments/plutu/1',
      });
      expect(init.flowType).toBe(PaymentFlowType.REDIRECT);
      expect(init.checkoutUrl).toBe('https://checkout.plutus.ly/pay/abc');

      const callbackParams = {
        amount: '200.00',
        approved: '1',
        gateway: 'localbankcards',
        invoice_no: 'gw_plutu_card_1',
        transaction_id: 'PLT-CARD-555',
      };
      const sortedStr = Object.keys(callbackParams)
        .sort()
        .map((k) => `${k}=${callbackParams[k as keyof typeof callbackParams]}`)
        .join('&');
      const hashed = createHmac('sha256', creds.secretKey)
        .update(sortedStr)
        .digest('hex')
        .toUpperCase();

      const valid = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: '',
        headers: {},
        query: { ...callbackParams, hashed },
        body: {},
      });
      expect(valid.verified).toBe(true);
      expect(valid.isPaid).toBe(true);
      expect(valid.gatewayReference).toBe('PLT-CARD-555');

      const tampered = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: '',
        headers: {},
        query: { ...callbackParams, amount: '1.00', hashed },
        body: {},
      });
      expect(tampered.verified).toBe(false);
    });
  });

  describe('DpayProvider', () => {
    const provider = new DpayProvider();
    const creds = {
      apiToken: 'live_tk_abc123',
      webhookSecret: 'dpay_wh_secret_123',
    };

    it('rejects sb_ sandbox token or non-https baseUrl in LIVE mode', () => {
      expect(
        provider.validateConfig(
          { apiToken: 'sb_tk_123', webhookSecret: 'sec' },
          PaymentGatewayMode.LIVE,
        ).ok,
      ).toBe(false);
      expect(
        provider.validateConfig(
          { ...creds, baseUrl: 'http://localhost:4000' },
          PaymentGatewayMode.LIVE,
        ).ok,
      ).toBe(false);
      expect(provider.validateConfig(creds, PaymentGatewayMode.LIVE).ok).toBe(
        true,
      );
    });

    it('creates checkout session with Idempotency-Key and validates active verify amount precision', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                id: 'cs_live_101',
                url: 'https://pay.dpay.ly/cs_live_101',
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                id: 'cs_live_101',
                status: 'paid',
                amount: '310.750',
                currency: 'LYD',
                payment_id: 'dpay_pay_99',
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              success: true,
              data: {
                id: 'cs_live_101',
                status: 'paid',
                amount: '10.000',
                currency: 'LYD',
              },
            }),
        } as Response);

      const init = await provider.initiate({
        hospitalId: 1,
        transactionId: 50,
        invoiceId: 60,
        idempotencyKey: 'gw_dpay_1',
        methodCode: 'HOSTED_CHECKOUT',
        amount: '310.750',
        currency: 'LYD',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        returnUrl: 'https://his.example.com/cashier',
        cancelUrl: 'https://his.example.com/cashier',
        callbackUrl: 'https://his.example.com/api/webhooks/payments/dpay/1',
      });
      expect(init.providerSessionId).toBe('cs_live_101');
      expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
        'Idempotency-Key': 'gw_dpay_1',
      });

      const okVerify = await provider.verifyTransaction({
        hospitalId: 1,
        transactionId: 50,
        invoiceId: 60,
        idempotencyKey: 'gw_dpay_1',
        methodCode: 'HOSTED_CHECKOUT',
        expectedAmount: '310.750',
        expectedCurrency: 'LYD',
        providerSessionId: 'cs_live_101',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
      });
      expect(okVerify.status).toBe('SUCCEEDED');
      expect(okVerify.gatewayReference).toBe('dpay_pay_99');

      const mismatchVerify = await provider.verifyTransaction({
        hospitalId: 1,
        transactionId: 50,
        invoiceId: 60,
        idempotencyKey: 'gw_dpay_1',
        methodCode: 'HOSTED_CHECKOUT',
        expectedAmount: '310.750',
        expectedCurrency: 'LYD',
        providerSessionId: 'cs_live_101',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
      });
      expect(mismatchVerify.status).toBe('FAILED');
      expect(mismatchVerify.failureCode).toBe('AMOUNT_MISMATCH');
    });

    it('verifies X-DPAY-Signature over timestamp.rawBody, rejects >300s skew and rejects live=false in LIVE', async () => {
      const now = new Date('2026-12-07T12:00:00Z');
      const nowSec = Math.floor(now.getTime() / 1000);
      const staleSec = nowSec - 301;

      const sign = (ts: number, raw: string) =>
        createHmac('sha256', creds.webhookSecret)
          .update(`${ts}.${raw}`)
          .digest('hex');

      const validPayload = {
        event: 'checkout.session.completed',
        live: true,
        data: {
          id: 'cs_live_101',
          reference: 'gw_dpay_1',
          payment_id: 'dpay_pay_99',
          status: 'paid',
          amount: '310.750',
          currency: 'LYD',
        },
      };
      const rawValid = JSON.stringify(validPayload);

      const ok = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: rawValid,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-signature': sign(nowSec, rawValid),
        },
        query: {},
        body: validPayload,
        now,
      });
      expect(ok.verified).toBe(true);
      expect(ok.isPaid).toBe(true);
      expect(ok.gatewayReference).toBe('dpay_pay_99');

      const stale = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: rawValid,
        headers: {
          'x-dpay-timestamp': String(staleSec),
          'x-dpay-signature': sign(staleSec, rawValid),
        },
        query: {},
        body: validPayload,
        now,
      });
      expect(stale.verified).toBe(false);
      expect(stale.failureCode).toBe('WEBHOOK_TIMESTAMP_EXPIRED');

      const sandboxInLivePayload = { ...validPayload, live: false };
      const rawSandboxInLive = JSON.stringify(sandboxInLivePayload);
      const sandboxInLive = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: rawSandboxInLive,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-signature': sign(nowSec, rawSandboxInLive),
        },
        query: {},
        body: sandboxInLivePayload,
        now,
      });
      expect(sandboxInLive.verified).toBe(false);
      expect(sandboxInLive.failureCode).toBe('SANDBOX_EVENT_IN_LIVE_MODE');
      expect(PaymentGatewayProvider.DPAY).toBe('DPAY');
    });
  });
});
