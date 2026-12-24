import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
} from '@prisma/client';
import { Money } from '../../common/utils/money.util';
import {
  ConfirmOtpContext,
  ConfirmPaymentOutcome,
  ConfigValidationResult,
  GatewayCredentials,
  IPaymentProvider,
  InitiatePaymentContext,
  InitiatePaymentResult,
  ParsedWebhookEvent,
  PlutuCredentials,
  WebhookVerificationContext,
  sanitizeGatewayPayload,
} from '../payment-gateway.types';

const DEFAULT_PLUTU_BASE_URL = 'https://api.plutus.ly/api/v1/transaction';

export function plutuAmount(value: string | number): string {
  const amount = Money.decimal(value);
  if (amount.lt('0.01') || amount.decimalPlaces() > 2) {
    throw new BadRequestException(
      'بوابة بلوتو (Plutu) تقبل مبالغ بحد أقصى منزلتين عشريتين فقط (0.01 د.ل) دون تقريب تلقائي',
    );
  }
  return amount.toFixed(2);
}

interface PlutuApiResponse {
  status?: number;
  message?: string;
  error?: {
    code?: string;
    message?: string;
  };
  result?: {
    process_id?: string | number;
    transaction_id?: string | number;
    amount?: string | number;
    redirect_url?: string;
    checkout_url?: string;
    url?: string;
    approved?: boolean | number | string;
  };
}

@Injectable()
export class PlutuProvider implements IPaymentProvider {
  readonly provider = PaymentGatewayProvider.PLUTU;
  readonly supportsActiveVerify = false;
  readonly supportsRefund = false;
  private readonly logger = new Logger(PlutuProvider.name);

  validateConfig(
    credentials: GatewayCredentials,
    mode: PaymentGatewayMode,
  ): ConfigValidationResult {
    const creds = credentials as PlutuCredentials;
    if (!creds.apiKey?.trim() || !creds.accessToken?.trim()) {
      return {
        ok: false,
        message: 'يلزم إدخال X-API-KEY و Access Token لبوابة بلوتو (Plutu)',
        checkedAt: new Date().toISOString(),
      };
    }
    if (mode === PaymentGatewayMode.LIVE && !creds.secretKey?.trim()) {
      return {
        ok: false,
        message:
          'يلزم إدخال Secret Key للتحقق من توقيع HMAC في وضع التشغيل الفعلي LIVE',
        checkedAt: new Date().toISOString(),
      };
    }
    if (
      mode === PaymentGatewayMode.LIVE &&
      creds.baseUrl &&
      !creds.baseUrl.startsWith('https://')
    ) {
      return {
        ok: false,
        message: 'يجب أن يبدأ عنوان Plutu API بـ https:// في الوضع الفعلي LIVE',
        checkedAt: new Date().toISOString(),
      };
    }
    return {
      ok: true,
      message: 'صيغة مفاتيح بلوتو (Plutu) صالحة ومكتملة',
      checkedAt: new Date().toISOString(),
    };
  }

  async initiate(ctx: InitiatePaymentContext): Promise<InitiatePaymentResult> {
    const creds = this.extractCreds(ctx.credentials);
    const baseUrl = this.resolveBaseUrl(creds);
    const amountStr = plutuAmount(ctx.amount);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    if (ctx.methodCode === 'SADAD') {
      const mobile = this.normalizeMobile(ctx.mobileNumber);
      const birthYear = (ctx.birthYear ?? '').trim();
      if (!mobile) {
        throw new BadRequestException(
          'رقم الهاتف الليبي مطلوب للدفع عبر خدمة سداد',
        );
      }
      if (!/^\d{4}$/.test(birthYear)) {
        throw new BadRequestException(
          'سنة الميلاد (4 أرقام) مطلوبة للتحقق من حساب سداد',
        );
      }
      const res = await this.postForm(`${baseUrl}/sadadapi/verify`, creds, {
        mobile_number: mobile,
        birth_year: birthYear,
        amount: amountStr,
      });
      const processId = res.result?.process_id;
      if (!processId) {
        throw new BadRequestException(
          res.error?.message || res.message || 'تعذر بدء عملية التحقق عبر سداد',
        );
      }
      return {
        flowType: PaymentFlowType.OTP_2STEP,
        status: PaymentTransactionStatus.AWAITING_OTP,
        providerSessionId: String(processId),
        expiresAt,
        sanitizedResponse: sanitizeGatewayPayload(res),
      };
    }

    if (ctx.methodCode === 'EDFALI') {
      const mobile = this.normalizeMobile(ctx.mobileNumber);
      if (!mobile) {
        throw new BadRequestException(
          'رقم الهاتف الليبي مطلوب للدفع عبر خدمة ادفع لي',
        );
      }
      const res = await this.postForm(`${baseUrl}/edfali/verify`, creds, {
        mobile_number: mobile,
        amount: amountStr,
      });
      const processId = res.result?.process_id;
      if (!processId) {
        throw new BadRequestException(
          res.error?.message ||
            res.message ||
            'تعذر بدء عملية التحقق عبر ادفع لي',
        );
      }
      return {
        flowType: PaymentFlowType.OTP_2STEP,
        status: PaymentTransactionStatus.AWAITING_OTP,
        providerSessionId: String(processId),
        expiresAt,
        sanitizedResponse: sanitizeGatewayPayload(res),
      };
    }

    if (ctx.methodCode === 'LOCAL_CARD' || ctx.methodCode === 'TLYNC') {
      const gw = ctx.methodCode === 'LOCAL_CARD' ? 'localbankcards' : 'tlync';
      const body: Record<string, string> = {
        amount: amountStr,
        invoice_no: ctx.idempotencyKey,
        return_url: ctx.returnUrl,
        callback_url: ctx.callbackUrl,
      };
      if (ctx.methodCode === 'TLYNC' && ctx.mobileNumber?.trim()) {
        body.mobile_number = this.normalizeMobile(ctx.mobileNumber);
      }
      const res = await this.postForm(`${baseUrl}/${gw}/confirm`, creds, body);
      const checkoutUrl =
        res.result?.redirect_url || res.result?.checkout_url || res.result?.url;
      if (!checkoutUrl) {
        throw new BadRequestException(
          res.error?.message || res.message || 'لم ترجع بوابة بلوتو رابط الدفع',
        );
      }
      return {
        flowType: PaymentFlowType.REDIRECT,
        status: PaymentTransactionStatus.PROCESSING,
        providerSessionId: ctx.idempotencyKey,
        checkoutUrl,
        expiresAt,
        sanitizedResponse: sanitizeGatewayPayload(res),
      };
    }

    throw new BadRequestException(
      `وسيلة الدفع ${ctx.methodCode} غير مدعومة لدى مزود Plutu`,
    );
  }

