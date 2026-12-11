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
  ConfirmOtpContext,
  ConfirmPaymentOutcome,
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

const DEFAULT_DPAY_ORIGIN = 'https://dpay.ly';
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
  sandbox?: boolean;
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

interface DpayDirectOpenResponse {
  message?: string;
  session_id?: number | string;
  status?: string;
  amount?: number | string;
  total?: number | string;
  pay_method?: string;
  expired_at?: string;
  payment_link?: string;
  redirect_url?: string;
  url?: string;
  sandbox?: boolean;
  detail?: string;
  errors?: Record<string, string[] | string>;
}

interface DpayDirectVerifyResponse {
  message?: string;
  payment_id?: number | string;
  status?: string;
  amount?: string | number;
  pay_method?: string;
  tx_id?: string;
  sandbox?: boolean;
  detail?: string;
  errors?: Record<string, string[] | string>;
  payment?: {
    id?: number | string;
    status?: string;
    tx_id?: string;
    amount?: string | number;
  };
}

interface DpayDirectGetSessionResponse {
  session_id?: number | string;
  status?: string;
  amount?: string | number;
  currency?: string;
  pay_method?: string;
  tx_id?: string;
  expired_at?: string;
  payment_link?: string;
  sandbox?: boolean;
  message?: string;
  detail?: string;
  errors?: Record<string, string[] | string>;
  data?: {
    original_amount?: string | number;
    reference?: string;
  } | null;
}

