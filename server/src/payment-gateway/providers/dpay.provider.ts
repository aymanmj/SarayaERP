import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
} from '@prisma/client';
import { Money } from '../../common/utils/money.util';
import {
  ConfigValidationResult,
  DpayCredentials,
  GatewayCredentials,
  IPaymentProvider,
  InitiatePaymentContext,
  InitiatePaymentResult,
  ParsedWebhookEvent,
  VerifyTransactionContext,
  VerifyTransactionOutcome,
  WebhookVerificationContext,
  sanitizeGatewayPayload,
} from '../payment-gateway.types';

const DEFAULT_DPAY_BASE_URL = 'https://dpay.ly/api/v2';
const MAX_WEBHOOK_SKEW_SECONDS = 300;
const MAX_DPAY_IDEMPOTENCY_KEY_LENGTH = 64;

interface DpayWinningPayment {
  session_id?: number | string;
  pay_method?: string;
  tx_id?: string;
  amount_charged?: string | number;
  fee_amount?: string | number;
  fee_percent?: string | number;
  paid_at?: string;
  receipt_url?: string | null;
}

interface DpaySessionPayload {
  id?: string;
  checkout_session_id?: string;
  session_id?: number | string;
  url?: string;
  checkout_url?: string;
  status?: string;
  live?: boolean;
  amount?: string | number;
  original_amount?: string | number;
  currency?: string;
  reference?: string;
  payment_id?: string;
  transaction_id?: string;
  tx_id?: string;
  payment?: DpayWinningPayment | null;
  expires_at?: string;
}

interface DpayApiResponse {
  success?: boolean;
  message?: string;
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  code?: string;
  errors?: Record<string, string[] | string>;
  data?: DpaySessionPayload;
}

@Injectable()
export class DpayProvider implements IPaymentProvider {
  readonly provider = PaymentGatewayProvider.DPAY;
  readonly supportsActiveVerify = true;
  readonly supportsRefund = false;
  private readonly logger = new Logger(DpayProvider.name);

  validateConfig(
    credentials: GatewayCredentials,
    mode: PaymentGatewayMode,
  ): ConfigValidationResult {
    const creds = credentials as DpayCredentials;
    if (!creds.apiToken?.trim()) {
      return {
        ok: false,
        message: 'يلزم إدخال API Token لبوابة DPay',
        checkedAt: new Date().toISOString(),
      };
    }
    if (
      mode === PaymentGatewayMode.LIVE &&
      creds.apiToken.trim().startsWith('sb_')
    ) {
      return {
        ok: false,
        message:
          'لا يمكن استخدام مفتاح الاختبار sb_ في وضع التشغيل الفعلي LIVE',
        checkedAt: new Date().toISOString(),
      };
    }
    if (mode === PaymentGatewayMode.LIVE && !creds.webhookSecret?.trim()) {
      return {
        ok: false,
        message:
          'يلزم إدخال Webhook Secret للتحقق من إشعارات DPay في الوضع الفعلي',
        checkedAt: new Date().toISOString(),
      };
    }
    if (
      mode === PaymentGatewayMode.LIVE &&
      creds.baseUrl?.trim() &&
      !creds.baseUrl.trim().startsWith('https://')
    ) {
      return {
        ok: false,
        message: 'يجب أن يبدأ عنوان DPay API بـ https:// في الوضع الفعلي LIVE',
        checkedAt: new Date().toISOString(),
      };
    }
    return {
      ok: true,
      message: 'إعدادات DPay صالحة ومطابقة للمعيار',
      checkedAt: new Date().toISOString(),
    };
  }

