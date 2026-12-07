import { BadRequestException, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
} from '@prisma/client';
import {
  ConfirmOtpContext,
  ConfirmPaymentOutcome,
  ConfigValidationResult,
  GatewayCredentials,
  IPaymentProvider,
  InitiatePaymentContext,
  InitiatePaymentResult,
  ParsedWebhookEvent,
  SandboxCredentials,
  VerifyTransactionContext,
  VerifyTransactionOutcome,
  WebhookVerificationContext,
  sanitizeGatewayPayload,
} from '../payment-gateway.types';

const DEFAULT_SANDBOX_SECRET = 'saraya-sandbox-webhook-secret';

@Injectable()
export class MockSandboxProvider implements IPaymentProvider {
  readonly provider = PaymentGatewayProvider.SANDBOX_MOCK;
  readonly supportsActiveVerify = true;
  readonly supportsRefund = false;

  private sandboxModeRejection(
    mode: PaymentGatewayMode,
  ): BadRequestException | null {
    if (mode === PaymentGatewayMode.LIVE) {
      return new BadRequestException(
        'مزود المحاكاة SANDBOX_MOCK غير مسموح به في وضع التشغيل الفعلي LIVE',
      );
    }
    return null;
  }

  validateConfig(
    _credentials: GatewayCredentials,
    mode: PaymentGatewayMode,
  ): ConfigValidationResult {
    const modeErr = this.sandboxModeRejection(mode);
    if (modeErr) throw modeErr;
    return {
      ok: true,
      message: 'بيئة المحاكاة Sandbox جاهزة (OTP 111111 للنجاح، 000000 للرفض)',
      checkedAt: new Date().toISOString(),
    };
  }

  initiate(ctx: InitiatePaymentContext): Promise<InitiatePaymentResult> {
    const modeErr = this.sandboxModeRejection(ctx.mode);
    if (modeErr) return Promise.reject(modeErr);
    const sessionId = `sbx_sess_${ctx.transactionId}_${Date.now()}`;
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    if (
      ctx.methodCode === 'SANDBOX_OTP' ||
      ctx.methodCode === 'SADAD' ||
      ctx.methodCode === 'EDFALI'
    ) {
      return Promise.resolve({
        flowType: PaymentFlowType.OTP_2STEP,
        status: PaymentTransactionStatus.AWAITING_OTP,
        providerSessionId: sessionId,
        expiresAt,
        sanitizedResponse: {
          mode: 'SANDBOX',
          hint: 'Use OTP 111111 to succeed or 000000 to decline',
          process_id: sessionId,
        },
      });
    }

    const sep = ctx.returnUrl.includes('?') ? '&' : '?';
    const checkoutUrl = `${ctx.returnUrl}${sep}sandbox=1&txId=${ctx.transactionId}&sessionId=${encodeURIComponent(sessionId)}`;

    return Promise.resolve({
      flowType: PaymentFlowType.REDIRECT,
      status: PaymentTransactionStatus.PROCESSING,
      providerSessionId: sessionId,
      checkoutUrl,
      expiresAt,
      sanitizedResponse: {
        mode: 'SANDBOX',
        session_id: sessionId,
        checkout_url: checkoutUrl,
      },
    });
  }

  confirmOtp(ctx: ConfirmOtpContext): Promise<ConfirmPaymentOutcome> {
    const modeErr = this.sandboxModeRejection(ctx.mode);
    if (modeErr) return Promise.reject(modeErr);
    const trimmed = ctx.otpCode.trim();
    if (trimmed === '111111') {
      return Promise.resolve({
        status: 'SUCCEEDED',
        gatewayReference: `SBX-OTP-${ctx.transactionId}-${Date.now()}`,
        sanitizedResponse: { approved: true, sandbox: true },
      });
    }
    if (trimmed === '000000') {
      return Promise.resolve({
        status: 'FAILED',
        failureCode: 'INSUFFICIENT_FUNDS',
        failureReason: 'رصيد غير كافٍ (محاكاة رفض Sandbox)',
        sanitizedResponse: { approved: false, reason: 'INSUFFICIENT_FUNDS' },
      });
    }
    return Promise.resolve({
      status: 'RETRYABLE_OTP_ERROR',
      failureCode: 'INVALID_OTP',
      failureReason:
        'رمز التحقق غير صحيح في بيئة المحاكاة (استخدم 111111 للنجاح أو 000000 للرفض)',
    });
  }