  async confirmOtp(ctx: ConfirmOtpContext): Promise<ConfirmPaymentOutcome> {
    const creds = this.extractCreds(ctx.credentials);
    const baseUrl = this.resolveBaseUrl(creds);
    const amountStr = plutuAmount(ctx.amount);
    const gw =
      ctx.methodCode === 'SADAD'
        ? 'sadadapi'
        : ctx.methodCode === 'EDFALI'
          ? 'edfali'
          : null;
    if (!gw) {
      throw new BadRequestException(
        `وسيلة الدفع ${ctx.methodCode} لا تستخدم تأكيد OTP`,
      );
    }

    const res = await this.postForm(`${baseUrl}/${gw}/confirm`, creds, {
      process_id: ctx.providerSessionId,
      code: ctx.otpCode.trim(),
      amount: amountStr,
      invoice_no: ctx.idempotencyKey,
    });

    const txRef = res.result?.transaction_id;
    if (res.status === 200 && txRef) {
      return {
        status: 'SUCCEEDED',
        gatewayReference: String(txRef),
        sanitizedResponse: sanitizeGatewayPayload(res),
      };
    }

    const errorCode = res.error?.code || 'PLUTU_CONFIRM_FAILED';
    const errorMsg =
      res.error?.message ||
      res.message ||
      'رفضت بوابة بلوتو رمز التأكيد أو العملية';
    if (errorCode.toUpperCase().includes('OTP')) {
      return {
        status: 'RETRYABLE_OTP_ERROR',
        failureCode: errorCode,
        failureReason: errorMsg,
        sanitizedResponse: sanitizeGatewayPayload(res),
      };
    }

    return {
      status: 'FAILED',
      failureCode: errorCode,
      failureReason: errorMsg,
      sanitizedResponse: sanitizeGatewayPayload(res),
    };
  }