  async initiate(ctx: InitiatePaymentContext): Promise<InitiatePaymentResult> {
    const creds = this.extractCreds(ctx.credentials);
    const baseUrl = this.resolveBaseUrl(creds);

    const amountTwoDp = Money.decimal(ctx.amount).toFixed(2);
    if (!Money.eq(amountTwoDp, ctx.amount)) {
      throw new BadRequestException(
        'بوابة DPay تقبل مبالغ بحد أقصى منزلتين عشريتين فقط (0.01 د.ل) دون تقريب تلقائي',
      );
    }

    const idempotencyKey = this.resolveIdempotencyKey(ctx.idempotencyKey);
    const normalizedPhone = this.normalizePhone(ctx.mobileNumber);
    const customerName = ctx.customerName?.trim();
    const customer =
      customerName || normalizedPhone
        ? {
            ...(customerName ? { name: customerName } : {}),
            ...(normalizedPhone ? { phone: normalizedPhone } : {}),
          }
        : undefined;

    const requestBody = {
      amount: amountTwoDp,
      currency: ctx.currency || 'LYD',
      description: `Invoice #${ctx.invoiceId}`,
      reference: ctx.idempotencyKey,
      return_url: ctx.returnUrl,
      cancel_url: ctx.cancelUrl,
      ...(customer ? { customer } : {}),
      metadata: {
        hospitalId: ctx.hospitalId,
        invoiceId: ctx.invoiceId,
        transactionId: ctx.transactionId,
        methodCode: ctx.methodCode,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${baseUrl}/checkout-sessions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken.trim()}`,
          'Idempotency-Key': idempotencyKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });

      const payload = (await res.json().catch(() => ({}))) as DpayApiResponse;
      const sessionId = payload.data?.id;
      const checkoutUrl = payload.data?.url || payload.data?.checkout_url;
      if (!res.ok || !sessionId || !checkoutUrl) {
        throw new BadRequestException(
          this.extractApiErrorMessage(
            payload,
            'تعذر إنشاء جلسة الدفع عبر بوابة DPay',
          ),
        );
      }

      const expiresAt = payload.data?.expires_at
        ? new Date(payload.data.expires_at)
        : new Date(Date.now() + 20 * 60 * 1000);

      return {
        flowType: PaymentFlowType.REDIRECT,
        status: PaymentTransactionStatus.PROCESSING,
        providerSessionId: sessionId,
        checkoutUrl,
        expiresAt,
        sanitizedResponse: sanitizeGatewayPayload(payload),
      };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      const message = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`DPay initiate failed: ${message}`);
      throw new BadRequestException('تعذر الاتصال بخادم بوابة DPay');
    } finally {
      clearTimeout(timer);
    }
  }

  async verifyTransaction(
    ctx: VerifyTransactionContext,
  ): Promise<VerifyTransactionOutcome> {
    if (!ctx.providerSessionId) {
      return { status: 'PENDING' };
    }
    const creds = this.extractCreds(ctx.credentials);
    const baseUrl = this.resolveBaseUrl(creds);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(
        `${baseUrl}/checkout-sessions/${encodeURIComponent(ctx.providerSessionId)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${creds.apiToken.trim()}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      const payload = (await res.json().catch(() => ({}))) as DpayApiResponse;
      if (!res.ok || !payload.data) {
        return {
          status: 'PENDING',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const data = payload.data;
      if (ctx.mode === PaymentGatewayMode.LIVE && data.live === false) {
        return {
          status: 'FAILED',
          failureCode: 'SANDBOX_SESSION_IN_LIVE_MODE',
          failureReason:
            'تم رفض جلسة اختبارية (Sandbox) داخل وضع التشغيل الفعلي LIVE',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const rawStatus = String(data.status ?? '').toLowerCase();
      if (rawStatus === 'paid' || rawStatus === 'succeeded') {
        const paidCurrency = (data.currency ?? 'LYD').toUpperCase();
        if (
          paidCurrency !== ctx.expectedCurrency.toUpperCase() ||
          data.amount === undefined ||
          !Money.eq(data.amount, ctx.expectedAmount)
        ) {
          return {
            status: 'FAILED',
            failureCode: 'AMOUNT_MISMATCH',
            failureReason: 'المبلغ أو العملة الواردة من DPay لا تطابق الفاتورة',
            sanitizedResponse: sanitizeGatewayPayload(payload),
          };
        }
        return {
          status: 'SUCCEEDED',
          gatewayReference:
            data.payment?.tx_id ||
            data.payment_id ||
            data.transaction_id ||
            data.tx_id ||
            data.id ||
            undefined,
          paidAmount: Money.toDbString(data.amount),
          paidCurrency,
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      if (rawStatus === 'expired') {
        return {
          status: 'EXPIRED',
          failureCode: 'SESSION_EXPIRED',
          failureReason: 'انتهت صلاحية جلسة الدفع في DPay',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      if (rawStatus === 'failed' || rawStatus === 'cancelled') {
        return {
          status: 'FAILED',
          failureCode: rawStatus.toUpperCase(),
          failureReason: 'فشل الدفع أو تم إلغاؤه عبر بوابة DPay',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      return {
        status: 'PENDING',
        sanitizedResponse: sanitizeGatewayPayload(payload),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`DPay verify failed: ${message}`);
      return { status: 'PENDING' };
    } finally {
      clearTimeout(timer);
    }
  }

  parseAndVerifyWebhook(
    ctx: WebhookVerificationContext,
  ): Promise<ParsedWebhookEvent> {
    const creds = this.extractCreds(ctx.credentials);
    const webhookSecret = creds.webhookSecret?.trim();
    const sanitizedPayload = sanitizeGatewayPayload(ctx.body);

    const timestampRaw = this.readHeader(ctx.headers, 'x-dpay-timestamp');
    const signatureRaw = this.readHeader(ctx.headers, 'x-dpay-signature');
    if (!webhookSecret || !timestampRaw || !signatureRaw || !ctx.rawBody) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        sanitizedPayload,
      });
    }

    const timestampSec = Number(timestampRaw);
    const nowSec = Math.floor((ctx.now ?? new Date()).getTime() / 1000);
    if (
      !Number.isFinite(timestampSec) ||
      Math.abs(nowSec - timestampSec) > MAX_WEBHOOK_SKEW_SECONDS
    ) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        failureCode: 'WEBHOOK_TIMESTAMP_EXPIRED',
        sanitizedPayload,
      });
    }

    const expectedSig = createHmac('sha256', webhookSecret)
      .update(`${timestampRaw}.${ctx.rawBody}`)
      .digest('hex');
    const normalizedSig = signatureRaw.replace(/^sha256=/i, '').trim();
    if (!this.safeEqualHex(normalizedSig, expectedSig)) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        failureCode: 'INVALID_WEBHOOK_SIGNATURE',
        sanitizedPayload,
      });
    }

    let parsed: Record<string, unknown> = ctx.body;
    try {
      parsed = JSON.parse(ctx.rawBody) as Record<string, unknown>;
    } catch {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        sanitizedPayload,
      });
    }

    const isLivePayload =
      parsed.live === undefined ? undefined : Boolean(parsed.live);
    if (ctx.mode === PaymentGatewayMode.LIVE && isLivePayload === false) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        live: false,
        failureCode: 'SANDBOX_EVENT_IN_LIVE_MODE',
        failureReason: 'رفض إشعار Sandbox داخل بيئة التشغيل الفعلي LIVE',
        sanitizedPayload: sanitizeGatewayPayload(parsed),
      });
    }

    const nestedData =
      parsed.data && typeof parsed.data === 'object'
        ? (parsed.data as DpaySessionPayload)
        : undefined;
    const topLevel = parsed as unknown as DpaySessionPayload;

    const rawEvent =
      typeof parsed.event === 'string'
        ? parsed.event
        : typeof parsed.type === 'string'
          ? parsed.type
          : (this.readHeader(ctx.headers, 'x-dpay-event') ?? '');
    const eventType = rawEvent.toLowerCase();
    const rawStatus = topLevel.status ?? nestedData?.status;
    const dataStatus =
      typeof rawStatus === 'string' ? rawStatus.toLowerCase() : '';

    const isPaid =
      eventType === 'checkout.completed' ||
      eventType === 'checkout.session.completed' ||
      eventType === 'payment.paid' ||
      eventType === 'payment.succeeded' ||
      dataStatus === 'paid' ||
      dataStatus === 'succeeded';
    const isFailed =
      !isPaid &&
      (eventType.includes('failed') ||
        eventType.includes('expired') ||
        eventType.includes('cancelled') ||
        dataStatus === 'failed' ||
        dataStatus === 'expired' ||
        dataStatus === 'cancelled');

    const rawAmount =
      nestedData?.original_amount !== undefined &&
      nestedData.original_amount !== null
        ? nestedData.original_amount
        : topLevel.amount !== undefined && topLevel.amount !== null
          ? topLevel.amount
          : nestedData?.amount;

    const providerSessionId =
      topLevel.checkout_session_id ||
      nestedData?.checkout_session_id ||
      nestedData?.id ||
      topLevel.id ||
      (topLevel.session_id !== undefined
        ? String(topLevel.session_id)
        : undefined);

    return Promise.resolve({
      verified: true,
      isPaid,
      isFailed,
      providerSessionId,
      gatewayReference:
        topLevel.payment?.tx_id ||
        nestedData?.payment?.tx_id ||
        topLevel.tx_id ||
        nestedData?.payment_id ||
        nestedData?.transaction_id ||
        topLevel.checkout_session_id ||
        nestedData?.checkout_session_id ||
        nestedData?.id ||
        undefined,
      idempotencyKey: topLevel.reference || nestedData?.reference || undefined,
      amountStr:
        rawAmount !== undefined && rawAmount !== null
          ? Money.toDbString(rawAmount)
          : undefined,
      currency: (
        topLevel.currency ||
        nestedData?.currency ||
        'LYD'
      ).toUpperCase(),
      live: isLivePayload,
      failureCode: isFailed
        ? (dataStatus || eventType || 'DPAY_FAILED').toUpperCase()
        : undefined,
      failureReason: isFailed ? 'رفض أو إلغاء عملية الدفع في DPay' : undefined,
      sanitizedPayload: sanitizeGatewayPayload(parsed),
    });
  }

  private resolveIdempotencyKey(raw: string): string {
    const trimmed = raw.trim();
    if (trimmed.length <= MAX_DPAY_IDEMPOTENCY_KEY_LENGTH) {
      return trimmed;
    }
    return createHash('sha256').update(trimmed).digest('hex');
  }

  private normalizePhone(raw?: string): string {
    const digits = (raw ?? '').replace(/[\s\-+()]/g, '');
    if (!digits) return '';
    if (digits.startsWith('218') && digits.length >= 12) {
      return `0${digits.slice(3)}`;
    }
    return digits;
  }

  private extractApiErrorMessage(
    payload: DpayApiResponse,
    fallback: string,
  ): string {
    if (payload.errors && typeof payload.errors === 'object') {
      for (const value of Object.values(payload.errors)) {
        if (Array.isArray(value) && typeof value[0] === 'string' && value[0]) {
          return value[0];
        }
        if (typeof value === 'string' && value) {
          return value;
        }
      }
    }
    return payload.detail || payload.message || payload.title || fallback;
  }

  private extractCreds(credentials: GatewayCredentials): DpayCredentials {
    const creds = credentials as DpayCredentials;
    if (!creds.apiToken?.trim()) {
      throw new BadRequestException('بيانات اعتماد DPay غير مكتملة');
    }
    return creds;
  }

  private resolveBaseUrl(creds: DpayCredentials): string {
    return (creds.baseUrl?.trim() || DEFAULT_DPAY_BASE_URL).replace(/\/+$/, '');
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
}
