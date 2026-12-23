import { apiClient } from "./apiClient";

export type PaymentGatewayProvider =
  | "SANDBOX_MOCK"
  | "PLUTU"
  | "DPAY"
  | "TLYNC";

export type PaymentGatewayMode = "SANDBOX" | "LIVE";
export type PaymentFlowType = "OTP_2STEP" | "REDIRECT";
export type PaymentTransactionStatus =
  | "PENDING"
  | "AWAITING_OTP"
  | "PROCESSING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "EXPIRED";

export interface GatewayMethodMeta {
  code: string;
  labelAr: string;
  flowType: PaymentFlowType;
  requiresMobile?: boolean;
  requiresBirthYear?: boolean;
}

export const GATEWAY_METHOD_LABELS: Record<string, GatewayMethodMeta> = {
  SADAD: {
    code: "SADAD",
    labelAr: "سداد (المدار - OTP)",
    flowType: "OTP_2STEP",
    requiresMobile: true,
    requiresBirthYear: true,
  },
  EDFALI: {
    code: "EDFALI",
    labelAr: "ادفع لي (تداول/التجارة - OTP)",
    flowType: "OTP_2STEP",
    requiresMobile: true,
  },
  LOCAL_CARD: {
    code: "LOCAL_CARD",
    labelAr: "البطاقات المصرفية المحلية (معاملات)",
    flowType: "REDIRECT",
  },
  TLYNC: {
    code: "TLYNC",
    labelAr: "تي لينك (T-Lync)",
    flowType: "REDIRECT",
  },
  HOSTED_CHECKOUT: {
    code: "HOSTED_CHECKOUT",
    labelAr: "صفحة الدفع المجمّعة (DPay Checkout)",
    flowType: "REDIRECT",
  },
  SANDBOX_OTP: {
    code: "SANDBOX_OTP",
    labelAr: "محاكاة OTP (111111 نجاح / 000000 رفض)",
    flowType: "OTP_2STEP",
  },
  SANDBOX_REDIRECT: {
    code: "SANDBOX_REDIRECT",
    labelAr: "محاكاة رابط الدفع (Sandbox Checkout)",
    flowType: "REDIRECT",
  },
};

export const PROVIDER_DEFAULT_METHODS: Record<
  Exclude<PaymentGatewayProvider, "TLYNC">,
  string[]
> = {
  SANDBOX_MOCK: ["SANDBOX_OTP", "SANDBOX_REDIRECT"],
  PLUTU: ["SADAD", "EDFALI", "LOCAL_CARD", "TLYNC"],
  DPAY: ["EDFALI", "LOCAL_CARD", "HOSTED_CHECKOUT", "SADAD"],
};

export const PROVIDER_DISPLAY_NAMES: Record<PaymentGatewayProvider, string> = {
  SANDBOX_MOCK: "بيئة المحاكاة والتجارب (Sandbox Mock)",
  PLUTU: "بوابة بلوتو (Plutu Libya)",
  DPAY: "بوابة دي باي (DPay v2)",
  TLYNC: "بوابة تي لينك (T-Lync)",
};

export function getGatewayMethodMeta(code: string): GatewayMethodMeta {
  const normalized = code.trim().toUpperCase();
  return (
    GATEWAY_METHOD_LABELS[normalized] ?? {
      code: normalized,
      labelAr: normalized,
      flowType: "REDIRECT",
    }
  );
}

export interface BankAccountOption {
  id: number;
  bankName: string;
  accountNumber: string;
  accountId: number;
}

export type PaymentGatewaySecretField =
  | "apiKey"
  | "accessToken"
  | "secretKey"
  | "apiToken"
  | "webhookSecret";

export interface GatewayConfigItem {
  id: number;
  hospitalId: number;
  provider: PaymentGatewayProvider;
  mode: PaymentGatewayMode;
  isActive: boolean;
  credentialsMask: string | null;
  publicConfig?: {
    baseUrl: string | null;
    merchantLabel: string | null;
  };
  configuredSecrets?: Partial<Record<PaymentGatewaySecretField, string>>;
  enabledMethods: string[];
  settlementBankAccountId: number | null;
  settlementBankAccount: {
    id: number;
    bankName: string;
    accountNumber: string;
    accountId: number;
    isActive: boolean;
  } | null;
  webhookUrl: string;
  createdAt?: string;
  updatedAt: string;
}

export interface GatewayConfigsResponse {
  configs: GatewayConfigItem[];
  bankAccounts: BankAccountOption[];
}

export interface GatewayCredentialsPayload {
  apiKey?: string;
  accessToken?: string;
  secretKey?: string;
  apiToken?: string;
  webhookSecret?: string;
  baseUrl?: string;
  merchantLabel?: string;
}

export interface UpsertGatewayConfigPayload {
  mode: PaymentGatewayMode;
  isActive: boolean;
  enabledMethods: string[];
  settlementBankAccountId?: number | null;
  credentials?: GatewayCredentialsPayload;
}

export interface TestConfigResponse {
  ok: boolean;
  message: string;
  checkedAt: string;
}

export interface AvailableGatewayItem {
  id: number;
  provider: PaymentGatewayProvider;
  mode: PaymentGatewayMode;
  enabledMethods: string[];
  supportsActiveVerify: boolean;
}

export interface AvailableGatewaysResponse {
  gateways: AvailableGatewayItem[];
  invoiceAssist: {
    invoiceId: number;
    dueAmount: string;
    currency: string;
    birthYear: string | null;
    mobileNumber: string | null;
  } | null;
}

