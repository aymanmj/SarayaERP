import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Cron } from '@nestjs/schedule';
import {
  InvoiceStatus,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentMethod,
  PaymentTransaction,
  PaymentTransactionStatus,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import {
  appendChainedAuditInTransaction,
  sanitizeAuditData,
} from '../audit/audit-chain';
import { publishCommittedCriticalAudit } from '../audit/siem.logger';
import {
  adjustmentBalance,
  patientPaymentOutcome,
} from '../billing/invoice-snapshot';
import { markRelatedOrdersPaid } from '../billing/order-payment-sync';
import { EncryptionService } from '../common/encryption/encryption.service';
import { Money } from '../common/utils/money.util';
import { lockFinancialInvoice } from '../accounting/financial-posting';
import { assertPrescriptionCollectionAvailable } from '../pharmacy/prescription-prepayment';
import { PrismaService } from '../prisma/prisma.service';
import {
  ConfirmGatewayOtpDto,
  InitiateGatewayPaymentDto,
  PortalInitiatePaymentDto,
  SandboxSimulateOutcomeDto,
  UpsertGatewayConfigDto,
} from './dto/payment-gateway.dto';
import {
  GatewayCredentials,
  IPaymentProvider,
  ParsedWebhookEvent,
  maskSecretValue,
  sanitizeGatewayPayload,
} from './payment-gateway.types';
import { dpayAmount, DpayProvider } from './providers/dpay.provider';
import { MockSandboxProvider } from './providers/mock-sandbox.provider';
import { PlutuProvider } from './providers/plutu.provider';

const DEFAULT_PENDING_TIMEOUT_MINUTES = 15;
const RECONCILE_MIN_AGE_MS = 2 * 60 * 1000;
const RECONCILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class PaymentGatewayService {
  private readonly logger = new Logger(PaymentGatewayService.name);
  private readonly strategies: Map<PaymentGatewayProvider, IPaymentProvider>;
  private reconciling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly accounting: AccountingService,
    private readonly configService: ConfigService,
    private readonly mockSandboxProvider: MockSandboxProvider,
    private readonly plutuProvider: PlutuProvider,
    private readonly dpayProvider: DpayProvider,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {
    this.strategies = new Map<PaymentGatewayProvider, IPaymentProvider>([
      [PaymentGatewayProvider.SANDBOX_MOCK, this.mockSandboxProvider],
      [PaymentGatewayProvider.PLUTU, this.plutuProvider],
      [PaymentGatewayProvider.DPAY, this.dpayProvider],
    ]);
  }

  private resolveStrategy(provider: PaymentGatewayProvider): IPaymentProvider {
    const strategy = this.strategies.get(provider);
    if (!strategy) {
      throw new BadRequestException(
        `مزود الدفع ${provider} غير مفعّل أو غير مدعوم بعد`,
      );
    }
    return strategy;
  }

  private getPublicBaseUrl(): string {
    const explicit =
      this.configService.get<string>('PUBLIC_API_URL')?.trim() ||
      this.configService.get<string>('APP_PUBLIC_URL')?.trim();
    if (explicit) {
      return explicit.replace(/\/+$/, '');
    }
    const domain = this.configService.get<string>('SARAYA_DOMAIN')?.trim();
    if (domain) {
      const normalized = /^https?:\/\//i.test(domain)
        ? domain
        : `https://${domain}`;
      return normalized.replace(/\/+$/, '');
    }
    return 'http://localhost:3000';
  }

  private buildWebhookUrl(
    provider: PaymentGatewayProvider,
    hospitalId: number,
  ): string {
    return `${this.getPublicBaseUrl()}/api/webhooks/payments/${provider.toLowerCase()}/${hospitalId}`;
  }

  private encryptCredentials(creds: GatewayCredentials): string {
    const encrypted = this.encryption.encrypt(JSON.stringify(creds));
    if (!encrypted) {
      throw new BadRequestException('تعذر تشفير بيانات اعتماد البوابة');
    }
    return encrypted;
  }

  private decryptCredentials(encryptedCredentials: string): GatewayCredentials {
    const plain = this.encryption.decrypt(encryptedCredentials);
    if (!plain) {
      return {};
    }
    try {
      return JSON.parse(plain) as GatewayCredentials;
    } catch {
      throw new BadRequestException('بيانات اعتماد البوابة المشفرة تالفة');
    }
  }

  private buildMask(creds: GatewayCredentials): string | null {
    const record = creds as Record<string, unknown>;
    const candidate =
      (typeof record.apiKey === 'string' && record.apiKey) ||
      (typeof record.apiToken === 'string' && record.apiToken) ||
      (typeof record.accessToken === 'string' && record.accessToken) ||
      (typeof record.webhookSecret === 'string' && record.webhookSecret) ||
      (typeof record.merchantLabel === 'string' && record.merchantLabel) ||
      undefined;
    return maskSecretValue(candidate);
  }

  private extractConfigViewMetadata(encryptedCredentials?: string | null): {
    publicConfig: { baseUrl: string | null; merchantLabel: string | null };
    configuredSecrets: Partial<
      Record<
        'apiKey' | 'accessToken' | 'secretKey' | 'apiToken' | 'webhookSecret',
        string
      >
    >;
  } {
    let parsed: Record<string, unknown> = {};
    if (encryptedCredentials) {
      try {
        parsed = this.decryptCredentials(encryptedCredentials) as Record<
          string,
          unknown
        >;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Failed to read payment gateway metadata from encrypted credentials: ${message}`,
        );
      }
    }

    const baseUrl =
      typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim()
        ? parsed.baseUrl.trim()
        : null;
    const merchantLabel =
      typeof parsed.merchantLabel === 'string' && parsed.merchantLabel.trim()
        ? parsed.merchantLabel.trim()
        : null;

    const secretKeys = [
      'apiKey',
      'accessToken',
      'secretKey',
      'apiToken',
      'webhookSecret',
    ] as const;
    const configuredSecrets: Partial<
      Record<(typeof secretKeys)[number], string>
    > = {};
    for (const key of secretKeys) {
      const raw = parsed[key];
      if (typeof raw === 'string') {
        const masked = maskSecretValue(raw);
        if (masked) {
          configuredSecrets[key] = masked;
        }
      }
    }

    return {
      publicConfig: { baseUrl, merchantLabel },
      configuredSecrets,
    };
  }

  async listConfigs(hospitalId: number) {
    const [configs, bankAccounts] = await Promise.all([
      this.prisma.tenantPaymentConfig.findMany({
        where: { hospitalId },
        include: {
          settlementBankAccount: {
            select: {
              id: true,
              bankName: true,
              accountNumber: true,
              accountId: true,
              isActive: true,
            },
          },
        },
        orderBy: { provider: 'asc' },
      }),
      this.prisma.bankAccount.findMany({
        where: { hospitalId, isActive: true, account: { isActive: true } },
        select: {
          id: true,
          bankName: true,
          accountNumber: true,
          accountId: true,
        },
        orderBy: { bankName: 'asc' },
      }),
    ]);

    return {
      configs: configs.map((cfg) => {
        const metadata = this.extractConfigViewMetadata(
          cfg.encryptedCredentials,
        );
        return {
          id: cfg.id,
          hospitalId: cfg.hospitalId,
          provider: cfg.provider,
          mode: cfg.mode,
          isActive: cfg.isActive,
          credentialsMask: cfg.credentialsMask,
          publicConfig: metadata.publicConfig,
          configuredSecrets: metadata.configuredSecrets,
          enabledMethods: cfg.enabledMethods,
          settlementBankAccountId: cfg.settlementBankAccountId,
          settlementBankAccount: cfg.settlementBankAccount,
          webhookUrl: this.buildWebhookUrl(cfg.provider, hospitalId),
          createdAt: cfg.createdAt,
          updatedAt: cfg.updatedAt,
        };
      }),
      bankAccounts,
    };
  }

  async upsertConfig(
    hospitalId: number,
    provider: PaymentGatewayProvider,
    dto: UpsertGatewayConfigDto,
    userId: number,
  ) {
    const strategy = this.resolveStrategy(provider);

    if (
      provider === PaymentGatewayProvider.SANDBOX_MOCK &&
      dto.mode === PaymentGatewayMode.LIVE
    ) {
      throw new BadRequestException(
        'مزود المحاكاة SANDBOX_MOCK مخصص لوضع SANDBOX فقط ولا يمكن تشغيله كـ LIVE',
      );
    }

    if (dto.settlementBankAccountId != null) {
      const bankAccount = await this.prisma.bankAccount.findFirst({
        where: {
          id: dto.settlementBankAccountId,
          hospitalId,
          isActive: true,
          account: { hospitalId, isActive: true },
        },
        select: { id: true },
      });
      if (!bankAccount) {
        throw new BadRequestException(
          'حساب البنك المحدد للتسوية غير موجود أو غير نشط في هذه المنشأة',
        );
      }
    }

    const existing = await this.prisma.tenantPaymentConfig.findUnique({
      where: { hospitalId_provider: { hospitalId, provider } },
    });

    const decryptedExisting = existing
      ? (this.decryptCredentials(existing.encryptedCredentials) as Record<
          string,
          string
        >)
      : {};
    const existingCreds: Record<string, string> = { ...decryptedExisting };
    if (dto.credentials) {
      const incoming = dto.credentials as Record<string, unknown>;
      const nonSecretKeys = new Set(['baseUrl', 'merchantLabel']);
      for (const [key, value] of Object.entries(incoming)) {
        if (typeof value !== 'string') continue;
        const trimmed = value.trim();
        if (nonSecretKeys.has(key)) {
          if (trimmed.length > 0) {
            existingCreds[key] = trimmed;
          } else {
            delete existingCreds[key];
          }
        } else if (trimmed.length > 0) {
          existingCreds[key] = trimmed;
        }
      }
    }
    const mergedCreds = existingCreds as unknown as GatewayCredentials;

    if (dto.isActive && strategy.validateConfig) {
      const validation = await strategy.validateConfig(mergedCreds, dto.mode);
      if (!validation.ok) {
        throw new BadRequestException(validation.message);
      }
    }

    const encryptedCredentials = this.encryptCredentials(mergedCreds);
    const credentialsMask =
      this.buildMask(mergedCreds) ??
      (provider === PaymentGatewayProvider.SANDBOX_MOCK
        ? 'SANDBOX-DEFAULT'
        : null);

    const enabledMethods = Array.from(
      new Set(
        dto.enabledMethods.map((m) => m.trim().toUpperCase()).filter(Boolean),
      ),
    );

    const saved = await this.prisma.$transaction(async (tx) => {
      const record = await tx.tenantPaymentConfig.upsert({
        where: { hospitalId_provider: { hospitalId, provider } },
        create: {
          hospitalId,
          provider,
          mode: dto.mode,
          isActive: dto.isActive,
          encryptedCredentials,
          credentialsMask,
          enabledMethods,
          settlementBankAccountId: dto.settlementBankAccountId ?? null,
          createdById: userId,
          updatedById: userId,
        },
        update: {
          mode: dto.mode,
          isActive: dto.isActive,
          encryptedCredentials,
          credentialsMask,
          enabledMethods,
          settlementBankAccountId: dto.settlementBankAccountId ?? null,
          updatedById: userId,
        },
        include: {
          settlementBankAccount: {
            select: {
              id: true,
              bankName: true,
              accountNumber: true,
              accountId: true,
              isActive: true,
            },
          },
        },
      });

      await appendChainedAuditInTransaction(tx, {
        hospitalId,
        userId,
        action: 'PAYMENT_GATEWAY_CONFIG_UPDATED',
        entity: 'TenantPaymentConfig',
        entityId: record.id,
        details: sanitizeAuditData({
          provider: record.provider,
          mode: record.mode,
          isActive: record.isActive,
          enabledMethods: record.enabledMethods,
          settlementBankAccountId: record.settlementBankAccountId,
          credentialsMask: record.credentialsMask,
        }) as Prisma.InputJsonValue,
      });

      return record;
    });

    const metadata = this.extractConfigViewMetadata(saved.encryptedCredentials);

    return {
      id: saved.id,
      hospitalId: saved.hospitalId,
      provider: saved.provider,
      mode: saved.mode,
      isActive: saved.isActive,
      credentialsMask: saved.credentialsMask,
      publicConfig: metadata.publicConfig,
      configuredSecrets: metadata.configuredSecrets,
      enabledMethods: saved.enabledMethods,
      settlementBankAccountId: saved.settlementBankAccountId,
      settlementBankAccount: saved.settlementBankAccount,
      webhookUrl: this.buildWebhookUrl(saved.provider, hospitalId),
      createdAt: saved.createdAt,
      updatedAt: saved.updatedAt,
    };
  }

  async testConfig(hospitalId: number, provider: PaymentGatewayProvider) {
    const strategy = this.resolveStrategy(provider);
    const config = await this.prisma.tenantPaymentConfig.findUnique({
      where: { hospitalId_provider: { hospitalId, provider } },
    });
    if (!config) {
      throw new NotFoundException(`لا توجد إعدادات محفوظة لمزود ${provider}`);
    }
    const creds = this.decryptCredentials(config.encryptedCredentials);
    if (!strategy.validateConfig) {
      return {
        ok: true,
        message: 'المزود لا يتطلب اختبار صيغة إضافي',
        checkedAt: new Date().toISOString(),
      };
    }
    return strategy.validateConfig(creds, config.mode);
  }

  async getAvailableGateways(hospitalId: number, invoiceId?: number) {
    const configs = await this.prisma.tenantPaymentConfig.findMany({
      where: { hospitalId, isActive: true },
      select: {
        id: true,
        provider: true,
        mode: true,
        enabledMethods: true,
      },
      orderBy: { provider: 'asc' },
    });

    let invoiceAssist: {
      invoiceId: number;
      dueAmount: string;
      currency: string;
      birthYear: string | null;
      mobileNumber: string | null;
    } | null = null;

    if (invoiceId !== undefined) {
      const invoice = await this.prisma.invoice.findFirst({
        where: { id: invoiceId, hospitalId },
        include: {
          patient: { select: { dateOfBirth: true, phone: true } },
        },
      });
      if (!invoice) {
        throw new NotFoundException('الفاتورة غير موجودة في هذه المنشأة');
      }
      const { balance } = await adjustmentBalance(
        this.prisma,
        hospitalId,
        invoice.id,
        invoice.patientShare,
        invoice.paidAmount,
      );
      invoiceAssist = {
        invoiceId: invoice.id,
        dueAmount: Money.toDbString(Money.maxDecimal(balance, 0)),
        currency: invoice.currency || 'LYD',
        birthYear: invoice.patient.dateOfBirth
          ? String(invoice.patient.dateOfBirth.getUTCFullYear())
          : null,
        mobileNumber: invoice.patient.phone ?? null,
      };
    }

    return {
      gateways: configs.map((cfg) => ({
        ...cfg,
        supportsActiveVerify:
          this.strategies.get(cfg.provider)?.supportsActiveVerify ?? false,
      })),
      invoiceAssist,
    };
  }

  async listInvoiceTransactions(hospitalId: number, invoiceId: number) {
    const invoice = await this.prisma.invoice.findFirst({
      where: { id: invoiceId, hospitalId },
      select: { id: true },
    });
    if (!invoice) {
      throw new NotFoundException('الفاتورة غير موجودة في هذه المنشأة');
    }

    const rows = await this.prisma.paymentTransaction.findMany({
      where: { hospitalId, invoiceId },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    return rows.map((tx) => this.serializeTransaction(tx));
  }

  async initiateStaffPayment(
    hospitalId: number,
    userId: number,
    dto: InitiateGatewayPaymentDto,
  ) {
    return this.initiatePaymentInternal({
      hospitalId,
      invoiceId: dto.invoiceId,
      provider: dto.provider,
      methodCode: dto.methodCode,
      requestedAmount: dto.amount,
      mobileNumber: dto.mobileNumber,
      birthYear: dto.birthYear,
      idempotencyKey: dto.idempotencyKey,
      returnUrl: dto.returnUrl,
      cancelUrl: dto.cancelUrl,
      initiatedByUserId: userId,
    });
  }

  async initiatePortalPayment(
    patientId: number,
    invoiceId: number,
    dto: PortalInitiatePaymentDto,
  ) {
    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, isActive: true, isDeleted: false },
      select: { id: true, hospitalId: true, phone: true, dateOfBirth: true },
    });
    if (!patient) {
      throw new ForbiddenException('حساب المريض غير نشط أو غير موجود');
    }
    const invoice = await this.prisma.invoice.findFirst({
      where: {
        id: invoiceId,
        hospitalId: patient.hospitalId,
        patientId: patient.id,
      },
      select: { id: true },
    });
    if (!invoice) {
      throw new NotFoundException('الفاتورة غير موجودة لهذا المريض');
    }

    return this.initiatePaymentInternal({
      hospitalId: patient.hospitalId,
      invoiceId,
      provider: dto.provider,
      methodCode: dto.methodCode,
      requestedAmount: dto.amount,
      mobileNumber: dto.mobileNumber || patient.phone || undefined,
      birthYear:
        dto.birthYear ||
        (patient.dateOfBirth
          ? String(patient.dateOfBirth.getUTCFullYear())
          : undefined),
      idempotencyKey: dto.idempotencyKey,
      returnUrl: dto.returnUrl,
      cancelUrl: dto.cancelUrl,
      initiatedByPatientId: patient.id,
      expectedPatientId: patient.id,
    });
  }

  private async initiatePaymentInternal(params: {
    hospitalId: number;
    invoiceId: number;
    provider: PaymentGatewayProvider;
    methodCode: string;
    requestedAmount?: number;
    mobileNumber?: string;
    birthYear?: string;
    idempotencyKey?: string;
    returnUrl?: string;
    cancelUrl?: string;
    initiatedByUserId?: number;
    initiatedByPatientId?: number;
    expectedPatientId?: number;
  }) {
    const { hospitalId, invoiceId, provider } = params;
    const methodCode = params.methodCode.trim().toUpperCase();
    const strategy = this.resolveStrategy(provider);

    if (params.idempotencyKey?.trim()) {
      const existing = await this.prisma.paymentTransaction.findUnique({
        where: { idempotencyKey: params.idempotencyKey.trim() },
      });
      if (existing) {
        if (
          existing.hospitalId !== hospitalId ||
          existing.invoiceId !== invoiceId ||
          existing.provider !== provider ||
          existing.methodCode !== methodCode ||
          (params.requestedAmount !== undefined &&
            !Money.eq(existing.amount, params.requestedAmount))
        ) {
          throw new BadRequestException(
            'مفتاح منع التكرار مستخدم لطلب دفع مختلف',
          );
        }
        return this.serializeTransaction(existing);
      }
    }

    const config = await this.prisma.tenantPaymentConfig.findUnique({
      where: { hospitalId_provider: { hospitalId, provider } },
    });
    if (!config || !config.isActive) {
      throw new BadRequestException(
        `بوابة الدفع ${provider} غير مفعّلة لهذه المنشأة`,
      );
    }
    if (
      config.enabledMethods.length > 0 &&
      !config.enabledMethods.includes(methodCode)
    ) {
      throw new BadRequestException(
        `وسيلة الدفع ${methodCode} غير مفعّلة ضمن إعدادات ${provider}`,
      );
    }

    const creds = this.decryptCredentials(config.encryptedCredentials);
    const idempotencyKey =
      params.idempotencyKey?.trim() ||
      `gw_${hospitalId}_${invoiceId}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const draft = await this.prisma.$transaction(async (tx) => {
      const invoice = await lockFinancialInvoice(tx, hospitalId, invoiceId);
      if (
        params.expectedPatientId !== undefined &&
        invoice.patientId !== params.expectedPatientId
      ) {
        throw new ForbiddenException('لا يمكنك سداد فاتورة لا تخص حسابك');
      }
      if (invoice.type !== 'INVOICE') {
        throw new BadRequestException(
          'لا يمكن التحصيل الإلكتروني على إشعار مرتجع',
        );
      }
      if (
        invoice.status === InvoiceStatus.CANCELLED ||
        invoice.status === InvoiceStatus.PAID
      ) {
        throw new BadRequestException('الفاتورة ملغاة أو مسددة بالكامل مسبقاً');
      }

      await assertPrescriptionCollectionAvailable(tx, invoice);
      const { balance } = await adjustmentBalance(
        tx,
        hospitalId,
        invoice.id,
        invoice.patientShare,
        invoice.paidAmount,
      );
      if (!Money.isPositive(balance)) {
        throw new BadRequestException('لا يوجد رصيد متبقٍ مستحق على الفاتورة');
      }

      if (provider === PaymentGatewayProvider.DPAY) {
        dpayAmount(Money.decimal(params.requestedAmount ?? balance).toString());
      }
      const txAmount =
        params.requestedAmount !== undefined
          ? Money.roundDecimal(params.requestedAmount)
          : balance;
      if (!Money.isPositive(txAmount)) {
        throw new BadRequestException(
          'مبلغ الدفع الإلكتروني يجب أن يكون موجباً',
        );
      }
      if (Money.gt(txAmount, balance)) {
        throw new BadRequestException(
          'مبلغ الدفع يتجاوز المتبقي من حصة المريض على الفاتورة',
        );
      }

      const patient = await tx.patient.findUnique({
        where: { id: invoice.patientId },
        select: { fullName: true },
      });

      const created = await tx.paymentTransaction.create({
        data: {
          hospitalId,
          invoiceId: invoice.id,
          configId: config.id,
          provider,
          methodCode,
          flowType:
            methodCode === 'SADAD' ||
            methodCode === 'EDFALI' ||
            methodCode === 'SANDBOX_OTP'
              ? 'OTP_2STEP'
              : 'REDIRECT',
          amount: txAmount,
          currency: invoice.currency || 'LYD',
          status: PaymentTransactionStatus.PENDING,
          idempotencyKey,
          initiatedByUserId: params.initiatedByUserId ?? null,
          initiatedByPatientId: params.initiatedByPatientId ?? null,
          expiresAt: new Date(
            Date.now() + DEFAULT_PENDING_TIMEOUT_MINUTES * 60 * 1000,
          ),
        },
      });

      return { created, patientName: patient?.fullName };
    });

    const txRecord = draft.created;
    const baseUrl = this.getPublicBaseUrl();
    const returnUrl =
      params.returnUrl?.trim() || `${baseUrl}/cashier?txId=${txRecord.id}`;
    const cancelUrl =
      params.cancelUrl?.trim() ||
      `${baseUrl}/cashier?cancelledTx=${txRecord.id}`;

    try {
      const initRes = await strategy.initiate({
        hospitalId,
        transactionId: txRecord.id,
        invoiceId,
        idempotencyKey: txRecord.idempotencyKey,
        methodCode,
        amount: Money.toDbString(txRecord.amount),
        currency: txRecord.currency,
        mode: config.mode,
        credentials: creds,
        mobileNumber: params.mobileNumber,
        birthYear: params.birthYear,
        customerName: draft.patientName,
        returnUrl,
        cancelUrl,
        callbackUrl: this.buildWebhookUrl(provider, hospitalId),
      });

      const updated = await this.prisma.paymentTransaction.update({
        where: { id: txRecord.id },
        data: {
          flowType: initRes.flowType,
          status: initRes.status,
          providerSessionId: initRes.providerSessionId,
          checkoutUrl: initRes.checkoutUrl ?? null,
          expiresAt: initRes.expiresAt ?? txRecord.expiresAt,
        },
      });

      return this.serializeTransaction(updated);
    } catch (error) {
      const failureReason =
        error instanceof Error
          ? error.message.slice(0, 450)
          : 'Gateway initiate failure';
      await this.prisma.paymentTransaction.update({
        where: { id: txRecord.id },
        data: {
          status: PaymentTransactionStatus.FAILED,
          failureCode: 'INITIATE_FAILED',
          failureReason,
        },
      });
      throw error;
    }
  }

  async confirmOtp(
    hospitalId: number,
    txId: number,
    dto: ConfirmGatewayOtpDto,
    actor: { userId?: number; patientId?: number },
  ) {
    const txRecord = await this.prisma.paymentTransaction.findFirst({
      where: { id: txId, hospitalId },
      include: { config: true, invoice: { select: { patientId: true } } },
    });
    if (!txRecord) {
      throw new NotFoundException('معاملة الدفع الإلكتروني غير موجودة');
    }
    if (
      actor.patientId !== undefined &&
      txRecord.invoice.patientId !== actor.patientId
    ) {
      throw new ForbiddenException('لا تملك صلاحية تأكيد هذه المعاملة');
    }

    if (txRecord.status === PaymentTransactionStatus.SUCCEEDED) {
      return {
        succeeded: true,
        retryable: false,
        idempotent: true,
        transaction: this.serializeTransaction(txRecord),
      };
    }
    if (txRecord.status !== PaymentTransactionStatus.AWAITING_OTP) {
      throw new BadRequestException(
        `المعاملة ليست في انتظار رمز التحقق (الحالة الحالية: ${txRecord.status})`,
      );
    }
    if (txRecord.expiresAt && txRecord.expiresAt.getTime() < Date.now()) {
      await this.prisma.paymentTransaction.update({
        where: { id: txRecord.id },
        data: {
          status: PaymentTransactionStatus.EXPIRED,
          failureCode: 'OTP_EXPIRED',
          failureReason: 'انتهت صلاحية جلسة التحقق برمز OTP',
        },
      });
      throw new BadRequestException('انتهت صلاحية رمز التحقق لهذه العملية');
    }
    if (!txRecord.providerSessionId) {
      throw new BadRequestException('معرف جلسة البوابة مفقود');
    }

    const strategy = this.resolveStrategy(txRecord.provider);
    if (!strategy.confirmOtp) {
      throw new BadRequestException(
        `مزود ${txRecord.provider} لا يدعم تأكيد OTP المباشر`,
      );
    }

    const creds = this.decryptCredentials(txRecord.config.encryptedCredentials);
    // Security invariant: never store or log dto.code!
    const outcome = await strategy.confirmOtp({
      hospitalId,
      transactionId: txRecord.id,
      invoiceId: txRecord.invoiceId,
      idempotencyKey: txRecord.idempotencyKey,
      methodCode: txRecord.methodCode,
      amount: Money.toDbString(txRecord.amount),
      currency: txRecord.currency,
      providerSessionId: txRecord.providerSessionId,
      otpCode: dto.code,
      mode: txRecord.config.mode,
      credentials: creds,
    });

    if (outcome.status === 'SUCCEEDED') {
      const settled = await this.settleSucceededTransaction({
        hospitalId,
        txId: txRecord.id,
        gatewayReference:
          outcome.gatewayReference ?? `${txRecord.provider}-${txRecord.id}`,
        actorUserId: actor.userId ?? null,
        sanitizedPayload: outcome.sanitizedResponse,
      });
      return {
        succeeded: true,
        retryable: false,
        idempotent: settled.idempotent,
        transaction: this.serializeTransaction(settled.transaction),
        paymentId: settled.paymentId,
      };
    }

    if (outcome.status === 'RETRYABLE_OTP_ERROR') {
      const updated = await this.prisma.paymentTransaction.update({
        where: { id: txRecord.id },
        data: {
          failureCode: outcome.failureCode ?? 'INVALID_OTP',
          failureReason: outcome.failureReason ?? 'رمز التحقق غير صحيح',
        },
      });
      return {
        succeeded: false,
        retryable: true,
        message: updated.failureReason,
        transaction: this.serializeTransaction(updated),
      };
    }

    const failed = await this.prisma.paymentTransaction.update({
      where: { id: txRecord.id },
      data: {
        status: PaymentTransactionStatus.FAILED,
        failureCode: outcome.failureCode ?? 'OTP_DECLINED',
        failureReason: outcome.failureReason ?? 'تم رفض العملية من البوابة',
      },
    });
    return {
      succeeded: false,
      retryable: false,
      message: failed.failureReason,
      transaction: this.serializeTransaction(failed),
    };
  }

  async verifyTransaction(
    hospitalId: number,
    txId: number,
    actor: { userId?: number; patientId?: number },
  ) {
    const txRecord = await this.prisma.paymentTransaction.findFirst({
      where: { id: txId, hospitalId },
      include: { config: true, invoice: { select: { patientId: true } } },
    });
    if (!txRecord) {
      throw new NotFoundException('معاملة الدفع الإلكتروني غير موجودة');
    }
    if (
      actor.patientId !== undefined &&
      txRecord.invoice.patientId !== actor.patientId
    ) {
      throw new ForbiddenException('لا تملك صلاحية التحقق من هذه المعاملة');
    }

    if (
      txRecord.status === PaymentTransactionStatus.SUCCEEDED &&
      txRecord.paymentId != null
    ) {
      return {
        status: txRecord.status,
        idempotent: true,
        paymentId: txRecord.paymentId,
        transaction: this.serializeTransaction(txRecord),
      };
    }

    const strategy = this.resolveStrategy(txRecord.provider);
    if (!strategy.verifyTransaction) {
      return {
        status: txRecord.status,
        idempotent: false,
        supportsActiveVerify: false,
        message:
          'بوابة بلوتو تعتمد على إشعار التأكيد التلقائي (Return Callback / Webhook) — تم تحديث أحدث حالة للمعاملة.',
        transaction: this.serializeTransaction(txRecord),
      };
    }

    const creds = this.decryptCredentials(txRecord.config.encryptedCredentials);
    const outcome = await strategy.verifyTransaction({
      hospitalId,
      transactionId: txRecord.id,
      invoiceId: txRecord.invoiceId,
      idempotencyKey: txRecord.idempotencyKey,
      methodCode: txRecord.methodCode,
      expectedAmount: Money.toDbString(txRecord.amount),
      expectedCurrency: txRecord.currency,
      providerSessionId: txRecord.providerSessionId,
      gatewayReference: txRecord.gatewayReference,
      mode: txRecord.config.mode,
      credentials: creds,
    });

    if (outcome.status === 'SUCCEEDED') {
      const settled = await this.settleSucceededTransaction({
        hospitalId,
        txId: txRecord.id,
        gatewayReference:
          outcome.gatewayReference ??
          txRecord.providerSessionId ??
          `VRF-${txRecord.id}`,
        actorUserId: actor.userId ?? null,
        sanitizedPayload: outcome.sanitizedResponse,
      });
      return {
        status: settled.transaction.status,
        idempotent: settled.idempotent,
        paymentId: settled.paymentId,
        transaction: this.serializeTransaction(settled.transaction),
      };
    }

    if (outcome.status === 'EXPIRED' || outcome.status === 'FAILED') {
      const updated = await this.prisma.paymentTransaction.update({
        where: { id: txRecord.id },
        data: {
          status:
            outcome.status === 'EXPIRED'
              ? PaymentTransactionStatus.EXPIRED
              : PaymentTransactionStatus.FAILED,
          failureCode: outcome.failureCode ?? outcome.status,
          failureReason: outcome.failureReason ?? 'فشل أو انتهت صلاحية العملية',
          ...(outcome.sanitizedResponse
            ? {
                rawWebhookPayload:
                  outcome.sanitizedResponse as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      return {
        status: updated.status,
        idempotent: false,
        transaction: this.serializeTransaction(updated),
      };
    }

    return {
      status: txRecord.status,
      idempotent: false,
      transaction: this.serializeTransaction(txRecord),
    };
  }

  async simulateSandboxTransaction(
    hospitalId: number,
    txId: number,
    dto: SandboxSimulateOutcomeDto,
    userId: number,
  ) {
    const txRecord = await this.prisma.paymentTransaction.findFirst({
      where: { id: txId, hospitalId },
      include: { config: true },
    });
    if (!txRecord) {
      throw new NotFoundException('معاملة الدفع الإلكتروني غير موجودة');
    }
    if (
      txRecord.provider !== PaymentGatewayProvider.SANDBOX_MOCK ||
      txRecord.config.mode !== PaymentGatewayMode.SANDBOX
    ) {
      throw new BadRequestException(
        'محاكاة النتيجة متاحة فقط لمعاملات SANDBOX_MOCK في وضع SANDBOX',
      );
    }

    if (dto.outcome === 'SUCCEEDED') {
      const settled = await this.settleSucceededTransaction({
        hospitalId,
        txId: txRecord.id,
        gatewayReference: `SBX-SIM-${txRecord.id}-${Date.now()}`,
        actorUserId: userId,
        sanitizedPayload: {
          sandboxSimulation: true,
          outcome: 'SUCCEEDED',
        },
      });
      return {
        succeeded: true,
        idempotent: settled.idempotent,
        paymentId: settled.paymentId,
        transaction: this.serializeTransaction(settled.transaction),
      };
    }

    const failed = await this.prisma.paymentTransaction.update({
      where: { id: txRecord.id },
      data: {
        status: PaymentTransactionStatus.FAILED,
        failureCode: 'SANDBOX_SIMULATED_FAIL',
        failureReason: dto.failureReason || 'محاكاة رفض العملية في Sandbox',
      },
    });
    return {
      succeeded: false,
      transaction: this.serializeTransaction(failed),
    };
  }

  async handleWebhook(params: {
    providerParam: string;
    hospitalId: number;
    rawBody: string;
    headers: Record<string, string | string[] | undefined>;
    query: Record<string, string | string[] | undefined>;
    body: Record<string, unknown>;
  }) {
    const providerKey = params.providerParam.trim().toUpperCase();
    if (
      !(providerKey in PaymentGatewayProvider) ||
      !this.strategies.has(providerKey as PaymentGatewayProvider)
    ) {
      throw new BadRequestException('مزود الدفع غير معروف');
    }
    const provider = providerKey as PaymentGatewayProvider;
    const strategy = this.resolveStrategy(provider);

    const config = await this.prisma.tenantPaymentConfig.findUnique({
      where: {
        hospitalId_provider: { hospitalId: params.hospitalId, provider },
      },
    });
    if (!config || !config.isActive) {
      throw new NotFoundException(
        'إعدادات بوابة الدفع غير مفعّلة لهذه المنشأة',
      );
    }

    const creds = this.decryptCredentials(config.encryptedCredentials);
    const parsed: ParsedWebhookEvent = await strategy.parseAndVerifyWebhook({
      hospitalId: params.hospitalId,
      mode: config.mode,
      credentials: creds,
      rawBody: params.rawBody,
      headers: params.headers,
      query: params.query,
      body: params.body,
    });

    if (!parsed.verified) {
      if (
        parsed.failureCode === 'SANDBOX_EVENT_IN_LIVE_MODE' ||
        parsed.failureCode === 'MISSING_SECRET_KEY'
      ) {
        throw new BadRequestException(
          parsed.failureReason || 'تعذر التحقق من صحة إشعار البوابة',
        );
      }
      throw new UnauthorizedException(
        'توقيع إشعار البوابة غير صالح أو منتهي الصلاحية',
      );
    }

    const lookupOr: Prisma.PaymentTransactionWhereInput[] = [];
    if (parsed.providerSessionId) {
      lookupOr.push({ providerSessionId: parsed.providerSessionId });
    }
    if (parsed.idempotencyKey) {
      lookupOr.push({ idempotencyKey: parsed.idempotencyKey });
    }
    if (parsed.gatewayReference) {
      lookupOr.push({ gatewayReference: parsed.gatewayReference });
    }

    if (lookupOr.length === 0) {
      throw new BadRequestException('تعذر مطابقة الإشعار مع أي معاملة دفع');
    }

    const txRecord = await this.prisma.paymentTransaction.findFirst({
      where: {
        hospitalId: params.hospitalId,
        provider,
        OR: lookupOr,
      },
    });
    if (!txRecord) {
      throw new NotFoundException('المعاملة المطابقة للإشعار غير موجودة');
    }

    if (parsed.amountStr && !Money.eq(parsed.amountStr, txRecord.amount)) {
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "PaymentTransaction"
          WHERE "id" = ${txRecord.id} AND "hospitalId" = ${params.hospitalId}
          FOR UPDATE
        `;

        const current = await tx.paymentTransaction.findFirst({
          where: { id: txRecord.id, hospitalId: params.hospitalId },
        });
        if (!current) {
          throw new NotFoundException('المعاملة المطابقة للإشعار غير موجودة');
        }

        if (
          current.status === PaymentTransactionStatus.SUCCEEDED ||
          current.paymentId != null
        ) {
          await appendChainedAuditInTransaction(tx, {
            hospitalId: params.hospitalId,
            userId: null,
            clientName: provider,
            action: 'PAYMENT_GATEWAY_CONFLICTING_WEBHOOK',
            entity: 'PaymentTransaction',
            entityId: current.id,
            details: sanitizeAuditData({
              reason: 'WEBHOOK_AMOUNT_MISMATCH_ON_SUCCEEDED',
              invoiceId: current.invoiceId,
              expectedAmount: Money.toDbString(current.amount),
              receivedAmount: parsed.amountStr,
              existingPaymentId: current.paymentId,
              existingGatewayReference: current.gatewayReference,
              incomingGatewayReference: parsed.gatewayReference ?? null,
            }) as Prisma.InputJsonValue,
          });
          return;
        }

        await tx.paymentTransaction.update({
          where: { id: current.id },
          data: {
            status: PaymentTransactionStatus.FAILED,
            failureCode: 'WEBHOOK_AMOUNT_MISMATCH',
            failureReason: 'مبلغ الإشعار لا يطابق قيمة المعاملة',
            rawWebhookPayload: sanitizeGatewayPayload(
              parsed.sanitizedPayload,
            ) as Prisma.InputJsonValue,
          },
        });

        await appendChainedAuditInTransaction(tx, {
          hospitalId: params.hospitalId,
          userId: null,
          clientName: provider,
          action: 'PAYMENT_GATEWAY_WEBHOOK_AMOUNT_MISMATCH',
          entity: 'PaymentTransaction',
          entityId: current.id,
          details: sanitizeAuditData({
            invoiceId: current.invoiceId,
            expectedAmount: Money.toDbString(current.amount),
            receivedAmount: parsed.amountStr,
            incomingGatewayReference: parsed.gatewayReference ?? null,
          }) as Prisma.InputJsonValue,
        });
      });
      throw new BadRequestException('عدم تطابق مبلغ الإشعار مع الفاتورة');
    }

    if (parsed.isPaid) {
      const settled = await this.settleSucceededTransaction({
        hospitalId: params.hospitalId,
        txId: txRecord.id,
        gatewayReference:
          parsed.gatewayReference ??
          parsed.providerSessionId ??
          `WH-${txRecord.id}`,
        actorUserId: null,
        sanitizedPayload: parsed.sanitizedPayload,
      });
      return {
        received: true,
        settled: true,
        idempotent: settled.idempotent,
        transactionId: txRecord.id,
        paymentId: settled.paymentId,
      };
    }

    if (parsed.isFailed) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "PaymentTransaction"
          WHERE "id" = ${txRecord.id} AND "hospitalId" = ${params.hospitalId}
          FOR UPDATE
        `;

        const current = await tx.paymentTransaction.findFirst({
          where: { id: txRecord.id, hospitalId: params.hospitalId },
        });
        if (!current) {
          throw new NotFoundException('المعاملة المطابقة للإشعار غير موجودة');
        }

        if (
          current.status === PaymentTransactionStatus.SUCCEEDED ||
          current.paymentId != null
        ) {
          return { status: current.status };
        }

        const nextStatus = parsed.failureCode?.includes('EXPIRED')
          ? PaymentTransactionStatus.EXPIRED
          : PaymentTransactionStatus.FAILED;
        await tx.paymentTransaction.update({
          where: { id: current.id },
          data: {
            status: nextStatus,
            failureCode: parsed.failureCode ?? 'GATEWAY_FAILED',
            failureReason: parsed.failureReason ?? 'رفض العملية من البوابة',
            rawWebhookPayload: sanitizeGatewayPayload(
              parsed.sanitizedPayload,
            ) as Prisma.InputJsonValue,
          },
        });
        return { status: nextStatus };
      });
      return {
        received: true,
        settled: false,
        transactionId: txRecord.id,
        status: outcome.status,
      };
    }

    return {
      received: true,
      settled: false,
      transactionId: txRecord.id,
      status: txRecord.status,
    };
  }

  async handleReturnCallback(
    hospitalId: number,
    providerParam: string,
    rawParams: Record<string, unknown>,
  ) {
    const cleanParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawParams ?? {})) {
      if (typeof v === 'string') {
        cleanParams[k] = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        cleanParams[k] = String(v);
      }
    }
    return this.handleWebhook({
      providerParam,
      hospitalId,
      rawBody: '',
      headers: {},
      query: cleanParams,
      body: {},
    });
  }

  /**
   * Atomically locks PaymentTransaction & Invoice FOR UPDATE, creates an idempotent Payment
   * without inflating any physical CashierSession, settles GL onto the configured BankAccount
   * settlement GL account (or BANK_MAIN), updates related orders, and logs chained audit.
   */
  async settleSucceededTransaction(params: {
    hospitalId: number;
    txId: number;
    gatewayReference: string;
    actorUserId: number | null;
    sanitizedPayload?: Record<string, unknown>;
  }): Promise<{
    transaction: PaymentTransaction;
    paymentId: number;
    idempotent: boolean;
  }> {
    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT "id" FROM "PaymentTransaction"
          WHERE "id" = ${params.txId} AND "hospitalId" = ${params.hospitalId}
          FOR UPDATE
        `;

        const txRecord = await tx.paymentTransaction.findFirst({
          where: { id: params.txId, hospitalId: params.hospitalId },
          include: {
            config: {
              include: {
                settlementBankAccount: {
                  select: { accountId: true, hospitalId: true, isActive: true },
                },
              },
            },
          },
        });
        if (!txRecord) {
          throw new NotFoundException('معاملة الدفع الإلكتروني غير موجودة');
        }

        if (
          txRecord.status === PaymentTransactionStatus.SUCCEEDED &&
          txRecord.paymentId != null
        ) {
          return {
            blocked: false as const,
            transaction: txRecord,
            paymentId: txRecord.paymentId,
            idempotent: true,
            invoiceId: txRecord.invoiceId,
            auditId: null as number | null,
          };
        }

        const invoice = await lockFinancialInvoice(
          tx,
          params.hospitalId,
          txRecord.invoiceId,
        );
        await assertPrescriptionCollectionAvailable(tx, invoice);

        const adjusted = await adjustmentBalance(
          tx,
          params.hospitalId,
          invoice.id,
          invoice.patientShare,
          invoice.paidAmount,
        );

        if (Money.gt(txRecord.amount, adjusted.balance)) {
          const alreadyBlocked =
            txRecord.status === PaymentTransactionStatus.FAILED &&
            txRecord.failureCode === 'OVERPAYMENT_BLOCKED' &&
            txRecord.gatewayReference != null;

          if (alreadyBlocked) {
            return {
              blocked: true as const,
              transaction: txRecord,
              invoiceId: invoice.id,
              auditId: null as number | null,
            };
          }

          const blockedTx = await tx.paymentTransaction.update({
            where: { id: txRecord.id },
            data: {
              status: PaymentTransactionStatus.FAILED,
              failureCode: 'OVERPAYMENT_BLOCKED',
              failureReason:
                'مبلغ المعاملة يتجاوز الرصيد المتبقي على الفاتورة — يتطلب مراجعة الخزينة والمصالحة أو الاسترداد',
              gatewayReference:
                txRecord.gatewayReference ?? params.gatewayReference,
              ...(params.sanitizedPayload
                ? {
                    rawWebhookPayload: sanitizeGatewayPayload(
                      params.sanitizedPayload,
                    ) as Prisma.InputJsonValue,
                  }
                : {}),
            },
          });

          const audit = await appendChainedAuditInTransaction(tx, {
            hospitalId: params.hospitalId,
            userId: params.actorUserId ?? txRecord.initiatedByUserId ?? null,
            clientName: params.actorUserId == null ? txRecord.provider : null,
            action: 'PAYMENT_GATEWAY_OVERPAYMENT_BLOCKED',
            entity: 'PaymentTransaction',
            entityId: blockedTx.id,
            details: sanitizeAuditData({
              invoiceId: invoice.id,
              provider: txRecord.provider,
              methodCode: txRecord.methodCode,
              transactionAmount: Money.toDbString(txRecord.amount),
              remainingBalance: Money.toDbString(adjusted.balance),
              gatewayReference: blockedTx.gatewayReference,
            }) as Prisma.InputJsonValue,
          });

          return {
            blocked: true as const,
            transaction: blockedTx,
            invoiceId: invoice.id,
            auditId: audit.id,
          };
        }

        const paymentRequestKey = `gateway:${txRecord.id}`;
        const existingPayment = await tx.payment.findUnique({
          where: { requestKey: paymentRequestKey },
        });

        const method =
          txRecord.methodCode === 'LOCAL_CARD'
            ? PaymentMethod.CARD
            : PaymentMethod.TRANSFER;

        const payment =
          existingPayment ??
          (await tx.payment.create({
            data: {
              hospitalId: params.hospitalId,
              invoiceId: invoice.id,
              amount: txRecord.amount,
              method,
              reference: params.gatewayReference,
              cashierId: params.actorUserId,
              sessionId: null,
              requestKey: paymentRequestKey,
            },
          }));

        if (!existingPayment) {
          const newPaidAmount = Money.addDecimal(
            invoice.paidAmount,
            txRecord.amount,
          );
          const { status, patientSettled } = patientPaymentOutcome(
            Money.subtractDecimal(invoice.totalAmount, invoice.discountAmount),
            adjusted,
            txRecord.amount,
          );

          await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              paidAmount: newPaidAmount,
              status,
            },
          });

          if (patientSettled) await markRelatedOrdersPaid(tx, invoice.id);
        }

        const settlementAccountId =
          txRecord.config.settlementBankAccount &&
          txRecord.config.settlementBankAccount.hospitalId ===
            params.hospitalId &&
          txRecord.config.settlementBankAccount.isActive
            ? txRecord.config.settlementBankAccount.accountId
            : null;

        await this.accounting.recordInvoiceEntry({
          invoiceId: invoice.id,
          hospitalId: params.hospitalId,
          userId: params.actorUserId ?? txRecord.initiatedByUserId ?? undefined,
          prisma: tx,
        });

        await this.accounting.recordPaymentEntry({
          paymentId: payment.id,
          hospitalId: params.hospitalId,
          userId: params.actorUserId ?? txRecord.initiatedByUserId ?? null,
          overrideDebitAccountId: settlementAccountId,
          prisma: tx,
        });

        const updatedTx = await tx.paymentTransaction.update({
          where: { id: txRecord.id },
          data: {
            status: PaymentTransactionStatus.SUCCEEDED,
            paymentId: payment.id,
            gatewayReference: params.gatewayReference,
            completedAt: new Date(),
            failureCode: null,
            failureReason: null,
            ...(params.sanitizedPayload
              ? {
                  rawWebhookPayload: sanitizeGatewayPayload(
                    params.sanitizedPayload,
                  ) as Prisma.InputJsonValue,
                }
              : {}),
          },
        });

        const audit = await appendChainedAuditInTransaction(tx, {
          hospitalId: params.hospitalId,
          userId: params.actorUserId ?? txRecord.initiatedByUserId ?? null,
          action: 'PAYMENT_GATEWAY_SETTLED',
          entity: 'PaymentTransaction',
          entityId: updatedTx.id,
          details: sanitizeAuditData({
            invoiceId: invoice.id,
            paymentId: payment.id,
            provider: updatedTx.provider,
            methodCode: updatedTx.methodCode,
            amount: Money.toDbString(updatedTx.amount),
            gatewayReference: params.gatewayReference,
            settlementAccountId,
          }) as Prisma.InputJsonValue,
        });

        return {
          blocked: false as const,
          transaction: updatedTx,
          paymentId: payment.id,
          idempotent: false,
          invoiceId: invoice.id,
          auditId: audit.id,
        };
      },
      { maxWait: 10000, timeout: 20000 },
    );

    if (result.blocked) {
      if (result.auditId !== null) {
        publishCommittedCriticalAudit({
          id: result.auditId,
          hospitalId: params.hospitalId,
          userId: params.actorUserId,
          action: 'PAYMENT_GATEWAY_OVERPAYMENT_BLOCKED',
          entity: 'PaymentTransaction',
          entityId: result.transaction.id,
        });
      }
      this.logger.warn(
        `Overpayment blocked after provider confirmation for tx #${result.transaction.id} (invoice #${result.invoiceId})`,
      );
      throw new BadRequestException(
        'مبلغ المعاملة يتجاوز المتبقي المستحق على الفاتورة',
      );
    }

    if (!result.idempotent) {
      if (result.auditId !== null) {
        publishCommittedCriticalAudit({
          id: result.auditId,
          hospitalId: params.hospitalId,
          userId: params.actorUserId,
          action: 'PAYMENT_GATEWAY_SETTLED',
          entity: 'PaymentTransaction',
          entityId: result.transaction.id,
        });
      }
      this.eventEmitter?.emit('payment.gateway_succeeded', {
        hospitalId: params.hospitalId,
        invoiceId: result.invoiceId,
        transactionId: result.transaction.id,
        paymentId: result.paymentId,
        provider: result.transaction.provider,
        methodCode: result.transaction.methodCode,
        amount: Money.toDbString(result.transaction.amount),
      });
    }

    return {
      transaction: result.transaction,
      paymentId: result.paymentId,
      idempotent: result.idempotent,
    };
  }

  @Cron('*/5 * * * *')
  async reconcilePendingTransactions(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const now = Date.now();
      const olderThan = new Date(now - RECONCILE_MIN_AGE_MS);
      const newerThan = new Date(now - RECONCILE_MAX_AGE_MS);

      const pending = await this.prisma.paymentTransaction.findMany({
        where: {
          status: {
            in: [
              PaymentTransactionStatus.PENDING,
              PaymentTransactionStatus.AWAITING_OTP,
              PaymentTransactionStatus.PROCESSING,
            ],
          },
          createdAt: { lte: olderThan, gte: newerThan },
        },
        take: 50,
        orderBy: { createdAt: 'asc' },
      });

      for (const txRecord of pending) {
        if (txRecord.expiresAt && txRecord.expiresAt.getTime() < now) {
          await this.prisma.paymentTransaction.update({
            where: { id: txRecord.id },
            data: {
              status: PaymentTransactionStatus.EXPIRED,
              failureCode: 'TIMEOUT_EXPIRED',
              failureReason: 'انتهت المهلة الزمنية لإتمام الدفع الإلكتروني',
            },
          });
          continue;
        }

        const strategy = this.strategies.get(txRecord.provider);
        if (strategy?.supportsActiveVerify) {
          try {
            await this.verifyTransaction(txRecord.hospitalId, txRecord.id, {});
          } catch (err) {
            this.logger.warn(
              `Reconcile tx #${txRecord.id} error: ${err instanceof Error ? err.message : 'unknown'}`,
            );
          }
        }
      }
    } finally {
      this.reconciling = false;
    }
  }

  async listHospitalTransactions(
    hospitalId: number,
    filter: { status?: string; provider?: string; limit?: number } = {},
  ) {
    const take = Math.min(Math.max(filter.limit ?? 50, 1), 100);
    const where: Prisma.PaymentTransactionWhereInput = { hospitalId };

    if (
      filter.status &&
      filter.status !== 'ALL' &&
      filter.status in PaymentTransactionStatus
    ) {
      where.status = filter.status as PaymentTransactionStatus;
    }
    if (
      filter.provider &&
      filter.provider !== 'ALL' &&
      filter.provider in PaymentGatewayProvider
    ) {
      where.provider = filter.provider as PaymentGatewayProvider;
    }

    const [rows, allForSummary] = await Promise.all([
      this.prisma.paymentTransaction.findMany({
        where,
        include: {
          invoice: {
            select: {
              id: true,
              totalAmount: true,
              status: true,
              patient: { select: { fullName: true, mrn: true } },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take,
      }),
      this.prisma.paymentTransaction.findMany({
        where: { hospitalId },
        select: {
          status: true,
          amount: true,
          failureCode: true,
        },
      }),
    ]);

    const succeededAmounts: Prisma.Decimal[] = [];
    const pendingAmounts: Prisma.Decimal[] = [];
    let succeededCount = 0;
    let pendingCount = 0;
    let failedCount = 0;
    let exceptionCount = 0;

    for (const r of allForSummary) {
      if (r.status === PaymentTransactionStatus.SUCCEEDED) {
        succeededCount += 1;
        succeededAmounts.push(r.amount);
      } else if (
        r.status === PaymentTransactionStatus.PENDING ||
        r.status === PaymentTransactionStatus.AWAITING_OTP ||
        r.status === PaymentTransactionStatus.PROCESSING
      ) {
        pendingCount += 1;
        pendingAmounts.push(r.amount);
      } else if (r.status === PaymentTransactionStatus.FAILED) {
        failedCount += 1;
      }
      if (
        r.failureCode === 'OVERPAYMENT_BLOCKED' ||
        r.failureCode === 'WEBHOOK_AMOUNT_MISMATCH'
      ) {
        exceptionCount += 1;
      }
    }

    return {
      transactions: rows.map((tx) => ({
        ...this.serializeTransaction(tx),
        invoice: tx.invoice
          ? {
              id: tx.invoice.id,
              totalAmount: Money.toDbString(tx.invoice.totalAmount),
              status: tx.invoice.status,
              patientName: tx.invoice.patient?.fullName ?? null,
              patientMrn: tx.invoice.patient?.mrn ?? null,
            }
          : null,
      })),
      summary: {
        totalCount: allForSummary.length,
        succeededCount,
        pendingCount,
        failedCount,
        exceptionCount,
        succeededTotalText: Money.toDbString(
          Money.sumPosted(...succeededAmounts),
        ),
        pendingTotalText: Money.toDbString(Money.sumPosted(...pendingAmounts)),
      },
    };
  }

  async verifyPendingTransactions(
    hospitalId: number,
    userId: number,
    limit = 20,
  ) {
    const take = Math.min(Math.max(limit, 1), 50);
    const pendingRows = await this.prisma.paymentTransaction.findMany({
      where: {
        hospitalId,
        status: {
          in: [
            PaymentTransactionStatus.PENDING,
            PaymentTransactionStatus.PROCESSING,
          ],
        },
      },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take,
    });

    let settled = 0;
    let stillPending = 0;
    let failed = 0;
    const results: Array<{ txId: number; status: string; error?: string }> = [];

    for (const row of pendingRows) {
      try {
        const res = await this.verifyTransaction(hospitalId, row.id, {
          userId,
        });
        const status = res.status;
        if (status === PaymentTransactionStatus.SUCCEEDED) settled += 1;
        else if (
          status === PaymentTransactionStatus.FAILED ||
          status === PaymentTransactionStatus.CANCELLED ||
          status === PaymentTransactionStatus.EXPIRED
        ) {
          failed += 1;
        } else {
          stillPending += 1;
        }
        results.push({ txId: row.id, status });
      } catch (err: unknown) {
        failed += 1;
        results.push({
          txId: row.id,
          status: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      checked: pendingRows.length,
      settled,
      stillPending,
      failed,
      results,
    };
  }

  private serializeTransaction(tx: PaymentTransaction) {
    return {
      id: tx.id,
      hospitalId: tx.hospitalId,
      invoiceId: tx.invoiceId,
      paymentId: tx.paymentId,
      provider: tx.provider,
      methodCode: tx.methodCode,
      flowType: tx.flowType,
      amount: Money.toDbString(tx.amount),
      currency: tx.currency,
      status: tx.status,
      idempotencyKey: tx.idempotencyKey,
      providerSessionId: tx.providerSessionId,
      gatewayReference: tx.gatewayReference,
      checkoutUrl: tx.checkoutUrl,
      failureCode: tx.failureCode,
      failureReason: tx.failureReason,
      expiresAt: tx.expiresAt,
      completedAt: tx.completedAt,
      createdAt: tx.createdAt,
      updatedAt: tx.updatedAt,
    };
  }
}