  parseAndVerifyWebhook(
    ctx: WebhookVerificationContext,
  ): Promise<ParsedWebhookEvent> {
    const creds = this.extractCreds(ctx.credentials);
    const secretKey = creds.secretKey?.trim();
    const params: Record<string, string> = {};

    const toScalar = (val: unknown): string => {
      if (typeof val === 'string') return val;
      if (typeof val === 'number' || typeof val === 'boolean') {
        return String(val);
      }
      return '';
    };

    for (const [k, v] of Object.entries(ctx.query ?? {})) {
      if (v !== undefined) {
        params[k] = Array.isArray(v) ? toScalar(v[0]) : toScalar(v);
      }
    }
    for (const [k, v] of Object.entries(ctx.body ?? {})) {
      if (v !== undefined && v !== null) {
        params[k] = toScalar(v);
      }
    }

    const sanitizedPayload = sanitizeGatewayPayload(params);
    const receivedHash = params.hashed?.trim();
    if (!secretKey) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        failureCode: 'MISSING_SECRET_KEY',
        failureReason:
          'يلزم إدخال Secret Key في إعدادات بوابة بلوتو للتحقق من توقيع تأكيد الدفع',
        sanitizedPayload,
      });
    }
    if (!receivedHash) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        sanitizedPayload,
      });
    }

    const withoutHashed = Object.entries(params).filter(
      ([k]) => k !== 'hashed',
    );
    const sortedAll = [...withoutHashed].sort(([a], [b]) => a.localeCompare(b));
    const canonicalOrder = [
      'gateway',
      'approved',
      'canceled',
      'cancelled',
      'invoice_no',
      'amount',
      'transaction_id',
      'process_id',
    ];
    const canonicalSubset = canonicalOrder
      .filter((k) => k in params)
      .map((k): [string, string] => [k, params[k]]);
    const canonicalSorted = [...canonicalSubset].sort(([a], [b]) =>
      a.localeCompare(b),
    );

    const canonicalPairs: Array<[string, string][]> = [
      withoutHashed,
      sortedAll,
      canonicalSubset,
      canonicalSorted,
    ];
    if ('gateway' in params && ('approved' in params || 'canceled' in params)) {
      const phpSdkPairs: [string, string][] = [
        ['gateway', params.gateway ?? ''],
        ['approved', params.approved ?? ''],
        ['canceled', params.canceled ?? params.cancelled ?? ''],
        ['invoice_no', params.invoice_no ?? ''],
        ['amount', params.amount ?? ''],
        ['transaction_id', params.transaction_id ?? ''],
      ];
      canonicalPairs.push(phpSdkPairs);
      canonicalPairs.push(
        [...phpSdkPairs].sort(([a], [b]) => a.localeCompare(b)),
      );
    }

    const candidates = new Set<string>();
    for (const pairList of canonicalPairs) {
      if (pairList.length === 0) continue;
      candidates.add(pairList.map(([k, v]) => `${k}=${v}`).join('&'));
      candidates.add(new URLSearchParams(pairList).toString());
    }

    const verified = Array.from(candidates).some((candidate) =>
      this.verifyHmacUpper(candidate, secretKey, receivedHash),
    );

    if (!verified) {
      return Promise.resolve({
        verified: false,
        isPaid: false,
        isFailed: false,
        sanitizedPayload,
      });
    }

    const approvedRaw = (params.approved ?? '').toLowerCase();
    const isPaid = approvedRaw === '1' || approvedRaw === 'true';
    const isCanceled =
      (params.canceled ?? '').toLowerCase() === '1' ||
      (params.cancelled ?? '').toLowerCase() === '1';

    return Promise.resolve({
      verified: true,
      isPaid,
      isFailed: !isPaid || isCanceled,
      providerSessionId: params.process_id || params.invoice_no,
      gatewayReference: params.transaction_id || undefined,
      idempotencyKey: params.invoice_no || undefined,
      amountStr: params.amount || undefined,
      currency: 'LYD',
      live: ctx.mode === PaymentGatewayMode.LIVE,
      failureCode: !isPaid
        ? isCanceled
          ? 'USER_CANCELLED'
          : 'PLUTU_DECLINED'
        : undefined,
      failureReason: !isPaid
        ? params.message || 'رفض العملية من بوابة بلوتو'
        : undefined,
      sanitizedPayload,
    });
  }

  private verifyHmacUpper(
    data: string,
    secretKey: string,
    receivedHash: string,
  ): boolean {
    const computed = createHmac('sha256', secretKey)
      .update(data)
      .digest('hex')
      .toUpperCase();
    const a = Buffer.from(computed, 'utf8');
    const b = Buffer.from(receivedHash.toUpperCase(), 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private extractCreds(credentials: GatewayCredentials): PlutuCredentials {
    const creds = credentials as PlutuCredentials;
    if (!creds.apiKey?.trim() || !creds.accessToken?.trim()) {
      throw new BadRequestException('بيانات اعتماد بلوتو (Plutu) غير مكتملة');
    }
    return creds;
  }

  private resolveBaseUrl(creds: PlutuCredentials): string {
    return (creds.baseUrl?.trim() || DEFAULT_PLUTU_BASE_URL).replace(
      /\/+$/,
      '',
    );
  }

  private normalizeMobile(raw?: string): string {
    const digits = (raw ?? '').replace(/[\s\-+()]/g, '');
    if (!digits) return '';
    if (digits.startsWith('218') && digits.length >= 12) {
      return `0${digits.slice(3)}`;
    }
    return digits;
  }

  private async postForm(
    url: string,
    creds: PlutuCredentials,
    fields: Record<string, string>,
  ): Promise<PlutuApiResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.accessToken.trim()}`,
          'X-API-KEY': creds.apiKey.trim(),
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(fields).toString(),
        signal: controller.signal,
      });

      const payload = (await response
        .json()
        .catch(() => ({}))) as PlutuApiResponse;
      if (!response.ok && !payload.error) {
        this.logger.warn(`Plutu HTTP ${response.status} on ${url}`);
        return {
          status: response.status,
          error: {
            code: `HTTP_${response.status}`,
            message: payload.message || 'خطأ في الاتصال ببوابة بلوتو',
          },
        };
      }
      return { ...payload, status: payload.status ?? response.status };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error';
      this.logger.warn(`Plutu request failed: ${message}`);
      throw new BadRequestException('تعذر الاتصال بخادم بوابة بلوتو (Plutu)');
    } finally {
      clearTimeout(timer);
    }
  }
}
