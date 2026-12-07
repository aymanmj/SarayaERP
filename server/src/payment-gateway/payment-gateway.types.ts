import {
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentTransactionStatus,
} from '@prisma/client';

export const GATEWAY_METHOD_CODES = [
  'SADAD',
  'EDFALI',
  'LOCAL_CARD',
  'TLYNC',
  'HOSTED_CHECKOUT',
  'SANDBOX_OTP',
  'SANDBOX_REDIRECT',
] as const;

export type GatewayMethodCode = (typeof GATEWAY_METHOD_CODES)[number];

export interface PlutuCredentials {
  apiKey: string;
  accessToken: string;
  secretKey?: string;
  baseUrl?: string;
}

export interface DpayCredentials {
  apiToken: string;
  webhookSecret?: string;
  baseUrl?: string;
}

export interface SandboxCredentials {
  merchantLabel?: string;
  webhookSecret?: string;
}

export interface TlyncCredentials {
  apiKey?: string;
  accessToken?: string;
  secretKey?: string;
  baseUrl?: string;
}

export type GatewayCredentials =
  | PlutuCredentials
  | DpayCredentials
  | SandboxCredentials
  | TlyncCredentials;

export interface InitiatePaymentContext {
  hospitalId: number;
  transactionId: number;
  invoiceId: number;
  idempotencyKey: string;
  methodCode: string;
  amount: string;
  currency: string;
  mode: PaymentGatewayMode;
  credentials: GatewayCredentials;
  mobileNumber?: string;
  birthYear?: string;
  customerName?: string;
  returnUrl: string;
  cancelUrl: string;
  callbackUrl: string;
}

export interface InitiatePaymentResult {
  flowType: PaymentFlowType;
  status: PaymentTransactionStatus;
  providerSessionId: string;
  checkoutUrl?: string;
  expiresAt?: Date;
  sanitizedResponse?: Record<string, unknown>;
}

export interface ConfirmOtpContext {
  hospitalId: number;
  transactionId: number;
  invoiceId: number;
  idempotencyKey: string;
  methodCode: string;
  amount: string;
  currency: string;
  providerSessionId: string;
  otpCode: string;
  mode: PaymentGatewayMode;
  credentials: GatewayCredentials;
}

export interface ConfirmPaymentOutcome {
  status: 'SUCCEEDED' | 'FAILED' | 'RETRYABLE_OTP_ERROR';
  gatewayReference?: string;
  failureCode?: string;
  failureReason?: string;
  sanitizedResponse?: Record<string, unknown>;
}

export interface VerifyTransactionContext {
  hospitalId: number;
  transactionId: number;
  invoiceId: number;
  idempotencyKey: string;
  methodCode: string;
  expectedAmount: string;
  expectedCurrency: string;
  providerSessionId?: string | null;
  gatewayReference?: string | null;
  mode: PaymentGatewayMode;
  credentials: GatewayCredentials;
}

export interface VerifyTransactionOutcome {
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED';
  gatewayReference?: string;
  paidAmount?: string;
  paidCurrency?: string;
  failureCode?: string;
  failureReason?: string;
  sanitizedResponse?: Record<string, unknown>;
}

export interface WebhookVerificationContext {
  hospitalId: number;
  mode: PaymentGatewayMode;
  credentials: GatewayCredentials;
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
  query: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
  now?: Date;
}

export interface ParsedWebhookEvent {
  verified: boolean;
  isPaid: boolean;
  isFailed: boolean;
  providerSessionId?: string;
  gatewayReference?: string;
  idempotencyKey?: string;
  amountStr?: string;
  currency?: string;
  live?: boolean;
  failureCode?: string;
  failureReason?: string;
  sanitizedPayload: Record<string, unknown>;
}

export interface ConfigValidationResult {
  ok: boolean;
  message: string;
  checkedAt: string;
}

export interface IPaymentProvider {
  readonly provider: PaymentGatewayProvider;
  readonly supportsActiveVerify: boolean;
  readonly supportsRefund: boolean;

  initiate(ctx: InitiatePaymentContext): Promise<InitiatePaymentResult>;
  confirmOtp?(ctx: ConfirmOtpContext): Promise<ConfirmPaymentOutcome>;
  verifyTransaction?(
    ctx: VerifyTransactionContext,
  ): Promise<VerifyTransactionOutcome>;
  parseAndVerifyWebhook(
    ctx: WebhookVerificationContext,
  ): Promise<ParsedWebhookEvent>;
  validateConfig?(
    credentials: GatewayCredentials,
    mode: PaymentGatewayMode,
  ): Promise<ConfigValidationResult> | ConfigValidationResult;
}

const SENSITIVE_FIELD_RE =
  /otp|pin|code|secret|token|password|api_key|apikey|access_token|authorization|private|hashed|signature/i;

/**
 * Redacts OTP codes, secrets, and tokens from gateway responses/webhooks prior to persistence or logging.
 */
export function sanitizeGatewayPayload(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const redact = (value: unknown): unknown => {
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map(redact);
    if (typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [
          k,
          SENSITIVE_FIELD_RE.test(k) ? '[REDACTED]' : redact(v),
        ]),
      );
    }
    return value;
  };
  return redact(raw) as Record<string, unknown>;
}

export function maskSecretValue(secret: string | undefined): string | null {
  if (!secret) return null;
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return '****';
  return `${'*'.repeat(Math.min(8, trimmed.length - 4))}${trimmed.slice(-4)}`;
}