export function dpayAmount(value: string): string {
  const amount = Money.decimal(value);
  if (amount.lt('0.01') || amount.decimalPlaces() > 2) {
    throw new BadRequestException(
      'بوابة DPay تقبل مبالغ بحد أقصى منزلتين عشريتين فقط (0.01 د.ل) دون تقريب تلقائي',
    );
  }
  return amount.toFixed(2);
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

    const amountTwoDp = dpayAmount(ctx.amount);

    const idempotencyKey = this.resolveIdempotencyKey(ctx.idempotencyKey);
    const methodCode = ctx.methodCode.trim().toUpperCase();

    if (
      methodCode === 'EDFALI' ||
      methodCode === 'SADAD' ||
      methodCode === 'LOCAL_CARD'
    ) {
      return this.initiateDirectSession(
        ctx,
        creds,
        methodCode,
        amountTwoDp,
        idempotencyKey,
      );
    }

    return this.initiateCheckoutSession(
      ctx,
      creds,
      amountTwoDp,
      idempotencyKey,
    );
  }

  private async initiateDirectSession(
    ctx: InitiatePaymentContext,
    creds: DpayCredentials,
    methodCode: 'EDFALI' | 'SADAD' | 'LOCAL_CARD',
    amountTwoDp: string,
    idempotencyKey: string,
  ): Promise<InitiatePaymentResult> {
    const directBaseUrl = this.resolveDirectBaseUrl(creds, ctx.mode);
    const normalizedPhone = this.normalizePhone(ctx.mobileNumber);
    const birthYear = (ctx.birthYear ?? '').trim();

    if (methodCode === 'EDFALI' && !normalizedPhone) {
      throw new BadRequestException(
        'رقم الهاتف الليبي مطلوب للدفع عبر خدمة ادفع لي في DPay',
      );
    }
    if (methodCode === 'SADAD') {
      if (!normalizedPhone) {
        throw new BadRequestException(
          'رقم الهاتف الليبي مطلوب للدفع عبر خدمة سداد في DPay',
        );
      }
      if (!/^\d{4}$/.test(birthYear)) {
        throw new BadRequestException(
          'سنة الميلاد (4 أرقام) مطلوبة لخدمة سداد في DPay',
        );
      }
    }

    const payMethod =
      methodCode === 'EDFALI'
        ? 'edfali'
        : methodCode === 'SADAD'
          ? 'sadad'
          : 'moamalat';

    const requestBody: Record<string, unknown> = {
      pay_method: payMethod,
      amount: Money.toNumber(amountTwoDp),
      ...(normalizedPhone ? { customer_mobile: normalizedPhone } : {}),
      ...(methodCode === 'SADAD' ? { birth_year: Number(birthYear) } : {}),
      return_url: ctx.returnUrl,
      data: {
        description: `Invoice #${ctx.invoiceId}`,
        reference: ctx.idempotencyKey,
        hospitalId: ctx.hospitalId,
        invoiceId: ctx.invoiceId,
        transactionId: ctx.transactionId,
        methodCode,
      },
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${directBaseUrl}/payment/sessions/open`, {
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

      const payload = (await res
        .json()
        .catch(() => ({}))) as DpayDirectOpenResponse;
      const sessionId =
        payload.session_id !== undefined && payload.session_id !== null
          ? String(payload.session_id)
          : '';
      if (!res.ok || !sessionId) {
        throw new BadRequestException(
          this.extractApiErrorMessage(
            payload,
            'تعذر فتح جلسة الدفع المباشر عبر بوابة DPay',
          ),
        );
      }

      const expiresAt = payload.expired_at
        ? new Date(payload.expired_at)
        : new Date(Date.now() + 5 * 60 * 1000);

      if (methodCode === 'EDFALI' || methodCode === 'SADAD') {
        return {
          flowType: PaymentFlowType.OTP_2STEP,
          status: PaymentTransactionStatus.AWAITING_OTP,
          providerSessionId: sessionId,
          expiresAt,
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const checkoutUrl =
        payload.payment_link || payload.redirect_url || payload.url;
      if (!checkoutUrl) {
        throw new BadRequestException(
          'لم تُرجع بوابة DPay رابط الدفع للبطاقة المحلية',
        );
      }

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
      this.logger.warn(`DPay direct open failed: ${message}`);
      throw new BadRequestException('تعذر الاتصال بخادم بوابة DPay');
    } finally {
      clearTimeout(timer);
    }
  }

  private async initiateCheckoutSession(
    ctx: InitiatePaymentContext,
    creds: DpayCredentials,
    amountTwoDp: string,
    idempotencyKey: string,
  ): Promise<InitiatePaymentResult> {
    const v2BaseUrl = this.resolveV2BaseUrl(creds);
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
      const res = await fetch(`${v2BaseUrl}/checkout-sessions`, {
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

  async confirmOtp(ctx: ConfirmOtpContext): Promise<ConfirmPaymentOutcome> {
    const creds = this.extractCreds(ctx.credentials);
    const directBaseUrl = this.resolveDirectBaseUrl(creds, ctx.mode);
    const sessionIdNum = Number(ctx.providerSessionId);
    if (!Number.isInteger(sessionIdNum) || sessionIdNum <= 0) {
      throw new BadRequestException('معرف جلسة DPay غير صالح لتأكيد OTP');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${directBaseUrl}/payment/sessions/verify`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken.trim()}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          session_id: sessionIdNum,
          otp: ctx.otpCode.trim(),
        }),
        signal: controller.signal,
      });

      const payload = (await res
        .json()
        .catch(() => ({}))) as DpayDirectVerifyResponse;

      if (ctx.mode === PaymentGatewayMode.LIVE && payload.sandbox === true) {
        return {
          status: 'FAILED',
          failureCode: 'SANDBOX_SESSION_IN_LIVE_MODE',
          failureReason:
            'تم رفض جلسة اختبارية (Sandbox) داخل وضع التشغيل الفعلي LIVE',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const topStatus = String(payload.status ?? '').toLowerCase();
      const nestedStatus = String(payload.payment?.status ?? '').toLowerCase();
      const txRef =
        payload.payment?.tx_id ||
        payload.tx_id ||
        (payload.payment_id !== undefined
          ? String(payload.payment_id)
          : undefined) ||
        (payload.payment?.id !== undefined
          ? String(payload.payment.id)
          : undefined);

      if (
        res.ok &&
        (topStatus === 'paid' ||
          topStatus === 'completed' ||
          nestedStatus === 'completed' ||
          Boolean(txRef))
      ) {
        return {
          status: 'SUCCEEDED',
          gatewayReference: txRef || String(sessionIdNum),
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const errMsg = this.extractApiErrorMessage(
        payload,
        'رفضت بوابة DPay رمز التأكيد أو العملية',
      );
      if (res.status === 422) {
        return {
          status: 'RETRYABLE_OTP_ERROR',
          failureCode: 'INVALID_OTP',
          failureReason: errMsg,
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      return {
        status: 'FAILED',
        failureCode: 'DPAY_OTP_DECLINED',
        failureReason: errMsg,
        sanitizedResponse: sanitizeGatewayPayload(payload),
      };
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      const message = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`DPay confirmOtp failed: ${message}`);
      throw new BadRequestException(
        'تعذر الاتصال بخادم بوابة DPay لتأكيد الرمز',
      );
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

    if (ctx.providerSessionId.startsWith('cs_')) {
      return this.verifyCheckoutSession(ctx, creds);
    }
    return this.verifyDirectSession(ctx, creds);
  }

  private async verifyCheckoutSession(
    ctx: VerifyTransactionContext,
    creds: DpayCredentials,
  ): Promise<VerifyTransactionOutcome> {
    const v2BaseUrl = this.resolveV2BaseUrl(creds);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(
        `${v2BaseUrl}/checkout-sessions/${encodeURIComponent(ctx.providerSessionId!)}`,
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
      this.logger.warn(`DPay v2 verify failed: ${message}`);
      return { status: 'PENDING' };
    } finally {
      clearTimeout(timer);
    }
  }

  private async verifyDirectSession(
    ctx: VerifyTransactionContext,
    creds: DpayCredentials,
  ): Promise<VerifyTransactionOutcome> {
    const directBaseUrl = this.resolveDirectBaseUrl(creds, ctx.mode);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(
        `${directBaseUrl}/payment/sessions/${encodeURIComponent(ctx.providerSessionId!)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${creds.apiToken.trim()}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        },
      );
      const payload = (await res
        .json()
        .catch(() => ({}))) as DpayDirectGetSessionResponse;
      if (!res.ok) {
        return {
          status: 'PENDING',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      if (ctx.mode === PaymentGatewayMode.LIVE && payload.sandbox === true) {
        return {
          status: 'FAILED',
          failureCode: 'SANDBOX_SESSION_IN_LIVE_MODE',
          failureReason:
            'تم رفض جلسة اختبارية (Sandbox) داخل وضع التشغيل الفعلي LIVE',
          sanitizedResponse: sanitizeGatewayPayload(payload),
        };
      }

      const rawStatus = String(payload.status ?? '').toLowerCase();
      if (
        rawStatus === 'paid' ||
        rawStatus === 'completed' ||
        rawStatus === 'succeeded'
      ) {
        const preFeeAmount = payload.data?.original_amount ?? payload.amount;
        const paidCurrency = (payload.currency ?? 'LYD').toUpperCase();
        if (
          paidCurrency !== ctx.expectedCurrency.toUpperCase() ||
          preFeeAmount === undefined ||
          !Money.eq(preFeeAmount, ctx.expectedAmount)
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
            payload.tx_id ||
            (payload.session_id !== undefined
              ? String(payload.session_id)
              : ctx.providerSessionId!),
          paidAmount: Money.toDbString(preFeeAmount),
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
      this.logger.warn(`DPay direct verify failed: ${message}`);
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
    if (!webhookSecret || !signatureRaw || !ctx.rawBody) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        sanitizedPayload,
      });
    }

    if (timestampRaw) {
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
    }

    const normalizedSig = signatureRaw.replace(/^sha256=/i, '').trim();
    const sigCandidates: string[] = [];
    if (timestampRaw) {
      sigCandidates.push(
        createHmac('sha256', webhookSecret)
          .update(`${timestampRaw}.${ctx.rawBody}`)
          .digest('hex'),
      );
    }
    sigCandidates.push(
      createHmac('sha256', webhookSecret).update(ctx.rawBody).digest('hex'),
    );

    const sigMatched = sigCandidates.some((expectedSig) =>
      this.safeEqualHex(normalizedSig, expectedSig),
    );
    if (!sigMatched) {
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

    const isSandboxFlag =
      parsed.live === false || parsed.sandbox === true ? true : undefined;
    if (ctx.mode === PaymentGatewayMode.LIVE && isSandboxFlag) {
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
      dataStatus === 'completed' ||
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
      live: parsed.live === undefined ? undefined : Boolean(parsed.live),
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
    payload: {
      errors?: Record<string, string[] | string>;
      detail?: string;
      message?: string;
      title?: string;
    },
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

  private resolveOrigin(creds: DpayCredentials): string {
    const raw = (creds.baseUrl?.trim() || DEFAULT_DPAY_ORIGIN).replace(
      /\/+$/,
      '',
    );
    return raw
      .replace(/\/api\/v2$/i, '')
      .replace(/\/api\/sandbox$/i, '')
      .replace(/\/api$/i, '');
  }

  private resolveV2BaseUrl(creds: DpayCredentials): string {
    const raw = creds.baseUrl?.trim().replace(/\/+$/, '');
    if (raw && /\/api\/v2$/i.test(raw)) {
      return raw;
    }
    return `${this.resolveOrigin(creds)}/api/v2`;
  }

  private resolveDirectBaseUrl(
    creds: DpayCredentials,
    mode: PaymentGatewayMode,
  ): string {
    const isSandbox =
      mode === PaymentGatewayMode.SANDBOX ||
      creds.apiToken.trim().startsWith('sb_');
    return `${this.resolveOrigin(creds)}${isSandbox ? '/api/sandbox' : '/api'}`;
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