  verifyTransaction(
    ctx: VerifyTransactionContext,
  ): Promise<VerifyTransactionOutcome> {
    const modeErr = this.sandboxModeRejection(ctx.mode);
    if (modeErr) return Promise.reject(modeErr);
    if (ctx.gatewayReference) {
      return Promise.resolve({
        status: 'SUCCEEDED',
        gatewayReference: ctx.gatewayReference,
        paidAmount: ctx.expectedAmount,
        paidCurrency: ctx.expectedCurrency,
      });
    }
    return Promise.resolve({ status: 'PENDING' });
  }

  parseAndVerifyWebhook(
    ctx: WebhookVerificationContext,
  ): Promise<ParsedWebhookEvent> {
    const modeErr = this.sandboxModeRejection(ctx.mode);
    if (modeErr) return Promise.reject(modeErr);
    const creds = ctx.credentials as SandboxCredentials;
    const secret = creds.webhookSecret?.trim() || DEFAULT_SANDBOX_SECRET;

    const sigHeader = this.readHeader(ctx.headers, 'x-sandbox-signature');
    if (!sigHeader) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        failureCode: 'MISSING_WEBHOOK_SIGNATURE',
        sanitizedPayload: sanitizeGatewayPayload(ctx.body),
      });
    }

    const expected = createHmac('sha256', secret)
      .update(ctx.rawBody || JSON.stringify(ctx.body ?? {}))
      .digest('hex');
    if (!this.safeEqualHex(sigHeader, expected)) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        failureCode: 'INVALID_WEBHOOK_SIGNATURE',
        sanitizedPayload: sanitizeGatewayPayload(ctx.body),
      });
    }

    const rawOutcome = ctx.body?.outcome;
    const outcome =
      typeof rawOutcome === 'string' ? rawOutcome.trim().toUpperCase() : '';
    const isPaid = outcome === 'SUCCEEDED' || outcome === 'PAID';
    const isFailed = outcome === 'FAILED' || outcome === 'CANCELLED';

    return Promise.resolve({
      verified: true,
      isPaid,
      isFailed,
      providerSessionId: this.strOrUndef(ctx.body.providerSessionId),
      gatewayReference:
        this.strOrUndef(ctx.body.gatewayReference) ??
        (isPaid ? `SBX-WH-${Date.now()}` : undefined),
      idempotencyKey: this.strOrUndef(ctx.body.idempotencyKey),
      amountStr: this.strOrUndef(ctx.body.amount),
      currency: this.strOrUndef(ctx.body.currency) ?? 'LYD',
      live: false,
      failureCode: isFailed ? 'SANDBOX_DECLINED' : undefined,
      failureReason: this.strOrUndef(ctx.body.failureReason),
      sanitizedPayload: sanitizeGatewayPayload(ctx.body),
    });
  }

  computeSandboxSignature(rawBody: string, secret?: string): string {
    return createHmac('sha256', secret?.trim() || DEFAULT_SANDBOX_SECRET)
      .update(rawBody)
      .digest('hex');
  }

  private readHeader(
    headers: Record<string, string | string[] | undefined>,
    name: string,
  ): string | undefined {
    const val = headers[name.toLowerCase()];
    return Array.isArray(val) ? val[0] : val;
  }

  private safeEqualHex(actual: string, expected: string): boolean {
    const a = Buffer.from(actual.trim().toLowerCase(), 'utf8');
    const b = Buffer.from(expected.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(a, b);
  }

  private strOrUndef(val: unknown): string | undefined {
    return typeof val === 'string' && val.trim() ? val.trim() : undefined;
  }
}