export interface PaymentTransactionDto {
  id: number;
  hospitalId: number;
  invoiceId: number;
  paymentId: number | null;
  provider: PaymentGatewayProvider;
  methodCode: string;
  flowType: PaymentFlowType;
  amount: string;
  currency: string;
  status: PaymentTransactionStatus;
  idempotencyKey: string;
  providerSessionId: string | null;
  gatewayReference: string | null;
  checkoutUrl: string | null;
  failureCode: string | null;
  failureReason: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InitiateGatewayPaymentPayload {
  invoiceId: number;
  provider: PaymentGatewayProvider;
  methodCode: string;
  amount?: number;
  mobileNumber?: string;
  birthYear?: string;
  idempotencyKey?: string;
  returnUrl?: string;
  cancelUrl?: string;
}

export interface ConfirmOtpResponse {
  succeeded: boolean;
  retryable?: boolean;
  idempotent?: boolean;
  message?: string | null;
  paymentId?: number;
  transaction: PaymentTransactionDto;
}

export interface VerifyTransactionResponse {
  status: PaymentTransactionStatus;
  idempotent: boolean;
  supportsActiveVerify?: boolean;
  message?: string;
  paymentId?: number;
  transaction: PaymentTransactionDto;
}

export interface ReturnCallbackResponse {
  received: boolean;
  settled: boolean;
  idempotent?: boolean;
  transactionId?: number;
  paymentId?: number;
  status?: PaymentTransactionStatus;
}

export async function fetchGatewayConfigs(): Promise<GatewayConfigsResponse> {
  const res = await apiClient.get<GatewayConfigsResponse>(
    "/payment-gateways/configs",
  );
  return res.data;
}

export async function upsertGatewayConfig(
  provider: PaymentGatewayProvider,
  payload: UpsertGatewayConfigPayload,
): Promise<GatewayConfigItem> {
  const res = await apiClient.put<GatewayConfigItem>(
    `/payment-gateways/configs/${provider}`,
    payload,
  );
  return res.data;
}

export async function testGatewayConfig(
  provider: PaymentGatewayProvider,
): Promise<TestConfigResponse> {
  const res = await apiClient.post<TestConfigResponse>(
    `/payment-gateways/configs/${provider}/test`,
  );
  return res.data;
}

export async function fetchAvailableGateways(
  invoiceId?: number,
): Promise<AvailableGatewaysResponse> {
  const res = await apiClient.get<AvailableGatewaysResponse>(
    "/payment-gateways/available",
    {
      params: invoiceId ? { invoiceId } : undefined,
    },
  );
  return res.data;
}

export async function fetchInvoiceGatewayTransactions(
  invoiceId: number,
): Promise<PaymentTransactionDto[]> {
  const res = await apiClient.get<PaymentTransactionDto[]>(
    `/payment-gateways/invoices/${invoiceId}/transactions`,
  );
  return Array.isArray(res.data) ? res.data : [];
}

export async function initiateGatewayPayment(
  payload: InitiateGatewayPaymentPayload,
): Promise<PaymentTransactionDto> {
  const res = await apiClient.post<PaymentTransactionDto>(
    "/payment-gateways/initiate",
    payload,
  );
  return res.data;
}

export async function confirmGatewayOtp(
  txId: number,
  code: string,
): Promise<ConfirmOtpResponse> {
  const res = await apiClient.post<ConfirmOtpResponse>(
    `/payment-gateways/transactions/${txId}/confirm-otp`,
    { code },
  );
  return res.data;
}

export async function verifyGatewayTransaction(
  txId: number,
): Promise<VerifyTransactionResponse> {
  const res = await apiClient.post<VerifyTransactionResponse>(
    `/payment-gateways/transactions/${txId}/verify`,
  );
  return res.data;
}

export async function simulateSandboxOutcome(
  txId: number,
  outcome: "SUCCEEDED" | "FAILED",
  failureReason?: string,
): Promise<ConfirmOtpResponse> {
  const res = await apiClient.post<ConfirmOtpResponse>(
    `/payment-gateways/transactions/${txId}/sandbox-simulate`,
    { outcome, failureReason },
  );
  return res.data;
}

export async function submitGatewayReturnCallback(
  provider: PaymentGatewayProvider,
  params: Record<string, string>,
): Promise<ReturnCallbackResponse> {
  const res = await apiClient.post<ReturnCallbackResponse>(
    `/payment-gateways/return-callback/${provider.toLowerCase()}`,
    { params },
  );
  return res.data;
}

export interface HospitalGatewayTransactionItem extends PaymentTransactionDto {
  invoice?: {
    id: number;
    totalAmount: string;
    status: string;
    patientName: string | null;
    patientMrn: string | null;
  } | null;
}

export interface HospitalGatewayTransactionsResponse {
  transactions: HospitalGatewayTransactionItem[];
  summary: {
    totalCount: number;
    succeededCount: number;
    pendingCount: number;
    failedCount: number;
    exceptionCount: number;
    succeededTotalText: string;
    pendingTotalText: string;
  };
}

export interface VerifyPendingBatchResponse {
  checked: number;
  settled: number;
  stillPending: number;
  failed: number;
  results: Array<{ txId: number; status: string; error?: string }>;
}

export async function fetchHospitalGatewayTransactions(params?: {
  status?: string;
  provider?: string;
  limit?: number;
}): Promise<HospitalGatewayTransactionsResponse> {
  const res = await apiClient.get<HospitalGatewayTransactionsResponse>(
    "/payment-gateways/transactions",
    { params },
  );
  return res.data;
}

export async function verifyPendingGatewayTransactions(
  limit = 20,
): Promise<VerifyPendingBatchResponse> {
  const res = await apiClient.post<VerifyPendingBatchResponse>(
    "/payment-gateways/transactions/verify-pending",
    null,
    { params: { limit } },
  );
  return res.data;
}
