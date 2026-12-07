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

    it('verifies Plutu localbankcards return callbacks using canonical & URL-encoded serialization and flags missing secretKey', async () => {
      const sdkCanonical = new URLSearchParams({
        gateway: 'localbankcards',
        approved: '1',
        canceled: '',
        invoice_no: 'gw_1_3_cfa',
        amount: '340.00',
        transaction_id: 'PLT-340-OK',
      }).toString();
      const hashed = createHmac('sha256', creds.secretKey)
        .update(sdkCanonical)
        .digest('hex')
        .toUpperCase();

      const validWithExtraQuery = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: creds,
        rawBody: '',
        headers: {},
        query: {
          gateway: 'localbankcards',
          approved: '1',
          invoice_no: 'gw_1_3_cfa',
          amount: '340.00',
          transaction_id: 'PLT-340-OK',
          extra_ui_hint: 'tab1',
          hashed,
        },
        body: {},
      });
      expect(validWithExtraQuery.verified).toBe(true);
      expect(validWithExtraQuery.isPaid).toBe(true);
      expect(validWithExtraQuery.gatewayReference).toBe('PLT-340-OK');
      expect(validWithExtraQuery.idempotencyKey).toBe('gw_1_3_cfa');

      const missingSecret = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: { apiKey: creds.apiKey, accessToken: creds.accessToken },
        rawBody: '',
        headers: {},
        query: {
          gateway: 'localbankcards',
          approved: '1',
          invoice_no: 'gw_1_3_cfa',
          hashed,
        },
        body: {},
      });
      expect(missingSecret.verified).toBe(false);
      expect(missingSecret.failureCode).toBe('MISSING_SECRET_KEY');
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

    it('sends 2dp amounts, <=64 Idempotency-Key, surfaces RFC 7807 errors, and validates DPAY A34 verify responses', async () => {
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              data: {
                id: 'cs_live_101',
                url: 'https://dpay.ly/pay/cs_live_101',
                status: 'open',
                live: true,
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 201,
          json: () =>
            Promise.resolve({
              data: {
                id: 'cs_live_longkey_102',
                url: 'https://dpay.ly/pay/cs_live_longkey_102',
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 422,
          json: () =>
            Promise.resolve({
              type: '/api/v2/problems/validation-error',
              title: 'Validation failed',
              status: 422,
              detail: 'The request body or query string failed validation.',
              errors: {
                amount: ['The amount may have at most two decimal places.'],
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              data: {
                id: 'cs_live_101',
                status: 'paid',
                live: true,
                amount: '310.75',
                currency: 'LYD',
                payment: {
                  session_id: 22,
                  pay_method: 'edfali',
                  tx_id: 'txn_live_99',
                  amount_charged: '313.86',
                  fee_amount: '3.108',
                  fee_percent: '1.000',
                  receipt_url: 'https://dpay.ly/receipt/22/tok',
                },
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              data: {
                id: 'cs_test_999',
                status: 'paid',
                live: false,
                amount: '310.75',
                currency: 'LYD',
              },
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              data: {
                id: 'cs_live_101',
                status: 'paid',
                live: true,
                amount: '10.00',
                currency: 'LYD',
              },
            }),
        } as Response);

      // 1. Strict 2dp enforcement before hitting network
      await expect(
        provider.initiate({
          hospitalId: 1,
          transactionId: 49,
          invoiceId: 59,
          idempotencyKey: 'gw_dpay_3dp',
          methodCode: 'HOSTED_CHECKOUT',
          amount: '10.005',
          currency: 'LYD',
          mode: PaymentGatewayMode.LIVE,
          credentials: creds,
          returnUrl: 'https://his.example.com/cashier',
          cancelUrl: 'https://his.example.com/cashier',
          callbackUrl: 'https://his.example.com/api/webhooks/payments/dpay/1',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(fetchMock).not.toHaveBeenCalled();

      // 2. Valid A34 initiate: sends 2dp "310.75", description, omits empty customer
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
      const firstRawBody = fetchMock.mock.calls[0]?.[1]?.body;
      const firstBody = JSON.parse(
        typeof firstRawBody === 'string' ? firstRawBody : '{}',
      ) as Record<string, unknown>;
      expect(firstBody.amount).toBe('310.75');
      expect(firstBody.description).toBe('Invoice #60');
      expect(firstBody.customer).toBeUndefined();

      // 3. Long idempotencyKey > 64 chars gets hashed deterministically to 64 hex chars
      const longKey = 'gw_' + 'x'.repeat(80);
      await provider.initiate({
        hospitalId: 1,
        transactionId: 51,
        invoiceId: 61,
        idempotencyKey: longKey,
        methodCode: 'HOSTED_CHECKOUT',
        amount: '25.000',
        currency: 'LYD',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        mobileNumber: '+218912345678',
        customerName: 'سالم علي',
        returnUrl: 'https://his.example.com/cashier',
        cancelUrl: 'https://his.example.com/cashier',
        callbackUrl: 'https://his.example.com/api/webhooks/payments/dpay/1',
      });
      const secondHeaders = fetchMock.mock.calls[1]?.[1]?.headers as Record<
        string,
        string
      >;
      expect(secondHeaders['Idempotency-Key']).toMatch(/^[0-9a-f]{64}$/);
      const secondRawBody = fetchMock.mock.calls[1]?.[1]?.body;
      const secondBody = JSON.parse(
        typeof secondRawBody === 'string' ? secondRawBody : '{}',
      ) as Record<string, unknown>;
      expect(secondBody.customer).toEqual({
        name: 'سالم علي',
        phone: '0912345678',
      });

      // 4. Surfaces RFC 7807 validation error cleanly
      await expect(
        provider.initiate({
          hospitalId: 1,
          transactionId: 52,
          invoiceId: 62,
          idempotencyKey: 'gw_dpay_422',
          methodCode: 'HOSTED_CHECKOUT',
          amount: '15.000',
          currency: 'LYD',
          mode: PaymentGatewayMode.LIVE,
          credentials: creds,
          returnUrl: 'http://insecure.local/cashier',
          cancelUrl: 'https://his.example.com/cashier',
          callbackUrl: 'https://his.example.com/api/webhooks/payments/dpay/1',
        }),
      ).rejects.toThrow('The amount may have at most two decimal places.');

      // 5. Active verify extracts data.payment.tx_id and validates pre-fee data.amount (ignores amount_charged)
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
      expect(okVerify.gatewayReference).toBe('txn_live_99');
      expect(okVerify.paidAmount).toBe('310.750');

      // 6. Rejects sandbox session when mode is LIVE
      const sandboxSessionVerify = await provider.verifyTransaction({
        hospitalId: 1,
        transactionId: 50,
        invoiceId: 60,
        idempotencyKey: 'gw_dpay_1',
        methodCode: 'HOSTED_CHECKOUT',
        expectedAmount: '310.750',
        expectedCurrency: 'LYD',
        providerSessionId: 'cs_test_999',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
      });
      expect(sandboxSessionVerify.status).toBe('FAILED');
      expect(sandboxSessionVerify.failureCode).toBe(
        'SANDBOX_SESSION_IN_LIVE_MODE',
      );

      // 7. Rejects pre-fee amount mismatch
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

    it('verifies A34 checkout.* & v1 payment.paid webhooks over rawBody, rejects >300s skew and sandbox in LIVE', async () => {
      const now = new Date('2026-12-07T12:00:00Z');
      const nowSec = Math.floor(now.getTime() / 1000);
      const staleSec = nowSec - 301;

      const sign = (ts: number, raw: string) =>
        createHmac('sha256', creds.webhookSecret)
          .update(`${ts}.${raw}`)
          .digest('hex');

      // 1. Official DPAY A34 checkout.completed top-level webhook (with PHP \/ escaped URLs in rawBody)
      const checkoutCompletedRaw =
        '{"event":"checkout.completed","live":true,"checkout_session_id":"cs_live_125","reference":"gw_dpay_125","status":"paid","amount":125.5,"currency":"LYD","payment":{"session_id":22,"pay_method":"edfali","tx_id":"txn_edfali_22","amount_charged":126.76,"fee_amount":1.255,"receipt_url":"https:\\/\\/dpay.ly\\/receipt\\/22\\/tok"}}';
      const checkoutCompletedBody = JSON.parse(checkoutCompletedRaw) as Record<
        string,
        unknown
      >;

      const ok = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: checkoutCompletedRaw,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-event': 'checkout.completed',
          'x-dpay-signature': sign(nowSec, checkoutCompletedRaw),
        },
        query: {},
        body: checkoutCompletedBody,
        now,
      });
      expect(ok.verified).toBe(true);
      expect(ok.isPaid).toBe(true);
      expect(ok.providerSessionId).toBe('cs_live_125');
      expect(ok.idempotencyKey).toBe('gw_dpay_125');
      expect(ok.gatewayReference).toBe('txn_edfali_22');
      expect(ok.amountStr).toBe('125.500');

      // 2. Official DPAY v1 payment.paid hosted checkout attempt webhook (uses data.original_amount, not fee-inclusive top-level amount)
      const v1AttemptPayload = {
        event: 'payment.paid',
        live: true,
        session_id: 22,
        status: 'paid',
        amount: 126.76,
        pay_method: 'edfali',
        tx_id: 'txn_attempt_22',
        data: {
          reference: 'gw_dpay_125',
          original_amount: 125.5,
          checkout_session_id: 'cs_live_125',
        },
      };
      const v1AttemptRaw = JSON.stringify(v1AttemptPayload);
      const okV1Attempt = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: v1AttemptRaw,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-event': 'payment.paid',
          'x-dpay-signature': sign(nowSec, v1AttemptRaw),
        },
        query: {},
        body: v1AttemptPayload,
        now,
      });
      expect(okV1Attempt.verified).toBe(true);
      expect(okV1Attempt.isPaid).toBe(true);
      expect(okV1Attempt.providerSessionId).toBe('cs_live_125');
      expect(okV1Attempt.gatewayReference).toBe('txn_attempt_22');
      expect(okV1Attempt.amountStr).toBe('125.500');

      // 3. Official DPAY A34 checkout.expired & checkout.cancelled top-level webhooks
      const expiredPayload = {
        event: 'checkout.expired',
        live: false,
        checkout_session_id: 'cs_test_40',
        reference: 'gw_dpay_exp_40',
        status: 'expired',
        amount: 40,
        currency: 'LYD',
        payment: null,
      };
      const expiredRaw = JSON.stringify(expiredPayload);
      const expiredRes = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: creds,
        rawBody: expiredRaw,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-signature': sign(nowSec, expiredRaw),
        },
        query: {},
        body: expiredPayload,
        now,
      });
      expect(expiredRes.verified).toBe(true);
      expect(expiredRes.isPaid).toBe(false);
      expect(expiredRes.isFailed).toBe(true);
      expect(expiredRes.failureCode).toBe('EXPIRED');
      expect(expiredRes.providerSessionId).toBe('cs_test_40');

      const cancelledPayload = {
        event: 'checkout.cancelled',
        live: true,
        checkout_session_id: 'cs_live_60',
        reference: 'gw_dpay_can_60',
        status: 'cancelled',
        amount: 60,
        currency: 'LYD',
        payment: null,
      };
      const cancelledRaw = JSON.stringify(cancelledPayload);
      const cancelledRes = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: cancelledRaw,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-signature': sign(nowSec, cancelledRaw),
        },
        query: {},
        body: cancelledPayload,
        now,
      });
      expect(cancelledRes.verified).toBe(true);
      expect(cancelledRes.isFailed).toBe(true);
      expect(cancelledRes.failureCode).toBe('CANCELLED');

      // 4. Stale timestamp (>300s) rejected
      const stale = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: checkoutCompletedRaw,
        headers: {
          'x-dpay-timestamp': String(staleSec),
          'x-dpay-signature': sign(staleSec, checkoutCompletedRaw),
        },
        query: {},
        body: checkoutCompletedBody,
        now,
      });
      expect(stale.verified).toBe(false);
      expect(stale.failureCode).toBe('WEBHOOK_TIMESTAMP_EXPIRED');

      // 5. Invalid signature rejected
      const invalidSig = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
        rawBody: checkoutCompletedRaw,
        headers: {
          'x-dpay-timestamp': String(nowSec),
          'x-dpay-signature': '0'.repeat(64),
        },
        query: {},
        body: checkoutCompletedBody,
        now,
      });
      expect(invalidSig.verified).toBe(false);
      expect(invalidSig.failureCode).toBe('INVALID_WEBHOOK_SIGNATURE');

      // 6. Sandbox live=false event rejected in LIVE mode
      const sandboxInLivePayload = {
        ...checkoutCompletedBody,
        live: false,
      };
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

    it('routes EDFALI & LOCAL_CARD to /api/sandbox/payment/sessions/* in SANDBOX, confirms magic OTPs (111111/424242/000000), and verifies direct sessions', async () => {
      const sbxCreds = {
        apiToken: 'sb_tk_sandbox_123',
        webhookSecret: 'whsec_sandbox_123',
        baseUrl: 'https://dpay.ly/api/v2',
      };

      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              message: 'Payment session created successfully',
              session_id: 14,
              status: 'pending',
              amount: 10.5,
              total: 10.61,
              pay_method: 'edfali',
              expired_at: '2026-12-08T12:05:00.000000Z',
              sandbox: true,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 422,
          json: () =>
            Promise.resolve({
              message:
                'Invalid OTP. In sandbox mode, use 111111 for success or 000000 to simulate final failure.',
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: false,
          status: 400,
          json: () =>
            Promise.resolve({
              message:
                'Sandbox: gateway declined the transaction (simulated final failure)',
              status: 'failed',
              session_id: 14,
              sandbox: true,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              message: 'Payment verified successfully',
              payment_id: 6,
              status: 'paid',
              amount: '10.61',
              pay_method: 'edfali',
              tx_id: 'sb_txn_14',
              sandbox: true,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              message: 'Payment session created successfully',
              session_id: 16,
              status: 'pending',
              amount: 25.5,
              total: 26.14,
              pay_method: 'moamalat',
              sandbox: true,
              payment_link: 'https://pg.dits.ly/sandbox/moamalat-pay/16/tok',
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              session_id: 16,
              status: 'paid',
              amount: '26.14',
              pay_method: 'moamalat',
              tx_id: 'sb_txn_moamalat_16',
              data: {
                original_amount: 25.5,
                fee_amount: 0.64,
              },
              sandbox: true,
            }),
        } as Response)
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              session_id: 16,
              status: 'paid',
              amount: '26.14',
              sandbox: true,
            }),
        } as Response);

      // 1. Direct EDFALI open on /api/sandbox/payment/sessions/open
      const edfaliInit = await provider.initiate({
        hospitalId: 1,
        transactionId: 70,
        invoiceId: 80,
        idempotencyKey: 'gw_dpay_sbx_edfali',
        methodCode: 'EDFALI',
        amount: '10.500',
        currency: 'LYD',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
        mobileNumber: '+218912345678',
        returnUrl: 'https://demo.alsarayatech.ly/cashier',
        cancelUrl: 'https://demo.alsarayatech.ly/cashier',
        callbackUrl:
          'https://demo.alsarayatech.ly/api/webhooks/payments/dpay/1',
      });
      expect(edfaliInit.flowType).toBe(PaymentFlowType.OTP_2STEP);
      expect(edfaliInit.status).toBe(PaymentTransactionStatus.AWAITING_OTP);
      expect(edfaliInit.providerSessionId).toBe('14');
      expect(fetchMock.mock.calls[0]?.[0]).toBe(
        'https://dpay.ly/api/sandbox/payment/sessions/open',
      );

      // 2. confirmOtp magic codes (422 retryable -> 400 failed -> 200 succeeded)
      const retryOtp = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 70,
        invoiceId: 80,
        idempotencyKey: 'gw_dpay_sbx_edfali',
        methodCode: 'EDFALI',
        amount: '10.500',
        currency: 'LYD',
        providerSessionId: '14',
        otpCode: '424242',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
      });
      expect(retryOtp.status).toBe('RETRYABLE_OTP_ERROR');
      expect(fetchMock.mock.calls[1]?.[0]).toBe(
        'https://dpay.ly/api/sandbox/payment/sessions/verify',
      );

      const failOtp = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 70,
        invoiceId: 80,
        idempotencyKey: 'gw_dpay_sbx_edfali',
        methodCode: 'EDFALI',
        amount: '10.500',
        currency: 'LYD',
        providerSessionId: '14',
        otpCode: '000000',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
      });
      expect(failOtp.status).toBe('FAILED');

      const okOtp = await provider.confirmOtp({
        hospitalId: 1,
        transactionId: 70,
        invoiceId: 80,
        idempotencyKey: 'gw_dpay_sbx_edfali',
        methodCode: 'EDFALI',
        amount: '10.500',
        currency: 'LYD',
        providerSessionId: '14',
        otpCode: '111111',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
      });
      expect(okOtp.status).toBe('SUCCEEDED');
      expect(okOtp.gatewayReference).toBe('sb_txn_14');

      // 3. Direct LOCAL_CARD (moamalat) redirect + verifySession comparing pre-fee original_amount
      const cardInit = await provider.initiate({
        hospitalId: 1,
        transactionId: 71,
        invoiceId: 81,
        idempotencyKey: 'gw_dpay_sbx_moamalat',
        methodCode: 'LOCAL_CARD',
        amount: '25.500',
        currency: 'LYD',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
        returnUrl: 'https://demo.alsarayatech.ly/cashier',
        cancelUrl: 'https://demo.alsarayatech.ly/cashier',
        callbackUrl:
          'https://demo.alsarayatech.ly/api/webhooks/payments/dpay/1',
      });
      expect(cardInit.flowType).toBe(PaymentFlowType.REDIRECT);
      expect(cardInit.providerSessionId).toBe('16');
      expect(cardInit.checkoutUrl).toBe(
        'https://pg.dits.ly/sandbox/moamalat-pay/16/tok',
      );

      const cardVerify = await provider.verifyTransaction({
        hospitalId: 1,
        transactionId: 71,
        invoiceId: 81,
        idempotencyKey: 'gw_dpay_sbx_moamalat',
        methodCode: 'LOCAL_CARD',
        expectedAmount: '25.500',
        expectedCurrency: 'LYD',
        providerSessionId: '16',
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
      });
      expect(fetchMock.mock.calls[5]?.[0]).toBe(
        'https://dpay.ly/api/sandbox/payment/sessions/16',
      );
      expect(cardVerify.status).toBe('SUCCEEDED');
      expect(cardVerify.gatewayReference).toBe('sb_txn_moamalat_16');
      expect(cardVerify.paidAmount).toBe('25.500');

      const sandboxInLiveVerify = await provider.verifyTransaction({
        hospitalId: 1,
        transactionId: 71,
        invoiceId: 81,
        idempotencyKey: 'gw_dpay_sbx_moamalat',
        methodCode: 'LOCAL_CARD',
        expectedAmount: '25.500',
        expectedCurrency: 'LYD',
        providerSessionId: '16',
        mode: PaymentGatewayMode.LIVE,
        credentials: creds,
      });
      expect(sandboxInLiveVerify.status).toBe('FAILED');
      expect(sandboxInLiveVerify.failureCode).toBe(
        'SANDBOX_SESSION_IN_LIVE_MODE',
      );

      // 4. Accepts v1 rawBody-only HMAC signature and rejects sandbox=true in LIVE mode
      const rawOnlyPayload = {
        event: 'payment.paid',
        sandbox: true,
        session_id: 14,
        status: 'paid',
        amount: 10.61,
        tx_id: 'sb_txn_14',
        data: { original_amount: 10.5 },
      };
      const rawOnlyStr = JSON.stringify(rawOnlyPayload);
      const rawOnlySig = createHmac('sha256', sbxCreds.webhookSecret)
        .update(rawOnlyStr)
        .digest('hex');

      const parsedRawSig = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.SANDBOX,
        credentials: sbxCreds,
        rawBody: rawOnlyStr,
        headers: { 'x-dpay-signature': rawOnlySig },
        query: {},
        body: rawOnlyPayload,
      });
      expect(parsedRawSig.verified).toBe(true);
      expect(parsedRawSig.isPaid).toBe(true);
      expect(parsedRawSig.providerSessionId).toBe('14');
      expect(parsedRawSig.amountStr).toBe('10.500');

      const blockedRawSigInLive = await provider.parseAndVerifyWebhook({
        hospitalId: 1,
        mode: PaymentGatewayMode.LIVE,
        credentials: sbxCreds,
        rawBody: rawOnlyStr,
        headers: { 'x-dpay-signature': rawOnlySig },
        query: {},
        body: rawOnlyPayload,
      });
      expect(blockedRawSigInLive.verified).toBe(false);
      expect(blockedRawSigInLive.failureCode).toBe(
        'SANDBOX_EVENT_IN_LIVE_MODE',
      );
    });
  });
});
