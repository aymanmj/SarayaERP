import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  InvoiceStatus,
  PaymentFlowType,
  PaymentGatewayMode,
  PaymentGatewayProvider,
  PaymentMethod,
  PaymentTransactionStatus,
  Prisma,
} from '@prisma/client';
import { AccountingService } from '../accounting/accounting.service';
import { EncryptionService } from '../common/encryption/encryption.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentGatewayService } from './payment-gateway.service';
import { DpayProvider } from './providers/dpay.provider';
import { MockSandboxProvider } from './providers/mock-sandbox.provider';
import { PlutuProvider } from './providers/plutu.provider';

interface MockTx {
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
  paymentTransaction: {
    findFirst: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
  };
  invoice: {
    findFirst: jest.Mock;
    findFirstOrThrow: jest.Mock;
    update: jest.Mock;
  };
  invoiceAdjustment: {
    count: jest.Mock;
    findMany: jest.Mock;
  };
  invoiceRefund: {
    aggregate: jest.Mock;
  };
  patient: {
    findUnique: jest.Mock;
  };
  payment: {
    findUnique: jest.Mock;
    create: jest.Mock;
  };
  encounterCharge: {
    findMany: jest.Mock;
  };
  auditLog: {
    findFirst: jest.Mock;
    create: jest.Mock;
  };
  tenantPaymentConfig: {
    upsert: jest.Mock;
  };
}

describe('PaymentGatewayService', () => {
  let service: PaymentGatewayService;
  let mockTx: MockTx;
  let prismaMock: {
    $transaction: jest.Mock;
    tenantPaymentConfig: {
      findUnique: jest.Mock;
      findMany: jest.Mock;
    };
    bankAccount: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
    };
    paymentTransaction: {
      findUnique: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
  };
  let encryptionMock: { encrypt: jest.Mock; decrypt: jest.Mock };
  let accountingMock: {
    recordInvoiceEntry: jest.Mock;
    recordPaymentEntry: jest.Mock;
  };
  let eventEmitterMock: { emit: jest.Mock };
  let mockSandboxProvider: MockSandboxProvider;
  let plutuProvider: PlutuProvider;
  let dpayProvider: DpayProvider;

  beforeEach(() => {
    mockTx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
      paymentTransaction: {
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      invoice: {
        findFirst: jest.fn(),
        findFirstOrThrow: jest.fn(),
        update: jest.fn(),
      },
      invoiceAdjustment: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
      },
      invoiceRefund: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      },
      patient: {
        findUnique: jest.fn().mockResolvedValue({ fullName: 'مريض تجريبي' }),
      },
      payment: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      encounterCharge: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      auditLog: {
        findFirst: jest.fn().mockResolvedValue({ hash: 'GENESIS' }),
        create: jest.fn().mockResolvedValue({ id: 9001 }),
      },
      tenantPaymentConfig: {
        upsert: jest.fn(),
      },
    };

    prismaMock = {
      $transaction: jest.fn(async (cb: (tx: MockTx) => Promise<unknown>) =>
        cb(mockTx),
      ),
      tenantPaymentConfig: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
      },
      bankAccount: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      paymentTransaction: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
    };

    encryptionMock = {
      encrypt: jest.fn((plain: string) => `enc:v2:k1:iv:tag:${plain}`),
      decrypt: jest.fn((cipher: string) =>
        cipher.startsWith('enc:v2:k1:iv:tag:')
          ? cipher.slice('enc:v2:k1:iv:tag:'.length)
          : cipher,
      ),
    };

    accountingMock = {
      recordInvoiceEntry: jest.fn().mockResolvedValue(undefined),
      recordPaymentEntry: jest.fn().mockResolvedValue(undefined),
    };

    eventEmitterMock = {
      emit: jest.fn(),
    };

    const configMock = {
      get: jest.fn().mockReturnValue('https://demo.alsarayatech.ly'),
    };

    mockSandboxProvider = new MockSandboxProvider();
    plutuProvider = new PlutuProvider();
    dpayProvider = new DpayProvider();

    service = new PaymentGatewayService(
      prismaMock as unknown as PrismaService,
      encryptionMock as unknown as EncryptionService,
      accountingMock as unknown as AccountingService,
      configMock as unknown as ConfigService,
      mockSandboxProvider,
      plutuProvider,
      dpayProvider,
      eventEmitterMock as unknown as EventEmitter2,
    );
  });

  it('encrypts credentials, masks secrets, and rejects SANDBOX_MOCK in LIVE mode', async () => {
    await expect(
      service.upsertConfig(
        1,
        PaymentGatewayProvider.SANDBOX_MOCK,
        {
          mode: PaymentGatewayMode.LIVE,
          isActive: true,
          enabledMethods: ['SANDBOX_OTP'],
        },
        7,
      ),
    ).rejects.toThrow(BadRequestException);

    prismaMock.bankAccount.findFirst.mockResolvedValue({ id: 5 });
    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValue(null);
    mockTx.tenantPaymentConfig.upsert.mockResolvedValue({
      id: 12,
      hospitalId: 1,
      provider: PaymentGatewayProvider.PLUTU,
      mode: PaymentGatewayMode.LIVE,
      isActive: true,
      encryptedCredentials: 'enc:v2:k1:iv:tag:{}',
      credentialsMask: '********4321',
      enabledMethods: ['SADAD', 'EDFALI'],
      settlementBankAccountId: 5,
      updatedAt: new Date(),
    });

    const saved = await service.upsertConfig(
      1,
      PaymentGatewayProvider.PLUTU,
      {
        mode: PaymentGatewayMode.LIVE,
        isActive: true,
        enabledMethods: ['sadad', 'edfali'],
        settlementBankAccountId: 5,
        credentials: {
          apiKey: 'secret_key_987654321',
          accessToken: 'tok_xyz',
          secretKey: 'hmac_sec_99',
        },
      },
      7,
    );

    expect(encryptionMock.encrypt).toHaveBeenCalled();
    expect(saved.credentialsMask).toBe('********4321');
    expect(JSON.stringify(saved)).not.toContain('secret_key_987654321');
    expect(JSON.stringify(saved)).not.toContain('hmac_sec_99');
  });

  it('reuses existing transaction when idempotencyKey matches same invoice/provider', async () => {
    prismaMock.paymentTransaction.findUnique.mockResolvedValue({
      id: 77,
      hospitalId: 1,
      invoiceId: 100,
      paymentId: null,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'SANDBOX_OTP',
      flowType: PaymentFlowType.OTP_2STEP,
      amount: new Prisma.Decimal('40.000'),
      currency: 'LYD',
      status: PaymentTransactionStatus.AWAITING_OTP,
      idempotencyKey: 'idem_fixed_1',
      providerSessionId: 'sbx_sess_77',
      gatewayReference: null,
      checkoutUrl: null,
      failureCode: null,
      failureReason: null,
      expiresAt: null,
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const res = await service.initiateStaffPayment(1, 9, {
      invoiceId: 100,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'SANDBOX_OTP',
      idempotencyKey: 'idem_fixed_1',
    });

    expect(res.id).toBe(77);
    await expect(
      service.initiateStaffPayment(1, 9, {
        invoiceId: 100,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_OTP',
        idempotencyKey: 'idem_fixed_1',
        amount: 12.345,
      }),
    ).rejects.toThrow('طلب دفع مختلف');
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it.each([undefined, 12.345, 12.3401])(
    'blocks DPay precision loss before inserting a transaction (%s)',
    async (amount) => {
      prismaMock.tenantPaymentConfig.findUnique.mockResolvedValue({
        id: 1,
        hospitalId: 1,
        provider: PaymentGatewayProvider.DPAY,
        mode: PaymentGatewayMode.SANDBOX,
        isActive: true,
        enabledMethods: [],
        encryptedCredentials: 'enc:v2:k1:iv:tag:{}',
      });
      const invoice = {
        id: 100,
        hospitalId: 1,
        patientId: 55,
        encounterId: 88,
        type: 'INVOICE',
        status: InvoiceStatus.PARTIALLY_PAID,
        patientShare: new Prisma.Decimal('100.875'),
        paidAmount: new Prisma.Decimal('60.000'),
        currency: 'LYD',
        encounter: { hospitalId: 1, patientId: 55 },
        prepaidPrescription: null,
      };
      mockTx.invoice.findFirst.mockResolvedValue(invoice);
      mockTx.invoice.findFirstOrThrow.mockResolvedValue(invoice);
      await expect(
        service.initiateStaffPayment(1, 9, {
          invoiceId: 100,
          provider: PaymentGatewayProvider.DPAY,
          methodCode: 'CHECKOUT',
          amount,
        }),
      ).rejects.toThrow('منزلتين');
      expect(mockTx.paymentTransaction.create).not.toHaveBeenCalled();
    },
  );

  it('blocks initiation when requested amount exceeds patient remaining share', async () => {
    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValue({
      id: 1,
      hospitalId: 1,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      mode: PaymentGatewayMode.SANDBOX,
      isActive: true,
      enabledMethods: ['SANDBOX_OTP'],
      encryptedCredentials: 'enc:v2:k1:iv:tag:{}',
    });
    mockTx.invoice.findFirst.mockResolvedValue({
      id: 100,
      hospitalId: 1,
      patientId: 55,
      encounterId: 88,
      type: 'INVOICE',
      status: InvoiceStatus.PARTIALLY_PAID,
    });
    mockTx.invoice.findFirstOrThrow.mockResolvedValue({
      id: 100,
      hospitalId: 1,
      patientId: 55,
      encounterId: 88,
      type: 'INVOICE',
      status: InvoiceStatus.PARTIALLY_PAID,
      patientShare: new Prisma.Decimal('100.000'),
      paidAmount: new Prisma.Decimal('60.000'),
      currency: 'LYD',
      encounter: { hospitalId: 1, patientId: 55 },
      prepaidPrescription: null,
    });

    await expect(
      service.initiateStaffPayment(1, 9, {
        invoiceId: 100,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'SANDBOX_OTP',
        amount: 45,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it.each([
    {
      patientShare: '75',
      total: '75',
      release: true,
      status: InvoiceStatus.PAID,
    },
    {
      patientShare: '75',
      total: '100',
      release: true,
      status: InvoiceStatus.PARTIALLY_PAID,
    },
    {
      patientShare: '90',
      total: '100',
      release: false,
      status: InvoiceStatus.PARTIALLY_PAID,
    },
  ])(
    'settles 75 against patient share $patientShare of $total with idempotent bank posting',
    async ({ patientShare, total, release, status }) => {
      const configWithBank = {
        id: 3,
        hospitalId: 1,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        mode: PaymentGatewayMode.SANDBOX,
        isActive: true,
        settlementBankAccount: {
          accountId: 405,
          hospitalId: 1,
          isActive: true,
        },
      };

      mockTx.paymentTransaction.findFirst.mockResolvedValueOnce({
        id: 88,
        hospitalId: 1,
        invoiceId: 100,
        paymentId: null,
        configId: 3,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'LOCAL_CARD',
        flowType: PaymentFlowType.REDIRECT,
        amount: new Prisma.Decimal('75.000'),
        currency: 'LYD',
        status: PaymentTransactionStatus.PROCESSING,
        idempotencyKey: 'gw_88',
        initiatedByUserId: 9,
        config: configWithBank,
      });
      mockTx.invoice.findFirst.mockResolvedValue({
        id: 100,
        hospitalId: 1,
        patientId: 55,
        encounterId: 88,
      });
      mockTx.invoice.findFirstOrThrow.mockResolvedValue({
        id: 100,
        hospitalId: 1,
        patientId: 55,
        encounterId: 88,
        patientShare: new Prisma.Decimal(patientShare),
        totalAmount: new Prisma.Decimal(total),
        discountAmount: new Prisma.Decimal(0),
        paidAmount: new Prisma.Decimal('0.000'),
        encounter: { hospitalId: 1, patientId: 55 },
        prepaidPrescription: null,
      });
      mockTx.payment.create.mockResolvedValue({
        id: 501,
        hospitalId: 1,
        invoiceId: 100,
        amount: new Prisma.Decimal('75.000'),
        method: PaymentMethod.CARD,
        sessionId: null,
      });
      mockTx.paymentTransaction.update.mockResolvedValue({
        id: 88,
        hospitalId: 1,
        invoiceId: 100,
        paymentId: 501,
        provider: PaymentGatewayProvider.SANDBOX_MOCK,
        methodCode: 'LOCAL_CARD',
        flowType: PaymentFlowType.REDIRECT,
        amount: new Prisma.Decimal('75.000'),
        currency: 'LYD',
        status: PaymentTransactionStatus.SUCCEEDED,
      });

      const settled = await service.settleSucceededTransaction({
        hospitalId: 1,
        txId: 88,
        gatewayReference: 'CARD-REF-88',
        actorUserId: 9,
      });

      expect(settled.idempotent).toBe(false);
      expect(settled.paymentId).toBe(501);
      expect(mockTx.invoice.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status }) as unknown,
        }),
      );
      expect(mockTx.encounterCharge.findMany).toHaveBeenCalledTimes(
        release ? 1 : 0,
      );
      const createCalls = mockTx.payment.create.mock.calls as Array<
        [
          {
            data: {
              requestKey: string;
              sessionId: null;
              method: PaymentMethod;
            };
          },
        ]
      >;
      const paymentCreateCall = createCalls[0]?.[0];
      expect(paymentCreateCall?.data).toMatchObject({
        requestKey: 'gateway:88',
        sessionId: null,
        method: PaymentMethod.CARD,
      });
      expect(accountingMock.recordInvoiceEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          invoiceId: 100,
          hospitalId: 1,
          userId: 9,
        }),
      );
      const entryCalls = accountingMock.recordPaymentEntry.mock.calls as Array<
        [
          {
            paymentId: number;
            hospitalId: number;
            overrideDebitAccountId: number;
          },
        ]
      >;
      const entryCall = entryCalls[0]?.[0];
      expect(entryCall).toMatchObject({
        paymentId: 501,
        hospitalId: 1,
        overrideDebitAccountId: 405,
      });
      expect(eventEmitterMock.emit).toHaveBeenCalledWith(
        'payment.gateway_succeeded',
        {
          hospitalId: 1,
          invoiceId: 100,
          transactionId: 88,
          paymentId: 501,
          provider: PaymentGatewayProvider.SANDBOX_MOCK,
          methodCode: 'LOCAL_CARD',
          amount: '75.000',
        },
      );

      // Second invocation (e.g. concurrent Webhook + Verify) must be an Idempotent No-Op
      mockTx.paymentTransaction.findFirst.mockResolvedValueOnce({
        id: 88,
        hospitalId: 1,
        invoiceId: 100,
        paymentId: 501,
        status: PaymentTransactionStatus.SUCCEEDED,
        amount: new Prisma.Decimal('75.000'),
        config: configWithBank,
      });
      const duplicate = await service.settleSucceededTransaction({
        hospitalId: 1,
        txId: 88,
        gatewayReference: 'CARD-REF-88',
        actorUserId: null,
      });
      expect(duplicate.idempotent).toBe(true);
      expect(mockTx.payment.create).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects webhooks with invalid HMAC signature or inactive tenant config', async () => {
    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.handleWebhook({
        providerParam: 'dpay',
        hospitalId: 1,
        rawBody: '{}',
        headers: {},
        query: {},
        body: {},
      }),
    ).rejects.toThrow(NotFoundException);

    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValueOnce({
      id: 2,
      hospitalId: 1,
      provider: PaymentGatewayProvider.DPAY,
      mode: PaymentGatewayMode.LIVE,
      isActive: true,
      encryptedCredentials:
        'enc:v2:k1:iv:tag:{"apiToken":"live_tk","webhookSecret":"wh_sec"}',
    });

    await expect(
      service.handleWebhook({
        providerParam: 'dpay',
        hospitalId: 1,
        rawBody: '{"live":true}',
        headers: {
          'x-dpay-timestamp': String(Math.floor(Date.now() / 1000)),
          'x-dpay-signature': 'deadbeef',
        },
        query: {},
        body: { live: true },
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('derives HTTPS webhookUrl from SARAYA_DOMAIN when PUBLIC_API_URL and APP_PUBLIC_URL are unset', async () => {
    const domainOnlyConfig = {
      get: jest.fn((key: string) =>
        key === 'SARAYA_DOMAIN' ? 'demo.alsarayatech.ly' : undefined,
      ),
    };
    const domainService = new PaymentGatewayService(
      prismaMock as unknown as PrismaService,
      encryptionMock as unknown as EncryptionService,
      accountingMock as unknown as AccountingService,
      domainOnlyConfig as unknown as ConfigService,
      mockSandboxProvider,
      plutuProvider,
      dpayProvider,
      eventEmitterMock as unknown as EventEmitter2,
    );

    prismaMock.tenantPaymentConfig.findMany.mockResolvedValueOnce([
      {
        id: 1,
        hospitalId: 1,
        provider: PaymentGatewayProvider.PLUTU,
        mode: PaymentGatewayMode.SANDBOX,
        isActive: true,
        credentialsMask: '********1234',
        encryptedCredentials: 'enc:v2:k1:iv:tag:{}',
        enabledMethods: ['SADAD'],
        settlementBankAccountId: null,
        settlementBankAccount: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    prismaMock.bankAccount.findMany.mockResolvedValueOnce([]);

    const listed = await domainService.listConfigs(1);
    expect(listed.configs[0]?.webhookUrl).toBe(
      'https://demo.alsarayatech.ly/api/webhooks/payments/plutu/1',
    );
  });

  it('returns publicConfig and per-field masked configuredSecrets without exposing raw secrets and supports clearing baseUrl', async () => {
    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValueOnce(null);
    mockTx.tenantPaymentConfig.upsert.mockImplementationOnce(
      ({ create }: { create: Record<string, unknown> }) => ({
        id: 44,
        hospitalId: 1,
        provider: PaymentGatewayProvider.PLUTU,
        mode: create.mode,
        isActive: create.isActive,
        encryptedCredentials: create.encryptedCredentials,
        credentialsMask: create.credentialsMask,
        enabledMethods: create.enabledMethods,
        settlementBankAccountId: null,
        settlementBankAccount: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );

    const created = await service.upsertConfig(
      1,
      PaymentGatewayProvider.PLUTU,
      {
        mode: PaymentGatewayMode.SANDBOX,
        isActive: true,
        enabledMethods: ['SADAD'],
        credentials: {
          apiKey: 'api_key_9988',
          accessToken: 'jwt_token_7766',
          secretKey: 'hmac_sec_5544',
          baseUrl: 'https://sandbox.plutus.ly/api/v1/transaction',
        },
      },
      7,
    );

    expect(created.publicConfig).toEqual({
      baseUrl: 'https://sandbox.plutus.ly/api/v1/transaction',
      merchantLabel: null,
    });
    expect(created.configuredSecrets).toEqual({
      apiKey: '********9988',
      accessToken: '********7766',
      secretKey: '********5544',
    });
    expect(JSON.stringify(created)).not.toContain('api_key_9988');
    expect(JSON.stringify(created)).not.toContain('jwt_token_7766');
    expect(JSON.stringify(created)).not.toContain('hmac_sec_5544');

    const upsertCalls = mockTx.tenantPaymentConfig.upsert.mock.calls as Array<
      [{ create?: { encryptedCredentials?: string } }]
    >;
    const storedCipher =
      upsertCalls[0]?.[0]?.create?.encryptedCredentials ?? '';
    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValueOnce({
      id: 44,
      hospitalId: 1,
      provider: PaymentGatewayProvider.PLUTU,
      encryptedCredentials: storedCipher,
    });
    mockTx.tenantPaymentConfig.upsert.mockImplementationOnce(
      ({ update }: { update: Record<string, unknown> }) => ({
        id: 44,
        hospitalId: 1,
        provider: PaymentGatewayProvider.PLUTU,
        mode: update.mode,
        isActive: update.isActive,
        encryptedCredentials: update.encryptedCredentials,
        credentialsMask: update.credentialsMask,
        enabledMethods: update.enabledMethods,
        settlementBankAccountId: null,
        settlementBankAccount: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );

    const updated = await service.upsertConfig(
      1,
      PaymentGatewayProvider.PLUTU,
      {
        mode: PaymentGatewayMode.SANDBOX,
        isActive: false,
        enabledMethods: ['SADAD'],
        credentials: {
          baseUrl: '',
        },
      },
      7,
    );

    expect(updated.publicConfig).toEqual({
      baseUrl: null,
      merchantLabel: null,
    });
    expect(updated.configuredSecrets).toEqual({
      apiKey: '********9988',
      accessToken: '********7766',
      secretKey: '********5544',
    });
  });

  it('verifies Plutu signed return-callback parameters and returns supportsActiveVerify=false on direct verify for Plutu', async () => {
    const secretKey = 'plutu_ret_sec_1';
    const queryParams = {
      gateway: 'localbankcards',
      approved: '1',
      invoice_no: 'gw_1_3_cfa',
      amount: '340.00',
      transaction_id: 'PLT-TX-340',
    };
    const rawStr = Object.entries(queryParams)
      .map(([k, v]) => `${k}=${v}`)
      .join('&');
    const hashed = createHmac('sha256', secretKey)
      .update(rawStr)
      .digest('hex')
      .toUpperCase();

    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValue({
      id: 1,
      hospitalId: 1,
      provider: PaymentGatewayProvider.PLUTU,
      mode: PaymentGatewayMode.SANDBOX,
      isActive: true,
      settlementBankAccountId: null,
      encryptedCredentials:
        'enc:v2:k1:iv:tag:{"apiKey":"k","accessToken":"t","secretKey":"' +
        secretKey +
        '"}',
    });
    prismaMock.paymentTransaction.findFirst.mockResolvedValue({
      id: 55,
      hospitalId: 1,
      invoiceId: 3,
      provider: PaymentGatewayProvider.PLUTU,
      methodCode: 'LOCAL_CARD',
      idempotencyKey: 'gw_1_3_cfa',
      providerSessionId: 'gw_1_3_cfa',
      amount: new Prisma.Decimal('340.000'),
      currency: 'LYD',
      status: PaymentTransactionStatus.PROCESSING,
      config: {
        mode: PaymentGatewayMode.SANDBOX,
        encryptedCredentials:
          'enc:v2:k1:iv:tag:{"apiKey":"k","accessToken":"t","secretKey":"' +
          secretKey +
          '"}',
      },
      invoice: { patientId: 22 },
    });

    const verifyRes = await service.verifyTransaction(1, 55, { userId: 9 });
    expect(verifyRes.supportsActiveVerify).toBe(false);
    expect(verifyRes.status).toBe(PaymentTransactionStatus.PROCESSING);

    const settleSpy = jest
      .spyOn(service, 'settleSucceededTransaction')
      .mockResolvedValue({
        idempotent: false,
        paymentId: 303,
        transaction: {
          id: 55,
          status: PaymentTransactionStatus.SUCCEEDED,
        } as never,
      });

    const cbRes = await service.handleReturnCallback(1, 'plutu', {
      ...queryParams,
      hashed,
    });
    expect(cbRes.settled).toBe(true);
    expect(cbRes.paymentId).toBe(303);
    expect(settleSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        hospitalId: 1,
        txId: 55,
        gatewayReference: 'PLT-TX-340',
      }),
    );

    await expect(
      service.handleReturnCallback(1, 'plutu', {
        ...queryParams,
        hashed: 'TAMPERED',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('persists FAILED/OVERPAYMENT_BLOCKED and chained audit even when rejecting after provider confirmation', async () => {
    const configWithBank = {
      id: 3,
      hospitalId: 1,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      mode: PaymentGatewayMode.SANDBOX,
      isActive: true,
      settlementBankAccount: {
        accountId: 405,
        hospitalId: 1,
        isActive: true,
      },
    };
    mockTx.paymentTransaction.findFirst.mockResolvedValueOnce({
      id: 95,
      hospitalId: 1,
      invoiceId: 100,
      paymentId: null,
      configId: 3,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'LOCAL_CARD',
      flowType: PaymentFlowType.REDIRECT,
      amount: new Prisma.Decimal('80.000'),
      currency: 'LYD',
      status: PaymentTransactionStatus.PROCESSING,
      idempotencyKey: 'gw_95',
      gatewayReference: null,
      initiatedByUserId: 9,
      config: configWithBank,
    });
    mockTx.invoice.findFirst.mockResolvedValue({
      id: 100,
      hospitalId: 1,
      patientId: 55,
      encounterId: 88,
    });
    mockTx.invoice.findFirstOrThrow.mockResolvedValue({
      id: 100,
      hospitalId: 1,
      patientId: 55,
      encounterId: 88,
      patientShare: new Prisma.Decimal('80.000'),
      totalAmount: new Prisma.Decimal('80.000'),
      discountAmount: new Prisma.Decimal(0),
      paidAmount: new Prisma.Decimal('50.000'),
      encounter: { hospitalId: 1, patientId: 55 },
      prepaidPrescription: null,
    });
    mockTx.paymentTransaction.update.mockResolvedValueOnce({
      id: 95,
      hospitalId: 1,
      invoiceId: 100,
      paymentId: null,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'LOCAL_CARD',
      flowType: PaymentFlowType.REDIRECT,
      amount: new Prisma.Decimal('80.000'),
      currency: 'LYD',
      status: PaymentTransactionStatus.FAILED,
      failureCode: 'OVERPAYMENT_BLOCKED',
      gatewayReference: 'CARD-REF-95',
    });

    await expect(
      service.settleSucceededTransaction({
        hospitalId: 1,
        txId: 95,
        gatewayReference: 'CARD-REF-95',
        actorUserId: null,
        sanitizedPayload: { token: 'secret_should_redact', ok: true },
      }),
    ).rejects.toThrow(BadRequestException);

    // Transaction callback completed normally without throwing inside $transaction
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    await expect(
      prismaMock.$transaction.mock.results[0]?.value,
    ).resolves.toMatchObject({
      blocked: true,
      invoiceId: 100,
    });
    expect(mockTx.paymentTransaction.update).toHaveBeenCalledWith({
      where: { id: 95 },
      data: expect.objectContaining({
        status: PaymentTransactionStatus.FAILED,
        failureCode: 'OVERPAYMENT_BLOCKED',
        gatewayReference: 'CARD-REF-95',
      }) as unknown,
    });
    expect(mockTx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYMENT_GATEWAY_OVERPAYMENT_BLOCKED',
          entity: 'PaymentTransaction',
          entityId: 95,
          clientName: PaymentGatewayProvider.SANDBOX_MOCK,
        }) as unknown,
      }),
    );
    expect(mockTx.payment.create).not.toHaveBeenCalled();
    expect(accountingMock.recordPaymentEntry).not.toHaveBeenCalled();
    expect(eventEmitterMock.emit).not.toHaveBeenCalled();
  });

  it('preserves SUCCEEDED status on conflicting amount mismatch or late failure webhooks and marks non-succeeded mismatch as FAILED', async () => {
    const whSecret = 'sbx_wh_sec_test';
    const makeSignedBody = (payload: Record<string, unknown>) => {
      const rawBody = JSON.stringify(payload);
      const sig = createHmac('sha256', whSecret).update(rawBody).digest('hex');
      return { rawBody, sig };
    };

    prismaMock.tenantPaymentConfig.findUnique.mockResolvedValue({
      id: 1,
      hospitalId: 1,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      mode: PaymentGatewayMode.SANDBOX,
      isActive: true,
      encryptedCredentials:
        'enc:v2:k1:iv:tag:{"webhookSecret":"' + whSecret + '"}',
    });

    // 1. Conflicting amount mismatch on already-SUCCEEDED transaction
    const succeededRow = {
      id: 101,
      hospitalId: 1,
      invoiceId: 200,
      paymentId: 701,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'SANDBOX_REDIRECT',
      amount: new Prisma.Decimal('100.000'),
      status: PaymentTransactionStatus.SUCCEEDED,
      providerSessionId: 'sbx_101',
      gatewayReference: 'SBX-REF-101',
    };
    prismaMock.paymentTransaction.findFirst.mockResolvedValueOnce(succeededRow);
    mockTx.paymentTransaction.findFirst.mockResolvedValueOnce(succeededRow);

    const mismatch1 = makeSignedBody({
      outcome: 'SUCCEEDED',
      providerSessionId: 'sbx_101',
      gatewayReference: 'SBX-REF-101-ALT',
      amount: '50.000',
      currency: 'LYD',
    });

    await expect(
      service.handleWebhook({
        providerParam: 'sandbox_mock',
        hospitalId: 1,
        rawBody: mismatch1.rawBody,
        headers: { 'x-sandbox-signature': mismatch1.sig },
        query: {},
        body: JSON.parse(mismatch1.rawBody) as Record<string, unknown>,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(mockTx.paymentTransaction.update).not.toHaveBeenCalled();
    expect(mockTx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYMENT_GATEWAY_CONFLICTING_WEBHOOK',
          entityId: 101,
          userId: null,
          clientName: PaymentGatewayProvider.SANDBOX_MOCK,
        }) as unknown,
      }),
    );

    // 2. Late FAILED webhook on already-SUCCEEDED transaction does not downgrade it
    prismaMock.paymentTransaction.findFirst.mockResolvedValueOnce(succeededRow);
    mockTx.paymentTransaction.findFirst.mockResolvedValueOnce(succeededRow);

    const lateFail = makeSignedBody({
      outcome: 'FAILED',
      providerSessionId: 'sbx_101',
      amount: '100.000',
      currency: 'LYD',
      failureCode: 'LATE_FAIL',
    });

    const lateRes = await service.handleWebhook({
      providerParam: 'sandbox_mock',
      hospitalId: 1,
      rawBody: lateFail.rawBody,
      headers: { 'x-sandbox-signature': lateFail.sig },
      query: {},
      body: JSON.parse(lateFail.rawBody) as Record<string, unknown>,
    });

    expect(lateRes).toMatchObject({
      received: true,
      settled: false,
      transactionId: 101,
      status: PaymentTransactionStatus.SUCCEEDED,
    });
    expect(mockTx.paymentTransaction.update).not.toHaveBeenCalled();

    // 3. Amount mismatch on PROCESSING transaction marks FAILED/WEBHOOK_AMOUNT_MISMATCH
    const processingRow = {
      ...succeededRow,
      id: 102,
      paymentId: null,
      status: PaymentTransactionStatus.PROCESSING,
      providerSessionId: 'sbx_102',
      gatewayReference: null,
    };
    prismaMock.paymentTransaction.findFirst.mockResolvedValueOnce(
      processingRow,
    );
    mockTx.paymentTransaction.findFirst.mockResolvedValueOnce(processingRow);

    const mismatch2 = makeSignedBody({
      outcome: 'SUCCEEDED',
      providerSessionId: 'sbx_102',
      amount: '50.000',
      currency: 'LYD',
    });

    await expect(
      service.handleWebhook({
        providerParam: 'sandbox_mock',
        hospitalId: 1,
        rawBody: mismatch2.rawBody,
        headers: { 'x-sandbox-signature': mismatch2.sig },
        query: {},
        body: JSON.parse(mismatch2.rawBody) as Record<string, unknown>,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(mockTx.paymentTransaction.update).toHaveBeenCalledWith({
      where: { id: 102 },
      data: expect.objectContaining({
        status: PaymentTransactionStatus.FAILED,
        failureCode: 'WEBHOOK_AMOUNT_MISMATCH',
      }) as unknown,
    });
    expect(mockTx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYMENT_GATEWAY_WEBHOOK_AMOUNT_MISMATCH',
          entityId: 102,
        }) as unknown,
      }),
    );
  });

  it('lists hospital gateway transactions with exact Money reconciliation summary and verifies pending batch', async () => {
    const rowSucceeded = {
      id: 201,
      hospitalId: 1,
      invoiceId: 10,
      paymentId: 50,
      configId: 1,
      provider: PaymentGatewayProvider.SANDBOX_MOCK,
      methodCode: 'SANDBOX_OTP',
      flowType: PaymentFlowType.OTP_2STEP,
      amount: new Prisma.Decimal('120.250'),
      currency: 'LYD',
      status: PaymentTransactionStatus.SUCCEEDED,
      idempotencyKey: 'k-201',
      providerSessionId: 's-201',
      gatewayReference: 'g-201',
      checkoutUrl: null,
      failureCode: null,
      failureReason: null,
      initiatedByUserId: 1,
      initiatedByPatientId: null,
      expiresAt: null,
      completedAt: new Date(),
      rawWebhookPayload: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      invoice: {
        id: 10,
        totalAmount: new Prisma.Decimal('120.250'),
        status: InvoiceStatus.PAID,
        patient: { fullName: 'أحمد سالم', mrn: 'MRN-1' },
      },
    };
    const rowPending = {
      ...rowSucceeded,
      id: 202,
      paymentId: null,
      status: PaymentTransactionStatus.PENDING,
      amount: new Prisma.Decimal('40.500'),
    };
    const rowException = {
      ...rowSucceeded,
      id: 203,
      paymentId: null,
      status: PaymentTransactionStatus.FAILED,
      failureCode: 'OVERPAYMENT_BLOCKED',
      amount: new Prisma.Decimal('10.000'),
    };

    const findManyMock = prismaMock.paymentTransaction.findMany;
    findManyMock
      .mockResolvedValueOnce([rowSucceeded, rowPending, rowException])
      .mockResolvedValueOnce([rowSucceeded, rowPending, rowException]);

    const res = await service.listHospitalTransactions(1, {});
    expect(res.summary).toEqual({
      totalCount: 3,
      succeededCount: 1,
      pendingCount: 1,
      failedCount: 1,
      exceptionCount: 1,
      succeededTotalText: '120.250',
      pendingTotalText: '40.500',
    });
    expect(res.transactions[0].invoice?.patientName).toBe('أحمد سالم');

    findManyMock.mockResolvedValueOnce([{ id: 202 }]);
    jest.spyOn(service, 'verifyTransaction').mockResolvedValueOnce({
      status: PaymentTransactionStatus.SUCCEEDED,
      idempotent: false,
    } as never);

    const batch = await service.verifyPendingTransactions(1, 1);
    expect(batch).toEqual({
      checked: 1,
      settled: 1,
      stillPending: 0,
      failed: 0,
      results: [{ txId: 202, status: PaymentTransactionStatus.SUCCEEDED }],
    });
  });
});
